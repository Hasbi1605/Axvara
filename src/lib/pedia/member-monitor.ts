import type { DatabaseAccess } from "@/lib/db-access";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { pediaBounds } from "@/lib/pedia/bounds";
import { CUSTOM_COMMENT_MAX_LINES } from "@/lib/pedia/custom-comments";
import { PEDIA_PLATFORM_LABEL } from "@/lib/pedia/link";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { pediaPlatform } from "@/lib/pedia/platforms";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { callPediaProxy } from "@/lib/pedia/proxy";
import { PEDIA_SALE_PROVIDER } from "@/lib/pedia/sales-policy";
import { pediaServiceHealth, type PediaServiceHealth } from "@/lib/pedia/service-stats";
import {
  decodeBasicHtmlEntities,
  mapServiceUpdateRow,
  type MemberPediaServiceUpdateItem,
} from "@/lib/pedia/service-updates";
import { refillLabel, whiteLabel } from "@/lib/pedia/terms";

export const PEDIA_LIVE_ORDERS_BASE_URL = "https://indosmm.web.id/adminapi/v2/orders";

export type MemberPediaMonitorSort = "best" | "popular" | "cheap";

export type MemberPediaServiceOption = {
  tierId: number;
  productSlug: string;
  platform: string;
  platformLabel: string;
  serviceName: string;
  orders7d: number;
};

export type MemberPediaLiveOrderStatus =
  | "completed"
  | "in_progress"
  | "processing"
  | "partial"
  | "canceled"
  | "pending"
  | "other";

export type MemberPediaLiveOrderRow = {
  quantity: number;
  remains: number;
  progressPct: number;
  status: MemberPediaLiveOrderStatus;
  createdAt: string;
};

export type MemberPediaLiveStatusSummary = "lancar" | "padat" | "melambat" | "belum_ada_data";

export type MemberPediaLiveMonitorResult = {
  tierId: number;
  productSlug: string;
  serviceName: string;
  platform: string;
  platformLabel: string;
  pricePer1k: number | null;
  refillDays: number;
  orderUrl: string;
  available: boolean;
  checkedAt: string;
  sampleSize: number;
  totalRecentCount: number;
  counts: {
    completed: number;
    inProgress: number;
    processing: number;
    partial: number;
    canceled: number;
  };
  percentages: {
    completed: number;
    inProgress: number;
    processing: number;
    partial: number;
    canceled: number;
    healthy: number;
  };
  statusLabel: MemberPediaLiveStatusSummary;
  recentOrders: MemberPediaLiveOrderRow[];
  fallbackStats: {
    orders7d: number;
    successRate: number | null;
    cancelRate: number | null;
    avgTime: string | null;
  };
};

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

export type MemberPediaLiveTelemetry = {
  completed24h: number;
  activeQueue: number;
  avgCompletionMinutes7d: number | null;
  successRate7d: number | null;
};

export type MemberPediaPausedServiceItem = {
  tierId: number;
  productSlug: string;
  platform: string;
  platformLabel: string;
  serviceName: string;
  reasonLabel: string;
  updatedAt: string;
};

export type MemberPediaServiceSpec = {
  tierId: number;
  serviceName: string;
  platformLabel: string;
  pricePer1k: number | null;
  quality: string | null;
  startTime: string | null;
  speed: string | null;
  refillText: string | null;
  linkExample: string | null;
  description: string;
  notes?: string[];
  source: "bridge" | "catalog";
};

