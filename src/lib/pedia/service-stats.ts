// src/lib/pedia/service-stats.ts — Kesehatan layanan IndoSMM (2026-11-01).
//
// Sumber: alat publik "Rekomendasi Layanan by AI" IndoSMM
// (ai.indosmm.web.id/api/analysis, tanpa login/API key). Data 7 hari per
// layanan: jumlah order, success/cancel/refill rate dan AI score. Bukan API
// resmi; format bisa berubah, jadi parse defensif dan gagal tanpa menulis.
// Disegarkan maks 1×/jam dari cron lite `pedia_orders` dalam satu statement
// (json_each), hanya untuk layanan yang dirujuk tier Pedia. avg_time berasal
// dari snapshot Daftar Layanan (migrasi 0085) dan tidak ditimpa di sini.
import type { createDatabaseAccess } from "@/lib/db-access";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { recordPediaServiceUpdates, type PediaServiceUpdateInput } from "@/lib/pedia/service-updates";

type Db = ReturnType<typeof createDatabaseAccess>;
export const PEDIA_STATS_URL = "https://ai.indosmm.web.id/api/analysis?period=168&minOrders=3";
const KEY = "pedia_service_stats_refreshed_at";
const pct = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; };

export type PediaServiceHealth = "sehat" | "cukup" | "berisiko" | "belum_ada_data";

/** Badge kesehatan dari data 7 hari (sama dengan audit kurasi 2026-11-01). */
export function pediaServiceHealth(s: { orders_7d?: unknown; success_rate?: unknown; cancel_rate?: unknown; ai_score?: unknown } | null | undefined): PediaServiceHealth {
  const orders = Number(s?.orders_7d) || 0;
  if (!s || orders <= 0 || s.success_rate == null) return "belum_ada_data";
  const success = Number(s.success_rate), cancel = Number(s.cancel_rate ?? 100), score = Number(s.ai_score ?? 0);
  if (orders >= 10 && success >= 95 && cancel <= 5 && score >= 80) return "sehat";
  if (success >= 85 && score >= 65) return "cukup";
  return "berisiko";
}

export function parsePediaStats(payload: unknown): { analyzedAt: string; rows: [number, number, number | null, number | null, number | null, number | null][] } | null {
  const data = payload as { services?: unknown; analyzedAt?: unknown; periodHours?: unknown };
  if (!data || !Array.isArray(data.services) || typeof data.analyzedAt !== "string" || Number(data.periodHours) !== 168) return null;
  const rows: [number, number, number | null, number | null, number | null, number | null][] = [];
  for (const raw of data.services.slice(0, 5000)) {
    const s = raw as Record<string, unknown>;
    const id = Number(s.id), orders = Number(s.orderCount);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(orders) || orders < 0) continue;
    const score = Number(s.aiScore);
    rows.push([id, orders, pct(s.successRate), pct(s.cancelRate), pct(s.refillRate), Number.isFinite(score) ? Math.round(score) : null]);
  }
  return rows.length ? { analyzedAt: data.analyzedAt.slice(0, 40), rows } : null;
}

/** Layanan dianggap rusak/berisiko tinggi (A1): orders_7d>=3 & (cancel>=40% atau AI<55). */
export function isDegradedPediaStat(
  s: { orders_7d?: unknown; cancel_rate?: unknown; ai_score?: unknown } | null | undefined,
): boolean {
  if (!s) return false;
  const orders = Number(s.orders_7d ?? 0);
  if (!Number.isFinite(orders) || orders < 3) return false;
  const cancelRate = s.cancel_rate != null ? Number(s.cancel_rate) : 0;
  const aiScore = s.ai_score != null ? Number(s.ai_score) : null;
  return (Number.isFinite(cancelRate) && cancelRate >= 40) || (aiScore !== null && Number.isFinite(aiScore) && aiScore < 55);
}

/** Histeresis pemulihan: aman diaktifkan lagi bila order <3 atau cancel<25% & AI>=65. */
export function isRecoveredPediaStat(
  s: { orders_7d?: unknown; cancel_rate?: unknown; ai_score?: unknown } | null | undefined,
): boolean {
  if (!s) return true;
  const orders = Number(s.orders_7d ?? 0);
  if (!Number.isFinite(orders) || orders < 3) return true;
  const cancelOk = s.cancel_rate == null || Number(s.cancel_rate) < 25;
  const aiOk = s.ai_score == null || Number(s.ai_score) >= 65;
  return cancelOk && aiOk;
}

