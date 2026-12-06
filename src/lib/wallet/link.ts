import type { WalletIdentity, WalletKind } from "./index";
import type { DatabaseAccess } from "@/lib/db-access";
import { activeBuyerSqlCondition } from "@/lib/buyer-account/store";

type Db = Pick<DatabaseAccess, "d1">;
export type TelegramPrincipal = Extract<WalletIdentity, { kind: "telegram" }>;
export type WalletEntry = { id: number; amount: number; balance_after: number; wallet_kind: WalletKind; reason: string; reference: string | null; note?: string | null; created_at: string };
export type WalletLedgerEntry = WalletEntry;
export type WalletView = { shopping: number; affiliate: number; linked: boolean; history: WalletEntry[] };

function dbFor(db: Db) {
  if (!db.d1) throw Error("wallet_database_unavailable");
  return db.d1;
}
function privateId(tg: TelegramPrincipal) {
  if (tg?.kind !== "telegram" || typeof tg.id !== "string" || !/^[1-9]\d{0,15}$/.test(tg.id) ||
    tg.id !== tg.chatId || !Number.isSafeInteger(Number(tg.id))) throw Error("wallet_invalid_identity");
  return tg.id;
}
const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(24)));
async function digest(token: string, stage: "request" | "confirm") {
  if (typeof token !== "string" || !/^[0-9a-f]{48}$/.test(token)) throw Error("wallet_link_invalid");
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`wallet:${stage}:${token}`))));
}

export async function issueWalletLinkRequest(db: Db, tg: TelegramPrincipal) {
  const d1 = dbFor(db), id = privateId(tg), token = newToken();
  const hash = await digest(token, "request");
  const [, result] = await d1.batch([
    d1.prepare("DELETE FROM wallet_link_challenges WHERE telegram_user_id=? AND used_at IS NULL").bind(id),
    d1.prepare(`INSERT INTO wallet_link_requests (telegram_user_id,token_hash,expires_at)
      SELECT ?,?,datetime('now','+15 minutes') WHERE NOT EXISTS
      (SELECT 1 FROM wallet_accounts a JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL WHERE a.telegram_user_id=? AND a.buyer_id IS NOT NULL)
      ON CONFLICT(telegram_user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at`)
      .bind(id,hash,id),
  ]);
  if (result.meta.changes !== 1) throw Error("wallet_link_conflict");
  return token;
}

export async function previewWalletLink(db: Db, request: string) {
  const row = await dbFor(db).prepare(`SELECT u.user_id AS id,u.username FROM wallet_link_requests r
    JOIN telegram_users u ON u.user_id=r.telegram_user_id WHERE r.token_hash=? AND r.expires_at>datetime('now')`)
    .bind(await digest(request,"request")).first() as { id: string; username: string | null } | null;
  if (!row) throw Error("wallet_link_invalid");
  return row;
}

// The web owner comes ONLY from the authenticated session. An invitation is
// replaced by a different secret; the web response alone cannot link a wallet.
export async function authorizeWalletLink(db: Db, request: string, buyerId: string) {
  const d1 = dbFor(db), hash = await digest(request,"request"), token = newToken();
  const confirmHash = await digest(token,"confirm");
  const activeCond = activeBuyerSqlCondition("b");
  const [result] = await d1.batch([
    d1.prepare(`INSERT INTO wallet_link_challenges (token_hash,buyer_id,telegram_user_id,expires_at)
      SELECT ?,?,r.telegram_user_id,datetime('now','+10 minutes') FROM wallet_link_requests r
      WHERE r.token_hash=? AND r.expires_at>datetime('now')
        AND EXISTS (SELECT 1 FROM buyer_users b WHERE b.id=? AND ${activeCond})
        AND NOT EXISTS (SELECT 1 FROM wallet_accounts WHERE buyer_id=? AND telegram_user_id IS NOT NULL)`)
      .bind(confirmHash,buyerId,hash,buyerId,buyerId),
    d1.prepare(`DELETE FROM wallet_link_requests WHERE token_hash=? AND EXISTS
      (SELECT 1 FROM wallet_link_challenges WHERE token_hash=?)`).bind(hash,confirmHash),
  ]);
  if (result.meta.changes !== 1) throw Error("wallet_link_invalid");
  return token;
}

export async function getWalletLinkHint(db: Db, tg: TelegramPrincipal, token: string) {
  const activeCond = activeBuyerSqlCondition("b");
  const row = await dbFor(db).prepare(`SELECT b.email FROM wallet_link_challenges c JOIN buyer_users b ON b.id=c.buyer_id AND ${activeCond}
    WHERE c.token_hash=? AND c.telegram_user_id=? AND c.used_at IS NULL AND c.expires_at>datetime('now')`)
    .bind(await digest(token,"confirm"),privateId(tg)).first() as { email: string } | null;
  if (!row) throw Error("wallet_link_invalid");
  const [local,domain] = row.email.split("@");
  return domain ? `${local.slice(0,2)}•••@${domain}` : "•••";
}

