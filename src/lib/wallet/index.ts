// Server-side primitives only. The caller supplies a verified principal and
// derives money, reason, reference and replay key from its durable operation.
import type { D1, D1Statement } from "@/lib/db/types";
import type { DatabaseAccess } from "@/lib/db-access";

export type WalletIdentity = { kind: "buyer"; id: string } | { kind: "telegram"; id: string; chatId: string };
export type WalletKind = "shopping" | "affiliate";
export type WalletPosting = {
  identity: WalletIdentity;
  wallet: WalletKind;
  amount: number; // Positive whole IDR; the operation determines the sign.
  reason: string;
  reference?: string;
  note?: string;
  idempotencyKey: string;
};
type WalletDb = Pick<DatabaseAccess, "d1">;
type Direction = "credit" | "debit";

function binding(db: WalletDb) {
  if (!db.d1) throw new Error("wallet_database_unavailable");
  return db.d1;
}

function owner(identity: WalletIdentity) {
  if (identity?.kind === "buyer" && typeof identity.id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(identity.id)) {
    return { column: "buyer_id", table: "buyer_users", pk: "id" } as const;
  }
  if (identity?.kind === "telegram" && typeof identity.id === "string" && /^[1-9]\d{0,15}$/.test(identity.id)
    && Number.isSafeInteger(Number(identity.id)) && identity.id === identity.chatId) {
    return { column: "telegram_user_id", table: "telegram_users", pk: "user_id" } as const;
  }
  throw new Error("wallet_invalid_identity");
}

function normalizeWalletNote(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new Error("wallet_invalid_posting");
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length > 240) throw new Error("wallet_invalid_posting");
  return cleaned || null;
}

function validate(input: WalletPosting): string | null {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || !["shopping", "affiliate"].includes(input.wallet)
    || typeof input.reason !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(input.reason)
    || typeof input.idempotencyKey !== "string" || !/^[a-zA-Z0-9:_./-]{1,200}$/.test(input.idempotencyKey)
    || (input.reference !== undefined && (typeof input.reference !== "string" || !/^[a-zA-Z0-9:_./-]{1,160}$/.test(input.reference)))) {
    throw new Error("wallet_invalid_posting");
  }
  return normalizeWalletNote(input.note);
}

// Use in the SAME D1 batch as the owning order/withdrawal operation. A
// duplicate or insufficient balance aborts every statement, including any
// downstream effects. Never split these statements into separate calls.
export function walletPostingStatements(d1: D1, direction: Direction, input: WalletPosting): D1Statement[] {
  const note = validate(input);
  if (direction !== "credit" && direction !== "debit") throw new Error("wallet_invalid_posting");
  const { column } = owner(input.identity);
  const delta = direction === "credit" ? input.amount : -input.amount;
  return [
    d1.prepare(`INSERT INTO wallet_accounts (${column}) VALUES (?) ON CONFLICT (${column}) DO NOTHING`).bind(input.identity.id),
    d1.prepare(`INSERT INTO wallet_ledger (wallet_account_id,wallet_kind,amount,balance_after,reason,reference,note,idempotency_key)
      SELECT a.id, ?, ?, CAST(? AS INTEGER) + COALESCE((SELECT balance_after FROM wallet_ledger
        WHERE wallet_account_id=a.id AND wallet_kind=? ORDER BY id DESC LIMIT 1), 0), ?, ?, ?, ?
      FROM wallet_accounts a WHERE a.${column}=?`).bind(input.wallet, delta, delta, input.wallet, input.reason,
        input.reference ?? null, note, input.idempotencyKey, input.identity.id),
  ];
}

async function post(db: WalletDb, direction: Direction, input: WalletPosting): Promise<"applied" | "replayed"> {
  const d1 = binding(db);
  const note = normalizeWalletNote(input.note);
  const statements = walletPostingStatements(d1, direction, input);
  try {
    const [, posting] = await d1.batch(statements);
    if (posting?.meta.changes !== 1) throw new Error("wallet_posting_unconfirmed");
    return "applied";
  } catch (error) {
    if (!String(error).includes("wallet_duplicate_key")) throw error;
  }
  // A duplicate key alone is NOT a receipt (different owner, purpose or
  // amount). On D1 uncertainty propagate failure; never issue a fresh key.
  const { column } = owner(input.identity);
  const receipt = await d1.prepare(`SELECT l.id FROM wallet_ledger l JOIN wallet_accounts a ON a.id=l.wallet_account_id
    WHERE l.idempotency_key=? AND a.${column}=? AND l.wallet_kind=? AND l.amount=? AND l.reason=? AND l.reference IS ? AND l.note IS ?`)
    .bind(input.idempotencyKey, input.identity.id, input.wallet, direction === "credit" ? input.amount : -input.amount,
      input.reason, input.reference ?? null, note).first();
  if (!receipt) throw new Error("wallet_idempotency_conflict");
  return "replayed";
}

export const creditWallet = (db: WalletDb, input: WalletPosting) => post(db, "credit", input);
export const debitWallet = (db: WalletDb, input: WalletPosting) => post(db, "debit", input);

export async function getWalletSnapshot(db: WalletDb, identity: WalletIdentity) {
  const d1 = binding(db);
  const { column, table, pk } = owner(identity);
  // One SQLite snapshot for both pockets. A known principal with no ledger
  // starts at zero; a missing principal or a failed read never does.
  const activeGuard = identity.kind === "buyer" ? " AND p.deleted_at IS NULL" : "";
  const result = await d1.prepare(`SELECT
      COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=a.id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1), 0) AS shopping,
      COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=a.id AND wallet_kind='affiliate' ORDER BY id DESC LIMIT 1), 0) AS affiliate
    FROM ${table} p LEFT JOIN wallet_accounts a ON a.${column}=p.${pk} WHERE p.${pk}=?${activeGuard}`)
    .bind(identity.id).first() as { shopping: number; affiliate: number } | null;
  if (!result) throw new Error("wallet_unknown_owner");
  if (![result.shopping, result.affiliate].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error("wallet_invalid_balance");
  return result;
}