export type MemberPediaMonitorResponse = {
  ok: true;
  sort: MemberPediaMonitorSort;
  summary: {
    activeServices: number;
    healthyServices: number;
    newServices30d: number;
    autoProtectedPaused: number;
  };
  liveTelemetry: MemberPediaLiveTelemetry;
  platforms: Array<{ id: string; label: string; count: number }>;
  serviceOptions: MemberPediaServiceOption[];
  recommended: MemberPediaMonitorItem[];
  recentServices: MemberPediaMonitorItem[];
  pausedServices: MemberPediaPausedServiceItem[];
  serviceUpdates: MemberPediaServiceUpdateItem[];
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
  const productName = decodeBasicHtmlEntities(whiteLabel(String(row.product_name ?? ""))).slice(0, 120);
  const rawName = String(row.public_name ?? row.label_note ?? row.product_name ?? "");
  const serviceName = decodeBasicHtmlEntities(whiteLabel(rawName)).slice(0, 180) || productName;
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

function pauseReasonLabel(reason: unknown): string {
  const s = String(reason ?? "");
  if (s === "pool_replaced") return "Digantikan oleh layanan yang lebih stabil";
  if (s === "health_degraded") return "Dijeda sementara: stabilitas menurun";
  if (s === "service_missing") return "Layanan dihentikan dari katalog aktif";
  if (s === "margin") return "Penyesuaian tarif layanan";
  return "Sedang dalam pemeliharaan";
}

const SPEC_EMOJI_RE = /\p{Extended_Pictographic}|\uFE0F|\u200D/gu;

function cleanThirdPartyHandlesAndWording(text: string): string {
  return text
    .replace(SPEC_EMOJI_RE, "")
    .replace(/\*{2,}/g, "")
    .replace(/https?:\/\/t\.me\/jasajoki\b/gi, "https://t.me/namachannel")
    .replace(/https?:\/\/shopee\.co\.id\/bonstore\b/gi, "https://shopee.co.id/namatoko")
    .replace(/\bbonstore\b/gi, "namatoko")
    .replace(/https?:\/\/www\.facebook\.com\/abc\/posts\/123\b/gi, "https://www.facebook.com/username/posts/123456")
    .replace(/\bdi\s+provider\s+lain\b/gi, "di layanan lain")
    .replace(/\bprovider\s+lain\b/gi, "layanan lain")
    .replace(/\bprovider\b/gi, "sistem")
    .replace(/\bmerubah\b/gi, "mengubah")
    .replace(/\bdirubah\b/gi, "diubah")
    .replace(/\brubah\b/gi, "ubah")
    .replace(/\bdiprivate\b|\bdi\s+private\b|\bterprivate\b/gi, "diatur privat")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeSpecText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = decodeBasicHtmlEntities(whiteLabel(String(raw)))
    .replace(/https?:\/\/(?:www\.|ai\.)?indosmm\.(?:id|web\.id)[^\s)\]]*/gi, "https://pedia.axvara.tech")
    .split("\n")
    .map((line) => cleanThirdPartyHandlesAndWording(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned || null;
}

const REDUNDANT_SPEC_LINE_RE =
  /^(?:(?:contoh\s+)?link(?:\s*format)?|url|contoh|quality|kualitas|start(?:\s*time)?|mulai|speed|kecepatan|refill|garansi|guarante(?:e|ed)|min(?:imum)?|max(?:imum)?|min\s*\/\s*max|drop(?:\s*rate)?|avg(?:\s*time)?)\s*[:\-]/i;

const BOILERPLATE_HEADING_RE =
  /^(?:mohon\s+dibaca|catatan|note|notes|penting|rules?|perhatian|ketentuan)\s*:?$/i;

const INLINE_NOTE_PREFIX_RE = /^(?:catatan|note|notes|penting|perhatian)\s*[:\-]\s*/i;

const POSITIVE_REFILL_CLAIM_RE =
  /(?:free|gratis|auto|include|termasuk|ada|bergaransi|\d+\s*(?:hari|days?)|lifetime)\s*(?:refill|garansi)|(?:refill|garansi)\s*(?:otomatis|gratis|\d+\s*(?:hari|days?)|lifetime)/i;

const NEGATIVE_REFILL_CLAIM_RE =
  /\b(?:no\s*refill|non[\s-]*refill|tanpa\s*(?:refill|garansi)|tidak\s+(?:ada|dapat|bisa)\s*(?:refill|garansi))\b/i;

/**
 * Strip duplicate spec rows (Quality/Start/Speed/Refill/Min/Max), panel emojis, raw markdown,
 * and third-party handles from supplier bridge descriptions, leaving only clean AXVARA notes
 * and a neutral link example.
 */
export function cleanPediaSpecDescription(
  rawDescription: string | null | undefined,
  rawLinkExample?: string | null,
  opts?: { refillDays?: number },
): { linkExample: string | null; notes: string[]; description: string } {
  const sanitizedLink = sanitizeSpecText(rawLinkExample);
  let extractedLink: string | null = sanitizedLink;

  const base = sanitizeSpecText(rawDescription) ?? "";
  const seen = new Set<string>();
  const notes: string[] = [];

  for (const rawLine of base.split(/\r?\n/)) {
    const trimmed = rawLine.replace(/^[\s\-•*—–=_~]+/, "").trim();
    if (!trimmed) continue;
    if (BOILERPLATE_HEADING_RE.test(trimmed)) continue;

    // Extract link example if not already supplied separately
    const linkMatch = trimmed.match(/^(?:(?:contoh\s+)?link(?:\s*format)?|url)\s*[:\-]\s*(.+)$/i);
    if (linkMatch?.[1]) {
      if (!extractedLink) extractedLink = linkMatch[1].trim().slice(0, 180);
      continue;
    }
    const exampleMatch = trimmed.match(/^contoh\s*[:\-]\s*(.+)$/i);
    if (exampleMatch?.[1]) {
      if (!extractedLink || extractedLink.length < 40) {
        const val = exampleMatch[1].trim();
        if (/https?:\/\//i.test(val)) extractedLink = val.slice(0, 180);
      }
      continue;
    }

    // Omit raw spec rows that duplicate or contradict AXVARA's authoritative metadata
    if (REDUNDANT_SPEC_LINE_RE.test(trimmed)) continue;

    let cleanNote = trimmed.replace(INLINE_NOTE_PREFIX_RE, "").trim();
    if (!cleanNote) continue;

    // Never leak positive refill/warranty prose on No Refill tiers
    if (
      opts?.refillDays === 0 &&
      POSITIVE_REFILL_CLAIM_RE.test(cleanNote) &&
      !NEGATIVE_REFILL_CLAIM_RE.test(cleanNote)
    ) {
      continue;
    }

    // Normalize shouting all-caps warnings cleanly while preserving URLs
    const letters = cleanNote.replace(/[^a-zA-Z]/g, "");
    const upper = letters.replace(/[^A-Z]/g, "");
    if (letters.length >= 16 && upper.length / letters.length > 0.72) {
      cleanNote = cleanNote
        .toLowerCase()
        .replace(/^\s*([a-z])/, (_, c: string) => c.toUpperCase())
        .replace(/https?:\/\/[^\s)]+/gi, (url) => url.toLowerCase());
    }

    const dedupeKey = cleanNote.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    notes.push(cleanNote);
    if (notes.length >= 8) break;
  }

  return {
    linkExample: extractedLink,
    notes,
    description: notes.join("\n").slice(0, 2000),
  };
}

/**
 * Align any Refill/Garansi lines in raw supplier descriptions with AXVARA's authoritative
 * `refill_days` + `api_refill` truth so services without an API refill button never promise
 * "30 Days Refill" or "Lifetime Refill" to buyers inside detail drawers.
 */
export function alignSpecDescriptionRefill(
  description: string,
  refillDays: number,
  apiRefill: boolean,
): string {
  const authoritativeLine =
    refillDays <= 0
      ? "Refill: No Refill"
      : apiRefill
        ? `Refill: ${refillLabel(refillDays)} (otomatis)`
        : `Refill: ${refillLabel(refillDays)} (manual via admin)`;

  return description
    .split("\n")
    .map((line) => {
      if (/^\s*(?:[^\w\s]{1,4}\s*)?(?:refill|garansi|guarante(?:e|ed))\s*[:\-]/i.test(line)) {
        return authoritativeLine;
      }
      return line;
    })
    .join("\n");
}

type ParsedLiveFeed = {
  totalRecentCount: number;
  sampleSize: number;
  counts: MemberPediaLiveMonitorResult["counts"];
  percentages: MemberPediaLiveMonitorResult["percentages"];
  statusLabel: MemberPediaLiveStatusSummary;
  recentOrders: MemberPediaLiveOrderRow[];
  checkedAt: string;
};

const LIVE_ORDERS_CACHE_TTL_MS = 60_000;
const LIVE_ORDERS_CACHE_MAX = 64;
const liveOrdersCache = new Map<number, { at: number; feed: ParsedLiveFeed }>();

export function clearPediaLiveOrdersCache(): void {
  liveOrdersCache.clear();
}

function normalizeLiveOrderStatus(raw: unknown): MemberPediaLiveOrderStatus {
  const s = String(raw ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  if (s === "completed" || s === "complete") return "completed";
  if (s === "in_progress" || s === "inprogress") return "in_progress";
  if (s === "processing") return "processing";
  if (s === "partial") return "partial";
  if (s === "canceled" || s === "cancelled" || s === "refunded" || s === "fail" || s === "failed") return "canceled";
  if (s === "pending") return "pending";
  return "other";
}

function sanitizeLiveTimestamp(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  // Accept standard ISO or "YYYY-MM-DD HH:MM:SS" timestamps only (never echo arbitrary text).
  const match = s.match(/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/);
  return match ? match[1] : "";
}

/** Parse and strictly anonymize IndoSMM public live orders feed (strips all PII & supplier IDs). */
export function parsePediaLiveOrdersPayload(payload: unknown): ParsedLiveFeed | null {
  const root = payload as { data?: { count?: unknown; list?: unknown } } | null;
  if (!root || typeof root !== "object" || !root.data || !Array.isArray(root.data.list)) {
    return null;
  }

  const rawList = root.data.list.slice(0, 100);
  const counts = {
    completed: 0,
    inProgress: 0,
    processing: 0,
    partial: 0,
    canceled: 0,
  };
  const recentOrders: MemberPediaLiveOrderRow[] = [];

  let validCount = 0;
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const quantity = Math.max(0, Math.floor(Number(obj.quantity ?? 0) || 0));
    const rawRemains = Math.max(0, Math.floor(Number(obj.remains ?? 0) || 0));
    const remains = quantity > 0 ? Math.min(quantity, rawRemains) : rawRemains;
    const status = normalizeLiveOrderStatus(obj.status);
    const createdAt = sanitizeLiveTimestamp(obj.created ?? obj.created_at);

    validCount++;
    if (status === "completed") counts.completed++;
    else if (status === "in_progress") counts.inProgress++;
    else if (status === "processing" || status === "pending") counts.processing++;
    else if (status === "partial") counts.partial++;
    else if (status === "canceled") counts.canceled++;

    if (recentOrders.length < 15) {
      let progressPct = 0;
      if (status === "completed") progressPct = 100;
      else if (status === "canceled") progressPct = 0;
      else if (quantity > 0) {
        progressPct = Math.max(0, Math.min(100, Math.round(((quantity - remains) / quantity) * 100)));
      }
      recentOrders.push({
        quantity,
        remains: status === "completed" ? 0 : remains,
        progressPct,
        status,
        createdAt,
      });
    }
  }

  const pct = (n: number) => (validCount > 0 ? Math.round((n / validCount) * 1000) / 10 : 0);
  const completedPct = pct(counts.completed);
  const inProgressPct = pct(counts.inProgress);
  const processingPct = pct(counts.processing);
  const partialPct = pct(counts.partial);
  const canceledPct = pct(counts.canceled);
  const healthyPct = pct(counts.completed + counts.inProgress);

  let statusLabel: MemberPediaLiveStatusSummary = "belum_ada_data";
  if (validCount > 0) {
    if (canceledPct >= 20 || healthyPct < 55) statusLabel = "melambat";
    else if (healthyPct >= 80 && canceledPct < 10) statusLabel = "lancar";
    else statusLabel = "padat";
  }

  const rawTotal = Number(root.data.count ?? validCount);
  const totalRecentCount =
    Number.isFinite(rawTotal) && rawTotal >= validCount ? Math.floor(rawTotal) : validCount;

  return {
    totalRecentCount,
    sampleSize: validCount,
    counts,
    percentages: {
      completed: completedPct,
      inProgress: inProgressPct,
      processing: processingPct,
      partial: partialPct,
      canceled: canceledPct,
      healthy: healthyPct,
    },
    statusLabel,
    recentOrders,
    checkedAt: new Date().toISOString(),
  };
}

/** Fetch anonymized white-label live order progress for a single active Pedia tier (60s memory cache). */
export async function queryPediaServiceLiveOrders(
  db: DatabaseAccess,
  tierId: number,
  fetcher: typeof fetchWithTimeout = fetchWithTimeout,
): Promise<MemberPediaLiveMonitorResult | null> {
  if (!db.d1 || !Number.isSafeInteger(tierId) || tierId <= 0) return null;

  const row = await db
    .queryFirst(
      `SELECT t.id AS tier_id, t.supplier, t.supplier_service_id, t.public_name, t.label_note,
              t.refill_days, t.managed, t.markup_pct, t.min_profit_rp,
              p.slug AS product_slug, p.name AS product_name, p.platform,
              s.rate_idr_per_1k,
              st.orders_7d, st.success_rate, st.cancel_rate, st.avg_time
         FROM pedia_tiers t
         JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
         LEFT JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
         LEFT JOIN pedia_service_stats st ON st.supplier=t.supplier AND st.service_id=t.supplier_service_id
        WHERE t.id=? AND t.supplier=? AND t.is_active=1
        LIMIT 1`,
      tierId,
      PEDIA_SALE_PROVIDER,
    )
    .catch(() => null);
  if (!row) return null;

  const platform = String(row.platform ?? "").toLowerCase();
  const productSlug = String(row.product_slug ?? "");
  const platformLabel =
    pediaPlatform(platform)?.label ??
    (PEDIA_PLATFORM_LABEL as Record<string, string>)[platform] ??
    platform;
  const serviceName =
    decodeBasicHtmlEntities(whiteLabel(String(row.public_name ?? row.label_note ?? row.product_name ?? ""))).slice(
      0,
      180,
    ) || "Layanan Pedia";
  const rate = Number(row.rate_idr_per_1k ?? 0);
  const pricePer1k =
    Number.isFinite(rate) && rate > 0
      ? computePediaPrice({
          supplierRatePer1k: rate,
          quantity: 1000,
          markupPct: Number(row.markup_pct ?? 0) || 0,
          minProfitRp: Number(row.min_profit_rp ?? 0) || 0,
          minOrderRp: pediaEffectiveMinOrderRp(row),
        })
      : null;

  const fallbackStats = {
    orders7d: Number(row.orders_7d ?? 0) || 0,
    successRate:
      row.success_rate != null && Number.isFinite(Number(row.success_rate))
        ? Number(row.success_rate)
        : null,
    cancelRate:
      row.cancel_rate != null && Number.isFinite(Number(row.cancel_rate))
        ? Number(row.cancel_rate)
        : null,
    avgTime:
      row.avg_time != null && /\d/.test(String(row.avg_time))
        ? whiteLabel(String(row.avg_time)).slice(0, 40)
        : null,
  };

  const baseResult = {
    tierId: Number(row.tier_id),
    productSlug,
    serviceName,
    platform,
    platformLabel,
    pricePer1k,
    refillDays: Number(row.refill_days ?? 0) || 0,
    orderUrl: `/pedia/o/${encodeURIComponent(productSlug)}`,
    fallbackStats,
  };

  const supplierServiceId = Number(row.supplier_service_id ?? 0);
  if (!Number.isSafeInteger(supplierServiceId) || supplierServiceId <= 0) {
    return {
      ...baseResult,
      available: false,
      checkedAt: new Date().toISOString(),
      sampleSize: 0,
      totalRecentCount: 0,
      counts: { completed: 0, inProgress: 0, processing: 0, partial: 0, canceled: 0 },
      percentages: { completed: 0, inProgress: 0, processing: 0, partial: 0, canceled: 0, healthy: 0 },
      statusLabel: "belum_ada_data",
      recentOrders: [],
    };
  }

  const useCache = fetcher === fetchWithTimeout;
  if (useCache) {
    const cached = liveOrdersCache.get(supplierServiceId);
    if (cached && Date.now() - cached.at < LIVE_ORDERS_CACHE_TTL_MS) {
      return {
        ...baseResult,
        available: true,
        ...cached.feed,
      };
    }
  }

  let parsed: ParsedLiveFeed | null = null;
  try {
    const url = `${PEDIA_LIVE_ORDERS_BASE_URL}?service_ids=${supplierServiceId}&limit=100&sort=date-desc`;
    const res = await fetcher(url, { headers: { accept: "application/json" }, redirect: "manual" }, 10_000);
    if (res.ok) {
      parsed = parsePediaLiveOrdersPayload(await res.json());
    }
  } catch {
    parsed = null;
  }

  if (!parsed) {
    return {
      ...baseResult,
      available: false,
      checkedAt: new Date().toISOString(),
      sampleSize: 0,
      totalRecentCount: 0,
      counts: { completed: 0, inProgress: 0, processing: 0, partial: 0, canceled: 0 },
      percentages: { completed: 0, inProgress: 0, processing: 0, partial: 0, canceled: 0, healthy: 0 },
      statusLabel: "belum_ada_data",
      recentOrders: [],
    };
  }

  if (useCache) {
    if (liveOrdersCache.size >= LIVE_ORDERS_CACHE_MAX) {
      const oldestKey = liveOrdersCache.keys().next().value;
      if (oldestKey !== undefined) liveOrdersCache.delete(oldestKey);
    }
    liveOrdersCache.set(supplierServiceId, { at: Date.now(), feed: parsed });
  }

  return {
    ...baseResult,
    available: true,
    ...parsed,
  };
}

/** Describe a single active tier via the VPS IndoSMM bridge with safe local fallback, strictly white-labeled. */
export async function describePediaServiceForMember(
  db: DatabaseAccess,
  tierId: number,
): Promise<MemberPediaServiceSpec | null> {
  if (!db.d1 || !Number.isSafeInteger(tierId) || tierId <= 0) return null;

  const row = await db
    .queryFirst(
      `SELECT t.id AS tier_id, t.supplier, t.supplier_service_id, t.public_name, t.label_note,
              t.description_md, t.instructions_md, t.speed_per_day, t.quality, t.refill_days,
              t.managed, t.markup_pct, t.min_profit_rp,
              p.name AS product_name, p.platform, s.rate_idr_per_1k, s.api_refill
         FROM pedia_tiers t
         JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
         LEFT JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
        WHERE t.id=? AND t.supplier=? AND t.is_active=1
        LIMIT 1`,
      tierId,
      PEDIA_SALE_PROVIDER,
    )
    .catch(() => null);
  if (!row) return null;

  const platform = String(row.platform ?? "");
  const platformLabel =
    pediaPlatform(platform)?.label ??
    (PEDIA_PLATFORM_LABEL as Record<string, string>)[platform] ??
    platform;
  const serviceName =
    decodeBasicHtmlEntities(whiteLabel(String(row.public_name ?? row.label_note ?? row.product_name ?? ""))).slice(0, 180) ||
    "Layanan Pedia";
  const rate = Number(row.rate_idr_per_1k ?? 0);
  const pricePer1k =
    Number.isFinite(rate) && rate > 0
      ? computePediaPrice({
          supplierRatePer1k: rate,
          quantity: 1000,
          markupPct: Number(row.markup_pct ?? 0) || 0,
          minProfitRp: Number(row.min_profit_rp ?? 0) || 0,
          minOrderRp: pediaEffectiveMinOrderRp(row),
        })
      : null;

  const refillDays = Number(row.refill_days ?? 0) || 0;
  const apiRefill = Number(row.api_refill ?? 0) === 1;
  const authoritativeRefill =
    refillDays <= 0
      ? "No Refill"
      : apiRefill
        ? refillDays >= 3650
          ? "Refill Lifetime (otomatis)"
          : `${refillLabel(refillDays)} (otomatis)`
        : `${refillLabel(refillDays)} (manual via admin)`;
  const fallbackClean = cleanPediaSpecDescription(
    [row.description_md, row.instructions_md]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .join("\n"),
    null,
    { refillDays },
  );
  const fallbackDesc = fallbackClean.description || serviceName;

  const supplierServiceId = Number(row.supplier_service_id ?? 0);
  if (Number.isSafeInteger(supplierServiceId) && supplierServiceId > 0) {
    try {
      const bridgeRes = await callPediaProxy<{
        ok?: boolean;
        description?: string;
        quality?: string | null;
        startTime?: string | null;
        speed?: string | null;
        refillText?: string | null;
        linkExample?: string | null;
      }>("indosmm", "service_description", { service: supplierServiceId }, 10_000);
      if (bridgeRes.ok && bridgeRes.data?.description) {
        const cleaned = cleanPediaSpecDescription(
          bridgeRes.data.description,
          bridgeRes.data.linkExample,
          { refillDays },
        );
        const notes = cleaned.notes.length > 0 ? cleaned.notes : fallbackClean.notes;
        const description = (cleaned.description || fallbackDesc).slice(0, 2000);
        return {
          tierId: Number(row.tier_id),
          serviceName,
          platformLabel,
          pricePer1k,
          quality: sanitizeSpecText(bridgeRes.data.quality) ?? sanitizeSpecText(String(row.quality ?? "")),
          startTime: sanitizeSpecText(bridgeRes.data.startTime),
          speed: sanitizeSpecText(bridgeRes.data.speed) ?? sanitizeSpecText(String(row.speed_per_day ?? "")),
          refillText: authoritativeRefill,
          linkExample: cleaned.linkExample,
          description,
          notes,
          source: "bridge",
        };
      }
    } catch {
      // Fallback safely to catalog metadata when live bridge is offline.
    }
  }

  return {
    tierId: Number(row.tier_id),
    serviceName,
    platformLabel,
    pricePer1k,
    quality: sanitizeSpecText(String(row.quality ?? "")),
    startTime: null,
    speed: sanitizeSpecText(String(row.speed_per_day ?? "")),
    refillText: authoritativeRefill,
    linkExample: null,
    description: alignSpecDescriptionRefill(fallbackDesc, refillDays, apiRefill).slice(0, 2000),
    notes: fallbackClean.notes,
    source: "catalog",
  };
}

export async function queryMemberPediaMonitor(
  db: DatabaseAccess,
  options?: {
    platform?: string;
    metric?: string;
    q?: string;
    sort?: MemberPediaMonitorSort | string;
    recLimit?: number;
    recentLimit?: number;
  },
): Promise<MemberPediaMonitorResponse> {
  const rawSort = String(options?.sort ?? "").trim().toLowerCase();
  const sort: MemberPediaMonitorSort =
    rawSort === "popular" || rawSort === "cheap" ? rawSort : "best";

  if (!db.d1) {
    return {
      ok: true,
      sort,
      summary: { activeServices: 0, healthyServices: 0, newServices30d: 0, autoProtectedPaused: 0 },
      liveTelemetry: { completed24h: 0, activeQueue: 0, avgCompletionMinutes7d: null, successRate7d: null },
      platforms: [],
      serviceOptions: [],
      recommended: [],
      recentServices: [],
      pausedServices: [],
      serviceUpdates: [],
    };
  }

  const platformFilter = String(options?.platform ?? "").trim().toLowerCase();
  const metricFilter = String(options?.metric ?? "").trim().toLowerCase();
  const q = String(options?.q ?? "").trim().toLowerCase().slice(0, 80);
  const recLimit = Math.min(Math.max(1, Math.floor(Number(options?.recLimit ?? 50) || 50)), 80);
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

  const recommendedOrderBy =
    sort === "popular"
      ? "COALESCE(st.orders_7d, 0) DESC, COALESCE(st.success_rate, 0) DESC, COALESCE(st.ai_score, 0) DESC, t.is_recommended DESC, t.id ASC"
      : sort === "cheap"
        ? "s.rate_idr_per_1k ASC, COALESCE(st.success_rate, 0) DESC, COALESCE(st.orders_7d, 0) DESC, t.id ASC"
        : "CASE WHEN COALESCE(st.orders_7d, 0) >= 5 AND COALESCE(st.cancel_rate, 0) <= 15 THEN 1 ELSE 0 END DESC, COALESCE(st.success_rate, 0) DESC, COALESCE(st.ai_score, 0) DESC, COALESCE(st.orders_7d, 0) DESC, t.is_recommended DESC, t.id ASC";

  const [
    summaryRow,
    telemetryRow,
    platformRows,
    serviceOptionRows,
    recommendedRows,
    recentRows,
    pausedRows,
    updateRows,
  ] = await Promise.all([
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
    db
      .queryFirst(
        `SELECT
           COUNT(CASE WHEN status='completed' AND datetime(COALESCE(completed_at, updated_at)) >= datetime('now','-1 day') THEN 1 END) AS completed_24h,
           COUNT(CASE WHEN status IN ('queued','submitting','submitted','in_progress') THEN 1 END) AS active_queue,
           AVG(CASE WHEN status='completed' AND completed_at IS NOT NULL AND datetime(created_at) >= datetime('now','-7 days')
                    THEN (julianday(completed_at) - julianday(created_at)) * 1440.0 END) AS avg_mins_7d,
           COUNT(CASE WHEN status IN ('completed','partial','canceled','cancelled','refunded','failed') AND datetime(created_at) >= datetime('now','-7 days') THEN 1 END) AS terminal_7d,
           COUNT(CASE WHEN status='completed' AND datetime(created_at) >= datetime('now','-7 days') THEN 1 END) AS completed_7d
          FROM pedia_order_items`,
      )
      .catch(() => null),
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
      `SELECT t.id AS tier_id, t.public_name, t.label_note,
              p.slug AS product_slug, p.name AS product_name, p.platform,
              COALESCE(st.orders_7d, 0) AS orders_7d
         FROM pedia_tiers t
         JOIN pedia_products p ON p.id=t.product_id AND p.is_active=1
         JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
         LEFT JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id
        WHERE t.is_active=1 AND t.supplier=? AND s.present=1 AND s.rate_idr_per_1k>0
          AND s.type=(CASE WHEN t.input_kind='comments' THEN 'Custom Comments' ELSE 'Default' END)
        ORDER BY COALESCE(st.orders_7d, 0) DESC, COALESCE(st.success_rate, 0) DESC, t.is_recommended DESC, t.id ASC
        LIMIT 600`,
      PEDIA_SALE_PROVIDER,
    ),
    db.queryAll(
      `${baseSelect}
        WHERE ${where.join(" AND ")}
        ORDER BY ${recommendedOrderBy}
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
    db
      .queryAll(
        `SELECT t.id AS tier_id, t.public_name, t.label_note, t.auto_disabled_reason, t.updated_at,
                p.slug AS product_slug, p.platform, p.name AS product_name
           FROM pedia_tiers t
           JOIN pedia_products p ON p.id=t.product_id
          WHERE t.supplier=? AND t.is_active=0 AND t.auto_disabled_reason IN ('health_degraded','service_missing')
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT 15`,
        PEDIA_SALE_PROVIDER,
      )
      .catch(() => []),
    db
      .queryAll(
        `SELECT id, tier_id, product_slug, platform, service_name, change_type,
                old_price_per_1k, new_price_per_1k, detail_note, created_at
           FROM pedia_service_updates
           ${platformFilter && /^[a-z0-9_-]{1,32}$/.test(platformFilter) ? "WHERE platform=?" : ""}
          ORDER BY id DESC
          LIMIT 40`,
        ...(platformFilter && /^[a-z0-9_-]{1,32}$/.test(platformFilter) ? [platformFilter] : []),
      )
      .catch(() => []),
  ]);

  const serviceOptions: MemberPediaServiceOption[] = serviceOptionRows.map((row) => {
    const plat = String(row.platform ?? "").toLowerCase();
    const productName = decodeBasicHtmlEntities(whiteLabel(String(row.product_name ?? ""))).slice(0, 120);
    const serviceName =
      decodeBasicHtmlEntities(
        whiteLabel(String(row.public_name ?? row.label_note ?? row.product_name ?? "")),
      ).slice(0, 180) || productName;
    return {
      tierId: Number(row.tier_id ?? 0),
      productSlug: String(row.product_slug ?? ""),
      platform: plat,
      platformLabel:
        pediaPlatform(plat)?.label ??
        (PEDIA_PLATFORM_LABEL as Record<string, string>)[plat] ??
        plat,
      serviceName,
      orders7d: Number(row.orders_7d ?? 0) || 0,
    };
  });

  const recommended = recommendedRows
    .map((r) => mapMonitorRow(r, pediaEffectiveMinOrderRp(r)))
    .filter((item): item is MemberPediaMonitorItem => item !== null);
  const recentServices = recentRows
    .map((r) => mapMonitorRow(r, pediaEffectiveMinOrderRp(r)))
    .filter((item): item is MemberPediaMonitorItem => item !== null);
  const pausedServices: MemberPediaPausedServiceItem[] = pausedRows.map((row) => {
    const plat = String(row.platform ?? "").toLowerCase();
    return {
      tierId: Number(row.tier_id ?? 0),
      productSlug: String(row.product_slug ?? ""),
      platform: plat,
      platformLabel:
        pediaPlatform(plat)?.label ??
        (PEDIA_PLATFORM_LABEL as Record<string, string>)[plat] ??
        plat,
      serviceName: decodeBasicHtmlEntities(
        whiteLabel(String(row.public_name ?? row.label_note ?? row.product_name ?? "")),
      ).slice(0, 180),
      reasonLabel: pauseReasonLabel(row.auto_disabled_reason),
      updatedAt: String(row.updated_at ?? ""),
    };
  });

  let serviceUpdates = updateRows
    .map(mapServiceUpdateRow)
    .filter((item): item is MemberPediaServiceUpdateItem => item !== null);
  if (serviceUpdates.length === 0) {
    const synthetic: MemberPediaServiceUpdateItem[] = [];
    for (const svc of recentServices.slice(0, 10)) {
      synthetic.push({
        id: -svc.tierId,
        tierId: svc.tierId,
        productSlug: svc.productSlug,
        platform: svc.platform,
        platformLabel: svc.platformLabel,
        serviceName: svc.serviceName,
        changeType: "service_added",
        oldPricePer1k: null,
        newPricePer1k: svc.pricePer1k,
        detailNote: svc.isRecent ? "Layanan terbaru di katalog aktif" : "Layanan aktif terpantau",
        createdAt: "",
        orderUrl: svc.orderUrl,
      });
    }
    for (const paused of pausedServices.slice(0, 5)) {
      synthetic.push({
        id: -(1000000 + paused.tierId),
        tierId: paused.tierId,
        productSlug: paused.productSlug,
        platform: paused.platform,
        platformLabel: paused.platformLabel,
        serviceName: paused.serviceName,
        changeType: "service_disabled",
        oldPricePer1k: null,
        newPricePer1k: null,
        detailNote: paused.reasonLabel,
        createdAt: paused.updatedAt,
        orderUrl: `/pedia/o/${encodeURIComponent(paused.productSlug)}`,
      });
    }
    serviceUpdates = synthetic;
  }

  const terminal7d = Number(telemetryRow?.terminal_7d ?? 0) || 0;
  const completed7d = Number(telemetryRow?.completed_7d ?? 0) || 0;
  const rawAvg = telemetryRow?.avg_mins_7d != null ? Number(telemetryRow.avg_mins_7d) : null;

  return {
    ok: true,
    sort,
    summary: {
      activeServices: Number(summaryRow?.active_services ?? 0),
      healthyServices: Number(summaryRow?.healthy_services ?? 0),
      newServices30d: Number(summaryRow?.new_services_30d ?? 0),
      autoProtectedPaused: Number(summaryRow?.auto_protected_paused ?? 0),
    },
    liveTelemetry: {
      completed24h: Number(telemetryRow?.completed_24h ?? 0) || 0,
      activeQueue: Number(telemetryRow?.active_queue ?? 0) || 0,
      avgCompletionMinutes7d:
        rawAvg !== null && Number.isFinite(rawAvg) && rawAvg >= 0
          ? Math.max(1, Math.round(rawAvg))
          : null,
      successRate7d: terminal7d > 0 ? Math.round((completed7d / terminal7d) * 1000) / 10 : null,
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
    serviceOptions,
    recommended,
    recentServices,
    pausedServices,
    serviceUpdates,
  };
}
