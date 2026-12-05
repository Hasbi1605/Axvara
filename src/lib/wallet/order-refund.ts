import { todayWibDateString } from "@/lib/revenue";
import type { DatabaseAccess } from "@/lib/db-access";
import { recordSecurityEvent, securitySubject } from "@/lib/security-events";
import { SITE } from "@/lib/site";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { walletPostingStatements } from "@/lib/wallet";
import { isForwardEmailConfigured, sendForwardEmail } from "@/lib/warung-rebahan/forward-sender";

/** Prefix catatan pengeluaran yang menandai refund dikreditkan ke Saldo AXVARA. */
export const WALLET_REFUND_EXPENSE_LIKE = "Saldo AXVARA [%";
export const ORDER_REFUND_CODE_RE = /^(?:AXV|AXG|AXP)-[A-Z0-9-]+$/;

export type OrderWalletOwnerResult =
  | {
      ok: true;
      buyerId: string;
      email: string;
      name: string;
      source: "buyer_user_id" | "telegram_link";
    }
  | { ok: false; reason: "telegram_unlinked" | "account_deleted" | "guest_unclaimed" };

export type OrderWalletRefundEntry = {
  id: number;
  amount: number;
  idempotencyKey: string;
  createdAt: string;
};

export type OrderWalletRefundInfo = {
  code: string;
  orderKind: "apps" | "games" | "pedia";
  status: string;
  paymentStatus: string;
  subtotal: number;
  creditUsed: number;
  refundableCeiling: number;
  walletRefunded: number;
  manualExpenseRefunded: number;
  alreadyRefunded: number;
  remainingRefundable: number;
  canCreditWallet: boolean;
  suggestedAmount: number;
  suggestedReason: string;
  owner: OrderWalletOwnerResult;
  pediaStatus: string | null;
  pediaQuantity: number | null;
  pediaRemains: number | null;
  pediaFollowupOpen: boolean;
  entries: OrderWalletRefundEntry[];
};

export type ExecuteOrderWalletRefundResult =
  | {
      ok: true;
      orderCode: string;
      outcome: "applied" | "replayed";
      creditedAmount: number;
      buyerId: string;
    }
  | {
      ok: false;
      httpStatus: 400 | 404 | 409 | 422 | 503;
      error: string;
      reason?: string;
    };

function resolveOrderKind(rawKind: unknown, code: string): "apps" | "games" | "pedia" {
  if (rawKind === "games" || code.startsWith("AXG-")) return "games";
  if (rawKind === "pedia" || code.startsWith("AXP-")) return "pedia";
  return "apps";
}

function trimNullable(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  return s ? s : null;
}

/** Resolve pemilik aktif akun member (Web langsung atau Telegram yang tertaut ke `buyer_users`). */
export async function resolveOrderWalletOwner(
  db: DatabaseAccess,
  order: { buyer_user_id?: unknown; telegram_user_id?: unknown },
): Promise<OrderWalletOwnerResult> {
  const buyerId = trimNullable(order.buyer_user_id);
  const tgId = trimNullable(order.telegram_user_id);

  if (buyerId) {
    const user = await db.queryFirst(
      "SELECT id, email, name FROM buyer_users WHERE id=? AND deleted_at IS NULL",
      buyerId,
    );
    if (user) {
      return {
        ok: true,
        buyerId: String(user.id),
        email: String(user.email ?? ""),
        name: String(user.name ?? ""),
        source: "buyer_user_id",
      };
    }
  }

  if (tgId) {
    const linked = await db.queryFirst(
      `SELECT wa.buyer_id AS id, bu.email, bu.name
         FROM wallet_accounts wa
         JOIN buyer_users bu ON bu.id = wa.buyer_id
        WHERE wa.telegram_user_id = ?
          AND wa.buyer_id IS NOT NULL
          AND bu.deleted_at IS NULL`,
      tgId,
    );
    if (linked?.id) {
      return {
        ok: true,
        buyerId: String(linked.id),
        email: String(linked.email ?? ""),
        name: String(linked.name ?? ""),
        source: "telegram_link",
      };
    }
    return { ok: false, reason: "telegram_unlinked" };
  }

  if (buyerId) return { ok: false, reason: "account_deleted" };
  return { ok: false, reason: "guest_unclaimed" };
}

