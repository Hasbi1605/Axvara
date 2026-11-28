// src/lib/games/all-region.ts — helper MURNI tab "All Region" Bot Telegram Games
// (owner 29 Nov 2026). SKU Sekalipay tanpa `product_type_name` (type_label null)
// berlaku untuk semua region kecuali yang disebut di deskripsi supplier. Tab itu
// diberi nama "All Region", ditaruh tepat setelah Indonesia, dan nominalnya ikut
// tampil di tab negara lain kecuali negara yang dikecualikan atau nominal
// yang sama sudah ada di tab tersebut. Hanya dipakai bot; storefront web tidak berubah.

import { gamesRegionCode } from "@/lib/games/variant-kind";

export type AllRegionLocale = "id" | "en";

/** Label tab (tanpa emoji: ikon globe ditempel bot lewat `regionIcon`/`regionFlagHtml`). */
export const ALL_REGION_LABEL = "All Region";
/** Kode region tab All Region → ikon globe 🌏 di flag-emoji.ts. */
export const ALL_REGION_CODE = "GLOBAL";

export interface RegionBucketProduct {
  buyer_sku_code: string;
  name: string;
  price: number;
  display_order?: number | null;
  type_label: string | null;
  region_code: string | null;
  description?: string | null;
}

export interface RegionBucket<P extends RegionBucketProduct = RegionBucketProduct> {
  label: string;
  regionCode: string | null;
  products: P[];
  /** True untuk tab SKU tanpa tipe supplier. */
  allRegion: boolean;
  /** `buyer_sku_code` SKU All Region yang ikut tampil di tab negara ini. */
  mergedSkus: ReadonlySet<string>;
  /** Catatan satu baris di tab All Region; null di tab lain. */
  note: string | null;
}

// Kode yang boleh ditulis huruf kecil di deskripsi ("kecuali id dan my").
const LOWER_OK = new Set(["ID", "MY", "SG", "PH", "BR", "RU"]);
const UPPER_ONLY = new Set(["TR", "TH", "VN", "BD", "US", "IN"]);

