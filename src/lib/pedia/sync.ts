import { pediaBounds } from "./bounds";
// src/lib/pedia/sync.ts — Terapkan diff katalog IndoSMM → D1 (PEDIA-PRD §9.3, PD-30–33).
//
// Kontrak dengan proxy VPS:
//   Header  x-supplier-sync-token: <SUPPLIER_SYNC_TOKEN>  (cek di route)
//   Body    { source: "indosmm",
//             services: [{service_id,name,type,category,rate,min_qty,max_qty,
//                          api_refill,api_cancel,api_dripfeed}],
//             removed_service_ids: number[], heartbeat?: true }
//   2xx = TERSIMPAN (VPS baru memajukan snapshot-nya).
//
// Setelah upsert: untuk tingkat yang terhubung → hitung ulang
// `package_prices_json` (rumus §7.2) + guard margin PD-32/33:
// - rate naik hingga harga_jual − modal < min_profit → tingkat nonaktif
//   otomatis (`is_active=0`, `auto_disabled_reason='margin'`) + notif admin.
// - layanan hilang dari daftar → tingkat terkait nonaktif
//   (`auto_disabled_reason='service_missing'`) + notif.
// - Pulih otomatis HANYA bila admin mengaktifkan ulang (buka kunci manual).

import { pediaServiceTypeFor } from "@/lib/pedia/custom-comments";
import type { DatabaseAccess } from "@/lib/db-access";
import { computePediaPrice, passesMarginGuard } from "@/lib/pedia/pricing";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { isPediaProvider, type PediaProvider } from "@/lib/pedia/proxy";

export type PediaDiffService = {
  service_id: number;
  name: string;
  type: string;
  category: string;
  rate: number;
  min_qty: number;
  max_qty: number;
  api_refill: number;
  api_cancel: number;
  api_dripfeed: number;
  currency?: string;
};

export type PediaSyncResult = {
  upserted: number;
  markedMissing: number;
  tiersRepriced: number;
  tiersAutoDisabled: { tierId: number; reason: string }[];
  errors: string[];
};

const MAX_SERVICES_PER_CALL = 100;

function parsePackages(raw: unknown): number[] {
  try {
    const v = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [];
  } catch {
    return [];
  }
}

async function notifyAdminPediaDisabled(text: string): Promise<void> {
  try {
    const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!chatId || !token) return;
    const { sendMessage } = await import("@/lib/telegram/api");
    await sendMessage({ chat_id: chatId, text, parse_mode: "HTML" }).catch(() => null);
  } catch { /* best-effort */ }
}

