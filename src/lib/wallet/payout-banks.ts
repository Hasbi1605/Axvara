export type PayoutBankOption = {
  code: string;
  label: string;
  kind: "bank" | "ewallet";
};

export const PAYOUT_BANK_OPTIONS: readonly PayoutBankOption[] = [
  { code: "BCA", label: "Bank BCA", kind: "bank" },
  { code: "BRI", label: "Bank BRI", kind: "bank" },
  { code: "BNI", label: "Bank BNI", kind: "bank" },
  { code: "MANDIRI", label: "Bank Mandiri", kind: "bank" },
  { code: "BSI", label: "Bank Syariah Indonesia (BSI)", kind: "bank" },
  { code: "CIMB", label: "CIMB Niaga", kind: "bank" },
  { code: "PERMATA", label: "Bank Permata", kind: "bank" },
  { code: "JAGO", label: "Bank Jago", kind: "bank" },
  { code: "SEABANK", label: "SeaBank", kind: "bank" },
  { code: "BLU", label: "blu by BCA Digital", kind: "bank" },
  { code: "DANAMON", label: "Bank Danamon", kind: "bank" },
  { code: "OCBC", label: "OCBC NISP", kind: "bank" },
  { code: "ALLO", label: "Allo Bank", kind: "bank" },
  { code: "DANA", label: "DANA", kind: "ewallet" },
  { code: "OVO", label: "OVO", kind: "ewallet" },
  { code: "GOPAY", label: "GoPay", kind: "ewallet" },
  { code: "SHOPEEPAY", label: "ShopeePay", kind: "ewallet" },
] as const;

const BANK_BY_CODE = new Map<string, PayoutBankOption>(
  PAYOUT_BANK_OPTIONS.map((opt) => [opt.code, opt]),
);

export type BuyerPayoutBank = {
  bankCode: string;
  bankLabel: string;
  accountNumber: string;
  accountName: string;
  lockedAt: string | null;
};

export function normalizePayoutBankCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  return BANK_BY_CODE.has(upper) ? upper : null;
}

export function payoutBankLabel(code: string | null | undefined): string {
  if (!code) return "";
  return BANK_BY_CODE.get(code.trim().toUpperCase())?.label ?? code.trim().toUpperCase();
}

export function normalizePayoutAccountNumber(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[\s-]+/g, "").trim();
  if (!/^\d{8,20}$/.test(digits)) return null;
  return digits;
}

export function normalizePayoutAccountName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2 || cleaned.length > 80) return null;
  return cleaned;
}

export function maskPayoutAccountNumber(accountNumber: string): string {
  const digits = accountNumber.replace(/\s+/g, "");
  if (digits.length <= 6) return digits;
  return `${digits.slice(0, 3)}••••${digits.slice(-4)}`;
}

export function buildBuyerPayoutBankView(row: {
  payout_bank_code?: string | null;
  payout_account_number?: string | null;
  payout_account_name?: string | null;
  payout_bank_locked_at?: string | null;
}): BuyerPayoutBank | null {
  const code = row.payout_bank_code ? String(row.payout_bank_code).trim().toUpperCase() : "";
  const number = row.payout_account_number ? String(row.payout_account_number).trim() : "";
  const name = row.payout_account_name ? String(row.payout_account_name).trim() : "";
  if (!code || !number || !name) return null;
  return {
    bankCode: code,
    bankLabel: payoutBankLabel(code),
    accountNumber: number,
    accountName: name,
    lockedAt: row.payout_bank_locked_at ? String(row.payout_bank_locked_at) : null,
  };
}