export async function consumeWalletLink(db: Db, tg: TelegramPrincipal, token: string) {
  // The trigger completes the one-to-one binding in this same SQL statement;
  // a conflict rolls back used_at and never reassigns/merges existing wallets.
  const activeCond = activeBuyerSqlCondition("b");
  const result = await dbFor(db).prepare(`UPDATE wallet_link_challenges SET used_at=datetime('now')
    WHERE token_hash=? AND telegram_user_id=? AND used_at IS NULL AND expires_at>datetime('now')
      AND EXISTS (SELECT 1 FROM buyer_users b WHERE b.id=wallet_link_challenges.buyer_id AND ${activeCond})
    RETURNING id`)
    .bind(await digest(token,"confirm"),privateId(tg)).first();
  // meta.changes includes trigger side effects on workerd, unlike node:sqlite.
  if (!result) throw Error("wallet_link_invalid");
}

export type WalletReadOptions = {
  walletKind?: WalletKind;
  limit?: number;
  offset?: number;
};

async function view(db: Db, kind: "buyer" | "telegram", id: string, opts?: WalletReadOptions): Promise<WalletView | null> {
  // A single SQL snapshot for both pockets and rows. An empty known buyer has
  // zero; an unlinked Telegram principal sees NO balance, not a fabricated zero.
  const limit = Math.min(Math.max(1, Math.floor(opts?.limit ?? 20)), 100);
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0));
  const filterKind = opts?.walletKind === "shopping" || opts?.walletKind === "affiliate" ? opts.walletKind : null;
  const activeCond = activeBuyerSqlCondition("b");
  const principal = kind === "telegram"
    ? `SELECT a.id,a.telegram_user_id FROM wallet_accounts a JOIN buyer_users b ON b.id=a.buyer_id AND ${activeCond} WHERE a.telegram_user_id=?`
    : `SELECT a.id,a.telegram_user_id FROM buyer_users b LEFT JOIN wallet_accounts a ON a.buyer_id=b.id WHERE b.id=? AND b.deleted_at IS NULL AND COALESCE(b.account_status,'active') NOT IN ('deactivated','banned')`;
  const joinFilter = filterKind ? ` AND l.wallet_kind=?` : "";
  const bindings: unknown[] = filterKind ? [id, filterKind, limit, offset] : [id, limit, offset];
  const { results } = await dbFor(db).prepare(`WITH account AS (${principal}) SELECT
    a.telegram_user_id IS NOT NULL AS linked,
    coalesce((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=a.id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1),0) shopping,
    coalesce((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=a.id AND wallet_kind='affiliate' ORDER BY id DESC LIMIT 1),0) affiliate,
    l.id,l.amount,l.balance_after,l.wallet_kind,l.reason,l.reference,l.note,l.created_at
    FROM account a LEFT JOIN wallet_ledger l ON l.wallet_account_id=a.id${joinFilter}
    ORDER BY l.id DESC LIMIT ? OFFSET ?`).bind(...bindings).all();
  const rows = results as (WalletEntry & { shopping:number; affiliate:number; linked:number })[];
  if (!rows[0]) {
    if (offset > 0) {
      // Offset past end of history: still return valid balances with empty history.
      const base = await view(db, kind, id, { limit: 1, offset: 0 });
      return base ? { ...base, history: [] } : null;
    }
    return null;
  }
  const { shopping,affiliate,linked } = rows[0];
  if (![shopping,affiliate].every(n => Number.isSafeInteger(n) && n>=0)) throw Error("wallet_invalid_balance");
  return { shopping,affiliate,linked: Boolean(linked),history: rows.filter(r => r.id!=null).map(({id,amount,balance_after,wallet_kind,reason,reference,note,created_at}) =>
    ({id,amount,balance_after,wallet_kind,reason,reference,note: note ?? null,created_at})) };
}
export const readLinkedTelegramWallet = (db: Db, tg: TelegramPrincipal) => view(db,"telegram",privateId(tg));
export async function readBuyerWallet(db: Db, buyerId: string, opts?: WalletReadOptions) {
  const result = await view(db,"buyer",buyerId,opts);
  if (!result) throw Error("wallet_unknown_owner");
  return result;
}
export async function ensureBuyerWalletAccount(db: Db, buyerId: string): Promise<string> {
  const d1 = dbFor(db);
  const activeCond = activeBuyerSqlCondition("b");
  await d1.prepare(`INSERT OR IGNORE INTO wallet_accounts(buyer_id) SELECT b.id FROM buyer_users b WHERE b.id=? AND ${activeCond}`).bind(buyerId).run();
  const row = await d1.prepare(`SELECT a.id FROM wallet_accounts a JOIN buyer_users b ON b.id=a.buyer_id AND ${activeCond} WHERE a.buyer_id=?`).bind(buyerId).first() as { id: string } | null;
  if (!row?.id) throw Error("wallet_unknown_owner");
  return row.id;
}
export async function unlinkBuyerTelegram(db: Db, buyerId: string): Promise<boolean> {
  const d1 = dbFor(db);
  const res = await d1.prepare("UPDATE wallet_accounts SET telegram_user_id=NULL WHERE buyer_id=? AND telegram_user_id IS NOT NULL")
    .bind(buyerId).run();
  return Number(res.meta?.changes ?? 0) > 0;
}
