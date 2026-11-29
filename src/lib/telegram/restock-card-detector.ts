// src/lib/telegram/restock-card-detector.ts — Detektor pusat kartu restok DM
// (N6, keputusan owner 29 Nov 2026). Dijalankan cron lite `promo` tiap menit.
//
// Satu scan varian dibandingkan dengan snapshot `restock_card_state`
// (migrasi 0172). Kenaikan stok NYATA pada varian yang terlihat pembeli
// Telegram membuka jendela gabung 3 menit; saat jendela tutup satu kartu per
// varian (per locale) diantrekan lewat infrastruktur siaran (BROADCAST_QUEUE +
// worker, idempoten, retry & pacing Telegram) — tidak ada sendMessage di sini.
//
// "Nyata" per jenis varian:
//  - unique (stok sendiri, satu kredensial per unit): hanya unit
//    fulfillment_inventory BARU (id di atas watermark) yang masih available.
//    Unit reserved yang dilepas order batal/kedaluwarsa tidak punya id baru.
//  - WR / SK: stok yang dilaporkan supplier (`wr_variants.wr_stock`,
//    `sk_products.sk_stock`), tidak pernah dikurangi reservasi lokal.
//  - lainnya (stok sendiri shared/manual berstok terbatas, TUNVN/AIVault/
//    StoreBat/Mirai): stok varian + qty order pending yang masih memegang
//    reservasi, sehingga reservasi dibuat/dilepas tidak mengubah level.
// Diabaikan: stok tak terbatas (-1), varian supplier Made-By-Order/antrean
// (`buyerDeliveryKind` ≠ instant untuk WR/SK/PixelVerif), varian/produk
// tersembunyi (nonaktif, arsip, telegram_enabled=0, pecundang grup, pecundang
// slot merge_variants).
// Angka `Ditambah` dibatasi paling banyak sama dengan `Total tersedia` saat
// jendela ditutup agar tidak tampil janggal bila sebagian stok terjual cepat.
//
// Filter anti-spam untuk varian supplier eksternal (WR/SK/TUNVN/AIVault/
// StoreBat/Mirai — stok bisa naik +1 karena order batal reseller lain di
// supplier): jendela kartu baru hanya dibuka bila:
//   (1) sebelumnya habis (< min_qty, biasanya 0) lalu kembali tersedia, ATAU
//   (2) sebelumnya stok menipis (<= 5) lalu bertambah signifikan (>= +10),
// dengan cooldown 2 lapis per varian (`last_card_at`):
//   - restok besar (>= +10): cooldown 2 jam (agar produk laris seperti Muse AI
//     yang ludes cepat lalu diisi ulang besar lagi tetap cepat dikabari),
//   - restok kecil dari habis (0 -> 1..9): cooldown 6 jam (anti-flapping 0↔1).
// Varian milik sendiri yang dikelola manual di Admin (`source='manual'` tanpa
// tautan/family supplier — mode `manual`, `shared`, maupun `unique`) tetap
// mengabari setiap penambahan stok nyata (tetap digabung dalam jendela 3 mnt).
//
// Flag `store_settings.telegram_restock_cards_enabled` default MATI: selama
// mati snapshot tetap maju (menyalakan tidak meledakkan kenaikan lama) tetapi
// tidak ada kampanye. Run pertama (tabel kosong) hanya mengisi snapshot.

import type { DatabaseAccess } from "@/lib/db-access";
import type { D1Statement } from "@/lib/db";
import { TELEGRAM_PROMO_TEMPLATE_ID, type BroadcastSnapshot } from "@/lib/broadcasts/model";
import { BROADCAST_QUEUE_MODE_KEY, enqueueCampaignDeliveriesToQueue } from "@/lib/broadcasts/queue";
import { TELEGRAM_ELIGIBLE, contentFingerprint } from "@/lib/broadcasts/store";
import { buyerDeliveryKind, formatVariantLabel } from "@/lib/catalog";
import { productDisplayName } from "@/lib/i18n/product-name";
import { effectiveVariantStock } from "@/lib/catalog-availability";
import { hasAutomaticSupplierDelivery } from "@/lib/buyer-fields";
import { groupCardNameSql, notLoserProductSql, notLoserSlotVariantSql } from "@/lib/product-groups";
import type { FxSnapshot } from "@/lib/payments/fx";
import { loadCurrentFxSnapshot } from "@/lib/payments/market-snapshot";
import {
  restockCampaignId,
  restockCardHtml,
  restockCardKeyboard,
  restockCardPrice,
  type RestockCardLocale,
} from "@/lib/telegram/restock-card";

