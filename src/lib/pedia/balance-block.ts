// src/lib/pedia/balance-block.ts — Penolakan saldo IndoSMM habis (mirip Market
// `blocked_balance`): percobaan tidak dihitung, otomatis diulang, tanpa status
// baru (CHECK pedia_order_items.status tetap). Penanda = status 'queued' +
// last_error berawalan PEDIA_BALANCE_BLOCK_PREFIX + belum ada supplier_order_id.

export const PEDIA_BALANCE_BLOCK_PREFIX = "saldo_indosmm_habis: ";

/** Pesan IndoSMM "Not enough funds on balance" (anchored; tahan prefix kita). */
export function isPediaBalanceRejection(msg: unknown): boolean {
  if (typeof msg !== "string") return false;
  const text = msg.trim();
  const bare = text.startsWith(PEDIA_BALANCE_BLOCK_PREFIX) ? text.slice(PEDIA_BALANCE_BLOCK_PREFIX.length).trim() : text;
  return /^not enough funds( on balance)?\.?$/i.test(bare);
}

export function isPediaBalanceBlocked(row: Record<string, unknown>): boolean {
  return String(row.status) === "queued" && !row.supplier_order_id
    && typeof row.last_error === "string" && row.last_error.startsWith(PEDIA_BALANCE_BLOCK_PREFIX);
}
