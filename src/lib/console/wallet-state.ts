import { DUMMY_AFFILIATE_BALANCE, DUMMY_SHOPPING_BALANCE, WITHDRAW_MIN, type LedgerEntry } from "./dummy";

export type WalletTransfer = { amount: number; affiliateAfter: number; shoppingAfter: number; at: number };
export type WalletTopup = { code: string; amount: number; methodLabel: string; shoppingAfter: number; at: number };
export type WalletWithdrawal = {
  code: string;
  amount: number;
  bankLabel: string;
  accountNumber: string;
  accountName: string;
  affiliateAfter: number;
  at: number;
};

export type WalletState = {
  affiliate: number;
  shopping: number;
  transfers: WalletTransfer[];
  topups?: WalletTopup[];
  withdrawals?: WalletWithdrawal[];
};

export const initialWallet: WalletState = {
  affiliate: DUMMY_AFFILIATE_BALANCE,
  shopping: DUMMY_SHOPPING_BALANCE,
  transfers: [],
  topups: [],
  withdrawals: [],
};

export function normalizeWalletState(raw: Partial<WalletState> | null | undefined): WalletState {
  if (
    !raw ||
    !Number.isSafeInteger(raw.shopping) ||
    (raw.shopping ?? -1) < 0 ||
    !Number.isSafeInteger(raw.affiliate) ||
    (raw.affiliate ?? -1) < 0 ||
    !Array.isArray(raw.transfers)
  ) {
    return initialWallet;
  }
  return {
    affiliate: raw.affiliate as number,
    shopping: raw.shopping as number,
    transfers: raw.transfers,
    topups: Array.isArray(raw.topups) ? raw.topups : [],
    withdrawals: Array.isArray(raw.withdrawals) ? raw.withdrawals : [],
  };
}

export function transferBalance(state: WalletState, amount: number, at = Date.now()): WalletState {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > state.affiliate) {
    throw new Error("invalid amount");
  }
  const affiliate = state.affiliate - amount;
  const shopping = state.shopping + amount;
  return {
    ...state,
    affiliate,
    shopping,
    transfers: [{ amount, affiliateAfter: affiliate, shoppingAfter: shopping, at }, ...state.transfers],
  };
}

export function creditTopupBalance(
  state: WalletState,
  amount: number,
  methodLabel: string,
  code: string,
  at = Date.now(),
): WalletState {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error("invalid amount");
  }
  const existing = state.topups ?? [];
  if (existing.some((item) => item.code === code)) return state;
  const shopping = state.shopping + amount;
  return {
    ...state,
    shopping,
    topups: [{ code, amount, methodLabel, shoppingAfter: shopping, at }, ...existing],
  };
}

export function withdrawAffiliateBalance(
  state: WalletState,
  input: { amount: number; bankLabel: string; accountNumber: string; accountName: string },
  at = Date.now(),
): WalletState {
  const { amount, bankLabel, accountNumber, accountName } = input;
  if (!Number.isSafeInteger(amount) || amount < WITHDRAW_MIN || amount > state.affiliate) {
    throw new Error("invalid withdrawal amount");
  }
  if (!bankLabel.trim() || accountNumber.replace(/\s+/g, "").length < 6 || accountName.trim().length < 2) {
    throw new Error("invalid destination");
  }
  const affiliate = state.affiliate - amount;
  const code = `WD-${new Date(at).toISOString().slice(0, 10).replace(/-/g, "")}-${String(at % 9000 + 1000)}`;
  const existing = state.withdrawals ?? [];
  return {
    ...state,
    affiliate,
    withdrawals: [
      {
        code,
        amount,
        bankLabel: bankLabel.trim(),
        accountNumber: accountNumber.trim(),
        accountName: accountName.trim(),
        affiliateAfter: affiliate,
        at,
      },
      ...existing,
    ],
  };
}

function formatWibTime(at: number): string {
  return new Date(at).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function maskDestination(value: string): string {
  const clean = value.replace(/\s+/g, "");
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}•••${clean.slice(-4)}`;
}

export function transferEntries(transfers: WalletTransfer[]): LedgerEntry[] {
  return transfers.flatMap((entry, index) => {
    const timeLabel = formatWibTime(entry.at);
    const common = { note: "Instan · tanpa biaya admin", timeLabel };
    return [
      {
        ...common,
        id: `transfer-${entry.at}-${index}-out`,
        wallet: "affiliate" as const,
        kind: "transfer_keluar" as const,
        title: "Pindah ke Belanja",
        amount: -entry.amount,
        balanceAfter: entry.affiliateAfter,
      },
      {
        ...common,
        id: `transfer-${entry.at}-${index}-in`,
        wallet: "belanja" as const,
        kind: "transfer_masuk" as const,
        title: "Pindah dari Affiliate",
        amount: entry.amount,
        balanceAfter: entry.shoppingAfter,
      },
    ];
  });
}

export function walletLedgerEntries(state: WalletState): Array<LedgerEntry & { at?: number }> {
  const transfers = transferEntries(state.transfers).map((entry, idx) => ({
    ...entry,
    at: state.transfers[Math.floor(idx / 2)]?.at ?? 0,
  }));
  const topups = (state.topups ?? []).map((entry) => ({
    id: `topup-${entry.code}`,
    wallet: "belanja" as const,
    kind: "topup" as const,
    title: `Top up via ${entry.methodLabel}`,
    note: `${entry.code} · lunas`,
    amount: entry.amount,
    balanceAfter: entry.shoppingAfter,
    timeLabel: formatWibTime(entry.at),
    refCode: entry.code,
    at: entry.at,
  }));
  const withdrawals = (state.withdrawals ?? []).map((entry) => ({
    id: `withdraw-${entry.code}`,
    wallet: "affiliate" as const,
    kind: "tarik" as const,
    title: `Tarik Saldo Affiliate ke ${entry.bankLabel}`,
    note: `${maskDestination(entry.accountNumber)} · diproses · estimasi 1–15 menit`,
    amount: -entry.amount,
    balanceAfter: entry.affiliateAfter,
    timeLabel: formatWibTime(entry.at),
    refCode: entry.code,
    at: entry.at,
  }));

  return [...transfers, ...topups, ...withdrawals].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}
