// src/lib/catalog-variant-order.ts — Urutan varian untuk pembeli (web + bot).
// Tersedia dulu; di tiap blok: durasi naik (pendek → panjang → lifetime), lalu
// harga naik; varian tanpa durasi setelah yang berdurasi; tie-break sort_order, id.
import { effectiveVariantStock } from "@/lib/catalog-availability";
import { durationFromSupplierText } from "@/lib/catalog-duration";

export type OrderableVariant = {
  id: number;
  label?: string | null;
  price: number;
  stock?: number | null;
  min_qty?: number | null;
  fulfillment_mode?: string | null;
  inventory_available?: number | null;
  duration_label?: string | null;
  duration_value?: number | null;
  duration_unit?: string | null;
  sk_duration?: string | null;
  sk_description?: string | null;
  terms?: string | null;
  sort_order?: number | null;
};

const UNIT_DAYS: Record<string, number> = {
  hari: 1, day: 1, days: 1, d: 1,
  minggu: 7, week: 7, weeks: 7,
  bulan: 30, month: 30, months: 30,
  tahun: 365, year: 365, years: 365,
};
const LIFETIME_DAYS = 1e9;
const LIFETIME_RE = /\b(?:lifetime|selamanya|seumur\s+hidup|permanen|permanent)\b/i;
const TEXT_DURATION_RE = /(\d+)(?:\s*[-–—]\s*\d+)?\s*(hari|days?|minggu|weeks?|bulan|months?|tahun|years?)\b/i;

/** Hari dari teks bebas ("7 Hari", "Pro 6–7 Bulan", "1 Tahun", "Lifetime"); batas bawah untuk rentang. */
export function daysFromText(text: string | null | undefined): number | null {
  if (!text) return null;
  const s = String(text);
  const m = TEXT_DURATION_RE.exec(s);
  if (m) {
    const n = Number(m[1]);
    const mult = UNIT_DAYS[m[2].toLowerCase()];
    if (n > 0 && mult) return n * mult;
  }
  return LIFETIME_RE.test(s) ? LIFETIME_DAYS : null;
}

/** Durasi varian dalam hari; null bila tidak terdeteksi. */
export function variantDurationDays(v: OrderableVariant): number | null {
  const unit = String(v.duration_unit ?? "").trim().toLowerCase();
  if (unit === "lifetime") return LIFETIME_DAYS;
  const value = Number(v.duration_value ?? 0);
  if (value > 0 && UNIT_DAYS[unit]) return value * UNIT_DAYS[unit];
  return (
    daysFromText(v.duration_label)
    ?? daysFromText(v.label)
    ?? daysFromText(v.sk_duration)
    ?? daysFromText(durationFromSupplierText(v.sk_description ?? v.terms ?? null))
  );
}

function purchasable(v: OrderableVariant): boolean {
  const stock = effectiveVariantStock({
    stock: Number(v.stock ?? -1),
    fulfillment_mode: String(v.fulfillment_mode ?? "manual"),
    inventory_available: v.inventory_available,
  });
  return stock === -1 || stock >= Math.max(1, Number(v.min_qty ?? 1));
}

export function compareBuyerVariants(a: OrderableVariant, b: OrderableVariant): number {
  const pa = purchasable(a), pb = purchasable(b);
  if (pa !== pb) return pa ? -1 : 1;
  const da = variantDurationDays(a), db = variantDurationDays(b);
  if ((da == null) !== (db == null)) return da == null ? 1 : -1;
  if (da != null && db != null && da !== db) return da - db;
  return Number(a.price) - Number(b.price)
    || Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)
    || Number(a.id) - Number(b.id);
}

export function sortBuyerVariants<T extends OrderableVariant>(variants: readonly T[]): T[] {
  return [...variants].sort(compareBuyerVariants);
}
