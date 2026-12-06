import type { DatabaseAccess } from "@/lib/db-access";
import { pediaBounds } from "@/lib/pedia/bounds";
import { CUSTOM_COMMENT_MAX_LINES } from "@/lib/pedia/custom-comments";
import {
  detectPediaLink,
  PEDIA_PLATFORM_LABEL,
  pediaTargetMatches,
  type PediaPlatform,
  type PediaTargetKind,
} from "@/lib/pedia/link";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import {
  PEDIA_METRIC_LABEL,
  pediaTargetExample,
} from "@/lib/pedia/platforms";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { isPediaPremiumToolCandidate, PEDIA_SALE_PROVIDER } from "@/lib/pedia/sales-policy";
import { isDegradedPediaStat } from "@/lib/pedia/service-stats";
import { recordPediaServiceUpdates, type PediaServiceUpdateInput } from "@/lib/pedia/service-updates";
import { whiteLabel } from "@/lib/pedia/terms";

export const PEDIA_AUTO_MARKUP_PCT = 45;
export const PEDIA_AUTO_MIN_PROFIT_RP = 1_500;
export const PEDIA_AUTO_DEFAULT_PACKAGES = [
  1, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
  250000, 500000, 1000000,
];
export const PEDIA_AUTO_COMMENT_PACKAGES = [1, 5, 10, 20, 25, 50, 100, 150, 200];

const CURSOR_KEY = "pedia_auto_catalog_cursor";

const EXTRA_NON_SMM_RE =
  /\b(chatgpt|openai|youtube\s*premium|spotify\s*premium|netflix|disney\+?|vidio|viu|icloud|google\s*one|microsoft\s*365|office\s*365|adobe|nordvpn|expressvpn|zoom\s*pro|duolingo|grammarly|quillbot|perplexity|claude|midjourney|akun\s*premium)\b/i;

const UNSUPPORTED_MECHANIC_RE =
  /\b(poll|polling|vote|voting|comment\s*likes?|comment\s*repl|mention|auto\s*likes?|drip-?feed\s*only|subscription)\b/i;

export function isNonSmmSupplierService(name: unknown, category: unknown): boolean {
  if (isPediaPremiumToolCandidate(name, category)) return true;
  const text = `${String(name ?? "")} ${String(category ?? "")}`;
  return EXTRA_NON_SMM_RE.test(text);
}

export type SupplierServiceMirrorRow = {
  service_id: number;
  name: string;
  category: string;
  type: string;
  rate_idr_per_1k: number;
  min_qty: number;
  max_qty: number;
  api_refill: number;
  api_cancel?: number;
  present: number;
};

export type ClassifiedIndoSmmService = {
  serviceId: number;
  platform: PediaPlatform;
  metric: string;
  targetKind: PediaTargetKind;
  inputKind: "comments" | null;
  productSlug: string;
  productName: string;
  publicName: string;
  tier: "hemat" | "standar" | "premium";
  region: "indonesia" | "global" | "mixed";
  quality: "ekonomis" | "standar" | "hq" | "real";
  dropLabel: "no_drop" | "less_drop" | "high_drop" | "unknown";
  dropRisk: "rendah" | "sedang" | "tinggi";
  refillDays: number;
  speedPerDay: string | null;
  descriptionMd: string;
  termsMd: string;
  instructionsMd: string;
};

const PLATFORM_DETECTORS: Array<{ id: PediaPlatform; re: RegExp }> = [
  { id: "threads", re: /\bthreads\b/i },
  { id: "instagram", re: /\binstagram\b|\big\b/i },
  { id: "tiktok", re: /\btiktok\b|\btt\b/i },
  { id: "youtube", re: /\byoutube\b|\byt\b/i },
  { id: "facebook", re: /\bfacebook\b|\bfb\b/i },
  { id: "x", re: /\btwitter\b|\bx\.com\b|(?:^|\W)x\s+(?:followers|likes|views|retweet|repost|quote|comment|impression)/i },
  { id: "telegram", re: /\btelegram\b|\bt\.me\b/i },
  { id: "whatsapp", re: /\bwhatsapp\b|\bwa\s+channel\b/i },
  { id: "shopee", re: /\bshopee\b/i },
  { id: "lazada", re: /\blazada\b/i },
  { id: "spotify", re: /\bspotify\b/i },
  { id: "soundcloud", re: /\bsoundcloud\b/i },
  { id: "discord", re: /\bdiscord\b/i },
  { id: "linkedin", re: /\blinkedin\b/i },
  { id: "pinterest", re: /\bpinterest\b/i },
  { id: "twitch", re: /\btwitch\b/i },
  { id: "github", re: /\bgithub\b/i },
  { id: "roblox", re: /\broblox\b/i },
  { id: "snackvideo", re: /\bsnack\s*video\b/i },
  { id: "kick", re: /\bkick\.com\b|\bkick\s+(?:followers|views|live)/i },
  { id: "vimeo", re: /\bvimeo\b/i },
  { id: "tumblr", re: /\btumblr\b/i },
  { id: "reddit", re: /\breddit\b/i },
  { id: "dribbble", re: /\bdribbble\b/i },
  { id: "mixcloud", re: /\bmixcloud\b/i },
  { id: "audiomack", re: /\baudiomack\b/i },
  { id: "medium", re: /\bmedium\b/i },
  { id: "rumble", re: /\brumble\b/i },
  { id: "coinmarketcap", re: /\bcoinmarketcap\b|\bcmc\b/i },
  { id: "rutube", re: /\brutube\b/i },
  { id: "tidal", re: /\btidal\b/i },
  { id: "coub", re: /\bcoub\b/i },
  { id: "reverbnation", re: /\breverbnation\b/i },
  { id: "website", re: /\bwebsite\s*traffic\b|\bweb\s*traffic\b|\btraffic\b/i },
];

