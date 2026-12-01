// Publishing never activates existing products or overwrites admin copy/state.
//
// Revisi owner 15 November 2026: SEMUA produk mirror TUNVN (kecuali #60 API
// TEST) diterbitkan sebagai produk/varian katalog AXVARA lewat peta keluarga
// statis (families.ts). Produk serupa = varian satu produk. Produk/varian baru
// selalu NONAKTIF; admin yang mengaktifkan dari menu Produk atau panel TUNVN.
//
// Anggaran statement dijaga konstan (~13 setelah sync) memakai json_each
// batching, bukan query per varian. Lease 45 detik mencegah dua isolate
// menerbitkan bersamaan; guard order TUNVN menolak saat lease aktif.

import type { DatabaseAccess } from "@/lib/db-access";
import { catalogFailureRecorder, catalogWriteFailure, parseStoredSyncError, recordSyncError, recordSyncSuccess } from "@/lib/sync-status";
import { checkTunvnBuff, isTunvnSyncEnabled } from "./client";
import { syncTunvnCatalog, TUNVN_CATALOG_MIN_INTERVAL_MS } from "./sync";
import { TUNVN_BUFF_VARIANT_B, tunvnBuffSellPriceIdr, tunvnSellPriceIdr } from "./pricing";
import {
  tunvnDefaultDescription, TUNVN_CHATGPT_IMAGE_URL, TUNVN_MUSE_SLUG, TUNVN_MUSE_PARENT_ID_SQL,
  isTunvnExcludedProduct, tunvnFallbackFamily, tunvnFamilyForSupplierId, type TunvnFamily,
} from "./families";
import { mapSkCategory } from "@/lib/sekalipay/sync";
import { supplierSlug } from "@/lib/supplier/slug";

export { TUNVN_CHATGPT_IMAGE_URL, TUNVN_MUSE_SLUG, tunvnDefaultDescription };

export const TUNVN_BUFF_SYNC_SETTING_KEY = "tunvn_buff_sync_at";
const TUNVN_BUFF_ERROR_KEY = "tunvn_buff_last_error";
export const TUNVN_BUFF_MIN_INTERVAL_MS = 3 * 60_000;

export type TunvnPublishResult =
  | { skipped: "not_configured" | "throttled" | "claimed_elsewhere" }
  | { ok: false; error: string }
  | { ok: true; families: number; variants: number; buff_variants: number; idr_per_usdt: number; activated: number; buff_error?: string };

type Row = Record<string, unknown>;

type MirrorRow = Row & {
  supplier_product_id: number; name: string;
  price_usdt: number | null; stock: number;
  markup_percent: number;
};

type ProductRow = Row & {
  id: number; slug: string; tunvn_family: string | null; image_url: string | null; is_active: number; is_muse_parent: number;
};

type VariantRow = Row & {
  id: number; sku: string; product_id: number;
  tunvn_source_product_id: number; tunvn_admin_price_idr: number | null;
  price: number; is_active: number;
};

const RETIRED_BUNDLE_SKUS = ["TUNVN-BUFF-5B", "TUNVN-BUFF-10B", "TUNVN-BUFF-20B", "TUNVN-BUFF-30B"];

/** Terbitkan/perbarui katalog TUNVN dari mirror tersinkron + FX saat ini.
 *  Tidak pernah mengaktifkan produk atau varian. */