type Row = Record<string, unknown>;

export const TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY = "telegram_restock_cards_enabled";
/** Kenaikan berulang pada varian yang sama dalam jendela ini = satu kartu. */
export const RESTOCK_CARD_MERGE_WINDOW_MS = 3 * 60_000;
/** Jeda minimum antar kartu supplier untuk restok kecil dari habis (0→1..9, anti-flapping 0↔1). */
export const RESTOCK_CARD_SUPPLIER_COOLDOWN_MS = 6 * 3_600_000;
/** Jeda minimum antar kartu supplier untuk restok besar (>= +10, mis. produk laris ludes lalu isi ulang banyak). */
export const RESTOCK_CARD_SUPPLIER_LARGE_COOLDOWN_MS = 2 * 3_600_000;
/** Batas stok sebelumnya agar varian supplier dianggap menipis (bukan melimpah). */
export const RESTOCK_CARD_LOW_STOCK_THRESHOLD = 5;
/** Kenaikan minimum kategori restok besar supplier (stok menipis -> restok besar & cooldown 2 jam). */
export const RESTOCK_CARD_LOW_STOCK_MIN_DELTA = 10;
/** Kartu yang belum terkirim setelah ini dilewati (stok bisa sudah habis). */
export const RESTOCK_CARD_TTL_MS = 3 * 3_600_000;
/** Batas kartu (varian) per tick; sisanya tetap terbuka untuk tick berikutnya. */
export const RESTOCK_CARDS_PER_TICK = 5;
const STATE_UPSERT_CHUNK = 400;
const LOCALES: RestockCardLocale[] = ["id", "en"];

export type RestockDetectResult = {
  scanned: number;
  written: number;
  cards: number;
  campaigns: number;
  deliveries: number;
  queuedMessages: number;
  opened: number;
  dropped: number;
  deferred: number;
  enabled: boolean;
  seeded?: boolean;
  skipped?: "no_d1" | "query_budget";
};

export function restockCardsFlagEnabled(value: unknown): boolean {
  return String(value ?? "").trim().toLowerCase() === "true";
}

type StateRow = { level: number; invMaxId: number; pendingAdded: number; pendingSince: string | null };

type Candidate = {
  variantId: number;
  productId: number;
  displayProductId: number;
  productName: string;
  productNameEn: string | null;
  labelId: string;
  labelEn: string;
  price: number;
  total: number;
  added: number;
  pendingSince: string;
};

