import { NextRequest, NextResponse } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { csvCell } from "@/lib/csv";
import { createDatabaseAccess } from "@/lib/db-access";
import { GAMES_ORDER_LABEL_SQL } from "@/lib/games/order-display";
import { readJsonBody } from "@/lib/http-body";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import { isClerkConfigured } from "@/lib/buyer-account/config";
import { resolveEffectiveBuyerStatus, type BuyerAccountStatus } from "@/lib/buyer-account/store";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { creditWallet, debitWallet, getWalletSnapshot } from "@/lib/wallet";
import { unlinkBuyerTelegram } from "@/lib/wallet/link";
import {
  buildBuyerPayoutBankView,
  normalizePayoutAccountName,
  normalizePayoutAccountNumber,
  normalizePayoutBankCode,
} from "@/lib/wallet/payout-banks";
import { retireStaleTopups } from "@/lib/wallet/topups";
import { listAdminWithdrawals, processAdminWithdrawal } from "@/lib/wallet/withdrawals";
import { recordSecurityEvent, securitySubject } from "@/lib/security-events";
import { isForwardEmailConfigured, sendForwardEmail } from "@/lib/warung-rebahan/forward-sender";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const BUYER_ID_Z = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

function jsonAdmin(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

const SHOPPING_BAL_EXPR =
  "COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1), 0)";
const AFFILIATE_BAL_EXPR =
  "COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='affiliate' ORDER BY id DESC LIMIT 1), 0)";
const ORDER_COUNT_EXPR =
  "(SELECT COUNT(*) FROM orders o WHERE o.buyer_user_id=bu.id AND COALESCE(o.order_kind,'apps')!='wallet_topup')";

const EFFECTIVE_ACTIVE_SQL =
  "bu.deleted_at IS NULL AND (COALESCE(bu.account_status,'active')='active' OR (bu.account_status='suspended' AND bu.suspended_until IS NOT NULL AND julianday(bu.suspended_until)<=julianday('now')))";
const EFFECTIVE_SUSPENDED_SQL =
  "bu.deleted_at IS NULL AND bu.account_status='suspended' AND (bu.suspended_until IS NULL OR julianday(bu.suspended_until)>julianday('now'))";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reset_pin"),
    buyerId: BUYER_ID_Z,
  }),
  z.object({
    action: z.literal("unlock_pin"),
    buyerId: BUYER_ID_Z,
  }),
  z.object({
    action: z.literal("unlink_telegram"),
    buyerId: BUYER_ID_Z,
  }),
  z.object({
    action: z.literal("revoke_sessions"),
    buyerId: BUYER_ID_Z,
  }),
  z.object({
    action: z.literal("update_member"),
    buyerId: BUYER_ID_Z,
    name: z.string().trim().min(2, "Nama minimal 2 karakter.").max(80, "Nama maksimal 80 karakter.").optional(),
    whatsapp: z
      .string()
      .trim()
      .max(24)
      .refine((v) => v === "" || isValidWaNumber(v), "Format WhatsApp tidak valid (gunakan 08… atau +62…).")
      .optional(),
    adminNotes: z.string().trim().max(1_000, "Catatan internal maksimal 1.000 karakter.").nullable().optional(),
  }),
  z.object({
    action: z.literal("set_status"),
    buyerId: BUYER_ID_Z,
    status: z.enum(["active", "suspended", "deactivated", "banned"]),
    durationHours: z.coerce.number().int().min(1).max(8_760).nullable().optional(),
    reason: z.string().trim().max(300).optional(),
    revokeSessions: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("adjust_wallet"),
    buyerId: BUYER_ID_Z,
    walletKind: z.enum(["shopping", "affiliate"]),
    direction: z.enum(["credit", "debit", "set"]),
    amount: z.coerce.number().int().min(0).max(100_000_000),
    reason: z
      .enum(["admin_adjustment", "refund", "affiliate_commission", "bonus", "penalty_deduction"])
      .default("admin_adjustment"),
    reference: z.string().trim().max(160).optional(),
    note: z.string().trim().max(240).optional(),
    notifyMember: z.boolean().optional(),
    idempotencyKey: z.string().regex(/^[a-zA-Z0-9:_./-]{8,160}$/),
  }),
  z.object({
    action: z.literal("update_payout_bank"),
    buyerId: BUYER_ID_Z,
    bankCode: z.string().trim().min(2).max(24),
    accountNumber: z.string().trim().min(6).max(32),
    accountName: z.string().trim().min(2).max(80),
  }),
  z.object({
    action: z.literal("reset_payout_bank"),
    buyerId: BUYER_ID_Z,
  }),
  z.object({
    action: z.literal("process_withdrawal"),
    code: z.string().trim().regex(/^WD-\d{8}-[A-Z0-9]{6,12}$/, "Kode penarikan tidak valid."),
    decision: z.enum(["mark_processing", "mark_paid", "reject"]),
    adminNote: z.string().trim().max(240).optional(),
  }),
]);

function normalizeAccountStatus(raw: unknown): BuyerAccountStatus {
  const s = String(raw ?? "active");
  if (s === "suspended" || s === "deactivated" || s === "banned") return s;
  return "active";
}

function sanitizeWalletReference(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9:_./-]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 160);
  return /^[a-zA-Z0-9:_./-]{1,160}$/.test(cleaned) ? cleaned : undefined;
}

function parseOrderTitle(row: Record<string, unknown>): string {
  const kind = String(row.order_kind || "apps");
  if (kind === "games" && row.games_label) return String(row.games_label);
  if (kind === "pedia" && row.pedia_label) return String(row.pedia_label);
  try {
    const parsed = JSON.parse(String(row.items || "[]")) as Array<{ name?: string }>;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = String(parsed[0]?.name || "Pesanan AXVARA");
      return parsed.length > 1 ? `${first} (+${parsed.length - 1})` : first;
    }
  } catch {
    /* fallback below */
  }
  return "Pesanan AXVARA";
}

