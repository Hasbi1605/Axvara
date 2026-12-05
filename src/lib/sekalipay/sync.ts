// src/lib/sekalipay/sync.ts — Sync engine Sekalipay → Axvara (supplier kedua).
//
// STRATEGI (keputusan owner 2026-09-30): SK paralel dengan WR, BUKAN failover
// otomatis. Produk yang tampil dipilih manual (Netflix WR vs Netflix SK =
// dua baris katalog berbeda, admin yang mengaktifkan salah satu).
//
// Kontrak kepemilikan (cermin migrasi WR 0030 + revisi 2026-11-18):
//   SK    : stok, harga modal, label varian (hanya bila belum dikustomisasi
//           admin — masih NULL/kosong atau sama dengan sk_variant_name lama),
//           seller_note, order_process.
//   Admin : nama produk, slug, label varian kustom, foto, badge, sort_order,
//           is_active, markup, tampil/tidak.
// Sync TIDAK PERNAH menulis: sold_count, admin_* copy, require_email,
// min_qty, fulfillment_mode non-SK.
//
// Fase 1: hanya varian `order_process=auto` kategori Aplikasi Premium yang
// dibuatkan pasangan katalog. Varian manual/h2h/smm/vip dicatat di registry
// (sk_variants) tapi TANPA pasangan katalog — dibuka bertahap fase 2+.
//
  // Budget-aware (pola WR sync.ts): maxStatements + cursor + timeBudgetMs +
  // zero-missing hanya setelah sweep penuh tervalidasi dalam run ini.
  //
  // SCOPE FETCH (2026-09-30): selalu `category=Aplikasi Premium` (+ delta
  // `updated_since` saat cron). Full all-kategori 4,3MB/11–29 dtk = timeout
  // BERULANG (6x sk_request_timeout + 1x Heroku 503); premium-only 99 varian /
  // 93KB / ~3,6 dtk, premium+delta 104 varian / 95KB / ~7 dtk. Cursor +
// zero-missing berlaku dalam scope premium (bukan all-kategori).

import { createDatabaseAccess, QueryBudgetExceeded, type DatabaseAccess } from "@/lib/db-access";
import { supplierSlug } from "@/lib/supplier/slug";
import {
  fetchSkItems,
  fetchSkCatalogSlice,
  type SkCatalogSlice,
  isSkSyncEnabled,
  SK_SYNC_CATEGORY,
  type SkCategory,
  type SkVariant,
} from "./client";

export type SkSyncResult = {
  /** Produk unik (sk_product_id) yang disentuh run ini — cermin WR products_synced. */
  total: number;
  synced: number;
  skippedNonAuto: number;
  newProducts: number;
  newVariants: number;
  /** Varian yang pasangan katalognya di-refresh — cermin WR variants_synced. */
  variantsSynced: number;
  stockChanges: number;
  priceChanges: number;
  /** Varian kategori luar scope yang dilewati total (tidak dibaca/ditulis). */
  skippedOutOfScope: number;
  errors: string[];
  durationMs: number;
  budgetYielded: boolean;
  snapshotComplete: boolean;
};

export const COST_PER_SK_PRODUCT_SYNC = 3;
export const COST_PER_SK_VARIANT_SYNC = 2;
// Fase 1 sempit (1 kategori premium): 24 produk/run cukup; cursor fallback.
export const SK_SYNC_PRODUCTS_PER_RUN = 24;
export const SK_SYNC_CATALOG_BUDGET_EXTRA = 400;
export const SK_SYNC_MIN_PRODUCTS_GUARD = 1;
export const SK_SYNC_CHECKPOINT_EVERY = 8;

type Row = Record<string, unknown>;

/**
 * Satu statement tulis yang SUDAH terikat parameternya tapi BELUM dikirim
 * (cermin WR 2026-09-22 — akar "sweep lambat" BUKAN kerja database, melainkan
 * JUMLAH round-trip berurutan ke D1 primary SIN ~197 ms/query).
 *
 * Dengan merencanakan tulis lebih dulu, seluruh tulis satu PRODUK dikirim
 * sebagai SATU `batch()` = 1 perjalanan jaringan, bukan 4–7 query berurutan.
 */
type SkSqlWrite = {
  sql: string;
  params: unknown[];
  /** Tulis yang boleh gagal diam-diam (dulu `.catch()` di jalur berurutan). */
  optional?: boolean;
  /** True bila tulis mengubah kolom yang tampil di katalog publik. */
  catalogDisplay?: boolean;
};

/**
 * Kirim sekumpulan tulis. Cakupan SENGAJA per produk, bukan per sweep:
 * `batch()` adalah transaksi — satu produk bermasalah tidak boleh
 * membatalkan produk lain (cermin WR runWrites).
 */
async function runSkWrites(writes: SkSqlWrite[], db: DatabaseAccess): Promise<boolean> {
  if (!writes.length) return false;
  const d1 = db.d1;
  if (d1 && writes.length > 1) {
    try {
      const results = await d1.batch(writes.map((write) => d1.prepare(write.sql).bind(...write.params)));
      return writes.some((write, idx) => write.catalogDisplay && Number(results?.[idx]?.meta?.changes ?? 0) > 0);
    } catch (error) {
      if (error instanceof QueryBudgetExceeded || !writes.some((w) => w.optional)) {
        throw error;
      }
      /* turun ke jalur berurutan di bawah hanya untuk mengisolasi tulis optional */
    }
  }
  let catalogChanged = false;
  for (const write of writes) {
    let res: { changes?: number } = { changes: 0 };
    if (write.optional) {
      res = await db.execRun(write.sql, ...write.params).catch(() => ({ changes: 0 }));
    } else {
      res = await db.execRun(write.sql, ...write.params);
    }
    if (write.catalogDisplay && Number(res?.changes ?? 0) > 0) catalogChanged = true;
  }
  return catalogChanged;
}

/** `?,?,?` sebanyak n. */
function skPlaceholders(count: number): string {
  return new Array(count).fill("?").join(",");
}

/** D1 menolak query dengan >100 bound parameter, jadi prefetch dipotong. */
const SK_PREFETCH_PARAM_CHUNK = 50;

function skChunked<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Hanya varian auto yang dibuatkan katalog di fase 1. */
export function isSkAutoVariant(variant: Pick<SkVariant, "order_process">): boolean {
  return String(variant?.order_process || "") === "auto";
}

/**
 * Rencanakan tulis registry untuk satu varian SK TANPA menyentuh D1 (cermin
 * WR planExistingVariantWrites). Baris `existing` disuplai dari prefetch
 * massal, jadi jalur terpanas (sweep normal tanpa perubahan) nol round-trip
 * baca sampai `runSkWrites` mengirimnya sebagai batch per produk.
 *
 * Guard kuota D1 (cermin WR 2026-09-20): UPDATE memakai pembanding null-safe
 * `IS NOT` sehingga baris yang benar-benar sama TIDAK ditulis ulang —
 * `last_synced_at` tidak dibaca kode mana pun, jadi menyegarkannya sendirian
 * hanya membakar kuota tulis (puncak WR 28.518/hari = 28,5% kuota Free 100k).
 */