/** Segarkan statistik bila sudah lewat 1 jam. Mengembalikan jumlah layanan diperbarui, atau alasan dilewati. */
export async function refreshPediaServiceStats(db: Db, fetcher: typeof fetchWithTimeout = fetchWithTimeout): Promise<number | "not_due" | "unavailable"> {
  const last = await db.queryFirst(`SELECT 1 AS due FROM store_settings WHERE key=? AND datetime(value) > datetime('now','-1 hour')`, KEY);
  if (last) return "not_due";
  // Klaim jendela dahulu agar sumber tidak dipanggil tiap tick saat gagal.
  await db.execRun(`INSERT INTO store_settings(key,value,updated_at) VALUES(?,datetime('now'),datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, KEY);
  let parsed: ReturnType<typeof parsePediaStats> = null;
  try {
    const res = await fetcher(PEDIA_STATS_URL, { headers: { accept: "application/json" }, redirect: "manual" }, 15_000);
    if (res.ok) parsed = parsePediaStats(await res.json());
  } catch { parsed = null; }
  if (!parsed) return "unavailable";
  const result = await db.execRun(
    `INSERT INTO pedia_service_stats(supplier,service_id,orders_7d,success_rate,cancel_rate,refill_rate,ai_score,period_hours,analyzed_at,updated_at)
     SELECT 'indosmm', CAST(json_extract(j.value,'$[0]') AS INTEGER), json_extract(j.value,'$[1]'), json_extract(j.value,'$[2]'),
            json_extract(j.value,'$[3]'), json_extract(j.value,'$[4]'), json_extract(j.value,'$[5]'), 168, ?, datetime('now')
       FROM json_each(?) j
      WHERE CAST(json_extract(j.value,'$[0]') AS INTEGER) IN (
        SELECT supplier_service_id FROM pedia_tiers WHERE supplier='indosmm'
        UNION
        SELECT service_id FROM pedia_supplier_services WHERE supplier='indosmm'
      )
     ON CONFLICT(supplier,service_id) DO UPDATE SET orders_7d=excluded.orders_7d, success_rate=excluded.success_rate,
       cancel_rate=excluded.cancel_rate, refill_rate=excluded.refill_rate, ai_score=excluded.ai_score,
       period_hours=excluded.period_hours, analyzed_at=excluded.analyzed_at, updated_at=excluded.updated_at`,
    parsed.analyzedAt, JSON.stringify(parsed.rows),
  );
  return Number(result.changes) || 0;
}

/** Auto-pause layanan IndoSMM rusak & pulihkan kembali saat metrik 7 hari sehat (A1). */
export async function reconcilePediaAutoTierHealth(
  db: Db,
): Promise<{ paused: number; reactivated: number; productsSynced: number }> {
  const toPauseRows = db.canSpend(4)
    ? await db
        .queryAll(
          `SELECT t.id, t.public_name, t.label_note, t.markup_pct, t.min_profit_rp, t.managed,
                  p.slug, p.platform, p.name AS product_name, s.rate_idr_per_1k
             FROM pedia_tiers t
             JOIN pedia_products p ON p.id=t.product_id
             LEFT JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
            WHERE t.supplier='indosmm' AND t.is_active=1
              AND EXISTS (
                SELECT 1 FROM pedia_service_stats st
                 WHERE st.supplier=t.supplier AND st.service_id=t.supplier_service_id
                   AND st.orders_7d>=3
                   AND (COALESCE(st.cancel_rate, 0)>=40 OR (st.ai_score IS NOT NULL AND st.ai_score<55))
              )
            LIMIT 25`,
        )
        .catch(() => [])
    : [];
  const toReactivateRows = db.canSpend(4)
    ? await db
        .queryAll(
          `SELECT t.id, t.public_name, t.label_note, t.markup_pct, t.min_profit_rp, t.managed,
                  p.slug, p.platform, p.name AS product_name, s.rate_idr_per_1k
             FROM pedia_tiers t
             JOIN pedia_products p ON p.id=t.product_id
             JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
            WHERE t.supplier='indosmm' AND t.is_active=0 AND t.auto_disabled_reason='health_degraded'
              AND s.present=1 AND s.rate_idr_per_1k>0
              AND NOT EXISTS (
                SELECT 1 FROM pedia_service_stats st
                 WHERE st.supplier=t.supplier AND st.service_id=t.supplier_service_id
                   AND st.orders_7d>=3
                   AND (COALESCE(st.cancel_rate, 0)>=25 OR (st.ai_score IS NOT NULL AND st.ai_score<65))
              )
            LIMIT 25`,
        )
        .catch(() => [])
    : [];

  const pausedRes = await db.execRun(
    `UPDATE pedia_tiers
        SET is_active=0, auto_disabled_reason='health_degraded', updated_at=datetime('now')
      WHERE supplier='indosmm' AND is_active=1
        AND EXISTS (
          SELECT 1 FROM pedia_service_stats st
           WHERE st.supplier=pedia_tiers.supplier AND st.service_id=pedia_tiers.supplier_service_id
             AND st.orders_7d>=3
             AND (COALESCE(st.cancel_rate, 0)>=40 OR (st.ai_score IS NOT NULL AND st.ai_score<55))
        )`,
  );
  const reactivatedRes = await db.execRun(
    `UPDATE pedia_tiers
        SET is_active=1, auto_disabled_reason=NULL, updated_at=datetime('now')
      WHERE supplier='indosmm' AND is_active=0 AND auto_disabled_reason='health_degraded'
        AND EXISTS (
          SELECT 1 FROM pedia_supplier_services s
           WHERE s.supplier=pedia_tiers.supplier AND s.service_id=pedia_tiers.supplier_service_id
             AND s.present=1 AND s.rate_idr_per_1k>0
        )
        AND NOT EXISTS (
          SELECT 1 FROM pedia_service_stats st
           WHERE st.supplier=pedia_tiers.supplier AND st.service_id=pedia_tiers.supplier_service_id
             AND st.orders_7d>=3
             AND (COALESCE(st.cancel_rate, 0)>=25 OR (st.ai_score IS NOT NULL AND st.ai_score<65))
        )`,
  );
  const prodOnRes = await db.execRun(
    `UPDATE pedia_products
        SET is_active=1, updated_at=datetime('now')
      WHERE managed='auto' AND is_active=0
        AND EXISTS (SELECT 1 FROM pedia_tiers t WHERE t.product_id=pedia_products.id AND t.is_active=1)`,
  );
  const prodOffRes = await db.execRun(
    `UPDATE pedia_products
        SET is_active=0, updated_at=datetime('now')
      WHERE managed='auto' AND is_active=1
        AND NOT EXISTS (SELECT 1 FROM pedia_tiers t WHERE t.product_id=pedia_products.id AND t.is_active=1)`,
  );

  const paused = Number(pausedRes.changes ?? 0);
  const reactivated = Number(reactivatedRes.changes ?? 0);
  const productsSynced = Number(prodOnRes.changes ?? 0) + Number(prodOffRes.changes ?? 0);
  const updates: PediaServiceUpdateInput[] = [];
  const toPrice = (row: Record<string, unknown>) => {
    const r = Number(row.rate_idr_per_1k ?? 0);
    if (!Number.isFinite(r) || r <= 0) return null;
    return computePediaPrice({
      supplierRatePer1k: r,
      quantity: 1000,
      markupPct: Number(row.markup_pct ?? 0) || 0,
      minProfitRp: Number(row.min_profit_rp ?? 0) || 0,
      minOrderRp: pediaEffectiveMinOrderRp(row),
    });
  };
  if (paused > 0) {
    for (const row of toPauseRows) {
      if (updates.length >= 25) break;
      updates.push({
        tierId: Number(row.id),
        productSlug: String(row.slug ?? ""),
        platform: String(row.platform ?? ""),
        serviceName: String(row.public_name ?? row.label_note ?? row.product_name ?? ""),
        changeType: "service_disabled",
        newPricePer1k: toPrice(row),
        detailNote: "Dijeda sementara karena performa 7 hari menurun",
      });
    }
  }
  if (reactivated > 0) {
    for (const row of toReactivateRows) {
      if (updates.length >= 25) break;
      updates.push({
        tierId: Number(row.id),
        productSlug: String(row.slug ?? ""),
        platform: String(row.platform ?? ""),
        serviceName: String(row.public_name ?? row.label_note ?? row.product_name ?? ""),
        changeType: "service_reenabled",
        newPricePer1k: toPrice(row),
        detailNote: "Kembali aktif setelah performa 7 hari pulih",
      });
    }
  }
  if (updates.length > 0) {
    await recordPediaServiceUpdates(db, updates);
  }
  if (paused > 0 || reactivated > 0 || productsSynced > 0) {
    if (paused > 0 && db.canSpend(1)) {
      const { invalidatePediaPoolRebalanceCheckpoint } = await import("@/lib/pedia/indosmm-auto-catalog");
      await invalidatePediaPoolRebalanceCheckpoint(db);
    }
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("pedia", db);
  }
  return { paused, reactivated, productsSynced };
}