function detectPlatform(text: string): PediaPlatform | null {
  for (const d of PLATFORM_DETECTORS) {
    if (d.re.test(text)) return d.id;
  }
  return null;
}

function detectMetricAndTarget(
  platform: PediaPlatform,
  text: string,
  inputKind: "comments" | null,
): { metric: string; targetKind: PediaTargetKind } | null {
  if (inputKind === "comments") {
    switch (platform) {
      case "instagram":
        return { metric: "comments", targetKind: "post" };
      case "tiktok":
      case "youtube":
        return { metric: "comments", targetKind: "video" };
      case "facebook":
      case "threads":
      case "x":
      case "telegram":
      case "linkedin":
      case "reddit":
        return { metric: "comments", targetKind: "post" };
      case "soundcloud":
        return { metric: "comments", targetKind: "track" };
      default:
        return null;
    }
  }

  // Metric keyword extraction
  const hasComment = /\bcomments?\b|\bkomentar\b/i.test(text);
  const hasSubscriber = /\bsubscrib\w*\b/i.test(text);
  const hasMember = /\bmembers?\b/i.test(text);
  const hasFollower = /\bfollowers?\b|\bfans?\b|\bpengikut\b/i.test(text);
  const hasConnection = /\bconnections?\b/i.test(text);
  const hasFork = /\bforks?\b/i.test(text);
  const hasStar = /\bstars?\b/i.test(text);
  const hasSave = /\bsaves?\b|\bbookmark\w*\b/i.test(text);
  const hasShare = /\bshares?\b|\brepin\w*\b/i.test(text);
  const hasRepost = /\breposts?\b|\bretweet\w*\b/i.test(text);
  const hasQuote = /\bquotes?\b/i.test(text);
  const hasReaction = /\breactions?\b|\bemoj/i.test(text);
  const hasClap = /\bclaps?\b/i.test(text);
  const hasPlay = /\bplays?\b|\bstreams?\b|\blisten/i.test(text);
  const hasDownload = /\bdownloads?\b/i.test(text);
  const hasView = /\bviews?\b|\bimpressions?\b|\btayang\w*\b|\bwatch\b/i.test(text);
  const hasLike = /\blikes?\b|\bupvotes?\b|\bfavorit/i.test(text);
  const hasTraffic = /\btraffic\b|\bvisits?\b|\bvisitors?\b/i.test(text);

  if (hasComment) return null; // Default service claiming "comment" without Custom Comments type -> skip random-comment mismatches

  switch (platform) {
    case "instagram": {
      if (/\bstor(?:y|ies)\b/i.test(text) && hasView) return { metric: "views", targetKind: "story" };
      if (/\bstor(?:y|ies)\b/i.test(text)) return { metric: "views", targetKind: "profile" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasSave) return { metric: "saves", targetKind: "post" };
      if (hasShare) return { metric: "shares", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: /\breel/i.test(text) ? "reel" : "post" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "tiktok": {
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasSave) return { metric: "saves", targetKind: "video" };
      if (hasShare) return { metric: "shares", targetKind: "video" };
      if (hasView) return { metric: "views", targetKind: "video" };
      if (hasLike) return { metric: "likes", targetKind: "video" };
      return null;
    }
    case "youtube": {
      if (hasSubscriber) return { metric: "subscribers", targetKind: "channel" };
      if (/\bshort/i.test(text)) {
        if (hasLike) return { metric: "likes", targetKind: "short" };
        if (hasView) return { metric: "views", targetKind: "short" };
      }
      if (/\bplaylist/i.test(text) && hasView) return { metric: "views", targetKind: "playlist" };
      if (hasShare) return { metric: "shares", targetKind: "video" };
      if (hasLike) return { metric: "likes", targetKind: "video" };
      if (hasView) return { metric: "views", targetKind: "video" };
      return null;
    }
    case "facebook": {
      if (/\bgroup\b/i.test(text) && hasMember) return { metric: "members", targetKind: "group" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasShare) return { metric: "shares", targetKind: "post" };
      if (hasReaction) return { metric: "reactions", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: "video" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "threads": {
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasRepost) return { metric: "reposts", targetKind: "post" };
      if (hasQuote) return { metric: "quotes", targetKind: "post" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "x": {
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasQuote) return { metric: "quotes", targetKind: "post" };
      if (hasRepost) return { metric: "reposts", targetKind: "post" };
      if (hasSave) return { metric: "saves", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: "post" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "telegram": {
      if (hasMember || hasSubscriber || hasFollower) return { metric: "members", targetKind: "channel" };
      if (hasReaction) return { metric: "reactions", targetKind: "post" };
      if (hasShare) return { metric: "shares", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: "post" };
      return null;
    }
    case "whatsapp": {
      if (hasMember || hasFollower || hasSubscriber) return { metric: "members", targetKind: "channel" };
      if (hasReaction) return { metric: "reactions", targetKind: "post" };
      return null;
    }
    case "shopee": {
      if (/\blive\b/i.test(text) && hasView) return { metric: "views", targetKind: "live" };
      if (hasFollower) return { metric: "followers", targetKind: "shop" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: "post" };
      return null;
    }
    case "lazada": {
      if (hasFollower) return { metric: "followers", targetKind: "shop" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "spotify": {
      if (/\bplaylist/i.test(text) && hasFollower) return { metric: "followers", targetKind: "playlist" };
      if (/\bartist/i.test(text) && hasFollower) return { metric: "followers", targetKind: "artist" };
      if (hasSave) return { metric: "saves", targetKind: "track" };
      if (hasPlay) return { metric: "plays", targetKind: "track" };
      if (hasFollower) return { metric: "followers", targetKind: "artist" };
      return null;
    }
    case "soundcloud": {
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasDownload) return { metric: "downloads", targetKind: "track" };
      if (hasRepost) return { metric: "reposts", targetKind: "track" };
      if (hasPlay) return { metric: "plays", targetKind: "track" };
      if (hasLike) return { metric: "likes", targetKind: "track" };
      return null;
    }
    case "discord":
      return hasMember ? { metric: "members", targetKind: "invite" } : null;
    case "website":
      return hasTraffic ? { metric: "traffic", targetKind: "website" } : null;
    case "linkedin": {
      if (/\bcompany\b/i.test(text) && hasFollower) return { metric: "followers", targetKind: "company" };
      if (hasConnection) return { metric: "connections", targetKind: "profile" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasShare) return { metric: "shares", targetKind: "post" };
      if (hasReaction) return { metric: "reactions", targetKind: "post" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "pinterest": {
      if (/\bboard\b/i.test(text) && hasFollower) return { metric: "followers", targetKind: "board" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasSave) return { metric: "saves", targetKind: "post" };
      if (hasLike || hasShare) return { metric: "likes", targetKind: "post" };
      return null;
    }
    case "twitch":
      return hasFollower ? { metric: "followers", targetKind: "profile" } : hasView ? { metric: "views", targetKind: "profile" } : null;
    case "github":
      if (hasFork) return { metric: "forks", targetKind: "repository" };
      if (hasStar || hasLike) return { metric: "likes", targetKind: "repository" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      return null;
    case "roblox":
    case "snackvideo":
    case "kick":
    case "tumblr":
      return hasFollower ? { metric: "followers", targetKind: "profile" } : null;
    case "vimeo":
      if (/\bchannel\b/i.test(text) && hasFollower) return { metric: "followers", targetKind: "channel" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasView) return { metric: "views", targetKind: "video" };
      if (hasLike) return { metric: "likes", targetKind: "video" };
      return null;
    case "reddit":
      if (hasMember) return { metric: "members", targetKind: "channel" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    case "dribbble":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      if (hasView) return { metric: "views", targetKind: "post" };
      return null;
    case "mixcloud":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasPlay) return { metric: "plays", targetKind: "track" };
      if (hasLike) return { metric: "likes", targetKind: "track" };
      return null;
    case "audiomack":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (/\balbum\b/i.test(text) && hasPlay) return { metric: "plays", targetKind: "album" };
      if (hasPlay) return { metric: "plays", targetKind: "track" };
      if (hasLike) return { metric: "likes", targetKind: "track" };
      return null;
    case "medium":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasClap || hasLike) return { metric: "claps", targetKind: "post" };
      return null;
    case "rumble":
    case "rutube":
      return hasView ? { metric: "views", targetKind: "video" } : hasLike ? { metric: "likes", targetKind: "video" } : null;
    case "coinmarketcap":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasView) return { metric: "views", targetKind: "post" };
      if (hasLike) return { metric: "likes", targetKind: "post" };
      return null;
    case "tidal":
      return hasPlay ? { metric: "plays", targetKind: "playlist" } : hasFollower ? { metric: "followers", targetKind: "playlist" } : null;
    case "coub":
      if (hasFollower || hasSubscriber) return { metric: "followers", targetKind: "profile" };
      if (hasView) return { metric: "views", targetKind: "video" };
      if (hasLike) return { metric: "likes", targetKind: "video" };
      return null;
    case "reverbnation":
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasPlay) return { metric: "plays", targetKind: "track" };
      return null;
  }
}

function cleanPublicServiceName(rawName: string): string {
  const cleaned = whiteLabel(rawName)
    .replace(/^\[\s*#?\d+\s*\]\s*/g, "")
    .replace(/^#?\d+\s*[-:|]\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "Layanan Sosial Media").slice(0, 180);
}

function extractRefillDays(name: string): number {
  if (/\bno[\s-]*refill\b|\bnon[\s-]*refill\b|\btanpa[\s-]*(?:refill|garansi)\b|\bno[\s-]*guarantee\b/i.test(name)) {
    return 0;
  }
  if (/\b(?:refill\s*lifetime|lifetime\s*refill)\b/i.test(name)) {
    return 365;
  }
  const match =
    name.match(/\bR(\d{1,3})\b/i) ??
    name.match(/\b(?:refill|garansi|guarantee)\s*(?::|-|\s)*(\d{1,3})\s*(?:d|day|days|hari)\b/i) ??
    name.match(/\b(\d{1,3})\s*(?:d|day|days|hari)\s*(?:refill|garansi|guarantee)\b/i);
  if (!match?.[1]) return 0;
  const days = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(days) || days < 1) return 0;
  return Math.min(days, 365);
}

function extractSpeed(name: string): string | null {
  const match = name.match(/\b(\d+[kKmM]?(?:\s*[-–]\s*\d+[kKmM]?)?\s*\/\s*(?:hari|day|d|jam|hour|h))\b/i);
  return match?.[1] ? match[1].replace(/\s+/g, "").slice(0, 40) : null;
}

function productDisplayName(
  platform: PediaPlatform,
  metric: string,
  targetKind: PediaTargetKind,
  inputKind: "comments" | null,
): string {
  const pLabel = PEDIA_PLATFORM_LABEL[platform] ?? platform;
  const mLabel = PEDIA_METRIC_LABEL[metric] ?? metric;
  const suffix =
    inputKind === "comments"
      ? " (Custom)"
      : platform === "youtube" && targetKind === "short"
        ? " Shorts"
        : platform === "instagram" && targetKind === "reel"
          ? " Reels"
          : platform === "instagram" && targetKind === "story"
            ? " Story"
            : platform === "facebook" && targetKind === "group"
              ? " Grup"
              : platform === "shopee" && targetKind === "live"
                ? " Live"
                : "";
  return `${pLabel} ${mLabel}${suffix}`.slice(0, 120);
}

export function classifyIndoSmmService(
  svc: SupplierServiceMirrorRow,
): ClassifiedIndoSmmService | null {
  if (!svc || Number(svc.present) !== 1) return null;
  if (!Number.isFinite(Number(svc.rate_idr_per_1k)) || Number(svc.rate_idr_per_1k) <= 0) return null;
  if (!Number.isSafeInteger(Number(svc.min_qty)) || Number(svc.min_qty) <= 0) return null;
  if (!Number.isSafeInteger(Number(svc.max_qty)) || Number(svc.max_qty) < Number(svc.min_qty)) return null;
  if (svc.type !== "Default" && svc.type !== "Custom Comments") return null;
  if (isNonSmmSupplierService(svc.name, svc.category)) return null;
  if (UNSUPPORTED_MECHANIC_RE.test(String(svc.name ?? ""))) return null;

  const inputKind: "comments" | null = svc.type === "Custom Comments" ? "comments" : null;
  const combined = `${svc.category} ${svc.name}`;
  const platform = detectPlatform(combined);
  if (!platform) return null;

  const mt = detectMetricAndTarget(platform, combined, inputKind);
  if (!mt) return null;

  const example = pediaTargetExample(platform, mt.targetKind);
  const detected = detectPediaLink(example, platform);
  if (
    !detected ||
    detected.platform !== platform ||
    !pediaTargetMatches(mt.targetKind, detected.targetKind, { platform, metric: mt.metric })
  ) {
    return null;
  }

  const lower = combined.toLowerCase();
  const region: ClassifiedIndoSmmService["region"] = /\b(?:indonesia|indo|lokal|\bid\b)\b/i.test(lower)
    ? "indonesia"
    : /\bmix|campuran\b/i.test(lower)
      ? "mixed"
      : "global";
  const quality: ClassifiedIndoSmmService["quality"] = /\breal\b/i.test(lower)
    ? "real"
    : /\b(?:hq|high\s*quality|premium|vip|super)\b/i.test(lower)
      ? "hq"
      : /\b(?:murah|hemat|cheap|low|ekonomis|budget)\b/i.test(lower)
        ? "ekonomis"
        : "standar";
  const refillDays = extractRefillDays(svc.name);
  const tier: ClassifiedIndoSmmService["tier"] =
    quality === "ekonomis" || Number(svc.rate_idr_per_1k) <= 15_000
      ? "hemat"
      : quality === "real" || quality === "hq" || refillDays >= 30
        ? "premium"
        : "standar";
  const dropLabel: ClassifiedIndoSmmService["dropLabel"] =
    /\bno[\s-]*drop\b|\b0%?\s*drop\b|\banti[\s-]*drop\b|\bpermanen\b/i.test(svc.name)
      ? "no_drop"
      : /\bless[\s-]*drop\b|\blow[\s-]*drop\b|\bslow[\s-]*drop\b|\bmin(?:imal)?\s*drop\b/i.test(svc.name)
        ? "less_drop"
        : /\bhigh[\s-]*drop\b|\bdrop\s*tinggi\b|\b100%\s*drop\b/i.test(svc.name)
          ? "high_drop"
          : "unknown";
  const dropRisk: ClassifiedIndoSmmService["dropRisk"] =
    dropLabel === "no_drop" ? "rendah" : dropLabel === "high_drop" ? "tinggi" : "sedang";

  const productSlug = `auto-${platform}-${mt.metric}-${mt.targetKind}${inputKind === "comments" ? "-comments" : ""}`
    .toLowerCase()
    .slice(0, 80);
  const productName = productDisplayName(platform, mt.metric, mt.targetKind, inputKind);
  const publicName = cleanPublicServiceName(svc.name);

  return {
    serviceId: Number(svc.service_id),
    platform,
    metric: mt.metric,
    targetKind: mt.targetKind,
    inputKind,
    productSlug,
    productName,
    publicName,
    tier,
    region,
    quality,
    dropLabel,
    dropRisk,
    refillDays,
    speedPerDay: extractSpeed(svc.name),
    descriptionMd: `${productName} diproses otomatis untuk target ${mt.targetKind} publik.`,
    termsMd:
      refillDays > 0
        ? `Garansi refill ${refillDays} hari sejak pesanan dibuat, selama layanan masih tersedia. Jangan ubah username/tautan atau mengunci akun menjadi privat selama proses berlangsung.`
        : "Tanpa refill setelah pesanan selesai. Pastikan target bersifat publik dan tidak ada pesanan aktif pada tautan yang sama.",
    instructionsMd: `Masukkan tautan ${mt.targetKind} ${PEDIA_PLATFORM_LABEL[platform] ?? platform} yang masih publik${inputKind === "comments" ? ", lalu tulis komentar satu per baris sesuai jumlah" : ""}.`,
  };
}

export type MaterializeAutoCatalogResult = {
  ok: true;
  processed: number;
  eligible: number;
  createdOrUpdated: number;
  skipped: number;
  disabled: number;
  pausedHealth: number;
  nextCursor: number;
  done: boolean;
  totalServices: number;
};

export async function materializeIndoSmmAutoCatalog(
  db: DatabaseAccess,
  opts?: { cursor?: number; limit?: number; serviceIds?: number[] },
): Promise<MaterializeAutoCatalogResult> {
  const hasExplicitIds = Array.isArray(opts?.serviceIds) && opts.serviceIds.length > 0;
  const limit = Math.min(Math.max(1, opts?.limit ?? (hasExplicitIds ? 100 : 25)), 250);

  let cursor = opts?.cursor ?? 0;
  const persistCronCursor = !hasExplicitIds && opts?.cursor === undefined;
  if (persistCronCursor) {
    const saved = await db
      .queryFirst("SELECT value FROM store_settings WHERE key=?", CURSOR_KEY)
      .catch(() => null);
    cursor = Math.max(0, Number.parseInt(String(saved?.value ?? "0"), 10) || 0);
  }

  const totalRow = await db
    .queryFirst(
      "SELECT COUNT(*) AS n FROM pedia_supplier_services WHERE supplier=?",
      PEDIA_SALE_PROVIDER,
    )
    .catch(() => null);
  const totalServices = Number(totalRow?.n ?? 0);

  const serviceRows = hasExplicitIds
    ? await (() => {
        const cleanIds = [...new Set(opts!.serviceIds!.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 100);
        if (!cleanIds.length) return Promise.resolve([]);
        const placeholders = cleanIds.map(() => "?").join(",");
        return db.queryAll(
          `SELECT s.*, st.orders_7d, st.success_rate, st.cancel_rate, st.ai_score
             FROM pedia_supplier_services s
             LEFT JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id
            WHERE s.supplier=? AND s.service_id IN (${placeholders})
              AND NOT EXISTS (
                SELECT 1 FROM pedia_tiers ct
                 WHERE ct.supplier=s.supplier AND ct.supplier_service_id=s.service_id AND ct.managed='curated'
              )
            ORDER BY s.service_id ASC`,
          PEDIA_SALE_PROVIDER,
          ...cleanIds,
        );
      })()
    : await db.queryAll(
        `SELECT s.*, st.orders_7d, st.success_rate, st.cancel_rate, st.ai_score
           FROM pedia_supplier_services s
           LEFT JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id
          WHERE s.supplier=? AND s.service_id > ?
            AND NOT EXISTS (
              SELECT 1 FROM pedia_tiers ct
               WHERE ct.supplier=s.supplier AND ct.supplier_service_id=s.service_id AND ct.managed='curated'
            )
          ORDER BY s.service_id ASC
          LIMIT ?`,
        PEDIA_SALE_PROVIDER,
        cursor,
        limit,
      );

  const existingAutoProducts = await db.queryAll(
    `SELECT id, slug, packages_json, step FROM pedia_products WHERE managed='auto'`,
  );
  const prodMap = new Map<string, { id: number; packages: number[]; step: number }>();
  for (const row of existingAutoProducts) {
    let pkgs: number[] = [];
    try {
      const parsed = JSON.parse(String(row.packages_json ?? "[]"));
      if (Array.isArray(parsed)) pkgs = parsed.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    } catch {
      pkgs = [];
    }
    prodMap.set(String(row.slug), {
      id: Number(row.id),
      packages: pkgs,
      step: Math.max(1, Number(row.step ?? 1)),
    });
  }

  const minOrderRp = pediaEffectiveMinOrderRp({ managed: "auto" });
  const batchSvcIds = serviceRows
    .map((r) => Number(r.service_id))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  const prevTierBySvc = new Map<
    number,
    {
      id: number;
      rateSnapshot: number;
      isActive: number;
      autoDisabledReason: string | null;
      publicName: string;
      productSlug: string;
      platform: string;
    }
  >();
  if (batchSvcIds.length > 0 && db.canSpend(1)) {
    const placeholders = batchSvcIds.map(() => "?").join(",");
    const prevRows = await db
      .queryAll(
        `SELECT t.id, t.supplier_service_id, t.rate_snapshot, t.is_active, t.auto_disabled_reason,
                t.public_name, p.slug AS product_slug, p.platform
           FROM pedia_tiers t
           JOIN pedia_products p ON p.id=t.product_id
          WHERE t.supplier=? AND t.managed='auto' AND t.supplier_service_id IN (${placeholders})`,
        PEDIA_SALE_PROVIDER,
        ...batchSvcIds,
      )
      .catch(() => []);
    for (const pr of prevRows) {
      const sid = Number(pr.supplier_service_id ?? 0);
      if (sid > 0 && !prevTierBySvc.has(sid)) {
        prevTierBySvc.set(sid, {
          id: Number(pr.id ?? 0),
          rateSnapshot: Number(pr.rate_snapshot ?? 0),
          isActive: Number(pr.is_active ?? 0),
          autoDisabledReason: pr.auto_disabled_reason ? String(pr.auto_disabled_reason) : null,
          publicName: String(pr.public_name ?? ""),
          productSlug: String(pr.product_slug ?? ""),
          platform: String(pr.platform ?? ""),
        });
      }
    }
  }

  const touchedProductIds = new Set<number>();
  const serviceUpdatesBatch: PediaServiceUpdateInput[] = [];
  let processed = 0;
  let eligible = 0;
  let createdOrUpdated = 0;
  let skipped = 0;
  let disabled = 0;
  let pausedHealth = 0;
  let lastSeenId = cursor;

  for (const raw of serviceRows) {
    if (!db.canSpend(5)) break;
    const svcId = Number(raw.service_id);
    lastSeenId = svcId;
    processed++;

    const mirror: SupplierServiceMirrorRow = {
      service_id: svcId,
      name: String(raw.name ?? ""),
      category: String(raw.category ?? ""),
      type: String(raw.type ?? ""),
      rate_idr_per_1k: Number(raw.rate_idr_per_1k ?? 0),
      min_qty: Number(raw.min_qty ?? 0),
      max_qty: Number(raw.max_qty ?? 0),
      api_refill: Number(raw.api_refill ?? 0),
      api_cancel: Number(raw.api_cancel ?? 0),
      present: Number(raw.present ?? 0),
    };

    const cls = classifyIndoSmmService(mirror);
    if (!cls) {
      skipped++;
      const resDis = await db
        .execRun(
          `UPDATE pedia_tiers
              SET is_active=0, auto_disabled_reason='service_missing', updated_at=datetime('now')
            WHERE supplier=? AND supplier_service_id=? AND managed='auto' AND is_active=1`,
          PEDIA_SALE_PROVIDER,
          svcId,
        )
        .catch(() => ({ changes: 0 }));
      if (Number(resDis?.changes ?? 0) > 0) {
        disabled++;
        const prev = prevTierBySvc.get(svcId);
        if (prev && serviceUpdatesBatch.length < 25) {
          serviceUpdatesBatch.push({
            tierId: prev.id,
            productSlug: prev.productSlug,
            platform: prev.platform,
            serviceName: prev.publicName,
            changeType: "service_disabled",
            detailNote: "Layanan tidak lagi tersedia",
          });
        }
      }
      continue;
    }

    eligible++;
    let prod = prodMap.get(cls.productSlug);
    const defaultPkgs =
      cls.inputKind === "comments" ? PEDIA_AUTO_COMMENT_PACKAGES : PEDIA_AUTO_DEFAULT_PACKAGES;
    if (!prod) {
      const checklistJson = JSON.stringify([
        { id: "public", label: "Pastikan akun/target bersifat publik (tidak dikunci)" },
        { id: "link", label: cls.instructionsMd },
      ]);
      await db.execRun(
        `INSERT INTO pedia_products
           (slug, platform, metric, target_kind, name, tagline, description_md, checklist_json, packages_json, step, sort_order, is_active, is_featured, managed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 500, 1, 0, 'auto')
         ON CONFLICT(slug) DO UPDATE SET
           platform=excluded.platform, metric=excluded.metric, target_kind=excluded.target_kind,
           name=excluded.name, updated_at=datetime('now')`,
        cls.productSlug,
        cls.platform,
        cls.metric,
        cls.targetKind,
        cls.productName,
        `${PEDIA_PLATFORM_LABEL[cls.platform] ?? cls.platform} · Proses Otomatis`,
        cls.descriptionMd,
        checklistJson,
        JSON.stringify(defaultPkgs),
      );
      const inserted = await db.queryFirst(
        "SELECT id, packages_json, step FROM pedia_products WHERE slug=?",
        cls.productSlug,
      );
      if (!inserted?.id) continue;
      let loadedPkgs = defaultPkgs;
      try {
        const p = JSON.parse(String(inserted.packages_json ?? "[]"));
        if (Array.isArray(p) && p.length > 0) loadedPkgs = p.map(Number).filter((n) => n > 0);
      } catch {
        loadedPkgs = defaultPkgs;
      }
      prod = { id: Number(inserted.id), packages: loadedPkgs, step: Math.max(1, Number(inserted.step ?? 1)) };
      prodMap.set(cls.productSlug, prod);
    }

    const cappedMax =
      cls.inputKind === "comments" ? Math.min(mirror.max_qty, CUSTOM_COMMENT_MAX_LINES) : mirror.max_qty;
    const limits = pediaBounds({ min_qty: mirror.min_qty, max_qty: cappedMax }, { quantity_step: 1 }, prod.step);
    if (!limits || limits.min > limits.max) {
      skipped++;
      continue;
    }

    let candidatePkgs = prod.packages.filter(
      (q) => q >= limits.min && q <= limits.max && q % limits.step === 0,
    );
    if (candidatePkgs.length === 0) {
      candidatePkgs = [limits.min];
      if (!prod.packages.includes(limits.min)) {
        const merged = [...new Set([...prod.packages, limits.min])].sort((a, b) => a - b).slice(0, 28);
        prod.packages = merged;
        await db.execRun(
          `UPDATE pedia_products SET packages_json=?, updated_at=datetime('now') WHERE id=?`,
          JSON.stringify(merged),
          prod.id,
        );
      }
    }

    const prices: Record<string, number> = {};
    for (const qty of candidatePkgs) {
      prices[String(qty)] = computePediaPrice({
        supplierRatePer1k: mirror.rate_idr_per_1k,
        quantity: qty,
        markupPct: PEDIA_AUTO_MARKUP_PCT,
        minProfitRp: PEDIA_AUTO_MIN_PROFIT_RP,
        minOrderRp,
      });
    }

    const degraded = isDegradedPediaStat({
      orders_7d: raw.orders_7d,
      cancel_rate: raw.cancel_rate,
      ai_score: raw.ai_score,
    });
    if (degraded) pausedHealth++;
    const isRecommended =
      Number(raw.orders_7d ?? 0) >= 10 &&
      Number(raw.success_rate ?? 0) >= 95 &&
      Number(raw.ai_score ?? 0) >= 85
        ? 1
        : 0;

    await db.execRun(
      `INSERT INTO pedia_tiers (
         product_id, tier, label_note, supplier, supplier_service_id,
         price_group, markup_pct, min_profit_rp, refill_days,
         package_prices_json, rate_snapshot, is_active, auto_disabled_reason,
         public_name, description_md, terms_md, instructions_md,
         quantity_step, target_format, refill_anchor, region, quality,
         drop_risk, is_recommended, sort_order, drop_label, speed_per_day,
         input_kind, managed, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'G2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'url', 'created', ?, ?, ?, ?, 100, ?, ?, ?, 'auto', datetime('now'))
       ON CONFLICT(product_id, supplier, supplier_service_id) DO UPDATE SET
         tier=excluded.tier,
         label_note=excluded.label_note,
         price_group='G2',
         markup_pct=excluded.markup_pct,
         min_profit_rp=excluded.min_profit_rp,
         refill_days=excluded.refill_days,
         package_prices_json=excluded.package_prices_json,
         rate_snapshot=excluded.rate_snapshot,
         is_active=CASE WHEN pedia_tiers.auto_disabled_reason='manual' THEN 0 ELSE excluded.is_active END,
         auto_disabled_reason=CASE WHEN pedia_tiers.auto_disabled_reason='manual' THEN 'manual' ELSE excluded.auto_disabled_reason END,
         public_name=excluded.public_name,
         description_md=excluded.description_md,
         terms_md=excluded.terms_md,
         instructions_md=excluded.instructions_md,
         region=excluded.region,
         quality=excluded.quality,
         drop_risk=excluded.drop_risk,
         is_recommended=excluded.is_recommended,
         drop_label=excluded.drop_label,
         speed_per_day=excluded.speed_per_day,
         input_kind=excluded.input_kind,
         managed='auto',
         updated_at=datetime('now')`,
      prod.id,
      cls.tier,
      cls.publicName.slice(0, 120),
      PEDIA_SALE_PROVIDER,
      svcId,
      PEDIA_AUTO_MARKUP_PCT,
      PEDIA_AUTO_MIN_PROFIT_RP,
      cls.refillDays,
      JSON.stringify(prices),
      mirror.rate_idr_per_1k,
      degraded ? 0 : 1,
      degraded ? "health_degraded" : null,
      cls.publicName,
      cls.descriptionMd,
      cls.termsMd,
      cls.instructionsMd,
      cls.region,
      cls.quality,
      cls.dropRisk,
      isRecommended,
      cls.dropLabel,
      cls.speedPerDay,
      cls.inputKind,
    );
    createdOrUpdated++;
    touchedProductIds.add(prod.id);

    if (serviceUpdatesBatch.length < 25) {
      const newPricePer1k = computePediaPrice({
        supplierRatePer1k: mirror.rate_idr_per_1k,
        quantity: 1000,
        markupPct: PEDIA_AUTO_MARKUP_PCT,
        minProfitRp: PEDIA_AUTO_MIN_PROFIT_RP,
        minOrderRp,
      });
      const prev = prevTierBySvc.get(svcId);
      const nextActive = prev?.autoDisabledReason === "manual" ? 0 : degraded ? 0 : 1;
      if (!prev) {
        if (!degraded) {
          serviceUpdatesBatch.push({
            productSlug: cls.productSlug,
            platform: cls.platform,
            serviceName: cls.publicName,
            changeType: "service_added",
            newPricePer1k,
            detailNote: "Layanan baru tersedia otomatis",
          });
        }
      } else if (prev.isActive === 1 && nextActive === 0) {
        serviceUpdatesBatch.push({
          tierId: prev.id,
          productSlug: cls.productSlug,
          platform: cls.platform,
          serviceName: cls.publicName,
          changeType: "service_disabled",
          newPricePer1k,
          detailNote: "Dijeda sementara oleh proteksi kualitas",
        });
      } else if (prev.isActive === 0 && nextActive === 1) {
        serviceUpdatesBatch.push({
          tierId: prev.id,
          productSlug: cls.productSlug,
          platform: cls.platform,
          serviceName: cls.publicName,
          changeType: "service_reenabled",
          newPricePer1k,
          detailNote: "Layanan kembali stabil dan aktif",
        });
      } else if (nextActive === 1 && prev.rateSnapshot > 0) {
        const oldPricePer1k = computePediaPrice({
          supplierRatePer1k: prev.rateSnapshot,
          quantity: 1000,
          markupPct: PEDIA_AUTO_MARKUP_PCT,
          minProfitRp: PEDIA_AUTO_MIN_PROFIT_RP,
          minOrderRp,
        });
        if (Math.abs(newPricePer1k - oldPricePer1k) >= 100) {
          serviceUpdatesBatch.push({
            tierId: prev.id,
            productSlug: cls.productSlug,
            platform: cls.platform,
            serviceName: cls.publicName,
            changeType: newPricePer1k < oldPricePer1k ? "price_down" : "price_up",
            oldPricePer1k,
            newPricePer1k,
          });
        }
      }
    }
  }

  if (serviceUpdatesBatch.length > 0) {
    await recordPediaServiceUpdates(db, serviceUpdatesBatch);
  }

  for (const prodId of touchedProductIds) {
    if (!db.canSpend(1)) break;
    await db
      .execRun(
        `UPDATE pedia_products
            SET is_active=CASE WHEN EXISTS(SELECT 1 FROM pedia_tiers t WHERE t.product_id=pedia_products.id AND t.is_active=1) THEN 1 ELSE 0 END,
                updated_at=datetime('now')
          WHERE id=? AND managed='auto'`,
        prodId,
      )
      .catch(() => null);
  }

  const done = hasExplicitIds || (serviceRows.length < limit && processed >= serviceRows.length);
  const nextCursor = done ? 0 : lastSeenId;

  if (persistCronCursor && db.canSpend(1)) {
    await db
      .execRun(
        `INSERT INTO store_settings(key,value,updated_at) VALUES(?,?,datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
        CURSOR_KEY,
        String(nextCursor),
      )
      .catch(() => null);
  }

  if ((createdOrUpdated > 0 || disabled > 0) && db.canSpend(1)) {
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("pedia", db);
  }

  return {
    ok: true,
    processed,
    eligible,
    createdOrUpdated,
    skipped,
    disabled,
    pausedHealth,
    nextCursor,
    done,
    totalServices,
  };
}