export async function publishTunvnCatalog(db: DatabaseAccess, idrPerUsdt: number, opts: { force?: boolean; now?: number } = { force: true }): Promise<TunvnPublishResult> {
  if (!isTunvnSyncEnabled()) return { skipped: "not_configured" };
  if (!Number.isFinite(idrPerUsdt) || idrPerUsdt <= 0) return { ok: false, error: "fx_unavailable" };

  const now = opts.now ?? Date.now();
  const lease = JSON.stringify({ until: now + 45_000, owner: crypto.randomUUID() });
  const claimed = await db.execRun(`INSERT INTO store_settings(key,value) VALUES('tunvn_catalog_lease',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(store_settings.value,'$.until')<=?`, lease, now);
  if (claimed.changes !== 1) return { skipped: "claimed_elsewhere" };
  const fail = catalogFailureRecorder(db, "tunvn_catalog", now, TUNVN_CATALOG_MIN_INTERVAL_MS, { key: "tunvn_catalog_lease", value: lease });
  try {
    const synced = await syncTunvnCatalog(db, { ...opts, now, reserveStatements: 28, onFailure: fail });
    if ("ok" in synced && synced.ok === false) return { ok: false, error: synced.error };
    if ("skipped" in synced) return synced;

    const mirrors = await db.queryAll("SELECT supplier_product_id, name, price_usdt, stock, markup_percent FROM tunvn_products ORDER BY supplier_product_id") as MirrorRow[];
    const families = planFamilies(mirrors);
    if (!families.length) {
      await recordSyncSuccess(db, "tunvn_catalog", now);
      return { ok: true, families: 0, variants: 0, buff_variants: 0, idr_per_usdt: idrPerUsdt, activated: 0 };
    }

    const knownSlugs = [...new Set(families.flatMap(f => [f.family.slug, ...f.family.imageFromSlugs]))];
    const products = await db.queryAll(
      `SELECT id, slug, tunvn_family, image_url, is_active, id=(${TUNVN_MUSE_PARENT_ID_SQL}) AS is_muse_parent FROM products
        WHERE tunvn_family IS NOT NULL OR slug LIKE '%tunvn' OR slug IN (SELECT value FROM json_each(?))
           OR id=(${TUNVN_MUSE_PARENT_ID_SQL})`,
      JSON.stringify(knownSlugs),
    ) as ProductRow[];
    const productBySlug = new Map(products.map(p => [String(p.slug), p]));
    const productByFamily = new Map<string, ProductRow>();
    for (const p of products) {
      if (!p.tunvn_family) continue;
      if (productByFamily.has(p.tunvn_family)) return await fail("ambiguous_family_owner");
      productByFamily.set(p.tunvn_family, p);
    }
    const muse = products.find(p => Number(p.is_muse_parent) === 1);

    const accountVariants = await db.queryAll(
      `SELECT id, sku, product_id, tunvn_source_product_id, tunvn_admin_price_idr, price, is_active
         FROM product_variants WHERE tunvn_source_product_id IS NOT NULL`,
    ) as VariantRow[];

    const categories = await db.queryAll("SELECT id, slug FROM categories");
    const categoryIds = new Set(categories.map(c => Number(c.id)));
    const fallbackCategory = Number(categories.find(c => String(c.slug) === "ai-chatbot")?.id ?? 0) || null;

    const existingSlugs = new Set(productBySlug.keys());
    const plans = families.map(({ family, rows }) => {
      const existing = family.key === "muse" ? muse : productByFamily.get(family.key);
      // Muse belongs to the owner: never manufacture a replacement parent.
      if (family.key === "muse" && !existing) return null;
      const productId = existing ? Number(existing.id) : null;
      const slug = existing ? String(existing.slug) : uniqueSlug(family.slug, existingSlugs);
      const mappedCategory = mapSkCategory(family.name);
      const categoryId = categoryIds.has(mappedCategory) ? mappedCategory : fallbackCategory;
      if (!categoryId) return null;
      const image = resolveImage(family, productBySlug) ?? family.imageUrl ?? null;
      const members = rows.map(mirror => {
        const row = family.members.find(m => m.supplier_product_id === Number(mirror.supplier_product_id))!;
        const usable = mirror.price_usdt !== null && Number(mirror.price_usdt) > 0;
        const markup = Number(mirror.markup_percent ?? 35);
        const sell = usable ? tunvnSellPriceIdr(Number(mirror.price_usdt), idrPerUsdt, markup) : 0;
        return { mirror, row, usable, markup, sell };
      });
      const price = members.reduce((min, m) => (m.usable ? Math.min(min, m.sell) : min), Number.POSITIVE_INFINITY);
      const stock = members.reduce((sum, m) => sum + Math.max(0, Number(m.mirror.stock ?? 0)), 0);
      return { family, rows, existing, productId, slug, categoryId, image, members, price: Number.isFinite(price) ? price : 0, stock };
    }).filter((plan): plan is NonNullable<typeof plan> => Boolean(plan));

    if (!plans.length) {
      return await fail("category_missing");
    }

    let catalogChanged = false;
    const newProducts = plans.filter(plan => !plan.existing);
    if (newProducts.length) {
      const insertedProducts = await db.execRun(INSERT_PRODUCTS_SQL, JSON.stringify(newProducts.map(plan => ({
        category: plan.categoryId,
        name: plan.family.name,
        slug: plan.slug,
        description: tunvnDefaultDescription(plan.family.name),
        price: plan.price,
        image: plan.image,
        stock: plan.stock,
        family: plan.family.markFamily === false ? null : plan.family.key,
      }))));
      if (Number(insertedProducts.changes ?? 0) > 0) catalogChanged = true;
    }

    const variantBySource = new Map(accountVariants.map(v => [Number(v.tunvn_source_product_id), v]));
    const plannedIds = new Set(plans.flatMap(plan => plan.members.map(m => Number(m.mirror.supplier_product_id))));
    const inserts: Row[] = [];
    const updates: Row[] = [];
    for (const plan of plans) {
      for (const member of plan.members) {
        const id = Number(member.mirror.supplier_product_id);
        const existing = variantBySource.get(id);
        const price = member.usable && existing && Number(existing.tunvn_admin_price_idr) > 0
          ? Number(existing.tunvn_admin_price_idr)
          : member.usable ? member.sell : existing ? Number(existing.price) : 0;
        const stock = member.usable ? Math.max(0, Number(member.mirror.stock ?? 0)) : 0;
        if (!existing) {
          inserts.push({ product_id: plan.productId, family: plan.family.markFamily === false ? null : plan.family.key, sku: `TUNVN-${id}`, label: member.row.label, price, stock, sort: member.row.sort, sid: id });
        } else {
          updates.push({ vid: Number(existing.id), price, stock, admin_price: existing.tunvn_admin_price_idr ?? null, markup: member.markup, cas: 1 });
        }
      }
      // Varian akun yang mirror-nya hilang/dikecualikan tetap ada (histori) tetapi stok 0.
      for (const variant of accountVariants) {
        if (Number(variant.product_id) !== Number(plan.productId) || plannedIds.has(Number(variant.tunvn_source_product_id))) continue;
        updates.push({ vid: Number(variant.id), price: Number(variant.price), stock: 0, admin_price: variant.tunvn_admin_price_idr ?? null, markup: 0, cas: 0 });
      }
    }

    if (inserts.length) {
      const insRes = await db.execRun(INSERT_VARIANTS_SQL, JSON.stringify(inserts));
      if (Number(insRes.changes ?? 0) > 0) catalogChanged = true;
    }
    if (updates.length) {
      const updRes = await db.execRun(UPDATE_VARIANTS_SQL, JSON.stringify(updates));
      if (Number(updRes.changes ?? 0) > 0) catalogChanged = true;
    }

    await db.execRun(UPDATE_MIRRORS_SQL, idrPerUsdt, JSON.stringify(plans.flatMap(plan => plan.members.map(member => {
      const id = Number(member.mirror.supplier_product_id);
      // Modal tidak valid: pertahankan harga jual tersimpan, jangan tulis 0.
      const previous = variantBySource.get(id);
      return { sid: id, sell: member.usable ? member.sell : previous ? Number(previous.price) : 0 };
    }))));

    // Migration 0114 retired the legacy ChatGPT parents once; those URLs can now be reused.
    const retiredVars = await db.execRun(`UPDATE product_variants SET is_active=0 WHERE is_active<>0 AND EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=product_variants.product_id AND archive_parent.archived_at IS NULL) AND sku IN (${RETIRED_BUNDLE_SKUS.map(() => "?").join(",")})`, ...RETIRED_BUNDLE_SKUS);
    if (Number(retiredVars.changes ?? 0) > 0) catalogChanged = true;

    // Buff Muse: perilaku lama dipertahankan (probe tanpa charge, harga manual
    // admin, saklar admin tidak diubah sync). Pada cron (force=false), probe
    // /api/buff/check dibatasi minimal 3 menit; harga tetap dihitung ulang dari
    // tunvn_cost_usdt tersimpan + FX segar.
    const museId = productIdOf(muse);
    let buff = 0;
    let buffError: string | null = null;
    let buffChecked = false;
    if (museId > 0) {
      const existingRows = new Map<number, Row | null>();
      for (const quantityB of TUNVN_BUFF_VARIANT_B) {
        existingRows.set(
          quantityB,
          await db.queryFirst(
            "SELECT price, tunvn_markup_percent, tunvn_admin_price_idr, tunvn_cost_usdt, stock, is_active FROM product_variants WHERE sku=?",
            `TUNVN-BUFF-${quantityB}B`,
          ),
        );
      }
      const missingBuffVariant = TUNVN_BUFF_VARIANT_B.some((quantityB) => {
        const row = existingRows.get(quantityB);
        return !row || !(Number(row.tunvn_cost_usdt) > 0);
      });
      let checked: Awaited<ReturnType<typeof checkTunvnBuff>> | null = null;
      const status = opts.force ? [] : await db.queryAll(
        "SELECT key,value FROM store_settings WHERE key IN (?,?)", TUNVN_BUFF_SYNC_SETTING_KEY, TUNVN_BUFF_ERROR_KEY,
      );
      const lastSuccess = Number(status.find(row => row.key === TUNVN_BUFF_SYNC_SETTING_KEY)?.value ?? NaN);
      const previousError = parseStoredSyncError(status.find(row => row.key === TUNVN_BUFF_ERROR_KEY)?.value);
      const lastFailure = Date.parse(previousError?.at ?? "");
      const recent = (at: number) => Number.isFinite(at) && now >= at && now - at < TUNVN_BUFF_MIN_INTERVAL_MS;
      if (opts.force || (!recent(lastFailure) && (missingBuffVariant || !recent(lastSuccess)))) {
        checked = await checkTunvnBuff(1);
        if (checked.kind === "ok") {
          buffChecked = true;
        } else {
          const detail = checked.kind === "http_error" ? `http_${checked.status}`
            : checked.kind === "api_error" ? checked.detail : checked.reason;
          buffError = `buff_${checked.kind}:${detail}`;
          await recordSyncError(db, "tunvn_buff", buffError, now);
        }
      } else {
        // A throttled tick after failure must not refresh stale Buff assumptions.
        buffError = previousError?.error ?? null;
      }
      if (!buffError) {
        for (const quantityB of TUNVN_BUFF_VARIANT_B) {
          const sku = `TUNVN-BUFF-${quantityB}B`;
          const existing = existingRows.get(quantityB) ?? null;
          const markup = existing?.tunvn_markup_percent !== null && existing?.tunvn_markup_percent !== undefined
            ? Number(existing.tunvn_markup_percent) : 40;
          const adminPrice = existing?.tunvn_admin_price_idr !== null && existing?.tunvn_admin_price_idr !== undefined
            ? Number(existing.tunvn_admin_price_idr) : null;
          const costPerB = checked && checked.kind === "ok"
            ? checked.sell_price_usdt
            : Number(existing!.tunvn_cost_usdt) / quantityB;
          const sell = adminPrice !== null && adminPrice > 0
            ? adminPrice
            : tunvnBuffSellPriceIdr(quantityB, idrPerUsdt, { markupPercent: markup, costUsdtPerB: costPerB });
          const costUsdt = costPerB * quantityB;
          const stock = checked && checked.kind === "ok"
            ? (checked.fundable ? -1 : 0)
            : Number(existing?.stock ?? 0);
          const keepActive = existing ? Number(existing.is_active ?? 0) : 0;
          const buffRes = await db.execRun(
            `INSERT INTO product_variants (product_id, sku, label, price, stock, fulfillment_mode, is_active, sort_order, tunvn_buff_quantity_b, tunvn_cost_usdt, tunvn_markup_percent, tunvn_fx_idr_per_usdt,buyer_field_key,max_qty) WITH archive_candidate(product_id, sku, label, price, stock, fulfillment_mode, is_active, sort_order, tunvn_buff_quantity_b, tunvn_cost_usdt, tunvn_markup_percent, tunvn_fx_idr_per_usdt,buyer_field_key,max_qty) AS (VALUES (?,?,?,?, ?, 'manual', ?, ?, ?, ?, ?, ?, 'muse_invite_code',30)) SELECT * FROM archive_candidate WHERE EXISTS(SELECT 1 FROM products p WHERE p.id=archive_candidate.product_id AND p.archived_at IS NULL) ON CONFLICT(sku) DO UPDATE SET price=excluded.price, stock=excluded.stock, tunvn_cost_usdt=excluded.tunvn_cost_usdt,
               tunvn_markup_percent=excluded.tunvn_markup_percent, tunvn_fx_idr_per_usdt=excluded.tunvn_fx_idr_per_usdt,
               compare_price=CASE WHEN product_variants.compare_price IS NOT NULL AND product_variants.compare_price <= excluded.price THEN NULL ELSE product_variants.compare_price END,
               updated_at=datetime('now') WHERE EXISTS(SELECT 1 FROM products p WHERE p.id=product_variants.product_id AND p.archived_at IS NULL) AND product_variants.tunvn_markup_percent IS ? AND product_variants.tunvn_admin_price_idr IS ?`,
            museId, sku, `Buff Token Muse AI per ${quantityB}B`, sell, stock, keepActive,
            9 + TUNVN_BUFF_VARIANT_B.indexOf(quantityB) + 1, quantityB, costUsdt, markup, idrPerUsdt,
            existing?.tunvn_markup_percent ?? null, existing?.tunvn_admin_price_idr ?? null,
          );
          if (Number(buffRes.changes ?? 0) > 0 && (!existing || Number(existing.price) !== sell || Number(existing.stock) !== stock)) {
            catalogChanged = true;
          }
          buff++;
        }
      }
    }
    await db.execRun(RECOMPUTE_PRODUCTS_SQL);

    if (catalogChanged) {
      const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
      await bumpCatalogRevision("market", db);
    }
    if (buffChecked) {
      await db.execRun(
        `INSERT INTO store_settings(key,value,updated_at) VALUES(?,?,datetime('now')), (?, '', datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
        TUNVN_BUFF_SYNC_SETTING_KEY, String(now), TUNVN_BUFF_ERROR_KEY,
      );
    }
    await recordSyncSuccess(db, "tunvn_catalog", now);
    // Keep the existing manual publish failure response; cron reports partial health.
    if (buffError && opts.force) return { ok: false, error: buffError };
    const activated = plans.reduce((count, plan) => count + plan.members.filter(member => {
      const id = Number(member.mirror.supplier_product_id);
      const variant = variantBySource.get(id);
      return variant?.is_active === 1 && plan.existing?.is_active === 1 && variant.product_id === plan.productId;
    }).length, 0);
    return { ok: true, families: plans.length, variants: inserts.length + updates.filter(row => Number(row.cas) === 1).length, buff_variants: buff, idr_per_usdt: idrPerUsdt, activated, ...(buffError ? { buff_error: buffError } : {}) };
  } catch (error) {
    return await fail(catalogWriteFailure(error));
  } finally {
    await db.execRun("DELETE FROM store_settings WHERE key='tunvn_catalog_lease' AND value=?", lease).catch(() => undefined);
  }
}

type FamilyPlan = { family: TunvnFamily; rows: MirrorRow[] };

/** Kelompokkan mirror per keluarga. Id tak dikenal memakai fallback 1:1. */
export function planFamilies(mirrors: MirrorRow[]): FamilyPlan[] {
  const byKey = new Map<string, FamilyPlan>();
  for (const mirror of mirrors) {
    const id = Number(mirror.supplier_product_id);
    // #60 (API TEST) tidak pernah masuk katalog, bahkan sebagai fallback.
    if (isTunvnExcludedProduct(id)) continue;
    const mapped = tunvnFamilyForSupplierId(id);
    const family = mapped?.family ?? tunvnFallbackFamily(id, String(mirror.name ?? ""));
    const plan = byKey.get(family.key) ?? { family, rows: [] };
    plan.rows.push(mirror);
    byKey.set(family.key, plan);
  }
  return [...byKey.values()].sort((a, b) => a.family.slug.localeCompare(b.family.slug));
}

function productIdOf(product: ProductRow | undefined): number {
  return product ? Number(product.id) : 0;
}

function uniqueSlug(base: string, taken: Set<string>): string {
  let slug = base;
  for (let attempt = 2; taken.has(slug); attempt++) {
    const suffix = `-${attempt}-tunvn`;
    slug = supplierSlug(base.replace(/-tunvn$/, ""), suffix);
  }
  taken.add(slug);
  return slug;
}

/** Gambar dari produk existing: kandidat pertama (urutan peta) yang punya URL. */
function resolveImage(family: TunvnFamily, bySlug: Map<string, ProductRow>): string | null {
  for (const slug of family.imageFromSlugs) {
    const url = bySlug.get(slug)?.image_url;
    if (typeof url === "string" && url.trim()) return url;
  }
  return null;
}

const INSERT_PRODUCTS_SQL = `INSERT INTO products
  (category_id,name,slug,description,price,image_url,stock,is_active,sort_order,source,fulfillment_mode,telegram_enabled,tunvn_family,created_at,updated_at)
SELECT json_extract(j.value,'$.category'),json_extract(j.value,'$.name'),json_extract(j.value,'$.slug'),
  json_extract(j.value,'$.description'),json_extract(j.value,'$.price'),json_extract(j.value,'$.image'),
  json_extract(j.value,'$.stock'),0,
  COALESCE((SELECT MIN(999989, MAX(sort_order)) + 10 FROM products),10),
  'manual','manual',1,json_extract(j.value,'$.family'),datetime('now'),datetime('now')
FROM json_each(?) AS j
WHERE NOT EXISTS(SELECT 1 FROM products p WHERE p.tunvn_family=json_extract(j.value,'$.family'))`;

const INSERT_VARIANTS_SQL = `INSERT INTO product_variants
  (product_id,sku,label,price,stock,fulfillment_mode,is_active,sort_order,tunvn_source_product_id,created_at,updated_at)
SELECT p.id,json_extract(j.value,'$.sku'),json_extract(j.value,'$.label'),json_extract(j.value,'$.price'),
  json_extract(j.value,'$.stock'),'manual',0,json_extract(j.value,'$.sort'),json_extract(j.value,'$.sid'),
  datetime('now'),datetime('now')
FROM json_each(?) AS j JOIN products p ON (j.value->>'product_id' IS NULL OR p.id=j.value->>'product_id')
  AND (p.tunvn_family=j.value->>'family' OR (j.value->>'family' IS NULL AND p.id=j.value->>'product_id'))
WHERE p.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM product_variants v WHERE v.tunvn_source_product_id=json_extract(j.value,'$.sid'))
ON CONFLICT(sku) DO UPDATE SET tunvn_source_product_id=excluded.tunvn_source_product_id
  WHERE product_variants.tunvn_source_product_id IS NULL AND product_variants.product_id=excluded.product_id`;

const UPDATE_VARIANTS_SQL = `UPDATE product_variants AS pv
SET price=json_extract(j.value,'$.price'), stock=json_extract(j.value,'$.stock'),
  compare_price=CASE WHEN pv.compare_price IS NOT NULL AND pv.compare_price <= json_extract(j.value,'$.price') THEN NULL ELSE pv.compare_price END,
  updated_at=datetime('now')
FROM json_each(?) AS j
WHERE EXISTS(SELECT 1 FROM products archive_parent WHERE archive_parent.id=pv.product_id AND archive_parent.archived_at IS NULL) AND pv.id=json_extract(j.value,'$.vid') AND pv.tunvn_source_product_id IS NOT NULL
  AND pv.tunvn_admin_price_idr IS json_extract(j.value,'$.admin_price')
  AND (json_extract(j.value,'$.cas')=0 OR EXISTS(SELECT 1 FROM tunvn_products t
        WHERE t.supplier_product_id=pv.tunvn_source_product_id AND t.markup_percent=json_extract(j.value,'$.markup')))
  AND (pv.price IS NOT json_extract(j.value,'$.price') OR pv.stock IS NOT json_extract(j.value,'$.stock'))`;

const UPDATE_MIRRORS_SQL = `UPDATE tunvn_products AS t
SET axvara_product_id=(SELECT pv.product_id FROM product_variants pv WHERE pv.tunvn_source_product_id=t.supplier_product_id),
  sell_price_idr=json_extract(j.value,'$.sell'),
  fx_idr_per_usdt=?,
  visible=CASE WHEN EXISTS(SELECT 1 FROM product_variants pv JOIN products p ON p.id=pv.product_id
    WHERE pv.tunvn_source_product_id=t.supplier_product_id AND pv.is_active=1 AND p.is_active=1 AND p.archived_at IS NULL) THEN 1 ELSE 0 END,
  updated_at=datetime('now')
FROM json_each(?) AS j
WHERE t.supplier_product_id=json_extract(j.value,'$.sid')`;

const RECOMPUTE_PRODUCTS_SQL = `UPDATE products SET
  price=COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id=products.id AND is_active=1),price),
  stock=CASE WHEN EXISTS(SELECT 1 FROM product_variants WHERE product_id=products.id AND is_active=1 AND stock=-1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock,0)) FROM product_variants WHERE product_id=products.id AND is_active=1),0) END,
  updated_at=datetime('now')
WHERE products.archived_at IS NULL AND EXISTS(SELECT 1 FROM product_variants pv WHERE pv.product_id=products.id
  AND (pv.tunvn_source_product_id IS NOT NULL OR pv.tunvn_buff_quantity_b IS NOT NULL))`;