const SCAN_SQL = `SELECT pv.id, pv.product_id, pv.sku, pv.label, pv.duration_label, pv.duration_value, pv.duration_unit,
    pv.price, pv.stock, pv.min_qty, pv.max_qty, pv.fulfillment_mode, pv.buyer_field_key,
    pv.tunvn_source_product_id, pv.tunvn_buff_quantity_b, pv.aivault_service_id, pv.storebat_product_id, pv.mirai_package_code,
    pv.wr_variant_id, pv.sk_variant_id,
    p.slug AS product_slug, p.source AS product_source, p.aivault_family, p.storebat_family, p.mirai_family, p.pixelverif_family,
    wv.wr_delivery_class, wv.wr_stock, sp.sk_order_process, sp.sk_stock, sp.sk_description,
    CASE WHEN pv.fulfillment_mode='unique' THEN (SELECT COUNT(*) FROM fulfillment_inventory fi
      WHERE fi.product_id=pv.product_id AND fi.variant_id=pv.id AND fi.status='available') END AS inventory_available,
    CASE WHEN pv.fulfillment_mode='unique' THEN (SELECT COALESCE(MAX(fi.id),0) FROM fulfillment_inventory fi
      WHERE fi.product_id=pv.product_id AND fi.variant_id=pv.id) END AS inv_max_id,
    CASE WHEN pv.fulfillment_mode='unique' THEN (SELECT COUNT(*) FROM fulfillment_inventory fi
      WHERE fi.product_id=pv.product_id AND fi.variant_id=pv.id AND fi.status='available'
        AND fi.id>COALESCE(s.inv_max_id,0)) END AS inv_new_available,
    s.variant_id AS s_variant_id, s.level AS s_level, s.inv_max_id AS s_inv_max_id,
    s.pending_added AS s_pending_added, s.pending_since AS s_pending_since,
    s.last_card_at AS s_last_card_at,
    CASE WHEN pv.is_active=1 AND p.is_active=1 AND p.archived_at IS NULL AND COALESCE(p.telegram_enabled,1)=1
      AND ${notLoserSlotVariantSql("pv")}
      AND (${notLoserProductSql("p")} OR mw.winner_id IS NOT NULL) THEN 1 ELSE 0 END AS visible,
    COALESCE(mw.winner_id, p.id) AS display_product_id,
    COALESCE(${groupCardNameSql("dp")}, ${groupCardNameSql("p")}, CASE WHEN dp.id IS NULL THEN p.name ELSE dp.name END) AS display_name,
    COALESCE(${groupCardNameSql("dp")}, ${groupCardNameSql("p")}, CASE WHEN dp.id IS NULL THEN p.name_en ELSE dp.name_en END) AS display_name_en
  FROM product_variants pv
  JOIN products p ON p.id=pv.product_id
  LEFT JOIN wr_variants wv ON wv.wr_variant_id=pv.wr_variant_id
  LEFT JOIN sk_products sp ON sp.sk_variant_id=pv.sk_variant_id
  LEFT JOIN restock_card_state s ON s.variant_id=pv.id
  LEFT JOIN (
    SELECT mm.product_id AS member_id, MIN(mg.winner_product_id) AS winner_id
      FROM product_groups mg
      JOIN product_group_members mm ON mm.group_id=mg.id
      JOIN products wp ON wp.id=mg.winner_product_id
     WHERE mg.mode='merge_variants' AND mg.winner_product_id IS NOT NULL
       AND mm.product_id<>mg.winner_product_id
       AND wp.is_active=1 AND wp.archived_at IS NULL AND COALESCE(wp.telegram_enabled,1)=1
       AND ${notLoserProductSql("wp")}
     GROUP BY mm.product_id
  ) mw ON mw.member_id=p.id
  LEFT JOIN products dp ON dp.id=mw.winner_id`;

/** Qty per varian yang masih dipegang order Market pending (reservasi stok aktif). */
export async function pendingReservedQty(db: DatabaseAccess): Promise<Map<number, number>> {
  const rows = await db.queryAll(
    `SELECT items FROM orders
      WHERE status='pending' AND payment_status IN ('unpaid','pending','expired','failed')
        AND COALESCE(order_kind,'apps')='apps'`,
  );
  const out = new Map<number, number>();
  for (const row of rows) {
    let items: unknown;
    try { items = JSON.parse(String(row.items ?? "[]")); } catch { continue; }
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const variantId = Number((item as Row)?.variant_id);
      const qty = Number((item as Row)?.qty);
      if (!Number.isSafeInteger(variantId) || variantId <= 0 || !Number.isFinite(qty) || qty <= 0) continue;
      out.set(variantId, (out.get(variantId) ?? 0) + Math.floor(qty));
    }
  }
  return out;
}

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Level stok yang dibandingkan antar tick (lihat komentar modul). -1 = tak terbatas. */
export function observedLevel(row: Row, pending: Map<number, number>): number {
  const stock = num(row.stock, -1);
  if (String(row.wr_variant_id ?? "").trim() && row.wr_stock != null) return num(row.wr_stock, 0);
  if (String(row.sk_variant_id ?? "").trim() && row.sk_stock != null) return num(row.sk_stock, 0);
  if (stock === -1) return -1;
  return stock + (pending.get(num(row.id)) ?? 0);
}

function isInstant(row: Row): boolean {
  return buyerDeliveryKind({
    fulfillment_mode: row.fulfillment_mode,
    wr_delivery_class: row.wr_delivery_class,
    sk_order_process: row.sk_order_process,
    wr_variant_id: row.wr_variant_id,
    sk_variant_id: row.sk_variant_id,
    ...(hasAutomaticSupplierDelivery(row) ? { automatic_delivery: true } : {}),
  }) === "instant";
}

