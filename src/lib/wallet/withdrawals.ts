import type { DatabaseAccess } from "@/lib/db-access";
import { walletPostingStatements } from "@/lib/wallet";
import { maskPayoutAccountNumber, payoutBankLabel, type BuyerPayoutBank } from "./payout-banks";

export const MIN_AFFILIATE_WITHDRAWAL_RP = 50_000;
export const MAX_AFFILIATE_WITHDRAWAL_RP = 10_000_000;

export type WalletWithdrawalStatus = "pending" | "processing" | "paid" | "rejected" | "cancelled";

export type WalletWithdrawalRecord = {
  id: number;
  code: string;
  amount: number;
  channel: string;
  bankLabel: string;
  accountNumber: string;
  accountName: string;
  status: WalletWithdrawalStatus;
  adminNote: string | null;
  processedBy: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminWalletWithdrawalRecord = WalletWithdrawalRecord & {
  buyerId: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerWhatsapp: string;
};

function generateWithdrawalCode(): string {
  const nowWib = new Date(Date.now() + 7 * 3600 * 1000);
  const y = nowWib.getUTCFullYear();
  const m = String(nowWib.getUTCMonth() + 1).padStart(2, "0");
  const d = String(nowWib.getUTCDate()).padStart(2, "0");
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let rand = "";
  for (let i = 0; i < 8; i++) {
    rand += alphabet[bytes[i] % alphabet.length];
  }
  return `WD-${y}${m}${d}-${rand}`;
}

function mapWithdrawalRow(row: Record<string, unknown>): WalletWithdrawalRecord {
  const channel = String(row.channel ?? "").trim().toUpperCase();
  const rawStatus = String(row.status ?? "pending");
  const status: WalletWithdrawalStatus = ["pending", "processing", "paid", "rejected", "cancelled"].includes(rawStatus)
    ? (rawStatus as WalletWithdrawalStatus)
    : "pending";
  return {
    id: Number(row.id ?? 0),
    code: String(row.code ?? ""),
    amount: Math.max(0, Number(row.amount ?? 0)),
    channel,
    bankLabel: payoutBankLabel(channel),
    accountNumber: String(row.account_number ?? ""),
    accountName: String(row.account_name ?? ""),
    status,
    adminNote: row.admin_note != null ? String(row.admin_note) : null,
    processedBy: row.processed_by != null ? String(row.processed_by) : null,
    processedAt: row.processed_at != null ? String(row.processed_at) : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

export async function listBuyerWithdrawals(
  db: DatabaseAccess,
  buyerId: string,
  limit = 20,
): Promise<WalletWithdrawalRecord[]> {
  if (!db.d1) return [];
  const safeLimit = Math.min(Math.max(1, limit), 50);
  const rows = await db
    .queryAll(
      `SELECT w.id, w.code, w.amount, w.channel, w.account_number, w.account_name,
              w.status, w.admin_note, w.processed_by, w.processed_at, w.created_at, w.updated_at
         FROM wallet_withdrawals w
         JOIN wallet_accounts wa ON wa.id = w.wallet_account_id
        WHERE wa.buyer_id = ?
        ORDER BY w.id DESC
        LIMIT ?`,
      buyerId,
      safeLimit,
    )
    .catch(() => []);
  return rows.map(mapWithdrawalRow);
}

export async function listAdminWithdrawals(
  db: DatabaseAccess,
  opts?: { status?: string; limit?: number },
): Promise<{ withdrawals: AdminWalletWithdrawalRecord[]; pendingCount: number }> {
  if (!db.d1) return { withdrawals: [], pendingCount: 0 };
  const safeLimit = Math.min(Math.max(1, opts?.limit ?? 60), 100);
  const filterStatus = opts?.status && ["pending", "processing", "paid", "rejected", "cancelled"].includes(opts.status)
    ? opts.status
    : null;

  const whereSql = filterStatus ? "WHERE w.status = ?" : "";
  const params: unknown[] = filterStatus ? [filterStatus, safeLimit] : [safeLimit];

  const [rows, pendingRow] = await Promise.all([
    db
      .queryAll(
        `SELECT w.id, w.code, w.amount, w.channel, w.account_number, w.account_name,
                w.status, w.admin_note, w.processed_by, w.processed_at, w.created_at, w.updated_at,
                wa.buyer_id, bu.name AS buyer_name, bu.email AS buyer_email, bu.whatsapp AS buyer_whatsapp
           FROM wallet_withdrawals w
           JOIN wallet_accounts wa ON wa.id = w.wallet_account_id
           LEFT JOIN buyer_users bu ON bu.id = wa.buyer_id
          ${whereSql}
          ORDER BY CASE WHEN w.status IN ('pending','processing') THEN 0 ELSE 1 END, w.id DESC
          LIMIT ?`,
        ...params,
      )
      .catch(() => []),
    db
      .queryFirst(
        `SELECT COUNT(*) AS n FROM wallet_withdrawals WHERE status IN ('pending','processing')`,
      )
      .catch(() => null),
  ]);

  return {
    withdrawals: rows.map((row) => ({
      ...mapWithdrawalRow(row),
      buyerId: row.buyer_id != null ? String(row.buyer_id) : null,
      buyerName: String(row.buyer_name ?? "Member AXVARA"),
      buyerEmail: String(row.buyer_email ?? ""),
      buyerWhatsapp: String(row.buyer_whatsapp ?? ""),
    })),
    pendingCount: Math.max(0, Number(pendingRow?.n ?? 0)),
  };
}

export type RequestWithdrawalResult =
  | { ok: true; withdrawal: WalletWithdrawalRecord; replayed: boolean }
  | {
      ok: false;
      reason:
        | "database_unavailable"
        | "invalid_amount"
        | "payout_bank_required"
        | "pending_withdrawal_exists"
        | "insufficient_funds"
        | "idempotency_conflict";
    };

export async function requestAffiliateWithdrawal(
  db: DatabaseAccess,
  params: {
    buyerId: string;
    amount: number;
    payoutBank: BuyerPayoutBank | null;
    idempotencyKey: string;
  },
): Promise<RequestWithdrawalResult> {
  if (!db.d1) return { ok: false, reason: "database_unavailable" };
  if (
    !Number.isSafeInteger(params.amount) ||
    params.amount < MIN_AFFILIATE_WITHDRAWAL_RP ||
    params.amount > MAX_AFFILIATE_WITHDRAWAL_RP
  ) {
    return { ok: false, reason: "invalid_amount" };
  }
  if (!params.payoutBank) {
    return { ok: false, reason: "payout_bank_required" };
  }

  const d1 = db.d1;
  const code = generateWithdrawalCode();
  const debitKey = `wallet:withdrawal:${params.buyerId}:${params.idempotencyKey}`;
  const guardId = `wd_req:${params.buyerId}:${params.idempotencyKey.slice(0, 32)}`;
  const note = `${params.payoutBank.bankLabel} · ${maskPayoutAccountNumber(params.payoutBank.accountNumber)} (${params.payoutBank.accountName})`.slice(
    0,
    240,
  );

  const debitStmts = walletPostingStatements(d1, "debit", {
    identity: { kind: "buyer", id: params.buyerId },
    wallet: "affiliate",
    amount: params.amount,
    reason: "withdrawal",
    reference: code,
    note,
    idempotencyKey: debitKey,
  });

  try {
    await d1.batch([
      // Guard: max 1 active (pending/processing) withdrawal per buyer account.
      d1
        .prepare(
          `INSERT INTO operation_guards(operation_id, valid)
           SELECT ?, CASE
             WHEN EXISTS(
               SELECT 1 FROM wallet_withdrawals w
               JOIN wallet_accounts wa ON wa.id = w.wallet_account_id
               WHERE wa.buyer_id = ? AND w.status IN ('pending','processing')
             ) THEN 0
             ELSE 1
           END`,
        )
        .bind(guardId, params.buyerId),
      ...debitStmts,
      d1
        .prepare(
          `INSERT INTO wallet_withdrawals(code, wallet_account_id, amount, channel, account_number, account_name, status)
           SELECT ?, wa.id, ?, ?, ?, ?, 'pending'
             FROM wallet_accounts wa
            WHERE wa.buyer_id = ?`,
        )
        .bind(
          code,
          params.amount,
          params.payoutBank.bankCode,
          params.payoutBank.accountNumber,
          params.payoutBank.accountName,
          params.buyerId,
        ),
      d1.prepare("DELETE FROM operation_guards WHERE operation_id=?").bind(guardId),
    ]);
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_insufficient_funds")) {
      return { ok: false, reason: "insufficient_funds" };
    }
    if (msg.includes("wallet_duplicate_key") || /operation_guards|CHECK constraint/i.test(msg)) {
      const existingLedger = await db
        .queryFirst(
          `SELECT l.reference, l.amount, wa.buyer_id
             FROM wallet_ledger l
             JOIN wallet_accounts wa ON wa.id = l.wallet_account_id
            WHERE l.idempotency_key = ?`,
          debitKey,
        )
        .catch(() => null);
      if (existingLedger) {
        if (
          String(existingLedger.buyer_id ?? "") === params.buyerId &&
          Number(existingLedger.amount) === -params.amount &&
          existingLedger.reference
        ) {
          const existingWd = await db
            .queryFirst(`SELECT * FROM wallet_withdrawals WHERE code = ?`, String(existingLedger.reference))
            .catch(() => null);
          if (existingWd) {
            return { ok: true, withdrawal: mapWithdrawalRow(existingWd), replayed: true };
          }
        }
        return { ok: false, reason: "idempotency_conflict" };
      }
      if (msg.includes("wallet_duplicate_key")) {
        return { ok: false, reason: "idempotency_conflict" };
      }
      return { ok: false, reason: "pending_withdrawal_exists" };
    }
    throw error;
  }

  const created = await db
    .queryFirst(`SELECT * FROM wallet_withdrawals WHERE code = ?`, code)
    .catch(() => null);
  if (!created) throw new Error("withdrawal_creation_unconfirmed");
  return { ok: true, withdrawal: mapWithdrawalRow(created), replayed: false };
}

export type ProcessWithdrawalResult =
  | { ok: true; withdrawal: AdminWalletWithdrawalRecord; refunded: boolean }
  | { ok: false; status: 404 | 409 | 503; error: string };

export async function processAdminWithdrawal(
  db: DatabaseAccess,
  params: {
    code: string;
    decision: "mark_processing" | "mark_paid" | "reject";
    adminNote?: string | null;
    adminActor: string;
  },
): Promise<ProcessWithdrawalResult> {
  if (!db.d1) return { ok: false, status: 503, error: "Database tidak tersedia." };
  const cleanCode = params.code.trim().toUpperCase();
  const row = await db
    .queryFirst(
      `SELECT w.*, wa.buyer_id, bu.name AS buyer_name, bu.email AS buyer_email, bu.whatsapp AS buyer_whatsapp
         FROM wallet_withdrawals w
         JOIN wallet_accounts wa ON wa.id = w.wallet_account_id
         LEFT JOIN buyer_users bu ON bu.id = wa.buyer_id
        WHERE w.code = ?`,
      cleanCode,
    )
    .catch(() => null);
  if (!row) return { ok: false, status: 404, error: "Pengajuan penarikan tidak ditemukan." };

  const currentStatus = String(row.status ?? "");
  const cleanNote = params.adminNote?.trim().slice(0, 240) || null;
  const actor = params.adminActor.slice(0, 120) || "admin";
  const nowIso = new Date().toISOString();

  if (params.decision === "mark_processing") {
    if (currentStatus !== "pending") {
      return { ok: false, status: 409, error: `Status penarikan sudah '${currentStatus}', tidak dapat diproses ulang.` };
    }
    const upd = await db.execRun(
      `UPDATE wallet_withdrawals
          SET status='processing', admin_note=COALESCE(?, admin_note), processed_by=?, updated_at=?
        WHERE code=? AND status='pending'`,
      cleanNote,
      actor,
      nowIso,
      cleanCode,
    );
    if (Number(upd.changes) !== 1) {
      return { ok: false, status: 409, error: "Status penarikan sudah berubah secara bersamaan." };
    }
  } else if (params.decision === "mark_paid") {
    if (!["pending", "processing"].includes(currentStatus)) {
      return { ok: false, status: 409, error: `Status penarikan sudah '${currentStatus}', tidak dapat ditandai terbayar.` };
    }
    const upd = await db.execRun(
      `UPDATE wallet_withdrawals
          SET status='paid', admin_note=COALESCE(?, admin_note), processed_by=?, processed_at=?, updated_at=?
        WHERE code=? AND status IN ('pending','processing')`,
      cleanNote,
      actor,
      nowIso,
      nowIso,
      cleanCode,
    );
    if (Number(upd.changes) !== 1) {
      return { ok: false, status: 409, error: "Status penarikan sudah berubah secara bersamaan." };
    }
  } else {
    // Reject + atomic refund back to Affiliate Balance (preventing double-refund via operation_guards + idempotencyKey).
    if (!["pending", "processing"].includes(currentStatus)) {
      return { ok: false, status: 409, error: `Status penarikan sudah '${currentStatus}', tidak dapat ditolak.` };
    }
    const buyerId = row.buyer_id != null ? String(row.buyer_id) : "";
    const amount = Math.max(0, Number(row.amount ?? 0));
    if (!buyerId || amount <= 0) {
      return { ok: false, status: 409, error: "Pemilik akun penarikan tidak valid untuk pengembalian saldo." };
    }
    const d1 = db.d1;
    const guardId = `wd_rej:${cleanCode}`;
    const refundStmts = walletPostingStatements(d1, "credit", {
      identity: { kind: "buyer", id: buyerId },
      wallet: "affiliate",
      amount,
      reason: "withdrawal_refund",
      reference: cleanCode,
      note: cleanNote || "Pengajuan penarikan ditolak admin",
      idempotencyKey: `wallet:withdrawal-refund:${cleanCode}`,
    });
    try {
      await d1.batch([
        d1
          .prepare(
            `INSERT INTO operation_guards(operation_id, valid)
             SELECT ?, CASE
               WHEN EXISTS(SELECT 1 FROM wallet_withdrawals WHERE code=? AND status IN ('pending','processing'))
               THEN 1 ELSE 0 END`,
          )
          .bind(guardId, cleanCode),
        d1
          .prepare(
            `UPDATE wallet_withdrawals
                SET status='rejected', admin_note=?, processed_by=?, processed_at=?, updated_at=?
              WHERE code=? AND status IN ('pending','processing')`,
          )
          .bind(cleanNote, actor, nowIso, nowIso, cleanCode),
        ...refundStmts,
        d1.prepare("DELETE FROM operation_guards WHERE operation_id=?").bind(guardId),
      ]);
    } catch (error) {
      const msg = String(error);
      if (/operation_guards|CHECK constraint|wallet_duplicate_key/i.test(msg)) {
        return { ok: false, status: 409, error: "Pengajuan penarikan sudah diproses sebelumnya." };
      }
      throw error;
    }
  }

  const fresh = await db
    .queryFirst(
      `SELECT w.*, wa.buyer_id, bu.name AS buyer_name, bu.email AS buyer_email, bu.whatsapp AS buyer_whatsapp
         FROM wallet_withdrawals w
         JOIN wallet_accounts wa ON wa.id = w.wallet_account_id
         LEFT JOIN buyer_users bu ON bu.id = wa.buyer_id
        WHERE w.code = ?`,
      cleanCode,
    )
    .catch(() => row);

  return {
    ok: true,
    refunded: params.decision === "reject",
    withdrawal: {
      ...mapWithdrawalRow(fresh ?? row),
      buyerId: (fresh ?? row).buyer_id != null ? String((fresh ?? row).buyer_id) : null,
      buyerName: String((fresh ?? row).buyer_name ?? "Member AXVARA"),
      buyerEmail: String((fresh ?? row).buyer_email ?? ""),
      buyerWhatsapp: String((fresh ?? row).buyer_whatsapp ?? ""),
    },
  };
}
