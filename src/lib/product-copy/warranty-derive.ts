// src/lib/product-copy/warranty-derive.ts — Badge garansi turunan dari teks S&K.
//
// Masalah (28 Nov 2026): ratusan varian live menulis garansinya hanya di S&K
// ("Legal dan bergaransi", "GARANSI 20 HARI") sedangkan kolom terstruktur
// warranty_type/warranty_label kosong, sehingga badge garansi tidak tampil di
// chip varian web maupun bot. Modul ini MENURUNKAN badge untuk tampilan saja
// (tanpa tulis DB; snapshot pesanan tidak berubah) dan hanya bila kolom
// terstruktur kosong. Murni, tanpa impor runtime: aman untuk server/browser.
//
// Hanya salinan ID yang dipakai (bagian garansi + baris cakupan garansi murni
// di paket/proses). Aturan konservatif: ragu → null (tanpa badge), bukan
// menebak jaminan yang belum tentu ada.
import type { VariantCopy } from "./format";
import { isWarrantyCoverageLine } from "./lines";

export type DerivedWarranty = {
  warranty_type: "limited" | "full" | "custom";
  warranty_value: number | null;
  warranty_unit: "day" | "month" | "year" | null;
  warranty_label: string | null;
};

export type DerivedWarrantyReason = "derived" | "no_signal" | "unconditional_no_warranty" | "conflict" | "multiple_durations";

export type DerivedWarrantyDetail = {
  warranty: DerivedWarranty | null;
  reason: DerivedWarrantyReason;
  /** Baris garansi yang dipakai/dipertimbangkan (untuk pratinjau/audit). */
  lines: string[];
};

const BACKFREE_LABEL = "Garansi Backfree";
const PLAIN_LABEL = "Bergaransi";

// Baris waktu proses/klaim bukan jaminan ("Klaim diproses 1x24 jam").
const PROCESS_LINE = /\b(?:proses|diproses|memproses|klaim|claim|estimasi|pengerjaan|sla)\b|\b\d+\s*x\s*24\b|\bjam\b|\bhours?\b/;
// Syarat/ruang lingkup: baris dengan kata ini bukan pernyataan tanpa-syarat.
const CONDITION = /\b(?:jika|bila|apabila|kecuali|kalau|kalo|if|unless|ketika|saat|untuk|terhadap|selain|akibat|karena|setelah|selama\s+tidak|di\s*luar)\b/;
const NEGATED_WARRANTY = /\b(?:tanpa|tidak\s+ada|tdk\s+ada|ga\s+ada|gak\s+ada|nggak\s+ada|tidak|tdk|bukan|belum|non|no)[\s-]+(?:\w+\s+)?(?:ber)?(?:garansi|warranty)\b|\bgaransi\s+(?:tidak\s+(?:berlaku|ada)|nihil)\b/;
const VOIDED = /\bgaransi\s+(?:\S+\s+){0,2}(?:hangus|batal|gugur|void|hilang)\b/;
const BACKFREE_TOKEN = /\b(?:back\s*free|backfree|bf)\b/;
const FILLER = "(?:(?:akun|produk|berlaku|selama|full|penuh|legal|resmi|aktif|dari|admin|nya|penggantian|pengganti)\\s+){0,3}";
const UNIT_RE = "hari|bulan|tahun|minggu";
const DURATION_A = new RegExp(`\\b(?:garansi|warranty)\\s*:?\\s+${FILLER}(\\d+)\\s*(${UNIT_RE})\\b(?!\\s*-\\s*\\d)`);
const DURATION_B = new RegExp(`(?<![\\d-]\\s?)\\b(\\d+)\\s*(${UNIT_RE})\\s+(?:full\\s+|penuh\\s+)?garansi\\b`);
const FULL_WORD = /\b(?:full|penuh)\b/;
const FULL_PLAIN = /\b(?:garansi\s+(?:full|penuh)|full\s+garansi|bergaransi\s+(?:full|penuh)|(?:ber)?garansi\s+(?:berlaku\s+)?(?:selama|sampai|hingga)\s+(?:masa\s+aktif|durasi))\b/;
const PLAIN = /\bbergaransi\b/;

type Duration = { value: number; unit: "day" | "month" | "year" };

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function toDuration(count: string, unit: string): Duration | null {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (unit === "hari") return { value: n, unit: "day" };
  if (unit === "minggu") return { value: n * 7, unit: "day" };
  if (unit === "bulan") return { value: n, unit: "month" };
  return { value: n, unit: "year" };
}

/** Baris yang boleh dipertimbangkan: bagian garansi + cakupan garansi murni di paket/proses. */
export function warrantyLinesOf(copy: VariantCopy | null | undefined): string[] {
  if (!copy) return [];
  const out: string[] = [];
  for (const section of copy.sections) {
    for (const item of section.items) {
      if (section.kind === "garansi" || ((section.kind === "paket" || section.kind === "proses") && isWarrantyCoverageLine(item))) out.push(item);
    }
  }
  return out;
}

