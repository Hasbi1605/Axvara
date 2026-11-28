// src/lib/product-copy/resolve.ts — Pilih salinan S&K + cara aktivasi per varian.
//
// Server-only (menarik data kurasi): dipanggil route /api/catalog, bukan
// catalog.ts, karena catalog.ts ikut diimpor komponen client.
//
// Urutan: suntingan admin (migrasi 0041) → kurasi di kode → teks WR dirapikan.
// Saat pemasok mengubah teksnya, suntingan admin tetap tampil ke pembeli
// (tidak jatuh ke teks mentah supplier), namun ditandai stale/changed agar
// admin meninjau ulang. Kurasi di kode tetap berhenti saat sidik jari berubah.
import { buyerDeliveryKind, hasAutomaticProcessing, supplierVariantOf, variantLabelDuration, type ProductDetail, type VariantSummary } from "@/lib/catalog";
import { CURATED_VARIANT_COPY, type CuratedVariantCopy } from "./curated";
import { CURATED_VARIANT_COPY_EN, type CuratedVariantCopyEn } from "./curated-en";
import type { Locale } from "@/lib/i18n/locale";
import { buildSections, parseAdminVariantCopy, serializeVariantCopy, supplierVariantCopy, type ActivationGroup, type VariantCopy } from "./format";
import { finalizeVariantCopy } from "./finalize";
import { sanitizeSupplierCopy, type SupplierLinkMap } from "./sanitize";
import { SUPPLIER_COPY_EN } from "./supplier-en";
import { effectiveWarranty } from "./warranty-derive";
import { copyTextKey, supplierFingerprint } from "./text";

const CURATED = new Map(CURATED_VARIANT_COPY.map((entry) => [entry.key, entry]));

export function curatedToCopy(entry: CuratedVariantCopy, locale: Locale = "id", english?: CuratedVariantCopyEn): VariantCopy {
  // EN memakai field Inggris bila ada; field yang belum diterjemahkan jatuh ke ID.
  const source = locale === "en" && english
    ? {
        paket: english.paket ?? entry.paket,
        proses: english.proses ?? entry.proses,
        aturan: english.aturan ?? entry.aturan,
        garansi: english.garansi ?? entry.garansi,
        langkah: english.langkah ?? entry.langkah,
        grupLangkah: english.grupLangkah ?? entry.grupLangkah,
        catatan: english.catatan ?? entry.catatan,
      }
    : entry;
  const activation: ActivationGroup[] = source.grupLangkah
    ? source.grupLangkah.map((group) => ({ title: group.judul, steps: [...group.langkah] }))
    : source.langkah?.length
      ? [{ title: null, steps: [...source.langkah] }]
      : [];
  return {
    source: "axvara",
    sections: buildSections({ paket: source.paket, proses: source.proses, aturan: source.aturan, garansi: source.garansi }),
    activation,
    notes: [...(source.catatan ?? [])],
  };
}

/** Kolom milik admin di product_variants (migrasi 0041). */
export type AdminCopyInput = {
  terms: string | null | undefined;
  activation: string | null | undefined;
  /** Sidik jari teks WR saat admin menyimpan ("" untuk varian non-WR). */
  fingerprint: string | null | undefined;
  termsEn?: string | null;
  activationEn?: string | null;
};

export type VariantCopyStatus = "admin" | "axvara" | "pemasok" | "none";

export type VariantCopyReviewKind = "changed" | "raw" | null;

export type VariantCopyResolution = {
  copy: VariantCopy | null;
  status: VariantCopyStatus;
  /** Ada suntingan admin, tapi WR sudah mengubah teksnya sejak disimpan. */
  adminStale: boolean;
  /** Salinan tanpa suntingan admin (kurasi atau teks WR dirapikan). */
  auto: VariantCopy | null;
  supplierKey: string;
  /**
   * Jenis tinjauan (16 November 2026): "changed" = teks supplier berubah sejak
   * suntingan/tanda tinjau admin; "raw" = teks supplier tampil apa adanya dan
   * belum ditandai oke; null = tidak perlu ditinjau.
   */
  reviewKind: VariantCopyReviewKind;
  /** Teks supplier apa adanya sudah cocok dengan sidik jari yang ditandai admin. */
  reviewed: boolean;
};

