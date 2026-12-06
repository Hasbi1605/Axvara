import type { DatabaseAccess } from "@/lib/db-access";
import { pediaBounds } from "@/lib/pedia/bounds";
import { CUSTOM_COMMENT_MAX_LINES } from "@/lib/pedia/custom-comments";
import { PEDIA_PLATFORM_LABEL } from "@/lib/pedia/link";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { pediaPlatform } from "@/lib/pedia/platforms";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { PEDIA_SALE_PROVIDER } from "@/lib/pedia/sales-policy";
import { pediaServiceHealth, type PediaServiceHealth } from "@/lib/pedia/service-stats";
import { whiteLabel } from "@/lib/pedia/terms";

export type MemberPediaMonitorItem = {
  tierId: number;
  productSlug: string;
  productName: string;
  platform: string;
  platformLabel: string;
  metric: string;
  serviceName: string;
  region: "indonesia" | "global" | "mixed";
  refillDays: number;
  dropLabel: string;
  pricePer1k: number;
  minQty: number;
  maxQty: number;
  avgTime: string | null;
  orders7d: number;
  successRate: number | null;
  cancelRate: number | null;
  aiScore: number | null;
  health: PediaServiceHealth;
  isRecommended: boolean;
  isRecent: boolean;
  orderUrl: string;
};

export type MemberPediaMonitorResponse = {
  ok: true;
  summary: {
    activeServices: number;
    healthyServices: number;
    newServices30d: number;
    autoProtectedPaused: number;
  };
  platforms: Array<{ id: string; label: string; count: number }>;
  recommended: MemberPediaMonitorItem[];
  recentServices: MemberPediaMonitorItem[];
};

function mapMonitorRow(row: Record<string, unknown>, minOrderRp: number): MemberPediaMonitorItem | null {
  const cappedMax =
    row.input_kind === "comments"
      ? Math.min(Number(row.max_qty ?? 0), CUSTOM_COMMENT_MAX_LINES)
      : Number(row.max_qty ?? 0);
  const limits = pediaBounds(
    { min_qty: row.min_qty, max_qty: cappedMax },
    row,
    Number(row.product_step ?? 1),
  );
  if (!limits || limits.min > limits.max) return null;

  const rate = Number(row.rate_idr_per_1k ?? 0);
  if (!Number.isFinite(rate) || rate <= 0) return null;

  const platform = String(row.platform ?? "");
  const productSlug = String(row.product_slug ?? "");
  const productName = whiteLabel(String(row.product_name ?? "")).slice(0, 120);
  const rawName = String(row.public_name ?? row.label_note ?? row.product_name ?? "");
  const serviceName = whiteLabel(rawName).slice(0, 180) || productName;
  const pricePer1k = computePediaPrice({
    supplierRatePer1k: rate,
    quantity: 1000,
    markupPct: Number(row.markup_pct ?? 0),
    minProfitRp: Number(row.min_profit_rp ?? 0),
    minOrderRp,
  });
  const region =
    row.region === "indonesia" || row.region === "mixed" ? row.region : "global";

  const orders7d = Number(row.orders_7d ?? 0) || 0;
  const successRate =
    row.success_rate != null && Number.isFinite(Number(row.success_rate))
      ? Number(row.success_rate)
      : null;
  const cancelRate =
    row.cancel_rate != null && Number.isFinite(Number(row.cancel_rate))
      ? Number(row.cancel_rate)
      : null;
  const aiScore =
    row.ai_score != null && Number.isFinite(Number(row.ai_score))
      ? Math.round(Number(row.ai_score))
      : null;
  const avgTime =
    row.avg_time != null && /\d/.test(String(row.avg_time))
      ? whiteLabel(String(row.avg_time)).slice(0, 40)
      : null;

  return {
    tierId: Number(row.tier_id),
    productSlug,
    productName,
    platform,
    platformLabel:
      pediaPlatform(platform)?.label ??
      (PEDIA_PLATFORM_LABEL as Record<string, string>)[platform] ??
      platform,
    metric: String(row.metric ?? ""),
    serviceName,
    region,
    refillDays: Number(row.refill_days ?? 0) || 0,
    dropLabel: String(row.drop_label ?? "unknown"),
    pricePer1k,
    minQty: limits.min,
    maxQty: limits.max,
    avgTime,
    orders7d,
    successRate,
    cancelRate,
    aiScore,
    health: pediaServiceHealth({
      orders_7d: orders7d,
      success_rate: successRate,
      cancel_rate: cancelRate,
      ai_score: aiScore,
    }),
    isRecommended: Number(row.is_recommended ?? 0) === 1,
    isRecent: Number(row.is_recent ?? 0) === 1,
    orderUrl: `/pedia/o/${encodeURIComponent(productSlug)}`,
  };
}

