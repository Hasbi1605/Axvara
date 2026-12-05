import { idrToUsdCents, parseFxTimestamp, USD_FX_MAX_AGE_MS, type FxSnapshot } from "@/lib/payments/fx";
import type { Locale } from "./locale";

const IDR_FORMATTERS: Record<Locale, Intl.NumberFormat> = {
  id: new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }),
  en: new Intl.NumberFormat("en-US", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }),
};
const INT_FORMATTERS: Record<Locale, Intl.NumberFormat> = {
  id: new Intl.NumberFormat("id-ID"),
  en: new Intl.NumberFormat("en-US"),
};
const USD_PARTS_TEMPLATES: Record<Locale, { pos: Intl.NumberFormatPart[]; neg: Intl.NumberFormatPart[] }> = {
  id: {
    pos: new Intl.NumberFormat("id-ID", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).formatToParts(BigInt(1)),
    neg: new Intl.NumberFormat("id-ID", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).formatToParts(BigInt(-1)),
  },
  en: {
    pos: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).formatToParts(BigInt(1)),
    neg: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 }).formatToParts(BigInt(-1)),
  },
};
const BUYER_DATE_FORMATTERS: Record<Locale, Intl.DateTimeFormat> = {
  id: new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }),
  en: new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }),
};

export function formatIdr(amount: number, locale: Locale): string {
  if (!Number.isSafeInteger(amount)) throw new Error("invalid_idr");
  return (locale === "en" ? IDR_FORMATTERS.en : IDR_FORMATTERS.id).format(amount);
}
export function formatUsdCents(cents: bigint, locale: Locale): string {
  const negative = cents < BigInt(0), absolute = negative ? -cents : cents;
  const key: Locale = locale === "en" ? "en" : "id";
  const integer = INT_FORMATTERS[key].format(absolute / BigInt(100));
  const parts = negative ? USD_PARTS_TEMPLATES[key].neg : USD_PARTS_TEMPLATES[key].pos;
  return parts.map((part) => part.type === "integer" ? integer : part.type === "fraction" ? (absolute % BigInt(100)).toString().padStart(2, "0") : part.value).join("");
}
export function formatCryptoAmount(amountText: string, symbol: string): string { return `${amountText} ${symbol}`; }
export function formatBuyerDate(value: Date, locale: Locale): string {
  return (locale === "en" ? BUYER_DATE_FORMATTERS.en : BUYER_DATE_FORMATTERS.id).format(value);
}
export function displayUsdCents(idr: number, fx: FxSnapshot | null): bigint | null {
  if (!fx) return null;
  const timestamp = parseFxTimestamp(fx.effectiveAt);
  if (!timestamp || Date.parse(timestamp) > Date.now() || Date.now() - Date.parse(timestamp) > USD_FX_MAX_AGE_MS) return null;
  return idrToUsdCents(idr, fx);
}