function ownerErrorResponse(reason: "telegram_unlinked" | "account_deleted" | "guest_unclaimed"): {
  httpStatus: 409 | 422;
  error: string;
  reason: string;
} {
  if (reason === "telegram_unlinked") {
    return {
      httpStatus: 409,
      reason,
      error:
        "Pembeli Telegram belum menautkan akun member AXVARA. Minta pembeli menautkan akun terlebih dahulu sebelum refund ke Saldo AXVARA.",
    };
  }
  if (reason === "account_deleted") {
    return {
      httpStatus: 409,
      reason,
      error: "Akun member pembeli sudah dihapus; refund ke Saldo AXVARA tidak tersedia.",
    };
  }
  return {
    httpStatus: 422,
    reason,
    error: "no_wallet_owner",
  };
}

/** Hitung plafon, riwayat, pemilik, dan saran nominal refund Saldo AXVARA untuk pesanan apa pun (`AXV`/`AXG`/`AXP`). */
export async function inspectOrderWalletRefund(
  db: DatabaseAccess,
  rawCode: unknown,
): Promise<OrderWalletRefundInfo | null> {
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
  if (!ORDER_REFUND_CODE_RE.test(code)) return null;

  const order = await db.queryFirst(
    `SELECT code, order_kind, status, payment_status, subtotal,
            buyer_user_id, telegram_user_id, customer_email, customer_name, sales_channel, locale
       FROM orders
      WHERE code=? AND COALESCE(order_kind,'apps')!='wallet_topup'`,
    code,
  );
  if (!order) return null;

  const orderKind = resolveOrderKind(order.order_kind, code);
  const subtotal = Math.max(0, Number(order.subtotal ?? 0));

  const [refundedRow, entries, pediaItem, pediaFollowup, owner] = await Promise.all([
    db.queryFirst(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0), 0) AS wallet_refunded,
         COALESCE((SELECT SUM(amount) FROM operating_expenses WHERE category='refund' AND order_code=? AND COALESCE(note,'') NOT LIKE ?), 0) AS manual_refunded`,
      code,
      code,
      WALLET_REFUND_EXPENSE_LIKE,
    ),
    db.queryAll(
      `SELECT id, amount, idempotency_key, created_at
         FROM wallet_ledger
        WHERE reason='refund' AND reference=? AND amount>0
        ORDER BY id DESC
        LIMIT 10`,
      code,
    ),
    orderKind === "pedia"
      ? db.queryFirst(
          "SELECT status, quantity, remains, credit_used, last_error FROM pedia_order_items WHERE order_code=?",
          code,
        )
      : Promise.resolve(null),
    orderKind === "pedia"
      ? db.queryFirst("SELECT state FROM pedia_followups WHERE order_code=?", code)
      : Promise.resolve(null),
    resolveOrderWalletOwner(db, order),
  ]);

  const creditUsed =
    orderKind === "pedia" ? Math.max(0, Number(pediaItem?.credit_used ?? 0)) : 0;
  const refundableCeiling = Math.max(0, subtotal - creditUsed);
  const walletRefunded = Math.max(0, Number(refundedRow?.wallet_refunded ?? 0));
  const manualExpenseRefunded = Math.max(0, Number(refundedRow?.manual_refunded ?? 0));
  const alreadyRefunded = walletRefunded + manualExpenseRefunded;
  const remainingRefundable = Math.max(0, refundableCeiling - alreadyRefunded);

  const pediaStatus = pediaItem?.status ? String(pediaItem.status) : null;
  const pediaQuantity = pediaItem?.quantity != null ? Number(pediaItem.quantity) : null;
  const rawRem =
    pediaItem?.remains != null && String(pediaItem.remains).trim() !== ""
      ? Number(pediaItem.remains)
      : NaN;
  const pediaRemains =
    pediaQuantity != null && Number.isSafeInteger(rawRem) && rawRem >= 0 && rawRem <= pediaQuantity
      ? rawRem
      : null;

  let suggestedAmount = remainingRefundable;
  let suggestedReason =
    orderKind === "games"
      ? "Refund pesanan Games"
      : orderKind === "pedia"
        ? "Refund pesanan Pedia"
        : "Refund pesanan Market";

  if (orderKind === "pedia" && pediaStatus === "partial") {
    if (pediaRemains != null && pediaRemains > 0 && pediaQuantity != null && pediaQuantity > 0) {
      suggestedAmount = Math.min(
        remainingRefundable,
        Math.max(1, Math.floor((refundableCeiling * pediaRemains) / pediaQuantity)),
      );
      suggestedReason = `Partial Pedia (${pediaRemains}/${pediaQuantity} belum terkirim)`;
    } else {
      suggestedReason = "Partial Pedia (cek sisa unit)";
    }
  } else if (orderKind === "pedia" && pediaStatus === "canceled") {
    suggestedReason = "Pesanan Pedia dibatalkan";
  }

  return {
    code,
    orderKind,
    status: String(order.status ?? ""),
    paymentStatus: String(order.payment_status ?? ""),
    subtotal,
    creditUsed,
    refundableCeiling,
    walletRefunded,
    manualExpenseRefunded,
    alreadyRefunded,
    remainingRefundable,
    canCreditWallet:
      owner.ok &&
      String(order.status) === "lunas" &&
      String(order.payment_status) === "paid" &&
      remainingRefundable > 0,
    suggestedAmount,
    suggestedReason,
    owner,
    pediaStatus,
    pediaQuantity,
    pediaRemains,
    pediaFollowupOpen: pediaFollowup?.state === "open",
    entries: entries.map((row) => ({
      id: Number(row.id),
      amount: Number(row.amount),
      idempotencyKey: String(row.idempotency_key),
      createdAt: String(row.created_at ?? ""),
    })),
  };
}

async function notifyBuyerWalletRefund(
  db: DatabaseAccess,
  order: Record<string, unknown>,
  orderCode: string,
  amount: number,
  idempotencyKey: string,
): Promise<void> {
  if (!db.canSpend(4)) return;
  const locale = order.locale === "en" ? "en" : "id";
  const en = locale === "en";
  const rp = `Rp${amount.toLocaleString("id-ID")}`;

  const tgId = trimNullable(order.telegram_user_id);
  if (
    tgId &&
    /^[1-9]\d*$/.test(tgId) &&
    Number.isSafeInteger(Number(tgId)) &&
    process.env.TELEGRAM_BOT_ENABLED === "true" &&
    process.env.TELEGRAM_BOT_TOKEN
  ) {
    const noticeKey = `wallet-refund-tg:${orderCode}:${idempotencyKey}`.slice(0, 180);
    try {
      const claimed = await db.execRun(
        `INSERT OR IGNORE INTO buyer_notice_log (idempotency_key, order_code, channel, status)
         VALUES (?, ?, 'telegram', 'sending')`,
        noticeKey,
        orderCode,
      );
      if (Number(claimed.changes ?? 0) === 1) {
        const { sendMessage } = await import("@/lib/telegram/api");
        const text = en
          ? `💸 <b>Refund Credited to AXVARA Balance</b>\nOrder: <code>${escapeHtml(orderCode)}</code>\nAmount: <b>${escapeHtml(rp)}</b>\n\nThe refund has been added directly to your Shopping Balance and is ready to use on AXVARA Web or Bot.`
          : `💸 <b>Refund Masuk ke Saldo AXVARA</b>\nPesanan: <code>${escapeHtml(orderCode)}</code>\nNominal: <b>${escapeHtml(rp)}</b>\n\nDana refund sudah dikreditkan ke Saldo Belanja Anda dan langsung siap dipakai di Web maupun Bot AXVARA.`;
        const res = await sendMessage({
          chat_id: tgId,
          text,
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [{ text: en ? "💳 Open Wallet" : "💳 Buka Saldo AXVARA", url: `${SITE.webUrl}/akun/saldo` }],
            ],
          },
        }).catch(() => ({ ok: false }));
        await db.execRun(
          `UPDATE buyer_notice_log SET status=?, error=?, updated_at=datetime('now') WHERE idempotency_key=?`,
          res.ok ? "sent" : "failed",
          res.ok ? null : "telegram_send_failed",
          noticeKey,
        );
      }
    } catch {
      /* best-effort notice must never abort committed wallet refund */
    }
  }

  const email = trimNullable(order.customer_email);
  if (email && email.includes("@") && isForwardEmailConfigured()) {
    const noticeKey = `wallet-refund-email:${orderCode}:${idempotencyKey}`.slice(0, 180);
    try {
      const claimed = await db.execRun(
        `INSERT OR IGNORE INTO buyer_notice_log (idempotency_key, order_code, channel, status)
         VALUES (?, ?, 'email', 'sending')`,
        noticeKey,
        orderCode,
      );
      if (Number(claimed.changes ?? 0) === 1) {
        const subject = en
          ? `Refund ${rp} Credited to AXVARA Balance — ${orderCode}`
          : `Refund ${rp} Masuk ke Saldo AXVARA — ${orderCode}`;
        const text = en
          ? `Refund for order ${orderCode} (${rp}) has been credited to your AXVARA Shopping Balance. Open ${SITE.webUrl}/akun/saldo to check or spend your balance.`
          : `Dana refund untuk pesanan ${orderCode} sebesar ${rp} telah masuk ke Saldo Belanja AXVARA Anda. Buka ${SITE.webUrl}/akun/saldo untuk melihat saldo dan berbelanja lagi.`;
        const html = `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`;
        const sent = await sendForwardEmail({
          to: email,
          subject,
          text,
          html,
          timeoutMs: 8_000,
          idempotencyKey: noticeKey,
        }).catch(() => ({ ok: false as const }));
        await db.execRun(
          `UPDATE buyer_notice_log SET status=?, error=?, updated_at=datetime('now') WHERE idempotency_key=?`,
          sent.ok ? "sent" : "failed",
          sent.ok ? null : "send_failed",
          noticeKey,
        );
      }
    } catch {
      /* best-effort notice must never abort committed wallet refund */
    }
  }
}

/** Kreditkan refund ke `Saldo AXVARA` member secara atomik (ledger + pengeluaran + audit + Pedia followup). */
export async function executeOrderWalletRefund(
  db: DatabaseAccess,
  input: {
    code: string;
    amount: number;
    idempotencyKey: string;
    mode: "admin" | "auto";
    note?: string;
    adminEmail?: string;
    markPediaHandled?: boolean;
  },
): Promise<ExecuteOrderWalletRefundResult> {
  if (!db.d1) {
    return { ok: false, httpStatus: 503, error: "unavailable" };
  }
  const orderCode = typeof input.code === "string" ? input.code.trim().toUpperCase() : "";
  if (!ORDER_REFUND_CODE_RE.test(orderCode)) {
    return { ok: false, httpStatus: 400, error: "invalid_code" };
  }
  if (
    !Number.isSafeInteger(input.amount) ||
    input.amount <= 0 ||
    input.amount > 1_000_000_000 ||
    !/^[a-zA-Z0-9:_./-]{8,200}$/.test(input.idempotencyKey)
  ) {
    return { ok: false, httpStatus: 400, error: "invalid_refund_amount" };
  }

  const order = await db.queryFirst(
    `SELECT code, order_kind, status, payment_status, subtotal,
            buyer_user_id, telegram_user_id, customer_email, customer_name, sales_channel, locale
       FROM orders
      WHERE code=? AND COALESCE(order_kind,'apps')!='wallet_topup'`,
    orderCode,
  );
  if (!order) {
    return { ok: false, httpStatus: 404, error: "not_found" };
  }

  const owner = await resolveOrderWalletOwner(db, order);
  if (!owner.ok) {
    const err = ownerErrorResponse(owner.reason);
    return { ok: false, ...err };
  }

  const checkReplay = async (): Promise<"replayed" | "conflict" | null> => {
    const receipt = await db.queryFirst(
      `SELECT l.amount, l.reason, l.reference, a.buyer_id
         FROM wallet_ledger l
         JOIN wallet_accounts a ON a.id = l.wallet_account_id
        WHERE l.idempotency_key = ?`,
      input.idempotencyKey,
    );
    if (!receipt) return null;
    const match =
      String(receipt.buyer_id ?? "") === owner.buyerId &&
      Number(receipt.amount) === input.amount &&
      String(receipt.reason ?? "") === "refund" &&
      String(receipt.reference ?? "") === orderCode;
    return match ? "replayed" : "conflict";
  };

  const prior = await checkReplay();
  if (prior === "conflict") {
    return { ok: false, httpStatus: 409, error: "refund_idempotency_conflict" };
  }
  if (prior === "replayed") {
    return {
      ok: true,
      orderCode,
      outcome: "replayed",
      creditedAmount: input.amount,
      buyerId: owner.buyerId,
    };
  }

  if (String(order.status) !== "lunas" || String(order.payment_status) !== "paid") {
    return {
      ok: false,
      httpStatus: 409,
      error: "Hanya pesanan berstatus lunas yang bisa direfund ke Saldo AXVARA.",
    };
  }

  const orderKind = resolveOrderKind(order.order_kind, orderCode);
  const pediaRow =
    orderKind === "pedia"
      ? await db.queryFirst("SELECT credit_used FROM pedia_order_items WHERE order_code=?", orderCode)
      : null;
  const creditUsed =
    orderKind === "pedia" ? Math.max(0, Number(pediaRow?.credit_used ?? 0)) : 0;
  const refundableCeiling = Math.max(0, Number(order.subtotal ?? 0) - creditUsed);

  const refundedRow = await db.queryFirst(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0), 0) +
       COALESCE((SELECT SUM(amount) FROM operating_expenses WHERE category='refund' AND order_code=? AND COALESCE(note,'') NOT LIKE ?), 0)
       AS already_refunded`,
    orderCode,
    orderCode,
    WALLET_REFUND_EXPENSE_LIKE,
  );
  const alreadyRefunded = Number(refundedRow?.already_refunded ?? 0);
  if (input.amount + alreadyRefunded > refundableCeiling) {
    return {
      ok: false,
      httpStatus: 409,
      error: "Nominal refund melebihi sisa plafon pesanan.",
    };
  }

  const cleanNote = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim() : "";
  const noteTag = input.mode === "auto" ? "auto" : "order";
  const expenseNote = `Saldo AXVARA [${noteTag}] ${cleanNote || orderCode}`.slice(0, 200);
  const spentOn = todayWibDateString();
  const guardId = `${orderCode}:order-refund:${crypto.randomUUID()}`;
  const identity = { kind: "buyer" as const, id: owner.buyerId };
  const d1 = db.d1;

  const ceilingExpr =
    orderKind === "pedia"
      ? "MAX(0, o.subtotal - MAX(0, COALESCE((SELECT pi.credit_used FROM pedia_order_items pi WHERE pi.order_code = o.code), 0)))"
      : "o.subtotal";

  const statements = [
    d1
      .prepare(
        `INSERT INTO operation_guards(operation_id, valid)
         SELECT ?, CASE WHEN
           EXISTS (
             SELECT 1 FROM orders o
             WHERE o.code = ?
               AND o.status = 'lunas'
               AND o.payment_status = 'paid'
               AND COALESCE(o.order_kind,'apps') != 'wallet_topup'
               AND ${ceilingExpr} >= ? + (
                 COALESCE((SELECT SUM(amount) FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0), 0) +
                 COALESCE((SELECT SUM(amount) FROM operating_expenses WHERE category='refund' AND order_code=? AND COALESCE(note,'') NOT LIKE ?), 0)
               )
           )
           AND EXISTS (
             SELECT 1 FROM buyer_users WHERE id = ? AND deleted_at IS NULL
           )
         THEN 1 ELSE 0 END`,
      )
      .bind(
        guardId,
        orderCode,
        input.amount,
        orderCode,
        orderCode,
        WALLET_REFUND_EXPENSE_LIKE,
        owner.buyerId,
      ),
    ...walletPostingStatements(d1, "credit", {
      identity,
      wallet: "shopping",
      amount: input.amount,
      reason: "refund",
      reference: orderCode,
      idempotencyKey: input.idempotencyKey,
    }),
    d1
      .prepare(
        `INSERT INTO operating_expenses(spent_on, category, amount, note, order_code)
         VALUES (?, 'refund', ?, ?, ?)`,
      )
      .bind(spentOn, input.amount, expenseNote, orderCode),
    d1.prepare(
      `INSERT INTO store_settings(key, value, updated_at)
       VALUES ('finance_revision', lower(hex(randomblob(16))), datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
    ),
    ...(orderKind === "pedia" && input.markPediaHandled !== false
      ? [
          d1
            .prepare(
              `UPDATE pedia_followups
                  SET state='handled', note=?, handled_by=?, handled_at=datetime('now')
                WHERE order_code=? AND state='open'`,
            )
            .bind(
              `Refund Saldo AXVARA Rp${input.amount.toLocaleString("id-ID")}${cleanNote ? ` (${cleanNote})` : ""}`.slice(
                0,
                500,
              ),
              input.mode === "auto" ? "system:auto_wallet_refund" : input.adminEmail || "admin",
              orderCode,
            ),
        ]
      : []),
    d1.prepare("DELETE FROM operation_guards WHERE operation_id=?").bind(guardId),
  ];

  let outcome: "applied" | "replayed" = "applied";
  try {
    await d1.batch(statements);
  } catch (err) {
    const msg = String(err);
    if (msg.includes("wallet_duplicate_key")) {
      const replayAfterRace = await checkReplay();
      if (replayAfterRace === "replayed") {
        outcome = "replayed";
      } else {
        return { ok: false, httpStatus: 409, error: "refund_idempotency_conflict" };
      }
    } else if (/operation_guards|CHECK constraint/i.test(msg)) {
      return {
        ok: false,
        httpStatus: 409,
        error: "Nominal refund melebihi sisa plafon pesanan atau status pesanan berubah.",
      };
    } else {
      throw err;
    }
  }

  if (outcome === "applied") {
    if (input.mode === "auto") {
      try {
        await recordSecurityEvent(
          "admin_authorized",
          await securitySubject("auto-refund-wallet", orderCode),
          "system:auto_wallet_refund",
          "POST",
          db,
        );
      } catch {
        /* non-fatal audit log */
      }
    }
    await notifyBuyerWalletRefund(db, order, orderCode, input.amount, input.idempotencyKey);
  }

  return {
    ok: true,
    orderCode,
    outcome,
    creditedAmount: input.amount,
    buyerId: owner.buyerId,
  };
}
