import type { DatabaseAccess } from "@/lib/db-access";
import { PEDIA_PLATFORM_LABEL } from "@/lib/pedia/link";
import { pediaPlatform } from "@/lib/pedia/platforms";
import { whiteLabel } from "@/lib/pedia/terms";

export type PediaServiceUpdateType =
  | "service_added"
  | "price_down"
  | "price_up"
  | "service_disabled"
  | "service_reenabled";

export type PediaServiceUpdateInput = {
  tierId?: number | null;
  productSlug: string;
  platform: string;
  serviceName: string;
  changeType: PediaServiceUpdateType;
  oldPricePer1k?: number | null;
  newPricePer1k?: number | null;
  detailNote?: string | null;
};

export type MemberPediaServiceUpdateItem = {
  id: number;
  tierId: number | null;
  productSlug: string;
  platform: string;
  platformLabel: string;
  serviceName: string;
  changeType: PediaServiceUpdateType;
  oldPricePer1k: number | null;
  newPricePer1k: number | null;
  detailNote: string | null;
  createdAt: string;
  orderUrl: string;
};

const VALID_CHANGE_TYPES = new Set<PediaServiceUpdateType>([
  "service_added",
  "price_down",
  "price_up",
  "service_disabled",
  "service_reenabled",
]);

export function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:0*39|x0*27);|&apos;/gi, "'");
}

function cleanUpdateNote(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = decodeBasicHtmlEntities(whiteLabel(String(raw)))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  return cleaned || null;
}

/** Record up to 25 white-label Pedia service updates per sync/reconcile batch while keeping the log bounded to 300 rows. */
export async function recordPediaServiceUpdates(
  db: DatabaseAccess,
  entries: PediaServiceUpdateInput[],
): Promise<number> {
  if (!db.d1 || entries.length === 0) return 0;
  const batch = entries.slice(0, 25);
  let inserted = 0;

  for (const item of batch) {
    if (!db.canSpend(1)) break;
    if (!VALID_CHANGE_TYPES.has(item.changeType)) continue;
    const slug = String(item.productSlug || "").trim().slice(0, 120);
    const platform = String(item.platform || "").trim().toLowerCase().slice(0, 40);
    const serviceName = decodeBasicHtmlEntities(whiteLabel(String(item.serviceName || ""))).trim().slice(0, 180);
    if (!slug || !platform || !serviceName) continue;

    const oldP =
      item.oldPricePer1k != null && Number.isFinite(item.oldPricePer1k) && item.oldPricePer1k > 0
        ? Math.round(item.oldPricePer1k)
        : null;
    const newP =
      item.newPricePer1k != null && Number.isFinite(item.newPricePer1k) && item.newPricePer1k > 0
        ? Math.round(item.newPricePer1k)
        : null;

    const res = await db
      .execRun(
        `INSERT INTO pedia_service_updates
           (tier_id, product_slug, platform, service_name, change_type, old_price_per_1k, new_price_per_1k, detail_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        item.tierId && Number.isSafeInteger(item.tierId) ? item.tierId : null,
        slug,
        platform,
        serviceName,
        item.changeType,
        oldP,
        newP,
        cleanUpdateNote(item.detailNote),
      )
      .catch(() => null);
    if (Number((res as { changes?: number } | null)?.changes ?? 0) === 1) {
      inserted++;
    }
  }

  if (inserted > 0 && db.canSpend(1)) {
    await db
      .execRun(
        `DELETE FROM pedia_service_updates
          WHERE id NOT IN (
            SELECT id FROM pedia_service_updates ORDER BY id DESC LIMIT 300
          )`,
      )
      .catch(() => null);
  }
  return inserted;
}

export function mapServiceUpdateRow(row: Record<string, unknown>): MemberPediaServiceUpdateItem | null {
  const ct = String(row.change_type ?? "");
  if (!VALID_CHANGE_TYPES.has(ct as PediaServiceUpdateType)) return null;
  const platform = String(row.platform ?? "").toLowerCase();
  const productSlug = String(row.product_slug ?? "");
  if (!productSlug) return null;

  return {
    id: Number(row.id ?? 0),
    tierId: row.tier_id != null && Number.isFinite(Number(row.tier_id)) ? Number(row.tier_id) : null,
    productSlug,
    platform,
    platformLabel:
      pediaPlatform(platform)?.label ??
      (PEDIA_PLATFORM_LABEL as Record<string, string>)[platform] ??
      platform,
    serviceName: decodeBasicHtmlEntities(whiteLabel(String(row.service_name ?? ""))).slice(0, 180),
    changeType: ct as PediaServiceUpdateType,
    oldPricePer1k:
      row.old_price_per_1k != null && Number.isFinite(Number(row.old_price_per_1k))
        ? Number(row.old_price_per_1k)
        : null,
    newPricePer1k:
      row.new_price_per_1k != null && Number.isFinite(Number(row.new_price_per_1k))
        ? Number(row.new_price_per_1k)
        : null,
    detailNote: row.detail_note ? cleanUpdateNote(String(row.detail_note)) : null,
    createdAt: String(row.created_at ?? ""),
    orderUrl: `/pedia/o/${encodeURIComponent(productSlug)}`,
  };
}
