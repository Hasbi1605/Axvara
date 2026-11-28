import type { Locale } from "./locale";

const UNIT: Record<string, string> = { hari: "day", bulan: "month", tahun: "year", minggu: "week", jam: "hour" };

/** Huruf kapital awal hanya bila kecocokan berada di awal label ("Garansi 25 Hari" -> "Warranty 25 Days"). */
const keepCase = (text: string) => (_match: string, offset: number) => (offset === 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text);

const PHRASES: [RegExp, string | ((match: string, offset: number) => string)][] = [
  [/\blifetime\s+hari\b/gi, "Lifetime"],
  [/\bselamanya\b/gi, "Lifetime"],
  [/\bpermanen\b/gi, "Permanent"],
  [/\btanpa\s+(?:garansi|warranty)\b/gi, keepCase("no warranty")],
  [/\bakun baru\b/gi, "New account"],
  [/\bno garansi\b/gi, "No warranty"],
  [/\bpremium garansi\b/gi, "Premium warranty"],
  [/\bgaransi backfree\b/gi, "Backfree warranty"],
  [/\bbergaransi\b/gi, "With warranty"],
  [/\bfull garansi\b/gi, "Full warranty"],
  [/\bgaransi\b/gi, keepCase("warranty")],
  [/\bpro biasa\b/gi, "Pro standard"],
  [/^harian$/i, "Daily"],
  [/^mingguan$/i, "Weekly"],
  [/^bulanan$/i, "Monthly"],
  [/\bakun sendiri\b/gi, "Own account"],
  [/\bakun buyyer\b/gi, "Buyer account"],
  [/\bakun admin\b/gi, "Admin account"],
  [/\bakun\b/gi, "Account"],
  [/\bcustome username\b/gi, "Custom username"],
  [/\bcustom username\b/gi, "Custom username"],
  [/\bsewa bot\b/gi, "Bot rental"],
  [/\btambah komentar\b/gi, "Add comments"],
  [/\bcek tag\b/gi, "Check tag"],
  [/\bversi\b/gi, "Version"],
];

/**
 * Label varian untuk pembeli EN: hanya durasi/unit dan kata tier yang dikenal.
 * Brand/nama produk dan kata tak dikenal dibiarkan. Nilai tersimpan TIDAK
 * pernah diubah (routing/SKU/cart identity tetap memakai label asli).
 */
export function translateVariantLabel(label: string | null | undefined, locale: Locale): string {
  if (locale !== "en") return String(label ?? "");
  let out = String(label ?? "");
  out = out.replace(/\b(\d+(?:\s*-\s*\d+)?)\s*(hari|bulan|tahun|minggu|jam)\b/gi, (_match, count: string, unit: string) => {
    const n = count.replace(/\s+/g, "");
    const singular = /^\d+$/.test(n) && Number(n) === 1;
    const base = UNIT[unit.toLowerCase()] ?? unit;
    const word = base.charAt(0).toUpperCase() + base.slice(1);
    return `${n} ${word}${singular ? "" : "s"}`;
  });
  out = out.replace(/\b(\d+)\s*x\s*24\s*jam\b/gi, "$1x24 hours");
  for (const [pattern, replacement] of PHRASES) out = out.replace(pattern, replacement as string);
  return out.replace(/\s{2,}/g, " ").trim();
}