async function syncClerkMemberSecurity(
  buyerId: string,
  opts: { ban?: boolean; unban?: boolean; revokeSessions?: boolean },
): Promise<void> {
  if (!isClerkConfigured()) return;
  try {
    const client = await clerkClient();
    const usersApi = client.users as unknown as {
      banUser?: (id: string) => Promise<unknown>;
      unbanUser?: (id: string) => Promise<unknown>;
    };
    if (opts.ban && typeof usersApi?.banUser === "function") {
      await usersApi.banUser(buyerId).catch(() => undefined);
    } else if (opts.unban && typeof usersApi?.unbanUser === "function") {
      await usersApi.unbanUser(buyerId).catch(() => undefined);
    }
    if (opts.revokeSessions && client.sessions) {
      const list = await client.sessions
        .getSessionList({ userId: buyerId, status: "active", limit: 100 })
        .catch(() => null);
      const rows = Array.isArray(list?.data) ? list.data : [];
      await Promise.allSettled(
        rows.map((s) => client.sessions.revokeSession(String(s.id))),
      );
    }
  } catch {
    /* D1 status + session_epoch stay authoritative even if Clerk API call is unavailable */
  }
}

async function notifyMemberWalletAdjusted(params: {
  db: ReturnType<typeof createDatabaseAccess>;
  buyerId: string;
  email: string;
  name: string;
  telegramUserId: string | null;
  walletKind: "shopping" | "affiliate";
  delta: number;
  balanceAfter: number;
  note: string | null;
  idempotencyKey: string;
}): Promise<void> {
  if (params.delta === 0) return;
  const pocketLabel = params.walletKind === "shopping" ? "Saldo Belanja" : "Saldo Affiliate";
  const sign = params.delta > 0 ? "+" : "−";
  const rpDelta = `Rp${Math.abs(params.delta).toLocaleString("id-ID")}`;
  const rpAfter = `Rp${Math.max(0, params.balanceAfter).toLocaleString("id-ID")}`;

  if (
    params.telegramUserId &&
    /^[1-9]\d*$/.test(params.telegramUserId) &&
    Number.isSafeInteger(Number(params.telegramUserId)) &&
    process.env.TELEGRAM_BOT_ENABLED === "true" &&
    process.env.TELEGRAM_BOT_TOKEN
  ) {
    try {
      const { sendMessage } = await import("@/lib/telegram/api");
      const lines = [
        `👛 <b>Pembaruan ${escapeHtml(pocketLabel)} AXVARA</b>`,
        ``,
        `Perubahan : <b>${sign}${escapeHtml(rpDelta)}</b>`,
        `Saldo baru : <b>${escapeHtml(rpAfter)}</b>`,
        ...(params.note ? [`Catatan   : ${escapeHtml(params.note)}`] : []),
      ];
      await sendMessage({
        chat_id: params.telegramUserId,
        text: lines.join("\n"),
        parse_mode: "HTML",
      }).catch(() => undefined);
    } catch {
      /* best-effort Telegram notification */
    }
  }

  const email = params.email.trim();
  if (email && email.includes("@") && !email.endsWith(".invalid") && isForwardEmailConfigured()) {
    try {
      const greeting = params.name ? `Halo ${params.name.split(/\s+/)[0]},` : "Halo,";
      const noteLine = params.note ? `\nCatatan: ${params.note}` : "";
      const text = `${greeting}\n\nAdmin AXVARA baru saja memperbarui ${pocketLabel} akun Anda.\nPerubahan: ${sign}${rpDelta}\nSaldo akhir: ${rpAfter}${noteLine}\n\nLihat rincian di https://axvara.tech/akun/saldo`;
      const html = `<p>${escapeHtml(greeting)}</p><p>Admin AXVARA baru saja memperbarui <strong>${escapeHtml(pocketLabel)}</strong> akun Anda.</p><p>Perubahan: <strong>${sign}${escapeHtml(rpDelta)}</strong><br/>Saldo akhir: <strong>${escapeHtml(rpAfter)}</strong>${params.note ? `<br/>Catatan: ${escapeHtml(params.note)}` : ""}</p><p><a href="https://axvara.tech/akun/saldo">Buka Saldo &amp; Mutasi →</a></p>`;
      await sendForwardEmail({
        to: email,
        subject: `Pembaruan ${pocketLabel} AXVARA (${sign}${rpDelta})`,
        text,
        html,
        timeoutMs: 8_000,
        idempotencyKey: `wallet-admin-notify:${params.buyerId}:${params.idempotencyKey}`.slice(0, 180),
      }).catch(() => undefined);
    } catch {
      /* best-effort email notification */
    }
  }
}

