// src/lib/product-copy/en-missing.ts — Varian yang S&K Inggrisnya belum ada.
//
// "Belum ada" = pembeli EN akan melihat teks yang identik dengan versi
// Indonesia: tidak ada suntingan EN admin dan kurasi EN tidak mengubah
// hasilnya (teks supplier mentah atau kurasi ID tanpa entri EN). Server-only
// (menarik data kurasi), dipakai daftar produk admin dan editor S&K.
import { parseAdminVariantCopy } from "./format";
import { resolveVariantCopyDetailed, type AdminCopyInput } from "./resolve";

export function isEnglishCopyMissing(
  terms: string | null | undefined,
  deliveryTerms: string | null | undefined,
  admin?: AdminCopyInput | null,
): boolean {
  if (admin && parseAdminVariantCopy(admin.termsEn, admin.activationEn) !== null) return false;
  // Bandingkan salinan otomatis kedua bahasa: suntingan ID admin tidak memengaruhi
  // apa yang dilihat pembeli EN selama suntingan EN belum diisi.
  const autoId = resolveVariantCopyDetailed(terms, deliveryTerms, null, "id").copy;
  // Terjemahan supplier disetujui memakai teks ID yang tampil ke pembeli ID,
  // jadi suntingan ID admin ikut diteruskan (suntingan EN sudah dicek di atas).
  const adminIdOnly = admin ? { terms: admin.terms, activation: admin.activation, fingerprint: null } : null;
  const autoEn = resolveVariantCopyDetailed(terms, deliveryTerms, adminIdOnly, "en").copy;
  if (!autoId && !autoEn) return admin ? parseAdminVariantCopy(admin.terms, admin.activation) !== null : false;
  return JSON.stringify(autoId) === JSON.stringify(autoEn);
}