function parseUtcMs(value: unknown): number {
  if (value == null) return NaN;
  const text = String(value).trim();
  if (!text) return NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) {
    return Date.parse(text.replace(" ", "T") + "Z");
  }
  return Date.parse(text);
}

/** Varian stok milik sendiri yang dikelola manual di Admin (bukan katalog supplier eksternal). */
function isOwnStockVariant(row: Row): boolean {
  const source = String(row.product_source ?? "manual").trim().toLowerCase();
  if (source !== "manual") return false;
  return !(
    String(row.wr_variant_id ?? "").trim()
    || String(row.sk_variant_id ?? "").trim()
    || row.tunvn_source_product_id != null
    || row.tunvn_buff_quantity_b != null
    || row.aivault_service_id != null
    || row.storebat_product_id != null
    || row.mirai_package_code != null
    || String(row.aivault_family ?? "").trim()
    || String(row.storebat_family ?? "").trim()
    || String(row.mirai_family ?? "").trim()
    || String(row.pixelverif_family ?? "").trim()
  );
}

/** Produk manual milik sendiri (bukan supplier MBO) yang memakai stok angka terbatas. */
function isOwnManualVariant(row: Row): boolean {
  return isOwnStockVariant(row) && String(row.fulfillment_mode ?? "manual").trim().toLowerCase() === "manual";
}

function buyerTotal(row: Row): number {
  return effectiveVariantStock({
    stock: num(row.stock, -1),
    fulfillment_mode: String(row.fulfillment_mode ?? "manual"),
    inventory_available: row.inventory_available == null ? null : num(row.inventory_available),
  });
}

function variantLabel(row: Row, locale: RestockCardLocale): string {
  return formatVariantLabel({
    label: String(row.label ?? ""),
    duration_label: row.duration_label == null ? null : String(row.duration_label),
    duration_value: row.duration_value == null ? null : num(row.duration_value),
    duration_unit: row.duration_unit == null ? null : String(row.duration_unit) as never,
    sk_description: row.sk_description == null ? null : String(row.sk_description),
    wr_variant_id: row.wr_variant_id,
    sk_variant_id: row.sk_variant_id,
  }, locale);
}