async function notifyMemberWithdrawalProcessed(params: {
  db: ReturnType<typeof createDatabaseAccess>;
  buyerId: string | null;
  email: string;
  name: string;
  code: string;
  amount: number;
  bankLabel: string;
  accountNumber: string;
  decision: "mark_paid" | "reject";
  adminNote: string | null;
}): Promise<void> {
  const rpAmount = `Rp${Math.max(0, params.amount).toLocaleString("id-ID")}`;
  const isPaid = params.decision === "mark_paid";

  if (params.buyerId) {
    const waRow = await params.db
      .queryFirst("SELECT telegram_user_id FROM wallet_accounts WHERE buyer_id=? LIMIT 1", params.buyerId)
      .catch(() => null);
    const tgId = waRow?.telegram_user_id ? String(waRow.telegram_user_id) : null;
    if (
      tgId &&
      /^[1-9]\d*$/.test(tgId) &&
      Number.isSafeInteger(Number(tgId)) &&
      process.env.TELEGRAM_BOT_ENABLED === "true" &&
      process.env.TELEGRAM_BOT_TOKEN
    ) {
      try {
        const { sendMessage } = await import("@/lib/telegram/api");
        const lines = isPaid
          ? [
              `✅ <b>Penarikan Komisi Berhasil Ditransfer</b>`,
              ``,
              `Kode    : <code>${escapeHtml(params.code)}</code>`,
              `Nominal : <b>${escapeHtml(rpAmount)}</b>`,
              `Tujuan  : ${escapeHtml(params.bankLabel)} (${escapeHtml(params.accountNumber)})`,
              ...(params.adminNote ? [`Catatan : ${escapeHtml(params.adminNote)}`] : []),
            ]
          : [
              `⚠️ <b>Pengajuan Penarikan Komisi Ditolak</b>`,
              ``,
              `Kode    : <code>${escapeHtml(params.code)}</code>`,
              `Nominal : <b>${escapeHtml(rpAmount)}</b> (dikembalikan ke Saldo Affiliate)`,
              ...(params.adminNote ? [`Alasan  : ${escapeHtml(params.adminNote)}`] : []),
            ];
        await sendMessage({
          chat_id: tgId,
          text: lines.join("\n"),
          parse_mode: "HTML",
        }).catch(() => undefined);
      } catch {
        /* best-effort Telegram notification */
      }
    }
  }

  const email = params.email.trim();
  if (email && email.includes("@") && !email.endsWith(".invalid") && isForwardEmailConfigured()) {
    try {
      const greeting = params.name ? `Halo ${params.name.split(/\s+/)[0]},` : "Halo,";
      const noteText = params.adminNote ? `\nCatatan admin: ${params.adminNote}` : "";
      const subject = isPaid
        ? `Penarikan Komisi ${params.code} Berhasil (${rpAmount})`
        : `Pengajuan Penarikan ${params.code} Ditolak — Saldo Dikembalikan`;
      const text = isPaid
        ? `${greeting}\n\nPengajuan penarikan komisi ${params.code} sebesar ${rpAmount} telah ditransfer ke ${params.bankLabel} (${params.accountNumber}).${noteText}\n\nLihat riwayat di https://axvara.tech/akun/affiliate`
        : `${greeting}\n\nPengajuan penarikan komisi ${params.code} sebesar ${rpAmount} ditolak oleh admin dan saldo telah dikembalikan penuh ke Saldo Affiliate Anda.${noteText}\n\nLihat riwayat di https://axvara.tech/akun/affiliate`;
      const html = isPaid
        ? `<p>${escapeHtml(greeting)}</p><p>Pengajuan penarikan komisi <strong>${escapeHtml(params.code)}</strong> sebesar <strong>${escapeHtml(rpAmount)}</strong> telah ditransfer ke <strong>${escapeHtml(params.bankLabel)} (${escapeHtml(params.accountNumber)})</strong>.</p>${params.adminNote ? `<p>Catatan admin: ${escapeHtml(params.adminNote)}</p>` : ""}<p><a href="https://axvara.tech/akun/affiliate">Lihat Riwayat Penarikan →</a></p>`
        : `<p>${escapeHtml(greeting)}</p><p>Pengajuan penarikan komisi <strong>${escapeHtml(params.code)}</strong> sebesar <strong>${escapeHtml(rpAmount)}</strong> ditolak oleh admin. Saldo telah dikembalikan penuh ke Saldo Affiliate Anda.</p>${params.adminNote ? `<p>Alasan: ${escapeHtml(params.adminNote)}</p>` : ""}<p><a href="https://axvara.tech/akun/affiliate">Lihat Riwayat Penarikan →</a></p>`;
      await sendForwardEmail({
        to: email,
        subject,
        text,
        html,
        timeoutMs: 8_000,
        idempotencyKey: `wallet-withdrawal-notify:${params.code}:${params.decision}`.slice(0, 180),
      }).catch(() => undefined);
    } catch {
      /* best-effort email notification */
    }
  }
}