function planSkRegistryWrite(
  row: SkFlatVariant,
  existing: Row | undefined,
  sellPrice: number,
  skDescription: string | null,
  skSellerNote: string | null,
  skRequiredFields: string | null,
  skValidation: string | null,
  axvaraProductId: number,
  axvaraVariantId: number,
  now: string,
): SkSqlWrite {
  const variant = row.variant;
  const skVariantId = String(variant.id);
  const markupPercent = existing?.markup_percent != null ? Number(existing.markup_percent) : defaultMarkupPercent();
  const markupFixed = existing?.markup_fixed != null ? Number(existing.markup_fixed) : defaultMarkupFixed();
  const params = [
    String(row.productId),
    row.productName,
    row.categoryName || null,
    variant.name,
    Number(variant.price),
    Number(variant.stock),
    String(variant.order_process || ""),
    skSellerNote,
    skDescription,
    Number(variant.min_order ?? 1) || 1,
    typeof variant.status === "string" ? variant.status : null,
    skRequiredFields,
    skValidation,
    axvaraProductId > 0 ? axvaraProductId : null,
    axvaraVariantId > 0 ? axvaraVariantId : null,
    markupPercent,
    markupFixed,
    sellPrice,
    now,
  ];
  if (!existing) {
    return {
      sql: `INSERT INTO sk_products
        (sk_variant_id, sk_product_id, sk_product_name, sk_category, sk_variant_name,
         sk_price, sk_stock, sk_order_process, sk_seller_note, sk_description,
         sk_min_order, sk_status, sk_required_fields, sk_validation,
         axvara_product_id, axvara_variant_id, markup_percent, markup_fixed,
         axvara_sell_price, last_synced_at)
        VALUES (?, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [skVariantId, ...params],
    };
  }
  const targetProductId = axvaraProductId > 0 ? axvaraProductId : null;
  const targetVariantId = axvaraVariantId > 0 ? axvaraVariantId : null;
  return {
    sql: `UPDATE sk_products SET
        sk_product_id=?, sk_product_name=?, sk_category=?, sk_variant_name=?,
        sk_price=?, sk_stock=?, sk_order_process=?, sk_seller_note=?,
        sk_description=?, sk_min_order=?, sk_status=?, sk_required_fields=?,
        sk_validation=?,
        axvara_product_id=COALESCE(?, sk_products.axvara_product_id),
        axvara_variant_id=COALESCE(?, sk_products.axvara_variant_id),
        axvara_sell_price=?,
        last_synced_at=?, updated_at=?
      WHERE sk_variant_id=?
        -- Compare-and-set markup: sweep tidak pernah menulis markup (milik
        -- admin). Bila admin mengubah markup setelah sweep membaca baris ini,
        -- harga hasil markup basi dilewati; sweep berikutnya menghitung ulang.
        AND markup_percent IS ? AND markup_fixed IS ?
        AND (sk_product_id IS NOT ? OR sk_product_name IS NOT ?
             OR sk_category IS NOT ? OR sk_variant_name IS NOT ?
             OR sk_price IS NOT ? OR sk_stock IS NOT ?
             OR sk_order_process IS NOT ? OR sk_seller_note IS NOT ?
             OR sk_description IS NOT ? OR sk_min_order IS NOT ?
             OR sk_status IS NOT ? OR sk_required_fields IS NOT ?
             OR sk_validation IS NOT ?
             OR axvara_sell_price IS NOT ?
             OR (? IS NOT NULL AND axvara_product_id IS NOT ?)
             OR (? IS NOT NULL AND axvara_variant_id IS NOT ?))`,
    params: [
      ...params.slice(0, 15),
      sellPrice,
      now,
      now,
      skVariantId,
      markupPercent,
      markupFixed,
      ...params.slice(0, 13),
      sellPrice,
      targetProductId,
      targetProductId,
      targetVariantId,
      targetVariantId,
    ],
  };
}

/**
 * Rencanakan refresh harga/stok induk SK dari agregat varian aktif
 * (rumus identik WR: -1 bila ada varian aktif -1, else sum varian aktif >= 0).
 */
function planSkParentAggregateWrite(axvaraProductId: number): SkSqlWrite {
  return {
    sql: `UPDATE products
      SET price=COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id=? AND is_active=1),price),
          stock=CASE WHEN EXISTS(SELECT 1 FROM product_variants WHERE product_id=? AND is_active=1 AND stock=-1)
            THEN -1 ELSE COALESCE((SELECT SUM(CASE WHEN stock>0 THEN stock ELSE 0 END) FROM product_variants WHERE product_id=? AND is_active=1),0) END,
          updated_at=datetime('now')
      WHERE products.archived_at IS NULL AND id=?
        AND (price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id=? AND is_active=1),price)
             OR stock IS NOT CASE WHEN EXISTS(SELECT 1 FROM product_variants WHERE product_id=? AND is_active=1 AND stock=-1)
               THEN -1 ELSE COALESCE((SELECT SUM(CASE WHEN stock>0 THEN stock ELSE 0 END) FROM product_variants WHERE product_id=? AND is_active=1),0) END)`,
    params: new Array(7).fill(axvaraProductId),
  };
}

/** Sinkronkan stok & harga induk produk SK dari agregat varian aktif. */
export async function refreshSkParentAggregates(
  axvaraProductId: number,
  db: DatabaseAccess,
): Promise<void> {
  if (!(axvaraProductId > 0)) return;
  const write = planSkParentAggregateWrite(axvaraProductId);
  await db.execRun(write.sql, ...write.params);
}

async function refreshSkParentAggregatesForIds(
  productIds: Iterable<number>,
  db: DatabaseAccess,
): Promise<void> {
  const unique = [...new Set(Array.from(productIds).filter((id) => Number.isInteger(id) && id > 0))];
  if (!unique.length) return;
  for (const chunk of skChunked(unique, SK_PREFETCH_PARAM_CHUNK)) {
    await runSkWrites(chunk.map((id) => planSkParentAggregateWrite(id)), db);
  }
}

/**
 * Rencanakan refresh harga/stok pasangan katalog (cermin WR: hanya milik SK;
 * admin pegang foto/badge/sort/is_active/markup). Guard `IS NOT` agar tidak
 * ada tulis saat harga/stok/label sama — sweep baca-saja = nol tulis katalog.
 */
function planSkCatalogRefreshWrite(
  axvaraVariantId: number,
  axvaraProductId: number,
  sellPrice: number,
  stock: number,
  label: string,
  previousSupplierName: string | null = null,
  markupGuard: { skVariantId: string; percent: number; fixed: number } | null = null,
): SkSqlWrite[] {
  // Harga jual dihitung dari markup yang dibaca sweep. Bila admin mengubah
  // markup di antara baca dan tulis, jangan timpa harga baru dengan harga basi.
  const guardSql = markupGuard
    ? ` AND NOT EXISTS(SELECT 1 FROM sk_products mg WHERE mg.sk_variant_id=?
          AND (mg.markup_percent IS NOT ? OR mg.markup_fixed IS NOT ?))`
    : "";
  const guardParams = markupGuard ? [markupGuard.skVariantId, markupGuard.percent, markupGuard.fixed] : [];
  return [
    {
      // compare_price milik admin (ownership WR/SK): jangan tulis — tapi harga
      // jual baru yang menyamai/melampaui coret lama DITOLAK CHECK
      // (compare_price > price) sehingga rollback SELURUH batch produk
      // (insiden Alight/Viu 2026-10-06). NULL-kan coret basi agar harga jual
      // otoritatif selalu tembus — katalog menimpa sync yang menimpa admin.
      // label varian milik admin bila sudah dikustomisasi: hanya timpa
      // saat NULL/kosong atau masih sama dengan sk_variant_name lama.
      sql: `UPDATE product_variants
            SET price=?,
                stock=?,
                label=CASE WHEN label IS NULL OR label='' OR label IS ? THEN ? ELSE label END,
                compare_price=CASE WHEN compare_price IS NOT NULL AND compare_price <= ? THEN NULL ELSE compare_price END,
                updated_at=datetime('now')
            WHERE EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=product_variants.product_id AND archive_parent.archived_at IS NULL)
              AND id=?${guardSql}
              AND (price IS NOT ? OR stock IS NOT ?
                   OR ((label IS NULL OR label='' OR label IS ?) AND label IS NOT ?)
                   OR (compare_price IS NOT NULL AND compare_price <= ?))`,
      params: [
        sellPrice,
        stock,
        previousSupplierName,
        label,
        sellPrice,
        axvaraVariantId,
        ...guardParams,
        sellPrice,
        stock,
        previousSupplierName,
        label,
        sellPrice,
      ],
      catalogDisplay: true,
    },
    planSkParentAggregateWrite(axvaraProductId),
  ];
}

function defaultMarkupPercent(): number {
  const raw = Number(process.env.SEKALIPAY_DEFAULT_MARKUP_PERCENT ?? 50);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 50;
}

function defaultMarkupFixed(): number {
  const raw = Number(process.env.SEKALIPAY_DEFAULT_MARKUP_FIXED ?? 0);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
}

function defaultCategoryId(): number {
  const raw = Number(process.env.SEKALIPAY_DEFAULT_CATEGORY_ID ?? 1);
  return Number.isInteger(raw) && raw > 0 ? raw : 1;
}

/** Harga jual = ceil(modal × (1 + %)) + fixed, kelipatan 500 (sama dengan WR). */
export function calculateSkSellPrice(modal: number, markupPercent: number, markupFixed: number): number {
  const base = Math.ceil(modal * (1 + markupPercent / 100)) + markupFixed;
  return Math.ceil(base / 500) * 500;
}

export function generateSkProductSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "produk-sk";
}

/** Map NAMA PRODUK SK → category_id Axvara (2026-09-30, selaras WR).
 *
 * KENAPA NAMA, BUKAN KATEGORI UPSTREAM: kategori SK selalu "Aplikasi Premium"
 * untuk seluruh scope fase 1 (36 produk campur streaming/desain/VPN/AI), jadi
 * map kategori upstream selalu jatuh ke default AI & Chatbot — persis bug
 * "semua SK di AI & Chatbot" yang dilaporkan owner. WR tidak kena ini karena
 * kategori WR beragam (AI/Streaming/Productivity/...).
 *
 * Aturan diselaraskan pola WR yang terbukti di produksi (48 produk WR hanya
 * "Domain Murah" di AI): streaming/musik/film → 2, AI/chatbot murni → 1,
 * SELAIN ITU → 3 Produktivitas & Office (bucket umum WR: Canva/CapCut/
 * ChatGPT/Claude/Gemini/Meitu/PicsArt/Remini/Scribd/Wink/Zoom semua di 3).
 * VPN → 6 (bukan bagian pola WR, tapi kategori Axvara yang benar).
 */
export function mapSkCategory(skProductName: string | null | undefined): number {
  const lowered = String(skProductName ?? "").trim().toLowerCase();
  // 2 Streaming & Hiburan: musik, film, series, anime, novel, stasiun TV.
  if (
    lowered.includes("netflix") || lowered.includes("viu") ||
    lowered.includes("vidio") || lowered.includes("wetv") ||
    lowered.includes("iqiyi") || lowered.includes("disney") ||
    lowered.includes("hotstar") || lowered.includes("hbo") ||
    lowered.includes("prime video") || lowered.includes("bstation") ||
    lowered.includes("loklok") || lowered.includes("youku") ||
    lowered.includes("vision+") || lowered.includes("vision plus") ||
    lowered.includes("youtube") || lowered.includes("spotify") ||
    lowered.includes("apple music") || lowered.includes("wattpad") ||
    lowered.includes("fizzo") ||
    lowered.includes("stream") || lowered.includes("musik") ||
    lowered.includes("film") || lowered.includes("movie") ||
    lowered.includes("drama") || lowered.includes("anime")
  ) return 2;
  // 1 AI & Chatbot murni: LLM + image-gen + coding AI (bukan editor media).
  if (
    lowered.includes("chatgpt") || lowered.includes("chat gpt") ||
    lowered.includes("claude") || lowered.includes("gemini") ||
    lowered.includes("grok") || lowered.includes("deepseek") ||
    lowered.includes("copilot") || lowered.includes("midjourney") ||
    lowered.includes("leonardo") || lowered.includes("suno") ||
    lowered.includes("perplexity") || lowered.includes("poe ") ||
    lowered === "poe" || lowered.includes("blackbox") ||
    lowered.includes("cursor") || lowered.includes("windsurf") ||
    lowered.includes("codeium") || lowered.includes("replit")
  ) return 1;
  // 6 Developer & Tools: VPN + jaringan + domain + dev tools.
  if (
    lowered.includes("vpn") || lowered.includes("nord") ||
    lowered.includes("express") || lowered.includes("surfshark") ||
    lowered.includes("hidemyass") || lowered.includes("proton") ||
    lowered.includes("tunnel") || lowered.includes("proxy") ||
    lowered.includes("domain") || lowered.includes("hosting") ||
    lowered.includes("github") || lowered.includes("gitbook")
  ) return 6;
  // 3 Produktivitas & Office (bucket umum WR): editor foto/video/desain,
  // office, meeting, belajar, utilitas — Canva/CapCut/Meitu/PicsArt/Remini/
  // Wink/Zoom/Duolingo/Getcontact/Ibis/Camscanner/Gsuite/Microsoft semua di 3.
  return 3;
}

/**
 * Cek exclusion via tabel sk_exclusions (cermin WR isExcluded): produk yang
 * cocok pola tidak dibuatkan pasangan katalog (registry tetap dicatat agar
 * keputusan terlihat di panel admin).
 */
export async function isSkExcluded(
  productName: string,
  db: DatabaseAccess,
  cachedRules?: { pattern: string; reason: string | null }[] | null,
): Promise<{ excluded: boolean; reason: string | null }> {
  const rules =
    cachedRules ??
    ((await db
      .queryAll(`SELECT pattern, reason FROM sk_exclusions`)
      .catch(() => [] as Row[])) as { pattern: string; reason: string | null }[]);
  const lowered = productName.toLowerCase();
  for (const rule of rules) {
    const pattern = String(rule.pattern || "").toLowerCase();
    const stripped = pattern.replace(/^%+|%+$/g, "");
    const startsWild = pattern.startsWith("%");
    const endsWild = pattern.endsWith("%");
    let matched = false;
    if (startsWild && endsWild) matched = lowered.includes(stripped);
    else if (startsWild) matched = lowered.endsWith(stripped);
    else if (endsWild) matched = lowered.startsWith(stripped);
    else matched = lowered === stripped;
    if (matched) {
      return { excluded: true, reason: rule.reason ? String(rule.reason) : null };
    }
  }
  return { excluded: false, reason: null };
}

/** Flatten respons GET /v1/item → daftar {category, product, variant}. */
export type SkFlatVariant = {
  categoryName: string;
  productId: number;
  productName: string;
  productImage: string | null;
  variant: SkVariant;
};

export function flattenSkItems(categories: SkCategory[]): SkFlatVariant[] {
  const out: SkFlatVariant[] = [];
  for (const cat of categories || []) {
    for (const product of cat?.products || []) {
      for (const variant of product?.variants || []) {
        if (variant?.id == null) continue;
        out.push({
          categoryName: String(cat?.name || ""),
          productId: Number(product?.id),
          productName: String(product?.name || ""),
          productImage: product?.image ? String(product.image) : null,
          variant,
        });
      }
    }
  }
  return out.sort((a, b) => a.variant.id - b.variant.id);
}

async function writeSyncState(db: DatabaseAccess, key: string, value: string): Promise<void> {
  try {
    await db.execRun(
      `INSERT INTO sk_sync_state (key, value, updated_at) VALUES (?,?,datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
       WHERE sk_sync_state.value IS NOT excluded.value`,
      key,
      value,
    );
  } catch {
    /* DB pre-0049: cursor best-effort */
  }
}

export async function readSkSyncState(db: DatabaseAccess): Promise<{
  cursor: number;
  serverTime: string;
  snapshotComplete: boolean;
}> {
  const out = { cursor: 0, serverTime: "", snapshotComplete: false };
  try {
    const rows = await db.queryAll(`SELECT key, value FROM sk_sync_state`);
    for (const row of rows) {
      const key = String(row.key || "");
      if (key === "products_cursor") out.cursor = Math.max(0, Number(row.value || 0));
      else if (key === "products_server_time") out.serverTime = String(row.value || "");
      else if (key === "products_snapshot_complete") out.snapshotComplete = String(row.value) === "1";
    }
  } catch {
    /* DB pre-0049: mulai dari awal */
  }
  return out;
}

export function validateSkCatalogResponse(
  items: unknown,
  previousCount: number,
): { ok: boolean; reason: string | null } {
  if (!Array.isArray(items)) return { ok: false, reason: "catalog_malformed_not_array" };
  if (items.length === 0 && previousCount > 0) {
    return { ok: false, reason: "catalog_suspicious_empty" };
  }
  return { ok: true, reason: null };
}

export type SkSyncOptions = {
  maxProducts?: number;
  allowZeroMissing?: boolean;
  trigger?: "manual" | "cron";
  timeBudgetMs?: number;
  /** true = full `per_page=all` walau server_time sudah ada (Force Sync admin). */
  full?: boolean;
  /**
   * Ambil HANYA potongan run ini dari proxy VPS (`/sk/catalog-slice`,
   * 2026-10-04): scope penuh kategori (tanpa delta) yang sudah di-flatten +
   * diurutkan + difilter proxy. Proxy lama / mode langsung → kembali ke jalur
   * fetch penuh. Diabaikan bila `fetchFn` kustom.
   */
  useProxySlices?: boolean;
  /**
   * Mode DIFF dari VPS (2026-10-04, `/api/supplier-sync`): terapkan HANYA
   * baris varian (bentuk `flattenSkItems`, scope kategori) yang berubah +
   * nol-kan varian yang dihapus upstream. Tanpa fetch/cursor/server_time.
   */
  applyOnly?: { rows: SkFlatVariant[]; removedVariantIds: string[] };
};

/** Penanda produk SK di katalog utama (pola fulfillment WR: mode 'manual' +
 *  wr_link_id NOT NULL — CHECK lama tidak disentuh, D1 menolak rebuild).
 *  D1 prod memakai CHECK source lama (manual/warung_rebahan): baris SK memakai
 *  source='manual' + sk_product_id NOT NULL. Bootstrap baru (schema.sql final)
 *  memakai source='sekalipay'. Kode WAJIB memakai helper ini, bukan literal. */
export const SK_PRODUCT_SOURCE_LEGACY = "manual";
export const SK_PRODUCT_SOURCE_FINAL = "sekalipay";

export function skProductWhere(prefix = ""): string {
  const p = prefix ? `${prefix}.` : "";
  return `(${p}sk_product_id IS NOT NULL)`;
}

/** Buat baris katalog Axvara untuk satu produk SK (anti-bentrok slug + nama (SK)). */
async function createAxvaraCatalogForSk(
  categoryName: string,
  productName: string,
  db: DatabaseAccess,
  now: string,
  skProductId: number,
): Promise<number> {
  const { queryFirst, execRun } = db;
  // Duplikat SK = sk_product_id cocok (tanpa filter source: D1 prod memakai
  // source=manual + sk_product_id, bootstrap baru source=sekalipay).
  const dupe = await queryFirst(
    `SELECT id FROM products WHERE sk_product_id=? LIMIT 1`,
    String(skProductId),
  );
  if (dupe) return Number(dupe.id);
  const baseSlug = generateSkProductSlug(productName);
  let slug = supplierSlug(baseSlug, "-sk");
  for (let attempt = 0; attempt < 5; attempt++) {
    const collision = await queryFirst(`SELECT id FROM products WHERE slug=?`, slug);
    if (!collision) break;
    slug = supplierSlug(baseSlug, `-sk-${attempt + 2}`);
  }
  const slugTaken = await queryFirst(`SELECT id FROM products WHERE slug=?`, slug);
  if (slugTaken) throw new Error(`sk_slug_collision:${slug}`);
  // Nama storefront BERSIH tanpa suffix supplier (keputusan owner 2026-09-30:
  // pembeli tahu ini produk Axvara, bukan toko lain). Pembedaan WR vs SK hanya
  // di admin (badge asal) + slug (-sk). Nama ditulis SEKALI saat create dan
  // tidak pernah ditulis ulang sync (kupasan nama di bawah untuk data lama).
  const displayName = productName.trim();
  // Kategori dari NAMA PRODUK (bukan kategori upstream — selalu "Aplikasi
  // Premium" di scope fase 1). Selaras pola WR yang terbukti di produksi.
  const categoryId = mapSkCategory(productName);
  const created = await execRun(
    `INSERT INTO products
      (category_id, name, slug, description, price, stock, is_active, sort_order,
       source, sk_product_id, sk_auto_managed, created_at, updated_at)
      VALUES (?,?,?,?,0,0,1,
        COALESCE((SELECT MIN(999989, MAX(sort_order)) + 10 FROM products),10),
        'manual',?,1,?,?)`,
    categoryId,
    displayName,
    slug,
    null,
    String(skProductId),
    now,
    now,
  );
  const axvaraProductId = Number(created.changes === 0 ? 0 : created.lastInsertRowid ?? 0);
  if (!axvaraProductId) throw new Error("sk_product_insert_failed");
  return axvaraProductId;
}

export async function syncSkProducts(
  database?: DatabaseAccess,
  fetchFn?: () => Promise<{ data: SkCategory[]; server_time: string }>,
  options: SkSyncOptions = {},
): Promise<SkSyncResult> {
  const started = Date.now();
  const db = database ?? createDatabaseAccess();
  const trigger = options.trigger ?? "manual";
  const applyOnly = options.applyOnly ?? null;
  const maxProducts = applyOnly
    ? Math.max(1, applyOnly.rows.length)
    : Math.max(1, Math.min(options.maxProducts ?? SK_SYNC_PRODUCTS_PER_RUN, 48));
  const timeBudgetMs = Number(options.timeBudgetMs ?? 0);
  const hasTimeBudget = Number.isFinite(timeBudgetMs) && timeBudgetMs > 0;
  const timeLeftMs = () => timeBudgetMs - (Date.now() - started);
  const result: SkSyncResult = {
    total: 0,
    synced: 0,
    skippedNonAuto: 0,
    newProducts: 0,
    newVariants: 0,
    variantsSynced: 0,
    stockChanges: 0,
    priceChanges: 0,
    skippedOutOfScope: 0,
    errors: [],
    durationMs: 0,
    budgetYielded: false,
    snapshotComplete: false,
  };
  if (!isSkSyncEnabled()) {
    result.errors.push("sekalipay_disabled");
    result.durationMs = Date.now() - started;
    return result;
  }
  const state = applyOnly
    ? { cursor: 0, serverTime: "", snapshotComplete: false }
    : await readSkSyncState(db);
  (db as unknown as { raiseCeilingForCatalogSync?: (n: number) => void }).raiseCeilingForCatalogSync?.(
    SK_SYNC_CATALOG_BUDGET_EXTRA,
  );
  // Mode potongan proxy (lihat SkSyncOptions.useProxySlices).
  // Mode diff = "potongan" sintetis berisi baris berubah saja (offset 0).
  let slice: SkCatalogSlice | null = applyOnly
    ? {
        rows: applyOnly.rows,
        serverTime: "",
        fetchedN: applyOnly.rows.length,
        inScopeN: applyOnly.rows.length,
        offset: 0,
        allVariantIds: null,
      }
    : null;
  if (!applyOnly && options.useProxySlices && !fetchFn) {
    try {
      slice = await fetchSkCatalogSlice({ category: SK_SYNC_CATEGORY, offset: state.cursor, limit: maxProducts, budgetMs: hasTimeBudget ? timeLeftMs() : undefined });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(message.slice(0, 300));
      await logSkSync({ ...result, status: "failed" }, db, trigger).catch(() => undefined);
      result.durationMs = Date.now() - started;
      return result;
    }
  }
  const since = state.serverTime.trim();
  const wantFull = options.full === true || !since;
  const isDeltaFetch = !slice && !wantFull;
  const allowZeroMissing = !isDeltaFetch && options.allowZeroMissing !== false;
  let fetched: { data: SkCategory[]; server_time: string } = { data: [], server_time: slice?.serverTime ?? "" };
  if (!slice) try {
    // Scope hemat fase 1 (2026-09-30): HANYA kategori Aplikasi Premium.
    // Pelajaran 6x sk_request_timeout 09:05–10:00 + 1x Heroku 503: "delta"
    // tanpa scope masih 2681 varian / 1,8MB / 9–29 dtk (gagal BERULANG).
    // Premium + delta = 104 varian / 95KB / ~7 dtk — muat timeout Pages 12 dtk.
    // Full hanya saat belum pernah sync atau Force Sync admin (jujur +
    // zero-missing hanya jalan di sweep penuh scope premium).
    const scopeParams = wantFull
      ? { perPage: "all" as const, category: SK_SYNC_CATEGORY }
      : { perPage: "all" as const, category: SK_SYNC_CATEGORY, updatedSince: since };
    const res = await (fetchFn
      ? fetchFn()
      : fetchSkItems(scopeParams));
    fetched = res;
    // VALIDASI DELTA SK (2026-09-30, Bug A — "delta bohong" upstream):
    // `updated_since` SK TIDAK stabil — diukur live: delta 18:40→18:50
    // mengembalikan 92 varian padahal full 99 (32 varian hilang — termasuk
    // Prime Video stok 5 dan Vision+ stok 9), dan ukuran/waktu berubah antar
    // retry (85KB/13,4 dtk → 85KB/4,7 dtk). Akibatnya zero-missing run cron
    // id 24 me-nol-kan 195 varian berstok (204/211 registry stok 0 padahal
    // upstream 51/99 berstok — PEMUSNAHAN STOK, bukan sync).
    //
    // Aturan: respons `updated_since` diterima SEBAGAI DELTA hanya bila
    // kecil (perubahan sejak cursor memang sedikit). Respons delta yang
    // hampir sebesar registry scope (≥80%) berarti filter upstream tidak
    // bekerja: refresh yang terlihat, tapi tahan server_time agar run berikut
    // mencoba lagi. Semua respons delta dilarang zero-missing.
    if (isDeltaFetch) {
      const registryScopeCount = await db
        .queryFirst(
          `SELECT COUNT(*) AS n FROM sk_products WHERE is_active=1 AND sk_category=?`,
          SK_SYNC_CATEGORY,
        )
        .catch(() => null);
      const registryN = registryScopeCount ? Number(registryScopeCount.n || 0) : 0;
      const fetchedN = flattenSkItems(fetched.data).length;
      // Dua lapis validasi (Sequenz di client sudah menurunkan is_delta bila
      // respons ~sebesar full scope; lapis ini memakai registry lokal sebagai
      // pembanding kedua). Salah satu memerah = snapshot parsial.
      const sequenzSaysDelta = (fetched as { is_delta?: unknown }).is_delta === true;
      if (!sequenzSaysDelta || (registryN > 0 && fetchedN >= Math.ceil(registryN * 0.8))) {
        fetched = { ...fetched, server_time: "" };
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result.errors.push(message.slice(0, 300));
    await logSkSync({ ...result, status: "failed" }, db, trigger).catch(() => undefined);
    result.durationMs = Date.now() - started;
    return result;
  }
  // Mode potongan: baris di luar potongan kosong (belum diunduh); panjang
  // array = jumlah varian dalam scope agar cursor/validasi tetap bermakna.
  const flat: SkFlatVariant[] = slice ? new Array<SkFlatVariant>(slice.inScopeN) : flattenSkItems(fetched.data);
  if (slice) slice.rows.forEach((r, k) => { flat[slice!.offset + k] = r as SkFlatVariant; });
  // FILTER SCOPE FASE 1 (2026-09-30): hanya kategori Aplikasi Premium yang
  // diproses — varian kategori lain (Game, Top Up, dst dari sweep unscoped
  // lama id 21/24 sebelum scope premium dipasang) DILEWATI TOTAL: tidak
  // dibaca, tidak ditulis, tidak dihitung. Tanpa filter ini, defensif saja
  // tidak cukup — respons yang menyelinap kategori asing tetap mencemari
  // registry + panel markup (kasus owner: Arena Of Valor/CoD di panel SK).
  const inScope = slice
    ? flat // proxy sudah memfilter scope (array berlubang — jangan .filter)
    : flat.filter((r) => String(r.categoryName || "") === SK_SYNC_CATEGORY);
  const skippedOutOfScope = slice ? Math.max(0, slice.fetchedN - slice.inScopeN) : flat.length - inScope.length;
  const validation = validateSkCatalogResponse(
    flat,
    !isDeltaFetch && state.snapshotComplete ? Math.max(state.cursor, 1) : 0,
  );
  if (!validation.ok) {
    result.errors.push(validation.reason || "catalog_rejected");
    await logSkSync({ ...result, status: "failed" }, db, trigger).catch(() => undefined);
    result.durationMs = Date.now() - started;
    return result;
  }
  // total = varian DALAM SCOPE (bukan mentah fetch): angka panel jujur.
  result.total = inScope.length;
  result.skippedOutOfScope = skippedOutOfScope;
  // SEMANTIK products_synced SK (2026-09-30, cermin WR): jumlah PRODUK
  // (sk_product_id unik) yang disentuh run ini, bukan jumlah baris varian.
  // Panel menampilkan p/v seperti WR (48p/90v); total = varian dalam scope.
  const touchedProductIds = new Set<string>();
  const scoped = inScope;
  const startAt = slice ? slice.offset : state.cursor >= scoped.length ? 0 : state.cursor;
  let cursor = startAt;
  let processedInRun = 0;
  const seenVariantIds = new Set<string>();
  const now = new Date().toISOString();
  // Cache exclusion rules sekali per run (pola WR): 1 query, bukan N.
  const cachedExclusions = (await db
    .queryAll(`SELECT pattern, reason FROM sk_exclusions`)
    .catch(() => [] as Row[])) as { pattern: string; reason: string | null }[];
  // Prefetch massal baris pembanding untuk potongan yang AKAN dikerjakan run
  // ini saja (cermin WR 2026-09-22): 1 SELECT IN (...) per ~50 varian, bukan
  // 1 SELECT per varian. Sweep parsial tidak membayar baca yang tak disentuh.
  // Kolom PERSIS yang dipakai planner — jangan tambah kolom (cermin WR:
  // menambah kolom = perubahan perilaku, bukan performa).
  const plannedSlice = scoped.slice(startAt, startAt + maxProducts);
  const skRegistryRows = new Map<string, Row>();
  for (const chunk of skChunked(
    plannedSlice.map((r) => String(r.variant.id)).filter((id) => id.length > 0),
    SK_PREFETCH_PARAM_CHUNK,
  )) {
    const rows = await db
      .queryAll(
        `SELECT sk_variant_id, sk_product_id, sk_product_name, sk_category,
                sk_variant_name, sk_price, sk_stock, sk_order_process,
                sk_seller_note, sk_description, sk_min_order, sk_status,
                sk_required_fields, sk_validation,
                axvara_product_id, axvara_variant_id,
                markup_percent, markup_fixed, axvara_sell_price
         FROM sk_products WHERE sk_variant_id IN (${skPlaceholders(chunk.length)})`,
        ...chunk,
      )
      .catch(() => [] as Row[]);
    for (const prow of rows) {
      const id = String(prow.sk_variant_id || "");
      if (id) skRegistryRows.set(id, prow);
    }
  }
  // Verifikasi tautan katalog sekaligus (cermin WR prefetchProductRows):
  // `catalogAlive` hanya true bila pasangan benar-benar masih hidup.
  const skCatalogAlive = new Map<string, boolean>();
  const linkCheckIds = [...new Set(
    [...skRegistryRows.values()]
      .map((r) => (r.axvara_product_id != null ? Number(r.axvara_product_id) : 0))
      .filter((id) => id > 0),
  )];
  for (const chunk of skChunked(linkCheckIds.map(String), SK_PREFETCH_PARAM_CHUNK)) {
    const rows = await db
      .queryAll(
        `SELECT id, sk_product_id FROM products WHERE id IN (${skPlaceholders(chunk.length)})`,
        ...chunk,
      )
      .catch(() => [] as Row[]);
    for (const crow of rows) {
      if (crow.id != null) skCatalogAlive.set(String(crow.id), true);
    }
  }
  let metaChanged = false;
  for (let i = startAt; i < scoped.length; i++) {
    const row = scoped[i];
    if (!row) {
      // Mode potongan: di luar potongan yang diunduh → lanjut request berikut.
      result.budgetYielded = true;
      break;
    }
    const variant = row.variant;
    const skVariantId = String(variant.id);
    seenVariantIds.add(skVariantId);
    if (!db.canSpend(COST_PER_SK_PRODUCT_SYNC + COST_PER_SK_VARIANT_SYNC + 2)) {
      result.budgetYielded = true;
      break;
    }
    if (hasTimeBudget && processedInRun > 0) {
      const msPerProductSoFar = (Date.now() - started) / processedInRun;
      if (timeLeftMs() < msPerProductSoFar) {
        result.budgetYielded = true;
        break;
      }
    }
    if (processedInRun >= maxProducts) {
      result.budgetYielded = true;
      break;
    }
    try {
      // Registry SELALU dicatat (semua order_process) — katalog hanya untuk auto.
      const auto = isSkAutoVariant(variant);
      if (!auto) result.skippedNonAuto++;
      // Exclusion: produk yang cocok pola tidak dibuatkan pasangan katalog
      // (registry tetap dicatat agar keputusan terlihat di panel admin).
      const exclude = await isSkExcluded(row.productName, db, cachedExclusions);
      const catalogAllowed = auto && !exclude.excluded;
      // Jalur terpanas: registry sudah ada (prefetch) → tulis ikut batch,
      // NOL round-trip baca. Hanya registry BARU yang butuh 1 SELECT pastian
      // (balapan insert ganda antar run).
      const regExisting = skRegistryRows.get(skVariantId) ?? (await db
        .queryFirst(`SELECT id, sk_variant_name, axvara_product_id, axvara_variant_id FROM sk_products WHERE sk_variant_id=?`, skVariantId)
        .catch(() => null));
      let axvaraProductId = regExisting?.axvara_product_id != null ? Number(regExisting.axvara_product_id) : 0;
      let axvaraVariantId = regExisting?.axvara_variant_id != null ? Number(regExisting.axvara_variant_id) : 0;
      // Guard link yatim via prefetch (tanpa SELECT per varian): pasangan
      // yang tercatat tapi tidak hidup → buat baru di bawah.
      if (axvaraProductId > 0 && !skCatalogAlive.get(String(axvaraProductId))) {
        axvaraProductId = 0;
        axvaraVariantId = 0;
      }
      if (auto && !(axvaraProductId > 0)) {
        // Guard link yatim: registry tanpa pasangan / pasangan hilang → buat baru.
        // Dikecualikan exclusion: jangan buat katalog untuk produk yang difilter.
        if (!catalogAllowed) {
          axvaraProductId = 0;
          axvaraVariantId = 0;
        } else if (!regExisting || !(regExisting as Row).sk_variant_id) {
          // Registry BARU (tidak ada di prefetch): verifikasi hidup via 1
          // SELECT agar tidak membuat pasangan ganda saat balapan antar run.
          // Registry LAMA dengan link hidup/mati sudah diputuskan via
          // prefetch di atas — tanpa query tambahan.
          const alive = axvaraProductId > 0
            ? await db
                .queryFirst(
                  `SELECT id FROM products WHERE id=? AND sk_product_id=?`,
                  axvaraProductId,
                  String(row.productId),
                )
                .catch(() => null)
            : null;
          if (!alive) {
            axvaraProductId = await createAxvaraCatalogForSk(row.categoryName, row.productName, db, now, row.productId);
            result.newProducts++;
            axvaraVariantId = 0;
          }
        } else {
          axvaraProductId = await createAxvaraCatalogForSk(row.categoryName, row.productName, db, now, row.productId);
          result.newProducts++;
          axvaraVariantId = 0;
        }
      }
      if (catalogAllowed && axvaraProductId > 0 && !(axvaraVariantId > 0)) {
        let created: { changes?: number; lastInsertRowid?: number } = { changes: 0 };
        try {
          created = await db.execRun(
            `INSERT INTO product_variants (product_id, sku, label, price, stock, fulfillment_mode, is_active, sort_order,
               sk_variant_id, sk_auto_managed, created_at, updated_at) WITH archive_candidate(product_id, sku, label, price, stock, fulfillment_mode, is_active, sort_order,
               sk_variant_id, sk_auto_managed, created_at, updated_at) AS (VALUES (?,?,?,?,?, 'manual', 1, 0, ?, 1, ?, ?)) SELECT * FROM archive_candidate WHERE EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=archive_candidate.product_id AND archive_parent.archived_at IS NULL)`,
            axvaraProductId,
            `SK-${skVariantId}`.slice(0, 40),
            variant.name,
            calculateSkSellPrice(Number(variant.price), defaultMarkupPercent(), defaultMarkupFixed()),
            Number(variant.stock),
            skVariantId,
            now,
            now,
          );
        } catch (error) {
          if (error instanceof QueryBudgetExceeded || !/UNIQUE/i.test(error instanceof Error ? error.message : String(error))) {
            throw error;
          }
        }
        axvaraVariantId = Number(created.changes === 0 ? 0 : created.lastInsertRowid ?? 0);
        if (!axvaraVariantId) {
          const conflict = await db
            .queryFirst(`SELECT id FROM product_variants WHERE sku=?`, `SK-${skVariantId}`.slice(0, 40));
          axvaraVariantId = conflict ? Number(conflict.id) : 0;
        }
        if (axvaraVariantId > 0) {
          await db.execRun(
            `UPDATE product_variants SET sk_variant_id=?, sk_auto_managed=1, updated_at=datetime('now') WHERE EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=product_variants.product_id AND archive_parent.archived_at IS NULL) AND id=?`,
            skVariantId,
            axvaraVariantId,
          );
          result.newVariants++;
        }
      }
      // Tulis SATU varian dikumpulkan lalu dikirim sebagai satu batch per
      // PRODUK SK (cermin WR 2026-09-22): registry + refresh katalog = 1
      // perjalanan jaringan, bukan 4–7 query berurutan ke SIN (~197 ms/query).
      const pendingSkWrites: SkSqlWrite[] = [];
      const sellPrice = calculateSkSellPrice(Number(variant.price), defaultMarkupPercent(), defaultMarkupFixed());
      const skDescription = typeof variant.description === "string" ? variant.description.slice(0, 2000) : null;
      const skSellerNote = typeof (variant as { seller_note?: unknown }).seller_note === "string"
        ? String((variant as { seller_note?: unknown }).seller_note).slice(0, 2000)
        : null;
      const skRequiredFields = Array.isArray(variant.required_fields)
        ? JSON.stringify(variant.required_fields).slice(0, 2000)
        : null;
      const skValidation = variant.validation != null
        ? JSON.stringify(variant.validation).slice(0, 2000)
        : null;
      // Harga jual memakai markup tersimpan bila registry sudah ada (cermin
      // WR: markup admin tidak ditimpa default tiap sweep), default bila baru.
      // BACKFILL 195 (2026-09-30, Bug A): registry yang stoknya dibantai
      // zero-missing liar menyimpan sk_stock=0 — jangan pakai 0 itu sebagai
      // "sebelum" outcome (menggelembungkan stockChanges) dan jangan tulis
      // ulang baris yang hanya beda last_synced_at (guard IS NOT menanganinya).
      const effectiveMarkupPercent = regExisting?.markup_percent != null
        ? Number(regExisting.markup_percent) : defaultMarkupPercent();
      const effectiveMarkupFixed = regExisting?.markup_fixed != null
        ? Number(regExisting.markup_fixed) : defaultMarkupFixed();
      const effectiveSellPrice = calculateSkSellPrice(Number(variant.price), effectiveMarkupPercent, effectiveMarkupFixed);
      pendingSkWrites.push(planSkRegistryWrite(
        row, regExisting as Row | undefined, effectiveSellPrice,
        skDescription, skSellerNote, skRequiredFields, skValidation,
        axvaraProductId, axvaraVariantId, now,
      ));
      // Refresh harga/stok pasangan katalog — HANYA bila berubah (guard IS NOT
      // di dalam planner): sweep baca-saja = nol tulis katalog (cermin WR
      // 2026-09-20, hemat 97% tulis D1).
      // Outcome dihitung dari prefetch (tanpa SELECT `before`): bandingkan
      // harga/stok registry lama vs API saat ini. Level loop (bukan dalam
      // if katalog) agar terbaca hook selip di bawah.
      if (catalogAllowed && axvaraVariantId > 0) {
        const previousSupplierName =
          regExisting?.sk_variant_name != null ? String(regExisting.sk_variant_name) : null;
        pendingSkWrites.push(...planSkCatalogRefreshWrite(
          axvaraVariantId, axvaraProductId, effectiveSellPrice,
          Number(variant.stock), variant.name, previousSupplierName,
          regExisting
            ? { skVariantId: String(variant.id), percent: effectiveMarkupPercent, fixed: effectiveMarkupFixed }
            : null,
        ));
        if (regExisting) {
          if (Number(regExisting.sk_price ?? -1) !== Number(variant.price) ||
              Number(regExisting.axvara_sell_price ?? -1) !== effectiveSellPrice) result.priceChanges++;
          if (Number(regExisting.sk_stock ?? -1) !== Number(variant.stock)) result.stockChanges++;
        } else {
          result.priceChanges++;
          result.stockChanges++;
        }
        result.variantsSynced++;
      }
      if (await runSkWrites(pendingSkWrites, db)) metaChanged = true;
      touchedProductIds.add(String(row.productId));
      result.synced = touchedProductIds.size;
    } catch (error) {
      result.errors.push(
        `${String(row.productName || row.variant?.id).slice(0, 80)}: ${
          error instanceof Error ? error.message : String(error)
        }`.slice(0, 300),
      );
    }
    cursor = i + 1;
    processedInRun++;
    if (!applyOnly && processedInRun % SK_SYNC_CHECKPOINT_EVERY === 0 && cursor < scoped.length) {
      await writeSyncState(db, "products_cursor", String(cursor));
    }
  }
  if (applyOnly) {
    // Mode diff: jangan sentuh cursor/server_time/snapshot (sweep pengaman
    // berpotongan mungkin sedang berjalan).
    try {
      result.stockChanges += await zeroSkVariantsByIds(applyOnly.removedVariantIds, db);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
    result.snapshotComplete = true;
    // Penanda diff VPS sehat: cron memakai ini untuk menjarangkan sweep
    // pengaman berpotongan (60 mnt) selama diff berjalan.
    const nowIso = new Date().toISOString();
    result.durationMs = Date.now() - started;
    const status = result.errors.length === 0 ? "success" : result.synced > 0 ? "partial" : "failed";
    if (status !== "failed") {
      await writeSyncState(db, "diff_last_at", nowIso);
    }
    // Kiriman diff TIDAK ditulis ke *_sync_log (2026-10-04): heartbeat 0/0 dan
    // delta 1–4 varian sempat menutupi kartu "Sync terakhir" admin (dibaca
    // sebagai sync penuh). Log kini khusus sweep penuh/manual; diff tercatat
    // di state `diff_last_at` / `diff_last_change*` / `diff_last_error`.
    const removedCount = applyOnly.removedVariantIds.length;
    if (result.synced > 0 || result.stockChanges > 0 || result.priceChanges > 0 || removedCount > 0) {
      await writeSyncState(db, "diff_last_change_at", nowIso);
      await writeSyncState(db, "diff_last_change", JSON.stringify({
        products: result.synced, variants: result.variantsSynced,
        stock: result.stockChanges, price: result.priceChanges, removed: removedCount, status,
      }));
    }
    if (result.errors.length) {
      await writeSyncState(db, "diff_last_error", JSON.stringify({ at: nowIso, error: result.errors[0].slice(0, 200) }));
    } else {
      await writeSyncState(db, "diff_last_error", "");
    }
    if (result.newProducts > 0 || result.newVariants > 0 || result.stockChanges > 0 || result.priceChanges > 0 || metaChanged) {
      const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
      await bumpCatalogRevision("market", db);
    }
    return result;
  }
  const sweepComplete = cursor >= scoped.length;
  // Hanya snapshot penuh dari awal atau daftar ID proxy yang otoritatif.
  const fullSweepInThisRun = !isDeltaFetch && sweepComplete && startAt === 0;
  // SERVER_TIME HANYA MAJU SAAT SWEEP TUNTAS (2026-09-30, Bug A): run
  // parsial/budget-yield TIDAK BOLEH memajukan cursor delta — kalau tidak,
  // perubahan yang belum terlihat run ini hilang selamanya dari delta
  // berikutnya (lubang senyap). Cermin proteksi cursor WR (cursor=0 hanya di
  // ujung daftar).
  await writeSyncState(db, "products_cursor", String(sweepComplete ? 0 : cursor));
  if (fetched.server_time && sweepComplete) {
    await writeSyncState(db, "products_server_time", String(fetched.server_time));
  }
  if (sweepComplete) {
    await writeSyncState(db, "products_snapshot_complete", "1");
    if (!isDeltaFetch) await writeSyncState(db, "products_full_sweep_at", new Date().toISOString());
    result.snapshotComplete = true;
  } else {
    await writeSyncState(db, "products_snapshot_complete", "0");
    result.snapshotComplete = false;
  }
  let staleParentsRefreshed = 0;
  if (sweepComplete) {
    // Mode potongan: daftar id scope otoritatif dari potongan terakhir.
    const sliceAllIds = slice?.allVariantIds ?? null;
    if (allowZeroMissing && (fullSweepInThisRun || sliceAllIds)) {
      try {
        result.stockChanges += await zeroMissingSkVariants(sliceAllIds ? new Set(sliceAllIds) : seenVariantIds, db);
        staleParentsRefreshed = await refreshStaleSkParentAggregates(db);
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  } else if (!result.budgetYielded) {
    result.budgetYielded = true;
  }
  result.durationMs = Date.now() - started;
  const status = result.errors.length === 0 ? "success" : result.synced > 0 ? "partial" : "failed";
  await logSkSync({ ...result, status }, db, trigger).catch(() => undefined);
  if (result.newProducts > 0 || result.newVariants > 0 || result.stockChanges > 0 || result.priceChanges > 0 || staleParentsRefreshed > 0 || metaChanged) {
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("market", db);
  }
  return result;
}

async function zeroSkVariantRows(rows: Row[], db: DatabaseAccess): Promise<number> {
  if (!rows.length) return 0;
  const now = new Date().toISOString();
  const parents = new Set<number>();
  for (const row of rows) {
    await db.execRun(
      `UPDATE sk_products SET sk_stock=0, last_synced_at=?, updated_at=? WHERE sk_variant_id=?`,
      now, now, String(row.sk_variant_id),
    );
    const vid = row.axvara_variant_id != null ? Number(row.axvara_variant_id) : 0;
    if (vid > 0) {
      await db.execRun(
        `UPDATE product_variants SET stock=0, updated_at=datetime('now') WHERE EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=product_variants.product_id AND archive_parent.archived_at IS NULL) AND id=?`,
        vid,
      );
    }
    const parentId = row.product_id != null ? Number(row.product_id) : 0;
    if (parentId > 0) parents.add(parentId);
  }
  await refreshSkParentAggregatesForIds(parents, db);
  return rows.length;
}

/**
 * Rekonsiliasi induk SK yang stok/harganya tertinggal dari varian aktif
 * (mis. baris lama sebelum perbaikan ini atau mutasi non-sync).
 */
async function refreshStaleSkParentAggregates(db: DatabaseAccess): Promise<number> {
  const rows = await db.queryAll(
    `SELECT p.id FROM products p
     WHERE p.sk_product_id IS NOT NULL
       AND p.archived_at IS NULL
       AND (
         p.price IS NOT COALESCE((SELECT MIN(pv.price) FROM product_variants pv WHERE pv.product_id=p.id AND pv.is_active=1), p.price)
         OR p.stock IS NOT CASE
           WHEN EXISTS(SELECT 1 FROM product_variants pv WHERE pv.product_id=p.id AND pv.is_active=1 AND pv.stock=-1) THEN -1
           ELSE COALESCE((SELECT SUM(CASE WHEN pv.stock>0 THEN pv.stock ELSE 0 END) FROM product_variants pv WHERE pv.product_id=p.id AND pv.is_active=1), 0)
         END
       )`,
  );
  const ids = rows.map((r) => Number(r.id)).filter((id) => Number.isInteger(id) && id > 0);
  await refreshSkParentAggregatesForIds(ids, db);
  return ids.length;
}

/** Varian SK hilang dari respons: stok registry + katalog + induk di-refresh (bukan delete).
 *
 * SCOPE-SAFE (2026-09-30, Bug A): hanya varian dalam KATEGORI SCOPE yang
 * boleh di-nol-kan. Tanpa filter kategori, satu sweep premium-only akan
 * memusnahkan stok Game (83) + Top Up (26) yang memang tidak ada di respons
 * scope — padahal mereka sehat di luar scope. Cermin prinsip WR: zero hanya
 * untuk yang SEHARUSNYA terlihat tapi tidak terlihat.
 */
export async function zeroMissingSkVariants(
  seenVariantIds: Set<string>,
  db: DatabaseAccess,
  scopeCategory: string = SK_SYNC_CATEGORY,
): Promise<number> {
  const rows = await db.queryAll(
    // Hanya baris yang MASIH punya stok (registry atau katalog): baris yang
    // sudah 0 tidak ditulis ulang tiap sweep (4 Okt: 60 tulisan sia-sia per
    // putaran berpotongan + potongan terakhir 27 dtk).
    `SELECT s.sk_variant_id, s.axvara_variant_id, pv.product_id FROM sk_products s
     LEFT JOIN product_variants pv ON pv.id = s.axvara_variant_id
     WHERE s.is_active=1 AND s.sk_category=? AND (s.sk_stock != 0 OR COALESCE(pv.stock, 0) != 0)`,
    scopeCategory,
  );
  const missing = rows.filter((row) => {
    const id = String(row.sk_variant_id || "");
    return id.length > 0 && !seenVariantIds.has(id);
  });
  return zeroSkVariantRows(missing, db);
}

/** Nol-kan varian SK tertentu (mode diff: dihapus upstream), lalu segarkan stok induk. */
export async function zeroSkVariantsByIds(ids: string[], db: DatabaseAccess): Promise<number> {
  const unique = [...new Set(ids.map(String).filter((id) => id.length > 0))].slice(0, 200);
  if (!unique.length) return 0;
  const rows: Row[] = [];
  for (const chunk of skChunked(unique, SK_PREFETCH_PARAM_CHUNK)) {
    const part = await db.queryAll(
      `SELECT s.sk_variant_id, s.axvara_variant_id, pv.product_id FROM sk_products s
       LEFT JOIN product_variants pv ON pv.id = s.axvara_variant_id
       WHERE s.is_active=1 AND s.sk_category=? AND s.sk_variant_id IN (${skPlaceholders(chunk.length)})
         AND (s.sk_stock != 0 OR COALESCE(pv.stock, 0) != 0)`,
      SK_SYNC_CATEGORY,
      ...chunk,
    );
    rows.push(...part);
  }
  return zeroSkVariantRows(rows, db);
}

async function logSkSync(
  result: SkSyncResult & { status: "success" | "partial" | "failed" },
  db: DatabaseAccess,
  trigger: "manual" | "cron" = "manual",
): Promise<void> {
  await db.execRun(
    `INSERT INTO sk_sync_log
      (sync_type, status, products_total, products_synced, products_excluded,
       products_new, variants_synced, stock_changes, price_changes,
       error_message, duration_ms, trigger)
     VALUES ('products',?,?,?,?,?,?,?,?,?,?,?)`,
    result.status,
    result.total,
    result.synced,
    result.skippedNonAuto,
    result.newProducts,
    result.variantsSynced,
    result.stockChanges,
    result.priceChanges,
    result.errors.length ? result.errors.slice(0, 3).join(" | ").slice(0, 500) : null,
    result.durationMs,
    trigger,
  ).catch(() => undefined);
}