/**
 * Terjemahan EN yang disetujui owner untuk teks supplier mentah (28 Nov 2026).
 * Berlaku hanya bila tidak ada kurasi EN (salinan otomatis EN == ID) dan teks
 * ID yang dilihat pembeli ID persis sama dengan teks asal terjemahan; teks ID
 * berubah 1 karakter → null (pembeli EN jatuh ke teks ID, bukan aturan usang).
 * Sumber (`source`) mengikuti salinan ID agar sanitasi link supplier tetap jalan.
 */
function supplierTranslationFor(autoEn: VariantCopy | null, autoId: VariantCopy | null, adminId: VariantCopy | null): VariantCopy | null {
  const idCopy = adminId ?? autoId;
  if (!idCopy || !autoEn || JSON.stringify(autoEn) !== JSON.stringify(autoId)) return null;
  const { terms, activation } = serializeVariantCopy(idCopy);
  const key = copyTextKey(terms, activation);
  const entry = Object.hasOwn(SUPPLIER_COPY_EN, key) ? SUPPLIER_COPY_EN[key] : undefined;
  if (!entry) return null;
  const translated = finalizeVariantCopy(parseAdminVariantCopy(entry.terms, entry.activation));
  return translated ? { ...translated, source: idCopy.source } : null;
}

export function resolveVariantCopyDetailed(
  terms: string | null | undefined,
  deliveryTerms: string | null | undefined,
  admin?: AdminCopyInput | null,
  locale: Locale = "id",
): VariantCopyResolution {
  const supplierKey = supplierFingerprint(terms, deliveryTerms);
  const curated = supplierKey ? CURATED.get(supplierKey) : undefined;
  // Semua sumber (kurasi, pemasok, admin) melewati finalizeVariantCopy: garansi/
  // aturan yang salah tempat dipindah dan baris persis sama tampil sekali.
  const autoFor = (forLocale: Locale) => !supplierKey
    ? null
    : finalizeVariantCopy(curated
      ? curatedToCopy(curated, forLocale, CURATED_VARIANT_COPY_EN[curated.key])
      : supplierVariantCopy(terms, deliveryTerms));
  const auto = autoFor(locale);
  const adminCopy = admin ? finalizeVariantCopy(parseAdminVariantCopy(admin.terms, admin.activation)) : null;
  const adminCopyEn = admin ? finalizeVariantCopy(parseAdminVariantCopy(admin.termsEn, admin.activationEn)) : null;
  const fingerprint = admin?.fingerprint ?? "";
  const hasAdmin = adminCopy !== null;
  const hasAdminEn = adminCopyEn !== null;
  const noOverride = !hasAdmin && !hasAdminEn;
  const adminFresh = !noOverride && fingerprint === supplierKey;
  const adminStale = !noOverride && !adminFresh;
  // Suntingan admin tetap tampil walau sidik jari supplier berubah. EN memakai
  // suntingan EN bila diisi, TANPA bergantung pada override ID (audit AU-H2-7):
  // dulu `hasAdmin ? … : auto` membuat EN-only tak pernah terlihat pembeli EN.
  const copy = locale === "en"
    ? (hasAdminEn ? adminCopyEn : supplierTranslationFor(auto, autoFor("id"), hasAdmin ? adminCopy : null) ?? auto)
    : (hasAdmin ? adminCopy : auto);
  const localeOverride = locale === "en" ? hasAdminEn : hasAdmin;
  const status: VariantCopyStatus = localeOverride
    ? "admin"
    : auto ? auto.source : "none";
  // Bahasa tampilan tidak mengubah status tinjauan. Simpan override di salah
  // satu bahasa mencatat sidik jari; `reviewed` khusus tanda tanpa override.
  const idStatus: VariantCopyStatus = hasAdmin ? "admin" : auto ? auto.source : "none";
  const reviewed = noOverride && fingerprint !== "" && fingerprint === supplierKey && idStatus === "pemasok";
  let reviewKind: VariantCopyReviewKind = null;
  if (adminStale || (noOverride && fingerprint !== "" && fingerprint !== supplierKey && idStatus === "pemasok")) reviewKind = "changed";
  else if (idStatus === "pemasok" && !reviewed && !adminFresh) reviewKind = "raw";
  return { copy, status, adminStale, auto, supplierKey, reviewKind, reviewed };
}

