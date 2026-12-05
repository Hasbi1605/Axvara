import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createDatabaseAccess } from "@/lib/db-access";
import { todayWibDateString } from "@/lib/revenue";
import {
  attachAdminWalletCredits,
  hashShare,
  newShareToken,
  readEstimate,
  refundBody,
  refundNow,
  refundOrder,
  refundResponse,
  SHARE_SECONDS,
} from "@/lib/refund/server";
import { walletPostingStatements } from "@/lib/wallet";
import {
  executeOrderWalletRefund,
  inspectOrderWalletRefund,
  WALLET_REFUND_EXPENSE_LIKE,
} from "@/lib/wallet/order-refund";
import { recordSecurityEvent, securitySubject } from "@/lib/security-events";

export const runtime = "edge";

const WALLET_EXPENSE_NOTE_PREFIX = "Saldo AXVARA [item:";

export async function POST(req: NextRequest) {
  const parsed = await refundBody(req, "admin:refund");
  if (parsed.error) return parsed.error;
  const admin = await requireAdmin(req);
  if (!admin) return refundResponse({ error: "admin" }, 401);
  const adminEmail =
    typeof admin === "object" && admin && "email" in admin
      ? String((admin as { email?: string }).email || "admin")
      : "admin";
  const { code, action, item, claim } = parsed.data;
  const db = createDatabaseAccess();
  try {
    if (action === "order_status") {
      const refund = await inspectOrderWalletRefund(db, code);
      if (!refund) return refundResponse({ error: "not_found" }, 404);
      return refundResponse({ ok: true, refund });
    }
    if (action === "order_credit_wallet") {
      const amount = Number(parsed.data.amount);
      const idempotencyKey =
        typeof parsed.data.idempotencyKey === "string" ? parsed.data.idempotencyKey.trim() : "";
      const res = await executeOrderWalletRefund(db, {
        code: typeof code === "string" ? code : "",
        amount,
        idempotencyKey,
        mode: "admin",
        note: typeof parsed.data.note === "string" ? parsed.data.note : undefined,
        adminEmail,
        markPediaHandled: parsed.data.markPediaHandled !== false,
      });
      if (!res.ok) {
        return refundResponse(
          { error: res.error, ...(res.reason ? { reason: res.reason } : {}), walletCredited: false },
          res.httpStatus,
        );
      }
      await recordSecurityEvent(
        "admin_authorized",
        await securitySubject("admin-order-refund-wallet", res.orderCode),
        "/api/admin/refund",
        "POST",
        db,
      );
      return refundResponse({
        ok: true,
        walletCredited: true,
        outcome: res.outcome,
        creditedAmount: res.creditedAmount,
        ownerId: res.buyerId,
        refund: await inspectOrderWalletRefund(db, res.orderCode),
      });
    }
    const order = await refundOrder(db, code);
    if (!order) return refundResponse({ error: "not_found" }, 404);
    const orderCode = String(order.code);
    const now = refundNow();
    if (action === "revoke") {
      await db.execRun("DELETE FROM market_refund_shares WHERE order_code=?", orderCode);
      return refundResponse({ activeShare: false, walletCredited: false });
    }
    const estimate = await readEstimate(db, order, now);
    if (action === "lookup") {
      const share = await db.queryFirst("SELECT 1 FROM market_refund_shares WHERE order_code=? AND expires_at>?", orderCode, now);
      return refundResponse({
        estimate: await attachAdminWalletCredits(db, orderCode, estimate),
        activeShare: Boolean(share),
        walletCredited: false,
      });
    }
    if (estimate.state !== "ready") return refundResponse({ error: "unavailable", walletCredited: false }, 409);
    if (action === "claim") {
      const line = estimate.lines.find(line => line.id === item);
      if (typeof claim !== "number" || !Number.isSafeInteger(claim) || !line || line.start == null || line.end == null || line.remaining == null
        || claim > now || claim < line.start || claim >= line.end || (line.warrantyEnd != null && claim >= line.warrantyEnd)
        || line.status === "no_warranty" || line.status === "review") return refundResponse({ error: "claim_invalid", walletCredited: false }, 422);
      const saved = await db.execRun(`UPDATE market_refund_items SET claimed_at=? WHERE order_code=? AND item_index=? AND claimed_at IS NULL
        AND EXISTS (SELECT 1 FROM orders WHERE code=? AND status='lunas' AND payment_status='paid')`, claim, orderCode, line.id, orderCode);
      if (!saved.changes) return refundResponse({ error: "claim_saved", walletCredited: false }, 409);
      return refundResponse({
        estimate: await attachAdminWalletCredits(db, orderCode, await readEstimate(db, order, now)),
        walletCredited: false,
      });
    }
    if (action === "share") {
      const selected = parsed.data.items;
      if (!Array.isArray(selected) || !selected.length || selected.some(id => !Number.isSafeInteger(id))) return refundResponse({ error: "select_items", walletCredited: false }, 422);
      const ids = new Set(selected);
      const lines = estimate.lines.filter(line => ids.has(line.id) && line.amount != null);
      if (lines.length !== ids.size) return refundResponse({ error: "select_items", walletCredited: false }, 422);
      const token = newShareToken();
      const snapshot = { ...estimate, lines, locale: order.locale === "en" ? "en" : "id" };
      const expires = now + SHARE_SECONDS;
      const saved = await db.execRun(`INSERT INTO market_refund_shares(order_code,token_hash,snapshot,expires_at)
        SELECT code,?,?,? FROM orders WHERE code=? AND status='lunas' AND payment_status='paid'
        ON CONFLICT(order_code) DO UPDATE SET token_hash=excluded.token_hash,snapshot=excluded.snapshot,expires_at=excluded.expires_at`,
      await hashShare(token), JSON.stringify(snapshot), expires, orderCode);
      return saved.changes
        ? refundResponse({ token, expires, activeShare: true, walletCredited: false })
        : refundResponse({ error: "unavailable", walletCredited: false }, 409);
    }
    if (action === "credit_wallet") {
      const line = estimate.lines.find((entry) => entry.id === item);
      if (
        !line ||
        line.claim == null ||
        line.status !== "ready" ||
        line.amount == null ||
        !Number.isSafeInteger(line.amount) ||
        line.amount <= 0 ||
        line.amount > 1_000_000_000
      ) {
        return refundResponse({ error: "claim_required", walletCredited: false }, 422);
      }
      if (!db.d1) return refundResponse({ error: "unavailable", walletCredited: false }, 503);
      const d1 = db.d1;
      const ownerRow = await db.queryFirst(
        "SELECT buyer_user_id, telegram_user_id, subtotal FROM orders WHERE code=?",
        orderCode,
      );
      let resolvedBuyerId: string | null = null;
      const buyerId =
        typeof ownerRow?.buyer_user_id === "string" && ownerRow.buyer_user_id.trim()
          ? ownerRow.buyer_user_id.trim()
          : null;
      const tgId =
        ownerRow?.telegram_user_id != null && String(ownerRow.telegram_user_id).trim()
          ? String(ownerRow.telegram_user_id).trim()
          : null;

      if (buyerId) {
        const exists = await db.queryFirst(
          "SELECT id FROM buyer_users WHERE id=? AND deleted_at IS NULL",
          buyerId,
        );
        if (exists) resolvedBuyerId = buyerId;
      }
      if (!resolvedBuyerId && tgId) {
        const linked = await db.queryFirst(
          `SELECT wa.buyer_id
           FROM wallet_accounts wa
           JOIN buyer_users bu ON bu.id = wa.buyer_id
           WHERE wa.telegram_user_id = ?
             AND wa.buyer_id IS NOT NULL
             AND bu.deleted_at IS NULL`,
          tgId,
        );
        if (linked?.buyer_id) {
          resolvedBuyerId = String(linked.buyer_id);
        } else {
          return refundResponse(
            {
              error:
                "Pembeli Telegram belum menautkan akun member AXVARA. Minta pembeli menautkan akun terlebih dahulu sebelum refund ke Saldo AXVARA.",
              walletCredited: false,
            },
            409,
          );
        }
      }
      if (!resolvedBuyerId) {
        if (buyerId) {
          return refundResponse(
            {
              error: "Akun member pembeli sudah dihapus; refund ke Saldo AXVARA tidak tersedia.",
              walletCredited: false,
            },
            409,
          );
        }
        return refundResponse({ error: "no_wallet_owner", walletCredited: false }, 422);
      }

      const identity = { kind: "buyer" as const, id: resolvedBuyerId };
      const idempotencyKey = `wallet:refund:${orderCode}:${line.id}`;
      const refundAmount = line.amount;
      const orderSubtotal = Number(ownerRow?.subtotal ?? order.subtotal ?? 0);

      const checkReplay = async () => {
        const receipt = await db.queryFirst(
          `SELECT l.id, l.amount, l.reason, l.reference, a.buyer_id
           FROM wallet_ledger l
           JOIN wallet_accounts a ON a.id = l.wallet_account_id
           WHERE l.idempotency_key = ?`,
          idempotencyKey,
        );
        if (!receipt) return null;
        const match =
          String(receipt.buyer_id ?? "") === identity.id &&
          Number(receipt.amount) === refundAmount &&
          String(receipt.reason ?? "") === "refund" &&
          String(receipt.reference ?? "") === orderCode;
        return match ? "replayed" : "conflict";
      };

      const priorState = await checkReplay();
      if (priorState === "conflict") {
        return refundResponse(
          { error: "refund_idempotency_conflict", walletCredited: false },
          409,
        );
      }
      if (priorState === "replayed") {
        await recordSecurityEvent(
          "admin_authorized",
          await securitySubject("admin-refund-wallet", `${orderCode}:${line.id}`),
          "/api/admin/refund",
          "POST",
          db,
        );
        return refundResponse({
          ok: true,
          walletCredited: true,
          outcome: "replayed",
          creditedAmount: refundAmount,
          item: line.id,
          ownerKind: identity.kind,
          ownerId: identity.id,
          estimate: await attachAdminWalletCredits(db, orderCode, estimate),
        });
      }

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
      if (
        !Number.isSafeInteger(orderSubtotal) ||
        refundAmount + alreadyRefunded > orderSubtotal
      ) {
        return refundResponse(
          {
            error: "Nominal refund melebihi batas kumulatif subtotal pesanan.",
            walletCredited: false,
          },
          409,
        );
      }

      const spentOn = todayWibDateString();
      const expenseNote = `${WALLET_EXPENSE_NOTE_PREFIX}${line.id}] ${line.name}`.slice(0, 200);
      const guardId = `${orderCode}:refund-wallet:${line.id}:${crypto.randomUUID()}`;

      let outcome: "applied" | "replayed" = "applied";
      try {
        await d1.batch([
          d1
            .prepare(
              `INSERT INTO operation_guards(operation_id, valid)
               SELECT ?, CASE WHEN
                 EXISTS (
                   SELECT 1 FROM orders
                   WHERE code = ?
                     AND status = 'lunas'
                     AND payment_status = 'paid'
                     AND subtotal >= ? + (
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
              refundAmount,
              orderCode,
              orderCode,
              WALLET_REFUND_EXPENSE_LIKE,
              identity.id,
            ),
          ...walletPostingStatements(d1, "credit", {
            identity,
            wallet: "shopping",
            amount: refundAmount,
            reason: "refund",
            reference: orderCode,
            idempotencyKey,
          }),
          d1
            .prepare(
              `INSERT INTO operating_expenses(spent_on, category, amount, note, order_code)
               VALUES (?, 'refund', ?, ?, ?)`,
            )
            .bind(spentOn, refundAmount, expenseNote, orderCode),
          d1.prepare(
            `INSERT INTO store_settings(key, value, updated_at)
             VALUES ('finance_revision', lower(hex(randomblob(16))), datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
          ),
          d1.prepare("DELETE FROM operation_guards WHERE operation_id=?").bind(guardId),
        ]);
      } catch (err) {
        const msg = String(err);
        if (msg.includes("wallet_duplicate_key")) {
          const replayAfterRace = await checkReplay();
          if (replayAfterRace === "replayed") {
            outcome = "replayed";
          } else {
            return refundResponse(
              { error: "refund_idempotency_conflict", walletCredited: false },
              409,
            );
          }
        } else if (/operation_guards|CHECK constraint/i.test(msg)) {
          return refundResponse(
            {
              error: "Nominal refund melebihi batas kumulatif subtotal pesanan atau status pesanan berubah.",
              walletCredited: false,
            },
            409,
          );
        } else {
          throw err;
        }
      }

      await recordSecurityEvent(
        "admin_authorized",
        await securitySubject("admin-refund-wallet", `${orderCode}:${line.id}`),
        "/api/admin/refund",
        "POST",
        db,
      );
      return refundResponse({
        ok: true,
        walletCredited: true,
        outcome,
        creditedAmount: refundAmount,
        item: line.id,
        ownerKind: identity.kind,
        ownerId: identity.id,
        estimate: await attachAdminWalletCredits(
          db,
          orderCode,
          await readEstimate(db, order, now),
        ),
      });
    }
    return refundResponse({ error: "invalid", walletCredited: false }, 400);
  } catch {
    return refundResponse({ error: "unavailable", walletCredited: false }, 503);
  }
}