/** Kode ISO-2 negara yang dikecualikan oleh deskripsi SKU All Region (urut kemunculan). */
export function parseAllRegionExclusions(description: string | null | undefined): string[] {
  const text = String(description ?? "").trim();
  if (!text) return [];
  let tail: string | null = null;
  const except = /\b(?:kecuali|except(?:ing)?|excluding|selain)\b([\s\S]*)$/i.exec(text);
  if (except) {
    tail = except[1];
  } else if (/(tidak didukung|not supported|ditolak|rejected)/i.test(text) && /(luar negeri|overseas|khusus|only)/i.test(text)) {
    tail = text.replace(/^[^.]*\.\s*/, "");
  }
  if (!tail) return [];
  const codes: string[] = [];
  for (const m of tail.matchAll(/\p{L}+/gu)) {
    const token = m[0];
    let code: string | null = null;
    if (token.length === 2) {
      const upper = token.toUpperCase();
      if (LOWER_OK.has(upper) || (UPPER_ONLY.has(upper) && token === upper)) code = upper;
    } else {
      code = gamesRegionCode(token);
    }
    if (code && code !== "GLOBAL" && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** Catatan satu baris tab All Region. */
export function allRegionNote(exclusions: readonly string[], locale: AllRegionLocale): string {
  if (exclusions.length === 0) return locale === "en" ? "Valid for all regions" : "Berlaku semua region";
  const list = exclusions.join(", ");
  return locale === "en" ? `Valid for all regions except ${list}` : `Berlaku semua region kecuali ${list}`;
}

/**
 * Kunci nominal untuk deteksi duplikat: "5 Diamond" dan "5 Diamonds (Indonesia)"
 * sama-sama "5 diamond". Tanpa angka di depan, kunci tetap nama ternormalisasi
 * sehingga hanya nama identik yang dianggap duplikat.
 */
export function nominalKey(name: string): string {
  let s = String(name ?? "").replace(/\([^)]*\)/g, " ");
  const dash = s.lastIndexOf(" - ");
  if (dash >= 0) s = s.slice(dash + 3);
  s = s
    .toLowerCase()
    .replace(/(\d)[.,](?=\d{3}(?!\d))/g, "$1")
    .replace(/[^\p{L}\p{N}+]+/gu, " ")
    .trim();
  return s
    .split(" ")
    .filter(Boolean)
    .map((word) => {
      if (word === "dm") return "diamond";
      if (word === "wdp") return "weekly diamond pass";
      return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
    })
    .join(" ");
}

const byOrder = (a: RegionBucketProduct, b: RegionBucketProduct): number => {
  const ao = a.display_order ?? null;
  const bo = b.display_order ?? null;
  if ((ao === null) !== (bo === null)) return ao === null ? 1 : -1;
  if (ao !== null && bo !== null && ao !== bo) return ao - bo;
  return a.price - b.price;
};

function mostCommonExclusions(products: readonly RegionBucketProduct[]): string[] {
  const counts = new Map<string, { codes: string[]; n: number }>();
  for (const p of products) {
    const codes = parseAllRegionExclusions(p.description);
    const key = [...codes].sort().join(",");
    const entry = counts.get(key);
    if (entry) entry.n += 1;
    else counts.set(key, { codes, n: 1 });
  }
  let best: { codes: string[]; n: number } | null = null;
  for (const entry of counts.values()) if (!best || entry.n > best.n) best = entry;
  return best?.codes ?? [];
}

/**
 * Susun tab region/tipe game: Indonesia, lalu All Region, lalu tab lain
 * (terbanyak dulu). Nominal All Region digabung ke tab negara (termasuk Global)
 * kecuali negara dikecualikan deskripsi atau nominal yang sama sudah ada.
 */
export function buildRegionBuckets<P extends RegionBucketProduct>(
  available: readonly P[],
  locale: AllRegionLocale = "id",
): RegionBucket<P>[] {
  const typed = new Map<string, { label: string; regionCode: string | null; products: P[] }>();
  const untyped: P[] = [];
  for (const p of available) {
    if (!p.type_label) {
      untyped.push(p);
      continue;
    }
    let bucket = typed.get(p.type_label);
    if (!bucket) {
      bucket = { label: p.type_label, regionCode: p.region_code, products: [] };
      typed.set(p.type_label, bucket);
    }
    bucket.products.push(p);
  }

  const allRegionExclusions = new Map<string, string[]>(untyped.map((p) => [p.buyer_sku_code, parseAllRegionExclusions(p.description)]));
  const buckets: (RegionBucket<P> & { baseCount: number })[] = [];

  for (const b of typed.values()) {
    const baseCount = b.products.length;
    const merged = new Set<string>();
    let products = b.products;
    if (b.regionCode && untyped.length) {
      const have = new Set(b.products.map((p) => nominalKey(p.name)));
      const add: P[] = [];
      for (const p of untyped) {
        if (b.regionCode !== "GLOBAL" && allRegionExclusions.get(p.buyer_sku_code)?.includes(b.regionCode)) continue;
        const key = nominalKey(p.name);
        if (!key || have.has(key)) continue;
        have.add(key);
        add.push(p);
        merged.add(p.buyer_sku_code);
      }
      if (add.length) products = [...b.products, ...add].sort(byOrder);
    }
    buckets.push({ label: b.label, regionCode: b.regionCode, products, allRegion: false, mergedSkus: merged, note: null, baseCount });
  }

  if (untyped.length) {
    buckets.push({
      label: ALL_REGION_LABEL,
      regionCode: ALL_REGION_CODE,
      products: untyped,
      allRegion: true,
      mergedSkus: new Set(),
      note: allRegionNote(mostCommonExclusions(untyped), locale),
      baseCount: untyped.length,
    });
  }

  const rank = (b: RegionBucket<P>): number =>
    b.regionCode === "ID" || b.label.toLowerCase() === "indonesia" ? 0 : b.allRegion ? 1 : 2;
  buckets.sort((a, b) =>
    rank(a) - rank(b) || b.baseCount - a.baseCount || a.label.localeCompare(b.label));
  return buckets.map(({ baseCount: _baseCount, ...bucket }) => bucket);
}