export function resolveVariantCopy(
  terms: string | null | undefined,
  deliveryTerms: string | null | undefined,
  admin?: AdminCopyInput | null,
  locale: Locale = "id",
): VariantCopy | null {
  return resolveVariantCopyDetailed(terms, deliveryTerms, admin, locale).copy;
}

/** Varian yang perlu ditinjau admin: teks supplier mentah belum ditandai oke,
 * atau supplier mengubah teks sejak suntingan/tanda tinjau terakhir. */
export function needsCopyReview(resolution: VariantCopyResolution): boolean {
  return resolution.reviewKind !== null;
}

export function adminCopyOf(variant: Pick<VariantSummary, "admin_terms" | "admin_activation" | "admin_copy_fingerprint" | "admin_terms_en" | "admin_activation_en">): AdminCopyInput {
  return { terms: variant.admin_terms, activation: variant.admin_activation, fingerprint: variant.admin_copy_fingerprint, termsEn: variant.admin_terms_en, activationEn: variant.admin_activation_en };
}

export type StorefrontVariant = ReturnType<typeof publicVariant>;
export type StorefrontProductDetail = Omit<ProductDetail, "variants"> & { variants: StorefrontVariant[] };

function publicVariant(v: VariantSummary, links?: SupplierLinkMap) {
  const admin = adminCopyOf(v);
  const copy = resolveVariantCopy(v.terms, v.delivery_terms, admin, "id");
  const copyEn = resolveVariantCopy(v.terms, v.delivery_terms, admin, "en");
  const supplier = supplierVariantOf(v);
  const deliveryKind = buyerDeliveryKind(v);
  // Badge garansi: kolom terstruktur bila ada; kosong → turunan dari S&K ID
  // (tampilan saja, tanpa tulis DB; snapshot pesanan tetap dari kolom).
  const warranty = effectiveWarranty(v, copy);
  // Allowlist: jangan spread baris varian; kolom supplier baru tetap server-only.
  return {
    id: v.id,
    product_id: v.product_id,
    label: v.label,
    label_duration: variantLabelDuration(v),
    warranty_type: warranty.warranty_type,
    warranty_value: warranty.warranty_value,
    warranty_unit: warranty.warranty_unit,
    warranty_label: warranty.warranty_label,
    ...(warranty.warranty_derived ? { warranty_derived: true as const } : {}),
    price: v.price,
    compare_price: v.compare_price,
    stock: v.stock,
    min_qty: v.min_qty,
    max_qty: v.max_qty,
    buyer_field_key: v.buyer_field_key,
    ...(v.custom_buyer_fields ? { custom_buyer_fields: v.custom_buyer_fields } : {}),
    ...(v.pixelverif_input ? { pixelverif_input: true as const } : {}),
    fulfillment_mode: v.fulfillment_mode,
    is_active: v.is_active,
    bulk_pricing_enabled: v.bulk_pricing_enabled,
    bulk_pricing_tiers: v.bulk_pricing_tiers,
    bulk_pricing_invalid: v.bulk_pricing_invalid,
    inventory_available: v.inventory_available,
    // Placeholder lama; isi hanya dikirim melalui copy/copy_en.
    terms: null,
    delivery_terms: null,
    supplier_variant: supplier !== null,
    delivery_kind: deliveryKind,
    ...(supplier === "wr" && deliveryKind === "queued" ? { queue_has_eta: true } : {}),
    ...(hasAutomaticProcessing(v) ? { automatic_processing: true } : {}),
    ...(v.automatic_delivery ? { automatic_delivery: true } : {}),
    copy: links ? sanitizeSupplierCopy(copy, links) : copy,
    copy_en: links ? sanitizeSupplierCopy(copyEn, links) : copyEn,
  };
}

/**
 * Detail produk untuk storefront: teks mentah (WR & admin) diganti salinan
 * siap tampil. Kedua locale dikirim sekaligus agar cache publik `/api/catalog`
 * tidak bergantung cookie; klien memilih `copy_en` saat EN.
 * Salinan bersumber "pemasok" ikut disanitasi memakai link aktif.
 *
 * Penanda pengiriman dan durasi label hanya membawa perilaku pembeli,
 * bukan identitas atau konfigurasi internal supplier (AU-C1-1).
 */
export function withVariantCopy(detail: ProductDetail, links?: SupplierLinkMap): StorefrontProductDetail {
  return {
    ...detail,
    variants: detail.variants.map((variant) => publicVariant(variant, links)),
  };
}