/** Terapkan satu diff IndoSMM. Idempoten (upsert + guard bersyarat). */
export async function applyPediaDiff(
  db: DatabaseAccess,
  supplier: PediaProvider,
  services: PediaDiffService[],
  removedServiceIds: number[],
  currency?: string,
): Promise<PediaSyncResult> {
  if (!isPediaProvider(supplier)) throw new Error("invalid_provider");
  if ((currency ?? "").toUpperCase() !== "IDR") throw new Error("unsupported_currency");
  const out: PediaSyncResult = {
    upserted: 0, markedMissing: 0, tiersRepriced: 0, tiersAutoDisabled: [], errors: [],
  };
  if (!Array.isArray(services) || !Array.isArray(removedServiceIds) || services.length > MAX_SERVICES_PER_CALL || removedServiceIds.length > MAX_SERVICES_PER_CALL) throw new Error("invalid_diff");
  const list = services;
  // Validate the entire payload before writing: a partial 2xx must not advance VPS state.
  for (const s of list) {
    if (!s || !Number.isSafeInteger(s.service_id) || s.service_id <= 0
        || !Number.isFinite(s.rate) || s.rate <= 0
        || !Number.isSafeInteger(s.min_qty) || s.min_qty <= 0
        || !Number.isSafeInteger(s.max_qty) || s.max_qty < s.min_qty
        || typeof s.type !== "string" || typeof s.name !== "string" || typeof s.category !== "string"
        || [s.api_refill, s.api_cancel, s.api_dripfeed].some((v) => v !== 0 && v !== 1)) throw new Error("invalid_service");
    if (s.currency !== undefined && s.currency.toUpperCase() !== "IDR") throw new Error("unsupported_currency");
  }
  if (removedServiceIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error("invalid_removed_service_id");
  const removed = removedServiceIds;

  // 1. Upsert cermin layanan (satu statement per layanan dalam budget route).
  for (const s of list) {
    const sid = Number(s?.service_id);
    try {
      await db.execRun(
        `INSERT INTO pedia_supplier_services
           (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty,
            api_refill, api_cancel, api_dripfeed, present, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
         ON CONFLICT(supplier, service_id) DO UPDATE SET
           name=excluded.name, category=excluded.category, type=excluded.type,
           rate_idr_per_1k=excluded.rate_idr_per_1k, min_qty=excluded.min_qty,
           max_qty=excluded.max_qty, api_refill=excluded.api_refill,
           api_cancel=excluded.api_cancel, api_dripfeed=excluded.api_dripfeed,
           present=1, updated_at=datetime('now')`,
        supplier, sid, String(s.name ?? "").slice(0, 300), String(s.category ?? "").slice(0, 200),
        String(s.type ?? "").slice(0, 60), Number(s.rate) || 0,
        Math.max(0, Math.floor(Number(s.min_qty) || 0)), Math.max(0, Math.floor(Number(s.max_qty) || 0)),
        s.api_refill ? 1 : 0, s.api_cancel ? 1 : 0, s.api_dripfeed ? 1 : 0,
      );
      out.upserted++;
    } catch (e) {
      out.errors.push(e instanceof Error ? e.message.slice(0, 120) : "upsert_failed");
    }
  }

  // 2. Tandai layanan hilang (present=0) — guard per tingkat di langkah 3.
  for (const sid of removed) {
    try {
      const r = await db.execRun(
        `UPDATE pedia_supplier_services SET present=0, updated_at=datetime('now')
          WHERE supplier=? AND service_id=? AND present=1`,
        supplier, sid,
      );
      if (Number(r.changes || 0) > 0) out.markedMissing++;
    } catch (e) {
      out.errors.push(e instanceof Error ? e.message.slice(0, 120) : "missing_failed");
    }
  }

  // 3. Untuk tingkat yang memakai layanan yang berubah/hilang: hitung ulang
  //    harga paket + guard margin. Scope dibatasi ke service_id yang tersentuh
  //    agar tick diff kecil (kuota D1 §9.8).
  const touched = [...new Set<number>([
    ...list.map((s) => Number(s?.service_id)).filter(Number.isFinite),
    ...removed,
  ])];
  if (touched.length === 0) return out;

  const tiers: Record<string, unknown>[] = [];
  for (let i = 0; i < touched.length; i += 50) {
    const chunk = touched.slice(i, i + 50);
    const placeholders = chunk.map(() => "?").join(",");
    const chunkRows = await db.queryAll(
      `SELECT t.*, s.rate_idr_per_1k AS live_rate, s.present AS live_present,
              s.min_qty AS live_min, s.max_qty AS live_max, s.type AS live_type
         FROM pedia_tiers t
         LEFT JOIN pedia_supplier_services s
           ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
        WHERE t.supplier=? AND t.supplier_service_id IN (${placeholders})`,
      supplier, ...chunk,
    );
    tiers.push(...chunkRows);
  }
  for (const t of tiers) {
    const tierId = Number(t.id);
    const liveRate = Number(t.live_rate);
    const present = Number(t.live_present ?? 0);
    const isAutoTier = String(t.managed ?? "curated") === "auto";
    // Layanan hilang dari daftar → nonaktif + notif (PD-33).
    if (!Number.isFinite(liveRate) || liveRate <= 0 || present !== 1 || t.live_type !== pediaServiceTypeFor(t.input_kind)) {
      if (Number(t.is_active) === 1) {
        await db.execRun(
          `UPDATE pedia_tiers SET is_active=0, auto_disabled_reason='service_missing',
             updated_at=datetime('now') WHERE id=? AND is_active=1`,
          tierId,
        );
        out.tiersAutoDisabled.push({ tierId, reason: "service_missing" });
        if (!isAutoTier) {
          await notifyAdminPediaDisabled(
            `🚫 <b>Produk Pedia dinonaktifkan otomatis</b> — layanan supplier #${t.supplier_service_id} hilang dari daftar.`,
          );
        }
      }
      continue;
    }
    const prod = await db.queryFirst(
      `SELECT packages_json, step FROM pedia_products WHERE id=?`, Number(t.product_id),
    );
    const packages = parsePackages(prod?.packages_json);
    let prevPrices: Record<string, number> = {};
    try {
      const v = JSON.parse(String(t.package_prices_json ?? "{}"));
      if (v && typeof v === "object") prevPrices = v as Record<string, number>;
    } catch { prevPrices = {}; }
    const limits = pediaBounds({ min_qty: t.live_min, max_qty: t.live_max }, t, Number(prod?.step));
    const tierMinOrderRp = pediaEffectiveMinOrderRp(t);
    const prices: Record<string, number> = {};
    for (const qty of packages) {
      if (!Number.isSafeInteger(qty) || !limits || qty < limits.min || qty > limits.max || qty % limits.step !== 0) continue;
      prices[String(qty)] = computePediaPrice({
        supplierRatePer1k: liveRate,
        quantity: qty,
        markupPct: Number(t.markup_pct) || 0,
        minProfitRp: Number(t.min_profit_rp) || 0,
        minOrderRp: tierMinOrderRp,
      });
    }
    // Tier `auto` mengikuti formula A2 dinamis naik/turun tanpa mengunci margin,
    // serta pulih otomatis bila sebelumnya nonaktif karena `service_missing`.
    if (isAutoTier) {
      if (Number(t.is_active) === 0 && String(t.auto_disabled_reason ?? "") === "service_missing") {
        await db.execRun(
          `UPDATE pedia_tiers
              SET is_active=1, auto_disabled_reason=NULL, updated_at=datetime('now')
            WHERE id=? AND managed='auto' AND auto_disabled_reason='service_missing'
              AND NOT EXISTS (
                SELECT 1 FROM pedia_service_stats st
                 WHERE st.supplier=pedia_tiers.supplier AND st.service_id=pedia_tiers.supplier_service_id
                   AND st.orders_7d>=3 AND (COALESCE(st.cancel_rate,0)>=40 OR (st.ai_score IS NOT NULL AND st.ai_score<55))
              )`,
          tierId,
        );
      }
    } else {
      // Guard margin PD-32 (diperkuat H-18): periksa SEMUA paket berharga lama
      // pada tier kurasi manusia sebelum tulis harga baru.
      const pricedPackages = packages.filter((qty) => Number(prevPrices[String(qty)]) > 0);
      const minProfit = Number(t.min_profit_rp) || 0;
      const breachedMargin = pricedPackages.some((qty) => !passesMarginGuard({
        supplierRatePer1k: liveRate,
        quantity: qty,
        sellPrice: Number(prevPrices[String(qty)]) || 0,
        minProfitRp: minProfit,
      }));
      if (breachedMargin && Number(t.is_active) === 1) {
        await db.execRun(
          `UPDATE pedia_tiers SET is_active=0, auto_disabled_reason='margin',
             updated_at=datetime('now') WHERE id=? AND is_active=1`,
          tierId,
        );
        out.tiersAutoDisabled.push({ tierId, reason: "margin" });
        await notifyAdminPediaDisabled(
          `🚫 <b>Produk Pedia dinonaktifkan otomatis</b> — margin habis (tier #${tierId}, rate naik).`,
        );
      }
    }
    // Disable must commit first: replay after a failed disable must still
    // compare against the old promised prices, not freshly increased ones.
    await db.execRun(
      `UPDATE pedia_tiers SET package_prices_json=?, rate_snapshot=?,
         updated_at=datetime('now') WHERE id=?`,
      JSON.stringify(prices), liveRate, tierId,
    );
    out.tiersRepriced++;
  }
  if (out.tiersAutoDisabled.length > 0 || out.tiersRepriced > 0 || (out.markedMissing > 0 && tiers.length > 0)) {
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("pedia", db);
  }
  if (out.tiersAutoDisabled.length > 0 || out.markedMissing > 0) {
    const { invalidatePediaPoolRebalanceCheckpoint } = await import("@/lib/pedia/indosmm-auto-catalog");
    await invalidatePediaPoolRebalanceCheckpoint(db);
  }
  return out;
}
