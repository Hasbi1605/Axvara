import {
  buildTopupQuote,
  estimateCryptoAmount,
  formatCryptoAddress,
  formatVaNumber,
  TOPUP_METHODS,
  type TopupMethod,
  type TopupQuote,
} from "./topup";

export const TOPUP_STORAGE_KEY = "axvara.console.topup.v2";
export type InvoiceStatus = "pending" | "checking" | "paid" | "cancelled" | "expired";

export type LocalInvoice = TopupQuote & {
  code: string;
  status: InvoiceStatus;
  createdAt: number;
  expiresAt: number;
  uniqueCode?: number;
  payableTotal: number;
  vaNumber?: string;
  cryptoAmount?: string;
  cryptoAddress?: string;
  payPayload?: string;
};

function makeInvoiceCode(now: number): string {
  const d = new Date(now);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const suffix = (now % 899999 + 100000).toString(36).toUpperCase().padStart(6, "X").slice(0, 6);
  return `TOP-${yyyy}${mm}${dd}-${suffix}`;
}

function populatePaymentFields(quote: TopupQuote, code: string, now: number): Omit<LocalInvoice, keyof TopupQuote | "status" | "createdAt" | "expiresAt"> {
  if (quote.method.group === "qris") {
    const uniqueCode = 101 + (now % 189);
    const payableTotal = quote.total + uniqueCode;
    return {
      code,
      uniqueCode,
      payableTotal,
      payPayload: `00020101021226670016COM.NOBUBANK.WWW01189360050300000898240214AXV${code.replace(/-/g, "")}520457325303360540${payableTotal}5802ID5912AXVARA STORE6007JAKARTA6304A1B2`,
    };
  }
  if (quote.method.group === "va") {
    const vaNumber = formatVaNumber(quote.method.label, String(now));
    return {
      code,
      payableTotal: quote.total,
      vaNumber,
    };
  }
  if (quote.method.group === "crypto") {
    const ticker = quote.method.ticker ?? quote.method.id.replace(/^crypto:/, "");
    const cryptoAmount = estimateCryptoAmount(quote.total, quote.method.label);
    const cryptoAddress = formatCryptoAddress(ticker, code);
    return {
      code,
      payableTotal: quote.total,
      cryptoAmount,
      cryptoAddress,
      payPayload: `${ticker}:${cryptoAddress}?amount=${cryptoAmount}`,
    };
  }
  return {
    code,
    payableTotal: quote.total,
  };
}

export function createLocalInvoice(amount: number, method: TopupMethod, now = Date.now()): LocalInvoice | null {
  const quote = buildTopupQuote(amount, method);
  if (!quote) return null;
  const code = makeInvoiceCode(now);
  return {
    ...quote,
    ...populatePaymentFields(quote, code, now),
    status: "pending",
    createdAt: now,
    expiresAt: now + 15 * 60_000,
  };
}

export function restoreLocalInvoice(raw: string | null, now = Date.now()): LocalInvoice | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as LocalInvoice;
    const method = TOPUP_METHODS.find((item) => item.id === value.method?.id);
    if (
      !method ||
      typeof value.code !== "string" ||
      !value.code.startsWith("TOP-") ||
      !Number.isSafeInteger(value.createdAt) ||
      !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt !== value.createdAt + 15 * 60_000 ||
      !["pending", "checking", "paid", "cancelled", "expired"].includes(value.status)
    ) {
      return null;
    }
    const quote = buildTopupQuote(value.amount, method);
    if (!quote || value.fee !== quote.fee || value.total !== quote.total) return null;
    const normalizedStatus: InvoiceStatus =
      value.status === "checking" || value.status === "pending"
        ? now >= value.expiresAt
          ? "expired"
          : "pending"
        : value.status;
    const baseFields = populatePaymentFields(quote, value.code, value.createdAt);
    return {
      ...quote,
      ...baseFields,
      uniqueCode: typeof value.uniqueCode === "number" ? value.uniqueCode : baseFields.uniqueCode,
      payableTotal: typeof value.payableTotal === "number" ? value.payableTotal : baseFields.payableTotal,
      vaNumber: typeof value.vaNumber === "string" ? value.vaNumber : baseFields.vaNumber,
      cryptoAmount: typeof value.cryptoAmount === "string" ? value.cryptoAmount : baseFields.cryptoAmount,
      cryptoAddress: typeof value.cryptoAddress === "string" ? value.cryptoAddress : baseFields.cryptoAddress,
      payPayload: typeof value.payPayload === "string" ? value.payPayload : baseFields.payPayload,
      status: normalizedStatus,
      createdAt: value.createdAt,
      expiresAt: value.expiresAt,
    };
  } catch {
    return null;
  }
}

export function markLocalInvoiceChecking(invoice: LocalInvoice, now = Date.now()): LocalInvoice {
  if (invoice.status !== "pending") return invoice;
  if (now >= invoice.expiresAt) return { ...invoice, status: "expired" };
  return { ...invoice, status: "checking" };
}

export function markLocalInvoicePaid(invoice: LocalInvoice): LocalInvoice {
  if (invoice.status !== "pending" && invoice.status !== "checking") return invoice;
  return { ...invoice, status: "paid" };
}

export function cancelLocalInvoice(invoice: LocalInvoice, now = Date.now()): LocalInvoice {
  if (invoice.status !== "pending" && invoice.status !== "checking") return invoice;
  return { ...invoice, status: now >= invoice.expiresAt ? "expired" : "cancelled" };
}
