// src/lib/product-copy/lines.ts — Predikat baris salinan produk (murni, tanpa
// impor runtime): kunci duplikat, deteksi pernyataan garansi/disclaimer, blok
// "Terms:" di teks aktivasi, dan kemiripan baris untuk ringkasan Telegram.
//
// Dipakai format.ts (klasifikasi pemasok), finalize.ts (bagian + duplikat di
// resolveVariantCopyDetailed) dan handlers/catalog.ts (Baca sebelum bayar).
// Aman untuk browser/server/workerd; deterministik, tanpa tebakan acak.

const BULLET_OR_NUMBER = /^(?:[-–—•·*▪✓✔]+\s*|\d{1,2}[.)]\s+)/u;

/** Kunci duplikat persis: huruf kecil, tanpa bullet/nomor/tanda baca. */
export function copyLineKey(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[​-‏‪-‮⁠-⁤﻿]/g, "")
    .trim()
    .replace(BULLET_OR_NUMBER, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// ---- Pernyataan garansi murni (cakupan) ----

const WARRANTY_WORD = /garansi|bergaransi|warrant(?:y|ied)/i;
// Kata yang boleh menyertai pernyataan cakupan murni. Apa pun di luar daftar
// ini (tanpa/tidak/bila/klaim/hubungi/nama produk, dst.) berarti baris itu
// bukan pernyataan cakupan murni dan tidak dipindah.
const COVERAGE_FILLER = new Set([
  "akun", "produk", "legal", "resmi", "official", "dan", "serta", "and", "with", "full", "penuh", "lengkap",
  "selama", "sampai", "hingga", "masa", "aktif", "durasi", "active", "period", "until", "ends", "habis",
  "hari", "jam", "minggu", "bulan", "tahun", "day", "days", "hour", "hours", "week", "weeks", "month", "months",
  "year", "years", "the", "account", "product", "of", "for", "a", "berlaku", "valid", "x",
  "garansi", "bergaransi", "warranty", "warranted",
]);

/**
 * Pernyataan cakupan garansi murni ("Legal dan bergaransi", "Garansi penuh",
 * "Garansi: 2 Hari", "Full warranty 1 month"). Baris campuran
 * ("Akun YouTube dari admin, private, garansi 25 hari"), syarat/pengecualian
 * ("garansi hangus bila…", "tanpa garansi") dan jalur klaim BUKAN cakupan murni.
 */
export function isWarrantyCoverageLine(text: string): boolean {
  if (!WARRANTY_WORD.test(text)) return false;
  const tokens = text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (!tokens.length || tokens.length > 10) return false;
  return tokens.every((token) => COVERAGE_FILLER.has(token) || /^\d+$/.test(token));
}

// ---- Disclaimer pemakaian (bukan garansi) ----

// Pernyataan tanggung jawab / risiko / batas perangkat tanpa makna garansi.
const DISCLAIMER_RE = new RegExp(
  [
    "di\\s*luar\\s+tanggung\\s+jawab",
    "bukan\\s+tanggung\\s+jawab",
    "tidak\\s+bertanggung\\s+jawab",
    "tidak\\s+menanggung",
    "outside\\s+(?:of\\s+)?our\\s+responsibility",
    "not\\s+(?:responsible|liable)",
    "(?:pahami|paham|understand)\\s+(?:the\\s+)?(?:risiko|resiko|risks?)",
    "at\\s+your\\s+own\\s+risk",
    "^only\\s+(?:\\d+|one)\\s+devices?\\b",
    "^hanya\\s+\\d+\\s+(?:device|perangkat)\\b",
  ].join("|"),
  "i",
);
// Makna garansi/klaim/ganti/refund/bantuan: bukan disclaimer murni.
const WARRANTY_MEANING = /garansi|warrant|refund|klaim|claim|ganti\s+rugi|replace|diganti|hubungi|contact|lapor|report|dibantu|bantu(?:an)?\b|\bhelp\b|ditanggung|covered|berlaku|apply|applies/i;

/** Aturan pakai/disclaimer murni tanpa makna garansi, klaim, ganti atau refund. */
export function isUsageDisclaimerLine(text: string): boolean {
  return DISCLAIMER_RE.test(text.trim()) && !WARRANTY_MEANING.test(text);
}

// Garansi versi Inggris yang gugur ("No warranty if…", "Warranty void if…").
const EN_WARRANTY_VOID = /\b(?:no|without)\s+warranty\b|\bwarranty\s+(?:is\s+)?(?:void|voided|lost|forfeited|invalid)\b|\bvoids?\s+(?:the\s+|your\s+)?warranty\b/i;
const EN_WARRANTY = /\bwarrant(?:y|ied)\b/i;

/** Baris berbahasa Inggris berisi "warranty": gugur → aturan, selain itu → garansi; null = bukan baris warranty. */
export function classifyEnglishWarranty(text: string): "aturan" | "garansi" | null {
  if (!EN_WARRANTY.test(text)) return null;
  return EN_WARRANTY_VOID.test(text) ? "aturan" : "garansi";
}

// ---- Blok "Terms:" di dalam baris aktivasi ----

const INLINE_TERMS_RE = /(?:^|[\s.!?;])(?:terms?(?:\s*(?:&|and)\s*conditions)?|t\s*&\s*c|syarat(?:\s*(?:&|dan)\s*ketentuan)?|ketentuan|s\s*&\s*k|snk|rules?|peraturan)\s*:\s*(?=\S)/i;

/**
 * "…clear data Terms: 1. Watch on your own profile! 2. Full warranty" →
 * before "…clear data", items [Watch…, Full warranty]. null bila baris tidak
 * memuat judul ketentuan yang diikuti isi.
 */
export function splitInlineTerms(text: string): { before: string; items: string[] } | null {
  const match = INLINE_TERMS_RE.exec(text);
  if (!match) return null;
  // Tanda baca penutup kalimat sebelum judul tetap milik kalimat sebelumnya.
  const before = text.slice(0, match.index + (/^[.!?;]/.test(match[0]) ? 1 : 0)).trim();
  const rest = text.slice(match.index + match[0].length).trim();
  const items = rest
    .split(/\s+(?=\d{1,2}[.)]\s)/)
    .map((part) => part.replace(/^\d{1,2}[.)]\s*/, "").trim())
    .filter(Boolean);
  return items.length ? { before, items } : null;
}