export async function queryMemberPediaMonitor(
  db: DatabaseAccess,
  options?: {
    platform?: string;
    metric?: string;
    q?: string;
    recLimit?: number;
    recentLimit?: number;
  },
): Promise<MemberPediaMonitorResponse> {
  if (!db.d1) {
    return {
      ok: true,
      summary: { activeServices: 0, healthyServices: 0, newServices30d: 0, autoProtectedPaused: 0 },
      platforms: [],
      recommended: [],
      recentServices: [],
    };
  }

  const platformFilter = String(options?.platform ?? "").trim().toLowerCase();
  const metricFilter = String(options?.metric ?? "").trim().toLowerCase();
  const q = String(options?.q ?? "").trim().toLowerCase().slice(0, 80);
  const recLimit = Math.min(Math.max(1, Math.floor(Number(options?.recLimit ?? 40) || 40)), 60);
  const recentLimit = Math.min(Math.max(1, Math.floor(Number(options?.recentLimit ?? 20) || 20)), 60);

  const where: string[] = [
    "t.is_active=1",
    "p.is_active=1",
    "t.supplier=?",
    "s.present=1",
    "s.rate_idr_per_1k>0",
    "s.type=(CASE WHEN t.input_kind='comments' THEN 'Custom Comments' ELSE 'Default' END)",
  ];
  const params: unknown[] = [PEDIA_SALE_PROVIDER];

  if (platformFilter && /^[a-z0-9_-]{1,32}$/.test(platformFilter)) {
    where.push("p.platform=?");
    params.push(platformFilter);
  }
  if (metricFilter && /^[a-z0-9_-]{1,32}$/.test(metricFilter)) {
    where.push("p.metric=?");
    params.push(metricFilter);
  }
  if (q) {
    where.push(
      `(INSTR(LOWER(COALESCE(t.public_name, COALESCE(t.label_note, ''))), ?) > 0
        OR INSTR(LOWER(COALESCE(p.name, '')), ?) > 0
        OR INSTR(LOWER(COALESCE(p.platform, '')), ?) > 0
        OR INSTR(LOWER(COALESCE(p.metric, '')), ?) > 0)`,
    );
    params.push(q, q, q, q);
  }

  const baseSelect = `
    SELECT t.id AS tier_id, t.managed, t.markup_pct, t.min_profit_rp,
           t.min_qty_override, t.max_qty_override, t.quantity_step, t.input_kind,
           t.public_name, t.label_note, t.region, t.refill_days, t.drop_label, t.is_recommended,
           p.slug AS product_slug, p.name AS product_name, p.platform, p.metric, p.step AS product_step,
           s.rate_idr_per_1k, s.min_qty, s.max_qty,
           CASE WHEN s.first_seen_at IS NOT NULL AND datetime(s.first_seen_at) >= datetime('now', '-30 days') THEN 1 ELSE 0 END AS is_recent,
           st.avg_time, st.orders_7d, st.success_rate, st.cancel_rate, st.ai_score
      FROM pedia_tiers t
      JOIN pedia_products p ON p.id=t.product_id
      JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
      LEFT JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id`;

  const [summaryRow, platformRows, recommendedRows, recentRows] = await Promise.all([
    db.queryFirst(
      `SELECT
         (SELECT COUNT(*)
            FROM pedia_tiers t
            JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
            JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
           WHERE t.is_active=1 AND t.supplier=? AND s.present=1 AND s.rate_idr_per_1k>0) AS active_services,
         (SELECT COUNT(*)
            FROM pedia_tiers t
            JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
            JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
            JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id
           WHERE t.is_active=1 AND t.supplier=? AND s.present=1
             AND st.orders_7d>=10 AND st.success_rate>=95 AND COALESCE(st.cancel_rate,0)<=5 AND COALESCE(st.ai_score,0)>=80) AS healthy_services,
         (SELECT COUNT(*)
            FROM pedia_tiers t
            JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
            JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
           WHERE t.is_active=1 AND t.supplier=? AND s.present=1
             AND s.first_seen_at IS NOT NULL AND datetime(s.first_seen_at)>=datetime('now','-30 days')) AS new_services_30d,
         (SELECT COUNT(*)
            FROM pedia_tiers t
           WHERE t.supplier=? AND t.is_active=0 AND t.auto_disabled_reason IN ('health_degraded','service_missing')) AS auto_protected_paused`,
      PEDIA_SALE_PROVIDER,
      PEDIA_SALE_PROVIDER,
      PEDIA_SALE_PROVIDER,
      PEDIA_SALE_PROVIDER,
    ),
    db.queryAll(
      `SELECT p.platform, COUNT(*) AS count
         FROM pedia_tiers t
         JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
         JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
        WHERE t.is_active=1 AND t.supplier=? AND s.present=1 AND s.rate_idr_per_1k>0
        GROUP BY p.platform
        ORDER BY count DESC, p.platform ASC`,
      PEDIA_SALE_PROVIDER,
    ),
    db.queryAll(
      `${baseSelect}
        WHERE ${where.join(" AND ")}
        ORDER BY COALESCE(st.ai_score, 0) DESC, COALESCE(st.success_rate, 0) DESC, COALESCE(st.orders_7d, 0) DESC, t.is_recommended DESC, t.id ASC
        LIMIT ?`,
      ...params,
      recLimit,
    ),
    db.queryAll(
      `${baseSelect}
        WHERE ${where.join(" AND ")}
        ORDER BY COALESCE(s.first_seen_at, t.updated_at) DESC, t.id DESC
        LIMIT ?`,
      ...params,
      recentLimit,
    ),
  ]);

  const recommended = recommendedRows
    .map((r) => mapMonitorRow(r, pediaEffectiveMinOrderRp(r)))
    .filter((item): item is MemberPediaMonitorItem => item !== null);
  const recentServices = recentRows
    .map((r) => mapMonitorRow(r, pediaEffectiveMinOrderRp(r)))
    .filter((item): item is MemberPediaMonitorItem => item !== null);

  return {
    ok: true,
    summary: {
      activeServices: Number(summaryRow?.active_services ?? 0),
      healthyServices: Number(summaryRow?.healthy_services ?? 0),
      newServices30d: Number(summaryRow?.new_services_30d ?? 0),
      autoProtectedPaused: Number(summaryRow?.auto_protected_paused ?? 0),
    },
    platforms: platformRows.map((row) => {
      const id = String(row.platform ?? "");
      return {
        id,
        label:
          pediaPlatform(id)?.label ??
          (PEDIA_PLATFORM_LABEL as Record<string, string>)[id] ??
          id,
        count: Number(row.count ?? 0),
      };
    }),
    recommended,
    recentServices,
  };
}