export function deriveWarrantyDetailed(copy: VariantCopy | null | undefined): DerivedWarrantyDetail {
  const lines = warrantyLinesOf(copy);
  const durations = new Map<string, { duration: Duration; full: boolean }>();
  let noWarranty = false;
  let backfree = false;
  let fullPlain = false;
  let plain = false;
  const used: string[] = [];

  for (const original of lines) {
    const line = normalize(original);
    if (!/garansi|warranty/.test(line)) continue;
    if (PROCESS_LINE.test(line)) continue;
    const conditional = CONDITION.test(line);
    if (NEGATED_WARRANTY.test(line)) {
      if (!conditional) { noWarranty = true; used.push(original); }
      continue;
    }
    if (BACKFREE_TOKEN.test(line)) {
      // Garansi yang terikat backfree selalu bersyarat: label khusus, bukan durasi.
      backfree = true;
      used.push(original);
      continue;
    }
    const m = DURATION_A.exec(line) ?? DURATION_B.exec(line);
    const duration = m ? toDuration(m[1], m[2]) : null;
    if (duration) {
      const key = `${duration.value}:${duration.unit}`;
      const full = FULL_WORD.test(line);
      const prev = durations.get(key);
      durations.set(key, { duration, full: full || (prev?.full ?? false) });
      used.push(original);
      continue;
    }
    if (VOIDED.test(line)) continue;
    if (FULL_PLAIN.test(line)) { fullPlain = true; used.push(original); continue; }
    if (PLAIN.test(line) && !conditional) { plain = true; used.push(original); }
  }

  const positive = durations.size > 0 || fullPlain || plain;
  if (backfree && positive) return { warranty: null, reason: "conflict", lines: used };
  if (noWarranty) return { warranty: null, reason: "unconditional_no_warranty", lines: used };
  if (backfree) {
    return { warranty: { warranty_type: "custom", warranty_value: null, warranty_unit: null, warranty_label: BACKFREE_LABEL }, reason: "derived", lines: used };
  }
  if (durations.size > 1) return { warranty: null, reason: "multiple_durations", lines: used };
  if (durations.size === 1) {
    const { duration, full } = [...durations.values()][0];
    return {
      warranty: { warranty_type: full ? "full" : "limited", warranty_value: duration.value, warranty_unit: duration.unit, warranty_label: null },
      reason: "derived",
      lines: used,
    };
  }
  if (fullPlain) {
    return { warranty: { warranty_type: "full", warranty_value: null, warranty_unit: null, warranty_label: null }, reason: "derived", lines: used };
  }
  if (plain) {
    return { warranty: { warranty_type: "custom", warranty_value: null, warranty_unit: null, warranty_label: PLAIN_LABEL }, reason: "derived", lines: used };
  }
  return { warranty: null, reason: "no_signal", lines: used };
}

/** Garansi turunan dari salinan ID; null = tanpa badge. */
export function deriveWarrantyFromCopy(copy: VariantCopy | null): DerivedWarranty | null {
  return deriveWarrantyDetailed(copy).warranty;
}

type WarrantyFields = {
  warranty_type?: string | null;
  warranty_value?: number | null;
  warranty_unit?: string | null;
  warranty_label?: string | null;
};

/** Kolom garansi terstruktur kosong: tipe none/NULL DAN label kosong. */
export function hasEmptyStructuredWarranty(v: WarrantyFields): boolean {
  const type = v.warranty_type ?? "none";
  return (type === "none" || type === "") && !(v.warranty_label ?? "").trim();
}

export type EffectiveWarranty = {
  warranty_type: string;
  warranty_value: number | null;
  warranty_unit: string | null;
  warranty_label: string | null;
  warranty_derived: boolean;
};

/**
 * Satu-satunya jalur garansi tampilan pembeli (web + bot). Memakai kolom
 * terstruktur bila ada; bila kosong, turunkan dari salinan ID. Admin/supplier
 * yang mengisi label (bahkan "No Garansi") atau tipe selain none TIDAK pernah
 * ditimpa. Hanya tampilan: jangan dipakai untuk snapshot pesanan.
 */
export function effectiveWarranty(v: WarrantyFields, idCopy: VariantCopy | null | undefined): EffectiveWarranty {
  const base: EffectiveWarranty = {
    warranty_type: v.warranty_type ?? "none",
    warranty_value: v.warranty_value ?? null,
    warranty_unit: v.warranty_unit ?? null,
    warranty_label: v.warranty_label ?? null,
    warranty_derived: false,
  };
  if (!hasEmptyStructuredWarranty(v)) return base;
  const derived = deriveWarrantyFromCopy(idCopy ?? null);
  return derived ? { ...derived, warranty_derived: true } : base;
}
