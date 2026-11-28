// src/lib/product-copy/finalize.ts — Rapikan salinan akhir sebelum dikirim ke
// pembeli (web PDP, bot, pesan kredensial), untuk SEMUA sumber salinan
// (admin, kurasi Axvara, teks pemasok).
//
// 1. Pernyataan cakupan garansi murni di Detail paket / Proses pindah ke
//    Garansi; disclaimer murni di Garansi pindah ke Aturan pakai.
// 2. Baris yang persis sama (kunci ternormalisasi) tampil sekali, dengan
//    urutan prioritas paket, proses, aturan, garansi, lalu cara aktivasi,
//    lalu catatan. Baris mirip (bukan persis) tidak disentuh di sini.
//
// Murni; ID tetap byte-identik kecuali baris yang memang dipindah/digandakan.
import { buildSections, type ActivationGroup, type CopySectionKind, type VariantCopy } from "./format";
import { copyLineKey, isUsageDisclaimerLine, isWarrantyCoverageLine } from "./lines";

function regroupSections(copy: VariantCopy): Partial<Record<CopySectionKind, string[]>> {
  const out: Partial<Record<CopySectionKind, string[]>> = {};
  const movedToGaransi: string[] = [];
  const movedToAturan: string[] = [];
  for (const section of copy.sections) {
    for (const item of section.items) {
      if ((section.kind === "paket" || section.kind === "proses") && isWarrantyCoverageLine(item)) {
        movedToGaransi.push(item);
      } else if (section.kind === "garansi" && isUsageDisclaimerLine(item)) {
        movedToAturan.push(item);
      } else {
        (out[section.kind] ??= []).push(item);
      }
    }
  }
  if (movedToGaransi.length) out.garansi = [...movedToGaransi, ...(out.garansi ?? [])];
  if (movedToAturan.length) out.aturan = [...(out.aturan ?? []), ...movedToAturan];
  return out;
}

// Judul kelompok aktivasi yang sebenarnya blok ketentuan ("Ketentuan:",
// "Terms:", "Syarat & Ketentuan", "Rules") — isinya S&K, bukan langkah.
const TERMS_GROUP_TITLE = /^\s*(?:syarat(?:\s*(?:&|dan)\s*ketentuan)?|ketentuan|s\s*&\s*k|terms(?:\s*(?:&|and)\s*conditions)?|rules|aturan(?:\s*pakai)?)\s*:?\s*$/i;

/** Pindahkan kelompok aktivasi berjudul ketentuan ke bagian S&K. */
function liftTermsGroups(copy: VariantCopy): VariantCopy {
  const lifted = copy.activation.filter((group) => group.title && TERMS_GROUP_TITLE.test(group.title));
  if (!lifted.length) return copy;
  const extraGaransi: string[] = [];
  const extraAturan: string[] = [];
  for (const group of lifted) {
    for (const step of group.steps) (isWarrantyCoverageLine(step) ? extraGaransi : extraAturan).push(step);
  }
  const sections = copy.sections.map((section) => ({ ...section, items: [...section.items] }));
  const push = (kind: CopySectionKind, items: string[]) => {
    if (!items.length) return;
    const existing = sections.find((section) => section.kind === kind);
    if (existing) existing.items.push(...items);
    else sections.push({ kind, items });
  };
  push("aturan", extraAturan);
  push("garansi", extraGaransi);
  return { ...copy, sections, activation: copy.activation.filter((group) => !lifted.includes(group)) };
}

export function finalizeVariantCopy(input: VariantCopy | null): VariantCopy | null {
  if (!input) return input;
  const copy = liftTermsGroups(input);
  const seen = new Set<string>();
  const fresh = (text: string) => {
    const key = copyLineKey(text);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  const buckets = regroupSections(copy);
  const deduped: Partial<Record<CopySectionKind, string[]>> = {};
  for (const kind of ["paket", "proses", "aturan", "garansi"] as const) {
    const items = (buckets[kind] ?? []).filter(fresh);
    if (items.length) deduped[kind] = items;
  }

  // Langkah yang sama di dua kelompok aktivasi tetap sah (mis. "Masukkan email"
  // di login HP dan browser); hanya baris yang sudah tampil di bagian S&K
  // yang disaring dari aktivasi.
  const sectionKeys = new Set(seen);
  const activation: ActivationGroup[] = [];
  const activationKeys = new Set<string>();
  for (const group of copy.activation) {
    const steps = group.steps.filter((step) => {
      const key = copyLineKey(step);
      if (!key || sectionKeys.has(key)) return false;
      activationKeys.add(key);
      return true;
    });
    if (steps.length) activation.push({ title: group.title, steps });
  }
  for (const key of activationKeys) seen.add(key);
  const notes = copy.notes.filter(fresh);

  return { source: copy.source, sections: buildSections(deduped), activation, notes };
}