export async function GET(req: NextRequest) {
  if (!(await requireAdmin(req))) return jsonAdmin({ error: "Unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.d1) return jsonAdmin({ error: "database_unavailable" }, 503);

  const url = new URL(req.url);
  const view = url.searchParams.get("view")?.trim().toLowerCase() || "";
  if (view === "withdrawals") {
    const wdStatus = url.searchParams.get("withdrawalStatus")?.trim().toLowerCase() || undefined;
    const wdLimitRaw = Number.parseInt(url.searchParams.get("limit") ?? "60", 10);
    const wdLimit = Number.isFinite(wdLimitRaw) ? Math.min(Math.max(wdLimitRaw, 1), 100) : 60;
    const list = await listAdminWithdrawals(db, { status: wdStatus, limit: wdLimit });
    return jsonAdmin({ ok: true, ...list });
  }

  const buyerId = url.searchParams.get("buyerId")?.trim() || null;

  if (buyerId) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(buyerId)) {
      return jsonAdmin({ error: "buyerId tidak valid" }, 400);
    }
    const member = await db.queryFirst(
      `SELECT bu.id, bu.email, bu.name, bu.whatsapp, bu.referral_code, bu.referred_by_code,
              bu.pin_hash IS NOT NULL AS has_pin, bu.pin_failed_attempts, bu.pin_locked_until,
              bu.account_status, bu.suspended_until, bu.status_reason, bu.status_updated_at,
              bu.admin_notes, bu.session_epoch,
              bu.payout_bank_code, bu.payout_account_number, bu.payout_account_name, bu.payout_bank_locked_at,
              bu.deleted_at, bu.created_at, bu.updated_at,
              wa.id AS wallet_account_id, wa.telegram_user_id,
              ${SHOPPING_BAL_EXPR} AS shopping_balance,
              ${AFFILIATE_BAL_EXPR} AS affiliate_balance,
              ${ORDER_COUNT_EXPR} AS order_count,
              (SELECT COUNT(*) FROM buyer_users r WHERE r.referred_by_code=bu.referral_code AND r.deleted_at IS NULL) AS referred_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id
        WHERE bu.id=?`,
      buyerId,
    );
    if (!member) return jsonAdmin({ error: "Member tidak ditemukan" }, 404);

    const walletAccountId = member.wallet_account_id ? String(member.wallet_account_id) : null;
    const tgUserId = member.telegram_user_id ? String(member.telegram_user_id) : null;
    const ownerWhere = tgUserId
      ? `(o.buyer_user_id = ? OR (o.sales_channel = 'telegram' AND o.telegram_user_id = ?))`
      : `o.buyer_user_id = ?`;
    const ownerParams = tgUserId ? [buyerId, tgUserId] : [buyerId];

    const [ledger, topupRows, orderRows] = await Promise.all([
      walletAccountId
        ? db.queryAll(
            `SELECT id, wallet_kind, amount, balance_after, reason, reference, note, idempotency_key, created_at
               FROM wallet_ledger
              WHERE wallet_account_id=?
              ORDER BY id DESC
              LIMIT 50`,
            walletAccountId,
          )
        : Promise.resolve([]),
      db.queryAll(
        `SELECT o.code, COALESCE(wt.amount, o.subtotal) AS amount, COALESCE(wt.method, o.payment_method) AS method,
                o.status, o.payment_status, o.sales_channel, o.created_at, o.paid_at, o.expires_at,
                pt.provider, pt.status AS tx_status
           FROM orders o
           LEFT JOIN wallet_topups wt ON wt.order_code = o.code
           LEFT JOIN payment_transactions pt ON pt.order_code = o.code
          WHERE o.order_kind = 'wallet_topup'
            AND (
              o.buyer_user_id = ?
              OR (? IS NOT NULL AND wt.wallet_account_id = ?)
              OR (? IS NOT NULL AND o.telegram_user_id = ?)
            )
          ORDER BY o.created_at DESC, o.id DESC
          LIMIT 25`,
        buyerId,
        walletAccountId,
        walletAccountId,
        tgUserId,
        tgUserId,
      ),
      db.queryAll(
        `SELECT o.code, o.order_kind, o.items, o.subtotal, o.payment_method, o.status,
                o.payment_status, o.fulfillment_status, o.sales_channel, o.created_at, o.paid_at,
                CASE WHEN o.order_kind='games' AND gi.order_code IS NOT NULL THEN (${GAMES_ORDER_LABEL_SQL}) ELSE NULL END AS games_label,
                CASE WHEN o.order_kind='pedia' AND pi.order_code IS NOT NULL THEN COALESCE(pp.name,'Pesanan Pedia') ELSE NULL END AS pedia_label
           FROM orders o
           LEFT JOIN games_order_items gi ON gi.order_code=o.code AND o.order_kind='games'
           LEFT JOIN games_products gp ON gp.id=gi.product_id
           LEFT JOIN games_meta gm ON gm.slug=gp.game_slug
           LEFT JOIN pedia_order_items pi ON pi.order_code=o.code AND o.order_kind='pedia'
           LEFT JOIN pedia_products pp ON pp.id=pi.product_id
          WHERE ${ownerWhere}
            AND COALESCE(o.order_kind,'apps') != 'wallet_topup'
          ORDER BY o.created_at DESC, o.id DESC
          LIMIT 25`,
        ...ownerParams,
      ),
    ]);

    const mappedTopups = topupRows.map((row) => ({
      code: String(row.code),
      amount: Number(row.amount ?? 0),
      method: String(row.method ?? ""),
      status: String(row.status ?? "pending"),
      paymentStatus: String(row.payment_status ?? "unpaid"),
      salesChannel: String(row.sales_channel ?? "web"),
      provider: row.provider ? String(row.provider) : null,
      txStatus: row.tx_status ? String(row.tx_status) : null,
      createdAt: String(row.created_at ?? ""),
      paidAt: row.paid_at ? String(row.paid_at) : null,
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    }));

    const accountStatus = normalizeAccountStatus(member.account_status);
    const suspendedUntil = member.suspended_until ? String(member.suspended_until) : null;
    const deletedAt = member.deleted_at ? String(member.deleted_at) : null;
    const effectiveStatus = resolveEffectiveBuyerStatus({
      deleted_at: deletedAt,
      account_status: accountStatus,
      suspended_until: suspendedUntil,
    });

    return jsonAdmin({
      member: {
        id: String(member.id),
        email: String(member.email),
        name: String(member.name),
        whatsapp: member.whatsapp ? String(member.whatsapp) : null,
        referralCode: String(member.referral_code),
        referredByCode: member.referred_by_code ? String(member.referred_by_code) : null,
        hasPin: Boolean(Number(member.has_pin)),
        pinFailedAttempts: Number(member.pin_failed_attempts ?? 0),
        pinLockedUntil: member.pin_locked_until ? String(member.pin_locked_until) : null,
        accountStatus,
        effectiveStatus,
        suspendedUntil,
        statusReason: member.status_reason ? String(member.status_reason) : null,
        statusUpdatedAt: member.status_updated_at ? String(member.status_updated_at) : null,
        adminNotes: member.admin_notes ? String(member.admin_notes) : null,
        sessionEpoch: Number(member.session_epoch ?? 1),
        payoutBank: buildBuyerPayoutBankView({
          payout_bank_code: member.payout_bank_code != null ? String(member.payout_bank_code) : null,
          payout_account_number: member.payout_account_number != null ? String(member.payout_account_number) : null,
          payout_account_name: member.payout_account_name != null ? String(member.payout_account_name) : null,
          payout_bank_locked_at: member.payout_bank_locked_at != null ? String(member.payout_bank_locked_at) : null,
        }),
        deletedAt,
        createdAt: String(member.created_at),
        telegramUserId: tgUserId,
        shoppingBalance: Number(member.shopping_balance ?? 0),
        affiliateBalance: Number(member.affiliate_balance ?? 0),
        orderCount: Number(member.order_count ?? 0),
        referredCount: Number(member.referred_count ?? 0),
      },
      ledger: ledger.map((row) => ({
        id: Number(row.id),
        walletKind: String(row.wallet_kind),
        amount: Number(row.amount),
        balanceAfter: Number(row.balance_after),
        reason: String(row.reason),
        reference: row.reference ? String(row.reference) : null,
        note: row.note ? String(row.note) : null,
        idempotencyKey: String(row.idempotency_key),
        createdAt: String(row.created_at),
      })),
      topups: mappedTopups,
      recentTopups: mappedTopups,
      recentOrders: orderRows.map((row) => ({
        code: String(row.code),
        orderKind: String(row.order_kind || "apps") as "apps" | "games" | "pedia",
        title: parseOrderTitle(row),
        subtotal: Number(row.subtotal ?? 0),
        paymentMethod: String(row.payment_method ?? ""),
        status: String(row.status ?? "pending"),
        paymentStatus: String(row.payment_status ?? "unpaid"),
        fulfillmentStatus: String(row.fulfillment_status ?? "pending"),
        salesChannel: String(row.sales_channel ?? "web"),
        createdAt: String(row.created_at ?? ""),
        paidAt: row.paid_at ? String(row.paid_at) : null,
      })),
    });
  }

  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 80);
  const statusFilter = (url.searchParams.get("status") ?? "all").trim().toLowerCase();
  const extraFilter = (url.searchParams.get("filter") ?? "all").trim().toLowerCase();
  const sort = (url.searchParams.get("sort") ?? "newest").trim().toLowerCase();
  const exportCsv = url.searchParams.get("export") === "csv";
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "30", 10);
  const offsetRaw = Number.parseInt(url.searchParams.get("offset") ?? "0", 10);
  const limit = exportCsv ? 500 : Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 30;
  const offset = exportCsv ? 0 : Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.min(offsetRaw, 10_000) : 0;

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push(
      `(INSTR(LOWER(COALESCE(bu.email,'')), ?) > 0
        OR INSTR(LOWER(COALESCE(bu.name,'')), ?) > 0
        OR INSTR(LOWER(COALESCE(bu.whatsapp,'')), ?) > 0
        OR INSTR(LOWER(COALESCE(bu.referral_code,'')), ?) > 0
        OR INSTR(LOWER(COALESCE(bu.id,'')), ?) > 0
        OR INSTR(LOWER(COALESCE(wa.telegram_user_id,'')), ?) > 0
        OR EXISTS (
          SELECT 1 FROM wallet_topups wt
          WHERE wt.wallet_account_id = wa.id
            AND (INSTR(LOWER(COALESCE(wt.order_code,'')), ?) > 0 OR INSTR(LOWER(COALESCE(wt.intent,'')), ?) > 0)
        )
        OR EXISTS (
          SELECT 1 FROM orders top_o
          WHERE top_o.order_kind = 'wallet_topup'
            AND (top_o.buyer_user_id = bu.id OR (wa.telegram_user_id IS NOT NULL AND top_o.telegram_user_id = wa.telegram_user_id))
            AND INSTR(LOWER(COALESCE(top_o.code,'')), ?) > 0
        ))`,
    );
    params.push(q, q, q, q, q, q, q, q, q);
  }
  if (statusFilter === "active") where.push(`(${EFFECTIVE_ACTIVE_SQL})`);
  else if (statusFilter === "suspended") where.push(`(${EFFECTIVE_SUSPENDED_SQL})`);
  else if (statusFilter === "deactivated") where.push("(bu.deleted_at IS NULL AND bu.account_status='deactivated')");
  else if (statusFilter === "banned") where.push("(bu.deleted_at IS NULL AND bu.account_status='banned')");
  else if (statusFilter === "deleted") where.push("(bu.deleted_at IS NOT NULL)");

  if (extraFilter === "has_balance") where.push(`(${SHOPPING_BAL_EXPR} > 0 OR ${AFFILIATE_BAL_EXPR} > 0)`);
  else if (extraFilter === "pin_locked") where.push("(bu.pin_locked_until IS NOT NULL AND julianday(bu.pin_locked_until) > julianday('now'))");
  else if (extraFilter === "telegram_linked") where.push("(wa.telegram_user_id IS NOT NULL)");

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const orderBy =
    sort === "balance_desc"
      ? "shopping_balance DESC, affiliate_balance DESC, bu.created_at DESC"
      : sort === "orders_desc"
        ? "order_count DESC, bu.created_at DESC"
        : "bu.created_at DESC";

  const [rows, countsRow, pendingWdRow] = await Promise.all([
    db.queryAll(
      `SELECT bu.id, bu.email, bu.name, bu.whatsapp, bu.referral_code,
              bu.pin_hash IS NOT NULL AS has_pin, bu.pin_locked_until,
              bu.account_status, bu.suspended_until, bu.status_reason, bu.admin_notes,
              bu.payout_bank_code, bu.payout_account_number, bu.payout_account_name, bu.payout_bank_locked_at,
              bu.deleted_at, bu.created_at,
              wa.telegram_user_id,
              ${SHOPPING_BAL_EXPR} AS shopping_balance,
              ${AFFILIATE_BAL_EXPR} AS affiliate_balance,
              ${ORDER_COUNT_EXPR} AS order_count,
              (SELECT COUNT(*) FROM buyer_users r WHERE r.referred_by_code=bu.referral_code AND r.deleted_at IS NULL) AS referred_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id
         ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    db.queryFirst(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN ${EFFECTIVE_ACTIVE_SQL} THEN 1 ELSE 0 END) AS active_count,
              SUM(CASE WHEN ${EFFECTIVE_SUSPENDED_SQL} THEN 1 ELSE 0 END) AS suspended_count,
              SUM(CASE WHEN bu.deleted_at IS NULL AND bu.account_status='deactivated' THEN 1 ELSE 0 END) AS deactivated_count,
              SUM(CASE WHEN bu.deleted_at IS NULL AND bu.account_status='banned' THEN 1 ELSE 0 END) AS banned_count,
              SUM(CASE WHEN bu.deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id`,
    ),
    db
      .queryFirst(
        `SELECT COUNT(*) AS n FROM wallet_withdrawals WHERE status IN ('pending','processing')`,
      )
      .catch(() => null),
  ]);

  const mapped = rows.map((row) => {
    const accountStatus = normalizeAccountStatus(row.account_status);
    const suspendedUntil = row.suspended_until ? String(row.suspended_until) : null;
    const deletedAt = row.deleted_at ? String(row.deleted_at) : null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      whatsapp: row.whatsapp ? String(row.whatsapp) : null,
      referralCode: String(row.referral_code),
      hasPin: Boolean(Number(row.has_pin)),
      pinLockedUntil: row.pin_locked_until ? String(row.pin_locked_until) : null,
      accountStatus,
      effectiveStatus: resolveEffectiveBuyerStatus({
        deleted_at: deletedAt,
        account_status: accountStatus,
        suspended_until: suspendedUntil,
      }),
      suspendedUntil,
      statusReason: row.status_reason ? String(row.status_reason) : null,
      adminNotes: row.admin_notes ? String(row.admin_notes) : null,
      payoutBank: buildBuyerPayoutBankView({
        payout_bank_code: row.payout_bank_code != null ? String(row.payout_bank_code) : null,
        payout_account_number: row.payout_account_number != null ? String(row.payout_account_number) : null,
        payout_account_name: row.payout_account_name != null ? String(row.payout_account_name) : null,
        payout_bank_locked_at: row.payout_bank_locked_at != null ? String(row.payout_bank_locked_at) : null,
      }),
      deletedAt,
      createdAt: String(row.created_at),
      telegramUserId: row.telegram_user_id ? String(row.telegram_user_id) : null,
      shoppingBalance: Number(row.shopping_balance ?? 0),
      affiliateBalance: Number(row.affiliate_balance ?? 0),
      orderCount: Number(row.order_count ?? 0),
      referredCount: Number(row.referred_count ?? 0),
    };
  });

  if (exportCsv) {
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-members-export", "csv"),
      "/api/admin/members?export=csv",
      "GET",
      db,
    );
    const header = [
      "ID",
      "Nama",
      "Email",
      "WhatsApp",
      "Status",
      "Suspend Hingga",
      "Alasan Status",
      "Kode Referral",
      "Telegram ID",
      "Saldo Belanja",
      "Saldo Affiliate",
      "Total Order",
      "Total Referral",
      "Dibuat",
    ];
    const lines = mapped.map((m) =>
      [
        m.id,
        m.name,
        m.email,
        m.whatsapp ?? "",
        m.effectiveStatus,
        m.suspendedUntil ?? "",
        m.statusReason ?? "",
        m.referralCode,
        m.telegramUserId ?? "",
        m.shoppingBalance,
        m.affiliateBalance,
        m.orderCount,
        m.referredCount,
        m.createdAt,
      ]
        .map(csvCell)
        .join(","),
    );
    const csvBody = `\uFEFF${[header.map(csvCell).join(","), ...lines].join("\r\n")}`;
    return new NextResponse(csvBody, {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="axvara-members-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  }

  return jsonAdmin({
    members: mapped,
    total: Number(countsRow?.total ?? mapped.length),
    activeCount: Number(countsRow?.active_count ?? 0),
    counts: {
      total: Number(countsRow?.total ?? 0),
      active: Number(countsRow?.active_count ?? 0),
      suspended: Number(countsRow?.suspended_count ?? 0),
      deactivated: Number(countsRow?.deactivated_count ?? 0),
      banned: Number(countsRow?.banned_count ?? 0),
      deleted: Number(countsRow?.deleted_count ?? 0),
    },
    pendingWithdrawalsCount: Math.max(0, Number(pendingWdRow?.n ?? 0)),
    limit,
    offset,
  });
}

export async function POST(req: NextRequest) {
  if (!(await requireAdmin(req))) return jsonAdmin({ error: "Unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.d1) return jsonAdmin({ error: "database_unavailable" }, 503);

  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;
  const parsed = postSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonAdmin({ error: parsed.error.issues[0]?.message ?? "Payload tidak valid" }, 400);
  }

  const data = parsed.data;

  if (data.action === "process_withdrawal") {
    const result = await processAdminWithdrawal(db, {
      code: data.code,
      decision: data.decision,
      adminNote: data.adminNote,
      adminActor: "admin",
    });
    if (!result.ok) {
      return jsonAdmin({ error: result.error }, result.status);
    }
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject(`admin-withdrawal-${data.decision}`, result.withdrawal.code),
      "/api/admin/members",
      "POST",
      db,
    );
    if (data.decision === "mark_paid" || data.decision === "reject") {
      await notifyMemberWithdrawalProcessed({
        db,
        buyerId: result.withdrawal.buyerId,
        email: result.withdrawal.buyerEmail,
        name: result.withdrawal.buyerName,
        code: result.withdrawal.code,
        amount: result.withdrawal.amount,
        bankLabel: result.withdrawal.bankLabel,
        accountNumber: result.withdrawal.accountNumber,
        decision: data.decision,
        adminNote: result.withdrawal.adminNote,
      });
    }
    return jsonAdmin({
      ok: true,
      action: "process_withdrawal",
      withdrawal: result.withdrawal,
      refunded: result.refunded,
    });
  }

  const target = await db.queryFirst(
    `SELECT bu.id, bu.email, bu.name, bu.deleted_at, bu.account_status,
            wa.telegram_user_id
       FROM buyer_users bu
       LEFT JOIN wallet_accounts wa ON wa.buyer_id = bu.id
      WHERE bu.id=?`,
    data.buyerId,
  );
  if (!target) return jsonAdmin({ error: "Member tidak ditemukan" }, 404);

  if (data.action === "reset_pin") {
    await db.execRun(
      `UPDATE buyer_users
          SET pin_hash=NULL, pin_failed_attempts=0, pin_locked_until=NULL, updated_at=datetime('now')
        WHERE id=?`,
      data.buyerId,
    );
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-reset-pin", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "reset_pin", buyerId: data.buyerId });
  }

  if (data.action === "unlock_pin") {
    await db.execRun(
      `UPDATE buyer_users
          SET pin_failed_attempts=0, pin_locked_until=NULL, updated_at=datetime('now')
        WHERE id=?`,
      data.buyerId,
    );
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-unlock-pin", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "unlock_pin", buyerId: data.buyerId });
  }

  if (data.action === "unlink_telegram") {
    const waRow = await db.queryFirst(
      "SELECT id, telegram_user_id FROM wallet_accounts WHERE buyer_id=?",
      data.buyerId,
    );
    const walletAccountId = waRow?.id ? String(waRow.id) : null;
    const tgId = waRow?.telegram_user_id ? String(waRow.telegram_user_id) : null;

    await retireStaleTopups(db.d1, "buyer_user_id", data.buyerId);
    if (tgId) {
      await retireStaleTopups(db.d1, "telegram_user_id", tgId);
    }

    const activeTopup = await db.queryFirst(
      `SELECT o.code
         FROM orders o
         LEFT JOIN wallet_topups wt ON wt.order_code = o.code
         LEFT JOIN payment_transactions pt ON pt.order_code = o.code
        WHERE o.order_kind = 'wallet_topup'
          AND o.status = 'pending'
          AND (
            o.buyer_user_id = ?
            OR (? IS NOT NULL AND o.telegram_user_id = ?)
            OR (? IS NOT NULL AND wt.wallet_account_id = ?)
          )
          AND (
            o.expires_at IS NULL
            OR julianday(o.expires_at) > julianday('now')
            OR COALESCE(pt.last_error, '') LIKE '%manual_review%'
            OR pt.status = 'paid'
          )
        LIMIT 1`,
      data.buyerId,
      tgId,
      tgId,
      walletAccountId,
      walletAccountId,
    );
    if (activeTopup) {
      return jsonAdmin(
        {
          error: `Masih ada tagihan top up aktif (${String(activeTopup.code)}). Tunggu selesai atau kedaluwarsa sebelum melepas tautan Telegram.`,
          code: String(activeTopup.code),
        },
        409,
      );
    }

    const result = await unlinkBuyerTelegram(db, data.buyerId);
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-unlink-tg", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "unlink_telegram", unlinked: result, buyerId: data.buyerId });
  }

  if (target.deleted_at) {
    return jsonAdmin({ error: "Akun member sudah dihapus; aksi ini tidak diizinkan." }, 409);
  }

  if (data.action === "revoke_sessions") {
    await db.execRun(
      `UPDATE buyer_users
          SET session_epoch = COALESCE(session_epoch, 1) + 1, updated_at=datetime('now')
        WHERE id=?`,
      data.buyerId,
    );
    await syncClerkMemberSecurity(data.buyerId, { revokeSessions: true });
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-revoke-sessions", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "revoke_sessions", buyerId: data.buyerId });
  }

  if (data.action === "update_member") {
    if (
      data.name === undefined &&
      data.whatsapp === undefined &&
      data.adminNotes === undefined
    ) {
      return jsonAdmin({ error: "Tidak ada perubahan yang dikirim." }, 400);
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    if (data.name !== undefined) {
      sets.push("name=?");
      params.push(data.name.trim());
    }
    if (data.whatsapp !== undefined) {
      sets.push("whatsapp=?");
      params.push(data.whatsapp === "" ? "" : normalizeWa(data.whatsapp));
    }
    if (data.adminNotes !== undefined) {
      sets.push("admin_notes=?");
      params.push(data.adminNotes && data.adminNotes.trim() ? data.adminNotes.trim() : null);
    }
    sets.push("updated_at=datetime('now')");
    await db.execRun(`UPDATE buyer_users SET ${sets.join(", ")} WHERE id=?`, ...params, data.buyerId);
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-update", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "update_member", buyerId: data.buyerId });
  }

  if (data.action === "update_payout_bank") {
    const bankCode = normalizePayoutBankCode(data.bankCode);
    const accountNumber = normalizePayoutAccountNumber(data.accountNumber);
    const accountName = normalizePayoutAccountName(data.accountName);
    if (!bankCode) return jsonAdmin({ error: "Kode bank/e-wallet tidak valid." }, 400);
    if (!accountNumber) return jsonAdmin({ error: "Nomor rekening harus 8–20 digit angka." }, 400);
    if (!accountName) return jsonAdmin({ error: "Nama pemilik rekening tidak valid." }, 400);
    const nowIso = new Date().toISOString();
    await db.execRun(
      `UPDATE buyer_users
          SET payout_bank_code=?, payout_account_number=?, payout_account_name=?,
              payout_bank_locked_at=COALESCE(payout_bank_locked_at, ?), updated_at=?
        WHERE id=?`,
      bankCode,
      accountNumber,
      accountName,
      nowIso,
      nowIso,
      data.buyerId,
    );
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-update-payout-bank", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "update_payout_bank", buyerId: data.buyerId });
  }

  if (data.action === "reset_payout_bank") {
    await db.execRun(
      `UPDATE buyer_users
          SET payout_bank_code=NULL, payout_account_number=NULL, payout_account_name=NULL,
              payout_bank_locked_at=NULL, updated_at=datetime('now')
        WHERE id=?`,
      data.buyerId,
    );
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-reset-payout-bank", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "reset_payout_bank", buyerId: data.buyerId });
  }

  if (data.action === "set_status") {
    const prevStatus = normalizeAccountStatus(target.account_status);
    const nextStatus = data.status;
    const suspendedUntil =
      nextStatus === "suspended" && typeof data.durationHours === "number"
        ? new Date(Date.now() + data.durationHours * 3_600_000).toISOString()
        : null;
    const statusReason =
      nextStatus === "active"
        ? null
        : data.reason?.trim()
          ? data.reason.trim().slice(0, 300)
          : null;
    const shouldRevokeSessions =
      data.revokeSessions ?? (nextStatus === "deactivated" || nextStatus === "banned");

    await db.execRun(
      `UPDATE buyer_users
          SET account_status=?,
              suspended_until=?,
              status_reason=?,
              status_updated_at=datetime('now'),
              session_epoch = CASE WHEN ? THEN COALESCE(session_epoch, 1) + 1 ELSE COALESCE(session_epoch, 1) END,
              updated_at=datetime('now')
        WHERE id=?`,
      nextStatus,
      suspendedUntil,
      statusReason,
      shouldRevokeSessions ? 1 : 0,
      data.buyerId,
    );

    await syncClerkMemberSecurity(data.buyerId, {
      ban: nextStatus === "banned",
      unban: prevStatus === "banned" && nextStatus !== "banned",
      revokeSessions: shouldRevokeSessions && nextStatus !== "banned",
    });

    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-set-status", `${data.buyerId}:${nextStatus}`),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({
      ok: true,
      action: "set_status",
      buyerId: data.buyerId,
      status: nextStatus,
      suspendedUntil,
    });
  }

  if (data.direction !== "set" && data.amount < 1) {
    return jsonAdmin({ error: "Nominal mutasi harus minimal Rp1." }, 400);
  }

  const sanitizedRef = sanitizeWalletReference(data.reference);
  const rawNote =
    data.note?.trim() ||
    (data.reference?.trim() && sanitizedRef !== data.reference.trim() ? data.reference.trim() : undefined);
  const note = rawNote ? rawNote.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 240) : undefined;

  try {
    let delta = 0;
    let outcome: "applied" | "replayed" | "noop" = "applied";
    let balanceAfter = 0;

    if (data.direction === "set") {
      const snap = await getWalletSnapshot(db, { kind: "buyer", id: data.buyerId });
      const current = data.walletKind === "shopping" ? snap.shopping : snap.affiliate;
      delta = data.amount - current;
      balanceAfter = data.amount;
      if (delta === 0) {
        return jsonAdmin({
          ok: true,
          action: "adjust_wallet",
          outcome: "noop",
          delta: 0,
          balanceAfter: current,
          buyerId: data.buyerId,
        });
      }
      const fn = delta > 0 ? creditWallet : debitWallet;
      outcome = await fn(db, {
        identity: { kind: "buyer", id: data.buyerId },
        wallet: data.walletKind,
        amount: Math.abs(delta),
        reason: data.reason,
        reference: sanitizedRef ?? "ADMIN_SET",
        note,
        idempotencyKey: `wallet:admin:${data.idempotencyKey}`,
      });
    } else {
      delta = data.direction === "credit" ? data.amount : -data.amount;
      const fn = data.direction === "credit" ? creditWallet : debitWallet;
      outcome = await fn(db, {
        identity: { kind: "buyer", id: data.buyerId },
        wallet: data.walletKind,
        amount: data.amount,
        reason: data.reason,
        reference: sanitizedRef ?? "ADMIN",
        note,
        idempotencyKey: `wallet:admin:${data.idempotencyKey}`,
      });
      const afterSnap = await getWalletSnapshot(db, { kind: "buyer", id: data.buyerId }).catch(() => null);
      balanceAfter = afterSnap
        ? data.walletKind === "shopping"
          ? afterSnap.shopping
          : afterSnap.affiliate
        : Math.max(0, delta);
    }

    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-wallet-adjust", `${data.buyerId}:${data.direction}:${data.walletKind}`),
      "/api/admin/members",
      "POST",
      db,
    );

    if (data.notifyMember && outcome === "applied") {
      await notifyMemberWalletAdjusted({
        db,
        buyerId: data.buyerId,
        email: String(target.email ?? ""),
        name: String(target.name ?? ""),
        telegramUserId: target.telegram_user_id ? String(target.telegram_user_id) : null,
        walletKind: data.walletKind,
        delta,
        balanceAfter,
        note: note ?? null,
        idempotencyKey: data.idempotencyKey,
      });
    }

    return jsonAdmin({
      ok: true,
      action: "adjust_wallet",
      outcome,
      delta,
      balanceAfter,
      buyerId: data.buyerId,
    });
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_insufficient_funds")) {
      return jsonAdmin({ error: "Saldo member tidak mencukupi untuk debit ini." }, 409);
    }
    if (msg.includes("wallet_idempotency_conflict")) {
      return jsonAdmin({ error: "Idempotency key sudah dipakai dengan parameter berbeda." }, 409);
    }
    return jsonAdmin({ error: "Gagal memutasi saldo member." }, 503);
  }
}