export async function detectRestockCards(
  db: DatabaseAccess,
  now = new Date(),
): Promise<RestockDetectResult> {
  const out: RestockDetectResult = {
    scanned: 0, written: 0, cards: 0, campaigns: 0, deliveries: 0, queuedMessages: 0,
    opened: 0, dropped: 0, deferred: 0, enabled: false,
  };
  const d1 = db.getD1();
  if (!d1) return { ...out, skipped: "no_d1" };
  if (!db.canSpend(4)) return { ...out, skipped: "query_budget" };

  const guard = await db.queryFirst(
    `SELECT (SELECT value FROM store_settings WHERE key=?) AS enabled,
            (SELECT value FROM store_settings WHERE key=?) AS queue_mode,
            EXISTS(SELECT 1 FROM restock_card_state) AS seeded`,
    TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY,
    BROADCAST_QUEUE_MODE_KEY,
  );
  const seeded = Number(guard?.seeded ?? 0) === 1;
  const botReady = process.env.TELEGRAM_BOT_ENABLED === "true" && Boolean(process.env.TELEGRAM_BOT_TOKEN);
  const enabled = seeded && botReady && restockCardsFlagEnabled(guard?.enabled);
  out.enabled = enabled;
  if (!seeded) out.seeded = true;

  const [rows, pending] = await Promise.all([db.queryAll(SCAN_SQL), pendingReservedQty(db)]);
  out.scanned = rows.length;
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const writes: [number, number, number, number, string | null][] = [];
  const due: Candidate[] = [];

  for (const row of rows) {
    const variantId = num(row.id);
    if (!Number.isSafeInteger(variantId) || variantId <= 0) continue;
    const unique = String(row.fulfillment_mode ?? "") === "unique";
    const hasState = row.s_variant_id != null;
    const prev: StateRow = {
      level: num(row.s_level, 0),
      invMaxId: num(row.s_inv_max_id, 0),
      pendingAdded: num(row.s_pending_added, 0),
      pendingSince: row.s_pending_since == null ? null : String(row.s_pending_since),
    };
    const level = observedLevel(row, pending);
    const invMaxId = unique ? Math.max(prev.invMaxId, num(row.inv_max_id, 0)) : prev.invMaxId;
    // Tanpa snapshot (varian baru) = level sebelumnya 0 → "baru bisa dibeli".
    let delta = 0;
    if (seeded) {
      if (unique) delta = Math.max(0, num(row.inv_new_available, 0));
      else if (level >= 0 && (!hasState || prev.level >= 0)) delta = Math.max(0, level - (hasState ? prev.level : 0));
    }
    const total = buyerTotal(row);
    const minQty = Math.max(1, num(row.min_qty, 1));
    const ownStock = isOwnStockVariant(row);
    const eligible = Number(row.visible) === 1 && total !== -1 && total >= minQty
      && (isInstant(row) || isOwnManualVariant(row));
    const lastCardAtMs = parseUtcMs(row.s_last_card_at);
    const elapsedSinceCardMs = Number.isFinite(lastCardAtMs) ? nowMs - lastCardAtMs : Infinity;
    const supplierCooldownFor = (addedAmount: number) =>
      addedAmount >= RESTOCK_CARD_LOW_STOCK_MIN_DELTA
        ? RESTOCK_CARD_SUPPLIER_LARGE_COOLDOWN_MS
        : RESTOCK_CARD_SUPPLIER_COOLDOWN_MS;

    const next: StateRow = { level, invMaxId, pendingAdded: prev.pendingAdded, pendingSince: prev.pendingSince };
    if (!enabled) {
      next.pendingAdded = 0;
      next.pendingSince = null;
    } else if (next.pendingSince && !ownStock && elapsedSinceCardMs < supplierCooldownFor(next.pendingAdded)) {
      out.dropped++;
      next.pendingAdded = 0;
      next.pendingSince = null;
    } else if (delta > 0 && eligible) {
      if (next.pendingSince) {
        next.pendingAdded += delta;
      } else {
        const wasOutOfStock = !hasState || prev.level < minQty;
        const wasLowStock = hasState && prev.level >= minQty && prev.level <= RESTOCK_CARD_LOW_STOCK_THRESHOLD;
        const isLargeRestock = delta >= RESTOCK_CARD_LOW_STOCK_MIN_DELTA;
        const cooldownOk = ownStock || elapsedSinceCardMs >= supplierCooldownFor(delta);
        const qualifies =
          ownStock
          || (cooldownOk && (wasOutOfStock || (wasLowStock && isLargeRestock)));
        if (qualifies) {
          next.pendingSince = nowIso;
          next.pendingAdded = delta;
          out.opened++;
        }
      }
    }
    if (enabled && next.pendingSince && nowMs - Date.parse(next.pendingSince) >= RESTOCK_CARD_MERGE_WINDOW_MS) {
      const effectiveAdded = Math.min(next.pendingAdded, total);
      if (eligible && effectiveAdded > 0) {
        due.push({
          variantId,
          productId: num(row.product_id),
          displayProductId: num(row.display_product_id, num(row.product_id)),
          productName: String(row.display_name ?? ""),
          productNameEn: row.display_name_en == null || String(row.display_name_en).trim() === "" ? null : String(row.display_name_en),
          labelId: variantLabel(row, "id"),
          labelEn: variantLabel(row, "en"),
          price: num(row.price),
          total,
          added: effectiveAdded,
          pendingSince: next.pendingSince,
        });
      } else {
        // Stok habis/tersembunyi lagi sebelum jendela tutup: tidak ada kartu.
        next.pendingAdded = 0;
        next.pendingSince = null;
        out.dropped++;
      }
    }
    const changed = !hasState || next.level !== prev.level || next.invMaxId !== prev.invMaxId
      || next.pendingAdded !== prev.pendingAdded || next.pendingSince !== prev.pendingSince;
    if (changed) writes.push([variantId, next.level, next.invMaxId, next.pendingAdded, next.pendingSince]);
  }

  for (let i = 0; i < writes.length; i += STATE_UPSERT_CHUNK) {
    if (!db.canSpend(1)) return { ...out, skipped: "query_budget" };
    const chunk = writes.slice(i, i + STATE_UPSERT_CHUNK);
    await db.execRun(
      `INSERT INTO restock_card_state(variant_id, level, inv_max_id, pending_added, pending_since, updated_at)
       SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'),
              json_extract(value,'$[3]'), json_extract(value,'$[4]'), ?
         FROM json_each(?) WHERE true
       ON CONFLICT(variant_id) DO UPDATE SET level=excluded.level, inv_max_id=excluded.inv_max_id,
         pending_added=excluded.pending_added, pending_since=excluded.pending_since, updated_at=excluded.updated_at`,
      nowIso,
      JSON.stringify(chunk),
    );
    out.written += chunk.length;
  }

  if (!enabled || !due.length) return out;
  due.sort((a, b) => a.pendingSince.localeCompare(b.pendingSince) || a.variantId - b.variantId);
  // Baca kurs USD/IDR segar SEKALI per tick hanya bila ada kartu siap kirim
  // (sumber tunggal yang sama dengan tombol/harga bot: D1 snapshot → env → null).
  const fx = db.canSpend(17) ? await loadCurrentFxSnapshot(d1, nowMs).catch(() => null) : null;
  const expiresAt = new Date(nowMs + RESTOCK_CARD_TTL_MS).toISOString();
  for (const card of due) {
    if (out.cards >= RESTOCK_CARDS_PER_TICK || !db.canSpend(16)) {
      out.deferred++;
      continue;
    }
    const enqueued = await enqueueRestockCard(db, card, { nowIso, expiresAt, queueMode: guard?.queue_mode ?? null, fx });
    out.cards++;
    out.campaigns += enqueued.campaigns;
    out.deliveries += enqueued.deliveries;
    out.queuedMessages += enqueued.queuedMessages;
  }
  return out;
}