// ---- Kemiripan baris (ringkasan Telegram) ----

const STOPWORDS = new Set(["for", "the", "of", "a", "an", "and", "untuk", "selama", "yang", "dan"]);
const NEGATION = new Set(["tanpa", "tidak", "bukan", "no", "not", "without", "dilarang", "jangan", "never", "non"]);

/** Token isi (tanpa stopword, unik) untuk membandingkan dua baris. */
export function contentTokens(text: string): Set<string> {
  return new Set(copyLineKey(text).split(" ").filter((token) => token && !STOPWORDS.has(token)));
}

function negations(tokens: Set<string>): string {
  return [...tokens].filter((token) => NEGATION.has(token)).sort().join(",");
}

/** Semua token `small` ada di `large`, dengan negasi yang sama. */
export function tokensSubset(small: Set<string>, large: Set<string>): boolean {
  if (!small.size) return false;
  for (const token of small) if (!large.has(token)) return false;
  return negations(small) === negations(large);
}

/**
 * Dua baris hampir sama: baris yang lebih pendek (≥3 token) minimal 80%
 * tokennya ada di baris lain, semua angka-nya ikut ada, dan negasinya sama.
 * Mengembalikan indeks baris yang lebih pendek (0 = a, 1 = b) atau null.
 */
export function nearDuplicateShorter(a: Set<string>, b: Set<string>): 0 | 1 | null {
  const [small, large, idx] = a.size <= b.size ? ([a, b, 0] as const) : ([b, a, 1] as const);
  if (small.size < 3) return null;
  let shared = 0;
  for (const token of small) {
    if (large.has(token)) shared += 1;
    else if (/\d/.test(token)) return null;
  }
  if (shared / small.size < 0.8) return null;
  if (negations(small) !== negations(large)) return null;
  return idx;
}