/**
 * Satu kartu = satu kampanye per locale (mata uang mengikuti locale seperti
 * `render-prefs.ts`: ID→IDR, EN→USD bila FX segar tersedia, fallback IDR).
 * Penerima = pengguna bot yang layak promo (TELEGRAM_ELIGIBLE). Pelanggan 🔔
 * restok lama untuk produk ini disisipkan DULUAN (id delivery lebih kecil →
 * diproses lebih dulu) dan langganannya ditandai `sent` agar kartu ini
 * menggantikan pesan restok lama (tanpa dobel). Seluruh pernyataan + penutupan
 * jendela (CAS pending_since) dalam satu batch.
 */
async function enqueueRestockCard(
  db: DatabaseAccess,
  card: Candidate,
  ctx: { nowIso: string; expiresAt: string; queueMode: unknown; fx: FxSnapshot | null },
): Promise<{ campaigns: number; deliveries: number; queuedMessages: number }> {
  const d1 = db.getD1()!;
  const statements: D1Statement[] = [
    d1.prepare(
      `INSERT OR IGNORE INTO broadcast_templates(id, name, title, body, cta_label, cta_url, archived)
       VALUES (?, 'Promo Otomatis Telegram', 'Promo Otomatis Telegram', 'Template sistem promo otomatis Telegram.', '', '', 1)`,
    ).bind(TELEGRAM_PROMO_TEMPLATE_ID),
  ];
  const campaignIndex: { id: string; insert: number; deliveries: number[] }[] = [];
  for (const locale of LOCALES) {
    const id = await restockCampaignId(card.variantId, card.pendingSince, locale);
    const productName = productDisplayName({ name: card.productName, nameEn: card.productNameEn }, locale);
    const fx = locale === "en" ? ctx.fx : null;
    const { currency } = restockCardPrice(card.price, locale, fx);
    const messageHtml = restockCardHtml({
      productName,
      variantLabel: locale === "en" ? card.labelEn : card.labelId,
      price: card.price,
      added: card.added,
      total: card.total,
      locale,
      fx,
    });
    const title = `Kartu restok #${card.variantId} (${locale.toUpperCase()})`;
    const snapshot: BroadcastSnapshot = {
      name: title,
      title,
      body: messageHtml,
      cta_label: "",
      cta_url: "",
      restock: {
        kind: "telegram_restock",
        variantId: card.variantId,
        productId: card.displayProductId,
        locale,
        currency,
        messageHtml,
        replyMarkup: restockCardKeyboard(card.variantId, locale),
        expiresAt: ctx.expiresAt,
      },
    };
    const fingerprint = await contentFingerprint({ kind: "telegram_restock", variantId: card.variantId, since: card.pendingSince, locale });
    const localeSql = locale === "en" ? "t.locale='en'" : "COALESCE(t.locale,'id')<>'en'";
    const entry = { id, insert: statements.length, deliveries: [] as number[] };
    statements.push(d1.prepare(
      `INSERT OR IGNORE INTO broadcast_campaigns(id, fingerprint, template_id, template_revision, snapshot_json, channels_json, status, created_by, created_at)
       VALUES (?, ?, ?, 1, ?, '["telegram"]', 'preparing', 'cron:restock', ?)`,
    ).bind(id, fingerprint, TELEGRAM_PROMO_TEMPLATE_ID, JSON.stringify(snapshot), ctx.nowIso));
    entry.deliveries.push(statements.length);
    statements.push(d1.prepare(
      `INSERT OR IGNORE INTO broadcast_deliveries(campaign_id, channel, recipient_id, destination, next_attempt_at, updated_at)
       SELECT c.id, 'telegram', t.user_id, t.chat_id, ?, ?
         FROM broadcast_campaigns c, telegram_users t
        WHERE c.id=? AND c.status='preparing' AND ${TELEGRAM_ELIGIBLE} AND ${localeSql}
          AND EXISTS(SELECT 1 FROM telegram_restock_alerts ra WHERE ra.user_id=t.user_id AND ra.status='pending' AND ra.product_id IN (?, ?))
        ORDER BY t.user_id`,
    ).bind(ctx.nowIso, ctx.nowIso, id, card.displayProductId, card.productId));
    entry.deliveries.push(statements.length);
    statements.push(d1.prepare(
      `INSERT OR IGNORE INTO broadcast_deliveries(campaign_id, channel, recipient_id, destination, next_attempt_at, updated_at)
       SELECT c.id, 'telegram', t.user_id, t.chat_id, ?, ?
         FROM broadcast_campaigns c, telegram_users t
        WHERE c.id=? AND c.status='preparing' AND ${TELEGRAM_ELIGIBLE} AND ${localeSql}
        ORDER BY t.user_id`,
    ).bind(ctx.nowIso, ctx.nowIso, id));
    statements.push(d1.prepare(
      `UPDATE telegram_restock_alerts SET status='sent', notified_at=datetime('now')
        WHERE status='pending' AND product_id IN (?, ?)
          AND user_id IN (SELECT recipient_id FROM broadcast_deliveries WHERE campaign_id=? AND channel='telegram')`,
    ).bind(card.displayProductId, card.productId, id));
    statements.push(d1.prepare(
      `UPDATE broadcast_campaigns SET status='queued' WHERE id=? AND status='preparing'`,
    ).bind(id));
    campaignIndex.push(entry);
  }
  statements.push(d1.prepare(
    `UPDATE restock_card_state SET pending_added=0, pending_since=NULL, last_card_at=?, updated_at=?
      WHERE variant_id=? AND pending_since=?`,
  ).bind(ctx.nowIso, ctx.nowIso, card.variantId, card.pendingSince));

  const results = await d1.batch(statements);
  let campaigns = 0;
  let deliveries = 0;
  let queuedMessages = 0;
  for (const entry of campaignIndex) {
    if (!Number(results[entry.insert]?.meta?.changes ?? 0)) continue;
    campaigns++;
    const inserted = entry.deliveries.reduce((sum, idx) => sum + Number(results[idx]?.meta?.changes ?? 0), 0);
    deliveries += inserted;
    if (inserted > 0) {
      const queued = await enqueueCampaignDeliveriesToQueue(entry.id, db, { modeValue: ctx.queueMode });
      queuedMessages += queued.enqueuedMessages;
    }
  }
  return { campaigns, deliveries, queuedMessages };
}
