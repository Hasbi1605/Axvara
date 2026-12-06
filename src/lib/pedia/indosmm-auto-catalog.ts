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
import {
  decodeBasicHtmlEntities,
  recordPediaServiceUpdates,
  type PediaServiceUpdateInput,
} from "@/lib/pedia/service-updates";
import { hasManualOnlyRefillClaim, whiteLabel } from "@/lib/pedia/terms";
export { hasManualOnlyRefillClaim };

export const PEDIA_AUTO_MARKUP_PCT = 45;
export const PEDIA_AUTO_MIN_PROFIT_RP = 1_500;
export const PEDIA_POOL_TARGET_MAX = 520;
export const PEDIA_POOL_REBALANCE_INTERVAL_HOURS = 6;
export const PEDIA_POOL_REBALANCED_AT_KEY = "pedia_pool_v4_rebalanced_at";

export const PEDIA_AUTO_DEFAULT_PACKAGES = [
  1, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
  250000, 500000, 1000000,
];
export const PEDIA_AUTO_COMMENT_PACKAGES = [1, 5, 10, 20, 25, 50, 100, 150, 200];

const CURSOR_KEY = "pedia_auto_catalog_cursor";

const TOP4_PLATFORMS = new Set<PediaPlatform>(["instagram", "tiktok", "youtube", "facebook"]);
const CORE_PLATFORMS = new Set<PediaPlatform>([
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
  "x",
  "telegram",
  "shopee",
  "threads",
  "whatsapp",
  "spotify",
]);
const CORE_METRICS = new Set(["followers", "likes", "views", "subscribers", "members", "comments"]);

const EXTRA_NON_SMM_RE =
  /\b(chatgpt|openai|youtube\s*premium|spotify\s*premium|netflix|disney\+?|vidio|viu|icloud|google\s*one|microsoft\s*365|office\s*365|adobe|nordvpn|expressvpn|zoom\s*pro|duolingo|grammarly|quillbot|perplexity|claude|midjourney|akun\s*premium)\b/i;

const UNSUPPORTED_MECHANIC_RE =
  /\b(poll|polling|vote|voting|comment\s*likes?|comment\s*repl|mention|auto\s*likes?|drip-?feed\s*only|subscription)\b/i;

const UNAVAILABLE_STATUS_RE =
  /\[\s*(?:delay(?:\s+semua)?|delayed|off|offline|down|maintenance|error|not\s*working|stopped|disabled)\s*\]|\bdelay\s+semua\b|\bsedang\s+(?:gangguan|maintenance|off)\b/i;

const INDONESIA_RE = /\b(?:indonesia|indonesian|indo|lokal)\b|🇮🇩|\[\s*id\s*\]|\(\s*id\s*\)/i;

const FOREIGN_COUNTRY_NAME_RE =
  /\b(?:saudi(?:\s*arabia)?|germany|german|deutschland|brazil(?:ian)?|india(?:n)?|turkey|turkish|russia(?:n)?|vietnam(?:ese)?|thailand|thai\b|philippines?|filipino|malaysia(?:n)?|singapore(?:an)?|south\s*korea|korean|japan(?:ese)?|china|chinese|taiwan(?:ese)?|hong\s*kong|france|french|spain|spanish|italy|italian|mexico|mexican|nigeria(?:n)?|egypt(?:ian)?|pakistan(?:i)?|bangladesh(?:i)?|iran(?:ian)?|ukraine|ukrainian|poland|polish|netherlands?|dutch|sweden|swedish|canada|canadian|australia(?:n)?|argentina|colombia|chile|peru|morocco|algeria|iraq|kuwait|qatar|uae|dubai|oman|bahrain|jordan|lebanon|israel|kenya|south\s*africa|romania|czech|hungary|greece|portugal|belgium|austria|switzerland|norway|denmark|finland|ireland|scotland|england|britain|british|american)\b|\[\s*(?:usa?|uk|de|fr|es|it|br|in|tr|ru|sa|ae|vn|th|ph|my|sg|kr|jp|cn|tw|hk|mx|ng|eg|pk|bd|ir|ua|pl|nl|ca|au|ar|co|eu|europe|latam|arab|cis)\b[^\]]*\]|\(\s*(?:usa?|uk|de|fr|es|it|br|in|tr|ru|sa|ae|vn|th|ph|my|sg|kr|jp|cn|tw|hk|mx|ng|eg|pk|bd|ir|ua|pl|nl|ca|au|ar|co|eu|arab|cis)\s*\)|\b(?:usa|uk)\s+(?:real|hq|accounts?|followers?|likes?|views?|comments?|members?|mix|targeted)\b|\barab\s+(?:real|hq|accounts?|followers?|likes?|views?|mix|gulf)\b/i;

const REGIONAL_FLAG_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;

/** True when a supplier service is explicitly targeted at a foreign country (outside Indonesia/Global). */
export function isForeignCountryTargeted(rawName: unknown, rawCategory: unknown): boolean {
  const rawCombined = `${String(rawName ?? "")} ${String(rawCategory ?? "")}`;
  if (INDONESIA_RE.test(rawCombined)) return false;

  const normName = normalizeSourceText(String(rawName ?? ""));
  const normCat = normalizeSourceText(String(rawCategory ?? ""));
  const normCombined = `${normName} ${normCat}`;

  const flags = rawCombined.match(REGIONAL_FLAG_RE) ?? [];
  if (flags.some((f) => f !== "🇮🇩")) {
    return true;
  }

  if (/\bcountry\s*targeted\b|\btargeted\s*country\b|\bgeo[\s-]*targeted\b/i.test(normCat)) {
    if (!/\b(?:global|worldwide|international|all\s*countr)/i.test(normName)) {
      return true;
    }
  }

  return FOREIGN_COUNTRY_NAME_RE.test(normCombined);
}

/** True when the supplier explicitly marks a service or its category as delayed/offline/maintenance. */
export function isSupplierMarkedUnavailable(rawName: unknown, rawCategory: unknown): boolean {
  const norm = normalizeSourceText(`${String(rawName ?? "")} ${String(rawCategory ?? "")}`);
  return UNAVAILABLE_STATUS_RE.test(norm);
}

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

export type PoolCandidateRow = SupplierServiceMirrorRow & {
  orders_7d?: number | null;
  success_rate?: number | null;
  cancel_rate?: number | null;
  ai_score?: number | null;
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

function normalizeSourceText(raw: string): string {
  return decodeBasicHtmlEntities(whiteLabel(String(raw ?? "").normalize("NFKC")))
    .replace(/\s+/g, " ")
    .trim();
}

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

  if (hasComment) return null;

  switch (platform) {
    case "instagram": {
      if (/\bstor(?:y|ies)\b/i.test(text) && hasLike) return { metric: "likes", targetKind: "story" };
      if (/\bstor(?:y|ies)\b/i.test(text)) return { metric: "views", targetKind: "profile" };
      if (hasFollower) return { metric: "followers", targetKind: "profile" };
      if (hasSave) return { metric: "saves", targetKind: "post" };
      if (hasShare) return { metric: "shares", targetKind: "post" };
      if (hasLike && !/\bviews?\b/i.test(text)) return { metric: "likes", targetKind: "post" };
      if (hasView) {
        const photoOnly =
          /\bphotos?\b/i.test(text) && !/\b(?:reel|video|igtv|all\s*link)\b/i.test(text);
        return { metric: "views", targetKind: photoOnly ? "post" : "reel" };
      }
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

const NO_REFILL_CLAIM_RE =
  /\bno[\s-]*refill\b|\bnon[\s-]*refill\b|\brefill\s*:\s*no\b|\btanpa[\s-]*(?:refill|garansi)\b|\bno[\s-]*guarantee\b|\[\s*nr\s*\]|\|\s*nr\b|\bnr\s*⚠/i;

export function extractRefillDays(rawName: string, apiRefill: number): number {
  const name = normalizeSourceText(rawName);
  if (NO_REFILL_CLAIM_RE.test(name)) {
    return 0;
  }
  // Auto-curated tiers only promise Refill when IndoSMM supports API refill (zero manual refill burden).
  if (Number(apiRefill) !== 1) {
    return 0;
  }
  if (
    /\b(?:refill\s*lifetime|lifetime\s*refill)\b|\blifetime\s*♻|♻\s*lifetime\b|\|\s*lifetime\b|\[\s*lifetime\s*\]/i.test(
      name,
    )
  ) {
    return 3650;
  }
  const match =
    name.match(/\bR(\d{1,3})\b/i) ??
    name.match(/\b(?:refill|garansi|guarante(?:e|ed))\s*(?::|-|\s)*(\d{1,3})\s*(?:d|day|days|hari)\b/i) ??
    name.match(/\b(\d{1,3})\s*(?:d|day|days|hari)\s*(?:refill|garansi|guarante(?:e|ed))\b/i) ??
    name.match(/(?:\||\[)\s*(\d{1,3})\s*(?:d|day|days|hari)\s*(?:♻|\||\])/i);
  if (!match?.[1]) return 0;
  const days = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(days) || days < 1) return 0;
  return Math.min(days, 3650);
}

function extractSpeed(rawName: string): string | null {
  const name = normalizeSourceText(rawName);
  const match = name.match(/\b(\d+[kKmM]?(?:\s*[-–]\s*\d+[kKmM]?)?\s*\/\s*(?:hari|day|d|jam|hour|h))\b/i);
  return match?.[1] ? match[1].replace(/\s+/g, "").slice(0, 40) : null;
}

const AXVARA_METRIC_HEAD: Record<string, string> = {
  followers: "Followers",
  likes: "Likes",
  views: "Views",
  subscribers: "Subscribers",
  members: "Members",
  comments: "Komentar",
  shares: "Shares",
  saves: "Saves",
  reposts: "Reposts",
  quotes: "Quotes",
  reactions: "Reactions",
  plays: "Plays",
  downloads: "Downloads",
  connections: "Connections",
  forks: "Forks",
  claps: "Claps",
  traffic: "Traffic Website",
};

/**
 * Clean, deterministic AXVARA service display name (`[Metrik] [Sub?] [Wilayah] [Kualitas] · [Info]`).
 * Strips supplier brackets (`[Max 3M]`), emojis, `Cancel Enable`, `~`, and Unicode math fonts via NFKC
 * without inventing unsupported claims.
 */
export function formatAxvaraServiceName(opts: {
  rawName: string;
  platform: PediaPlatform;
  metric: string;
  targetKind: PediaTargetKind;
  inputKind: "comments" | null;
  region: "indonesia" | "global" | "mixed";
}): string {
  const norm = normalizeSourceText(opts.rawName);
  const metricHead =
    opts.inputKind === "comments"
      ? "Komentar Custom"
      : AXVARA_METRIC_HEAD[opts.metric] ?? PEDIA_METRIC_LABEL[opts.metric] ?? opts.metric;

  let subTarget = "";
  if (opts.inputKind !== "comments") {
    if (opts.targetKind === "reel" || (opts.platform === "instagram" && /\breels?\b/i.test(norm) && opts.metric === "views")) {
      subTarget = "Reels";
    } else if (opts.targetKind === "story") {
      subTarget = "Story";
    } else if (opts.targetKind === "short") {
      subTarget = "Shorts";
    } else if (opts.targetKind === "live") {
      subTarget = "Live";
    } else if (opts.targetKind === "group") {
      subTarget = "Grup";
    } else if (opts.targetKind === "playlist") {
      subTarget = "Playlist";
    } else if (opts.targetKind === "album") {
      subTarget = "Album";
    } else if (opts.targetKind === "shop" && opts.metric === "followers") {
      subTarget = "Toko";
    } else if (opts.platform === "shopee" && opts.metric === "views" && /\bvideo\b/i.test(norm)) {
      subTarget = "Video";
    }
  }

  const regionWord =
    opts.region === "indonesia" ? "Indonesia" : opts.region === "mixed" ? "Campuran" : "Global";

  const hasMixedBot = /\b(?:bot|mix|campuran)\b/i.test(norm);
  let qualityWord = "";
  if (/\breal\s+people\b/i.test(norm) && !hasMixedBot) qualityWord = "Real People";
  else if (/\breal\s+human\b/i.test(norm) && !hasMixedBot) qualityWord = "Real Human";
  else if (/\breal\s+look\b/i.test(norm)) qualityWord = "Real Look";
  else if (/\breal\b/i.test(norm) && !hasMixedBot) qualityWord = "Real";
  else if (/\b(?:hq|high\s*quality)\b/i.test(norm)) qualityWord = "HQ";

  const notes: string[] = [];
  if (opts.metric === "reactions") {
    if (/\bpositive|positif\b/i.test(norm)) notes.push("Positif");
    else if (/\bnegative|negatif\b/i.test(norm)) notes.push("Negatif");
    else if (/\bheart|love\b|❤/i.test(opts.rawName)) notes.push("Love");
    else if (/\blike\b|👍/i.test(opts.rawName)) notes.push("Like");
    else if (/\bfire\b|🔥/i.test(opts.rawName)) notes.push("Fire");
  }
  if (/\b(?:female|women|wanita)\b/i.test(norm)) notes.push("Wanita");
  else if (/\b(?:male|men|pria)\b/i.test(norm)) notes.push("Pria");

  if (/\bold\s*accounts?|\bakun\s*lama\b/i.test(norm)) notes.push("Akun Lama");
  if (/\bwith\s*posts?|\bberpostingan\b/i.test(norm)) notes.push("Akun Berpostingan");
  else if (/\bwith\s*(?:profile\s*)?photo\b/i.test(norm)) notes.push("Akun Berfoto");

  if (opts.platform === "website") {
    const refMatch = norm.match(/\bfrom\s+([a-z0-9.-]{3,32})\b/i);
    if (refMatch?.[1]) notes.push(`Via ${refMatch[1]}`);
  }

  if (/\binstant\b/i.test(norm)) notes.push("Instant Start");

  const uniqueNotes = [...new Set(notes)].slice(0, 2);
  const head = [metricHead, subTarget, regionWord, qualityWord].filter(Boolean).join(" ");
  const full = uniqueNotes.length ? `${head} · ${uniqueNotes.join(" · ")}` : head;
  return full.slice(0, 120);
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

const TARGET_KIND_ID_LABEL: Record<PediaTargetKind, string> = {
  profile: "profil",
  post: "postingan",
  video: "video",
  reel: "Reels",
  story: "Story",
  short: "Shorts",
  channel: "channel",
  group: "grup",
  shop: "toko",
  track: "lagu/track",
  playlist: "playlist",
  artist: "artis",
  album: "album",
  board: "board",
  repository: "repositori",
  invite: "undangan server",
  company: "halaman perusahaan",
  live: "siaran langsung",
  website: "situs web",
};

function targetKindLabelId(kind: PediaTargetKind): string {
  return TARGET_KIND_ID_LABEL[kind] ?? kind;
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

  const normName = normalizeSourceText(svc.name);
  const normCat = normalizeSourceText(svc.category);
  if (UNSUPPORTED_MECHANIC_RE.test(normName)) return null;
  if (isSupplierMarkedUnavailable(svc.name, svc.category)) return null;
  if (isForeignCountryTargeted(svc.name, svc.category)) return null;

  const inputKind: "comments" | null = svc.type === "Custom Comments" ? "comments" : null;
  const combined = `${normCat} ${normName}`;
  const platform = detectPlatform(normName) ?? detectPlatform(combined);
  if (!platform) return null;

  // Match metric from service name FIRST so multi-metric promo categories
  // (e.g. "Layanan Instagram Promo [Followers / Likes / Views]") never poison Likes/Views as Followers.
  const mt =
    detectMetricAndTarget(platform, normName, inputKind) ??
    detectMetricAndTarget(platform, normCat, inputKind);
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
  const region: ClassifiedIndoSmmService["region"] =
    /\b(?:indonesia|indonesian|indo|lokal)\b|🇮🇩|\[\s*id\s*\]|\(\s*id\s*\)/i.test(combined)
      ? "indonesia"
      : /\bmix(?:ed)?\b|\bcampuran\b/i.test(lower)
        ? "mixed"
        : "global";
  const quality: ClassifiedIndoSmmService["quality"] =
    /\breal\b/i.test(lower) && !/\b(?:bot|mix|campuran)\b/i.test(lower)
      ? "real"
      : /\b(?:hq|high\s*quality|premium|vip|super)\b/i.test(lower)
        ? "hq"
        : /\b(?:murah|hemat|cheap|low|ekonomis|budget)\b/i.test(lower)
          ? "ekonomis"
          : "standar";
  const refillDays = extractRefillDays(svc.name, svc.api_refill);
  const tier: ClassifiedIndoSmmService["tier"] =
    quality === "ekonomis" || Number(svc.rate_idr_per_1k) <= 15_000
      ? "hemat"
      : quality === "real" || quality === "hq" || refillDays >= 30
        ? "premium"
        : "standar";
  const dropLabel: ClassifiedIndoSmmService["dropLabel"] =
    /\bno[\s-]*drop\b|\b0%?\s*drop\b|\bdrop\s*0%\b|\banti[\s-]*drop\b|\bpermanen\b/i.test(normName)
      ? "no_drop"
      : /\bless[\s-]*drop\b|\blow[\s-]*drop\b|\bslow[\s-]*drop\b|\bmin(?:imal)?\s*drop\b/i.test(normName)
        ? "less_drop"
        : /\bhigh[\s-]*drop\b|\bdrop\s*tinggi\b|\b100%\s*drop\b/i.test(normName)
          ? "high_drop"
          : "unknown";
  const dropRisk: ClassifiedIndoSmmService["dropRisk"] =
    dropLabel === "no_drop" ? "rendah" : dropLabel === "high_drop" ? "tinggi" : "sedang";

  const productSlug = `auto-${platform}-${mt.metric}-${mt.targetKind}${inputKind === "comments" ? "-comments" : ""}`
    .toLowerCase()
    .slice(0, 80);
  const productName = productDisplayName(platform, mt.metric, mt.targetKind, inputKind);
  const publicName = formatAxvaraServiceName({
    rawName: svc.name,
    platform,
    metric: mt.metric,
    targetKind: mt.targetKind,
    inputKind,
    region,
  });

  const targetLabelId = targetKindLabelId(mt.targetKind);
  const platformLabelId = PEDIA_PLATFORM_LABEL[platform] ?? platform;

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
    descriptionMd:
      inputKind === "comments"
        ? `Komentar custom dikirim sesuai daftar teks Anda pada ${targetLabelId} ${platformLabelId} yang bersifat publik.`
        : `Diproses otomatis untuk ${targetLabelId} ${platformLabelId} yang bersifat publik.`,
    termsMd:
      refillDays >= 3650
        ? "Refill selama layanan masih tersedia, diproses otomatis 1× per 24 jam. Jangan ubah username/tautan atau mengunci akun menjadi privat."
        : refillDays > 0
          ? `Refill ${refillDays} hari sejak pesanan dibuat, diproses otomatis 1× per 24 jam selama layanan masih tersedia. Jangan ubah username/tautan atau mengunci akun menjadi privat.`
          : "No Refill: jumlah yang drop tidak diisi ulang. Pastikan target bersifat publik dan tidak ada pesanan aktif pada tautan yang sama.",
    instructionsMd: `Masukkan tautan ${targetLabelId} ${platformLabelId} yang bersifat publik${inputKind === "comments" ? ", lalu tulis komentar satu per baris sesuai jumlah pesanan" : ""}.`,
  };
}

export type PoolWinner = {
  row: PoolCandidateRow;
  cls: ClassifiedIndoSmmService;
  bucketKey: string;
  productKey: string;
  score: number;
  slotRank: number;
};

function bucketQuotaFor(platform: PediaPlatform, metric: string): number {
  if (TOP4_PLATFORMS.has(platform) && (metric === "followers" || metric === "likes" || metric === "views")) {
    return 4;
  }
  if (CORE_PLATFORMS.has(platform) && CORE_METRICS.has(metric)) {
    return 3;
  }
  return 2;
}

function scorePoolCandidate(row: PoolCandidateRow, cls: ClassifiedIndoSmmService): number {
  const orders = Math.max(0, Number(row.orders_7d ?? 0) || 0);
  const success = row.success_rate != null && Number.isFinite(Number(row.success_rate)) ? Number(row.success_rate) : null;
  const cancel = row.cancel_rate != null && Number.isFinite(Number(row.cancel_rate)) ? Number(row.cancel_rate) : null;
  const ai = row.ai_score != null && Number.isFinite(Number(row.ai_score)) ? Number(row.ai_score) : null;

  let healthTier = 200; // unmeasured clean service
  if (orders >= 10 && (success ?? 0) >= 95 && (cancel ?? 100) <= 5 && (ai ?? 0) >= 80) {
    healthTier = 1000;
  } else if (orders >= 3 && (success ?? 0) >= 85 && (cancel ?? 100) < 25 && (ai ?? 0) >= 65) {
    healthTier = 650;
  } else if (orders >= 3) {
    healthTier = 100;
  }

  const aiBonus = ai != null ? ai : 60;
  const demandBonus = Math.min(orders, 600) * 0.25;
  const refillBonus = cls.refillDays > 0 && Number(row.api_refill) === 1 ? 35 : 0;
  const cancelApiBonus = Number(row.api_cancel ?? 0) === 1 ? 10 : 0;
  const qualityBonus = cls.quality === "real" ? 18 : cls.quality === "hq" ? 10 : 0;

  return Math.round((healthTier + aiBonus + demandBonus + refillBonus + cancelApiBonus + qualityBonus) * 10) / 10;
}

function isWeakPoolCandidate(row: PoolCandidateRow): boolean {
  const orders = Math.max(0, Number(row.orders_7d ?? 0) || 0);
  if (orders < 5) return false;
  const cancel = row.cancel_rate != null && Number.isFinite(Number(row.cancel_rate)) ? Number(row.cancel_rate) : 0;
  const success = row.success_rate != null && Number.isFinite(Number(row.success_rate)) ? Number(row.success_rate) : 100;
  return cancel >= 25 || success < 80;
}

/**
 * Pure deterministic selector for the self-healing AXVARA Pedia catalog pool (~450–520 active services).
 * Groups eligible non-degraded services into (platform, metric, targetKind, inputKind, region, refillBucket),
 * rejects weak/failing high-volume services, picks top reliability + best value + distinct options per bucket,
 * guarantees coverage across every active product, and enforces `maxTotal` cleanly.
 */
export function selectPediaPoolWinners(
  candidates: PoolCandidateRow[],
  options?: { maxTotal?: number; excludedServiceIds?: ReadonlySet<number> },
): PoolWinner[] {
  const maxTotal = Math.max(1, options?.maxTotal ?? PEDIA_POOL_TARGET_MAX);
  const excluded = options?.excludedServiceIds;

  const byBucket = new Map<string, Array<{ row: PoolCandidateRow; cls: ClassifiedIndoSmmService; score: number }>>();

  for (const row of candidates) {
    const sid = Number(row.service_id);
    if (!Number.isSafeInteger(sid) || sid <= 0) continue;
    if (excluded?.has(sid)) continue;
    if (Number(row.present) !== 1) continue;
    if (
      isDegradedPediaStat({
        orders_7d: row.orders_7d,
        cancel_rate: row.cancel_rate,
        ai_score: row.ai_score,
      })
    ) {
      continue;
    }
    // Unconditionally block high-volume services with >=25% cancel rate or <80% success rate
    const orders = Math.max(0, Number(row.orders_7d ?? 0) || 0);
    if (orders >= 10 && isWeakPoolCandidate(row)) {
      continue;
    }

    const cls = classifyIndoSmmService(row);
    if (!cls) continue;

    const cappedMax =
      cls.inputKind === "comments" ? Math.min(Number(row.max_qty), CUSTOM_COMMENT_MAX_LINES) : Number(row.max_qty);
    const limits = pediaBounds({ min_qty: row.min_qty, max_qty: cappedMax }, { quantity_step: 1 }, 1);
    if (!limits || limits.min > limits.max) continue;

    const refillBucket =
      cls.refillDays >= 90 ? "refill_long" : cls.refillDays > 0 ? "refill_short" : "no_refill";
    const bucketKey = `${cls.platform}|${cls.metric}|${cls.targetKind}|${cls.inputKind ?? "default"}|${cls.region}|${refillBucket}`;
    const score = scorePoolCandidate(row, cls);
    const list = byBucket.get(bucketKey) ?? [];
    list.push({ row, cls, score });
    byBucket.set(bucketKey, list);
  }

  const rawWinners: PoolWinner[] = [];
  for (const [bucketKey, allEntries] of byBucket.entries()) {
    const nonWeak = allEntries.filter((e) => !isWeakPoolCandidate(e.row));
    const entries = nonWeak.length > 0 ? nonWeak : allEntries;
    const sample = entries[0];
    const quota = bucketQuotaFor(sample.cls.platform, sample.cls.metric);
    const byReliability = [...entries].sort(
      (a, b) =>
        b.score - a.score ||
        Number(a.row.rate_idr_per_1k) - Number(b.row.rate_idr_per_1k) ||
        Number(a.row.service_id) - Number(b.row.service_id),
    );

    const picked: typeof entries = [];
    const pickedIds = new Set<number>();

    // Slot 1: highest reliability / verified health flagship
    const flagship = byReliability[0];
    picked.push(flagship);
    pickedIds.add(Number(flagship.row.service_id));

    // Slot 2: best competitive value (prefer proven healthy >=600, then clean >=200)
    if (quota >= 2 && byReliability.length > 1) {
      const provenPool = byReliability.filter(
        (e) => !pickedIds.has(Number(e.row.service_id)) && e.score >= 600,
      );
      const healthyPool = provenPool.length
        ? provenPool
        : byReliability.filter((e) => !pickedIds.has(Number(e.row.service_id)) && e.score >= 200);
      const valuePool = healthyPool.length
        ? healthyPool
        : byReliability.filter((e) => !pickedIds.has(Number(e.row.service_id)));
      const cheapest = [...valuePool].sort(
        (a, b) =>
          Number(a.row.rate_idr_per_1k) - Number(b.row.rate_idr_per_1k) ||
          b.score - a.score ||
          Number(a.row.service_id) - Number(b.row.service_id),
      )[0];
      if (cheapest) {
        picked.push(cheapest);
        pickedIds.add(Number(cheapest.row.service_id));
      }
    }

    // Slot 3+: next distinct reliable options (prefer distinct display name/quality)
    if (quota >= 3 && picked.length < quota) {
      const usedNames = new Set(picked.map((p) => p.cls.publicName.toLowerCase()));
      for (const candidate of byReliability) {
        if (picked.length >= quota) break;
        const sid = Number(candidate.row.service_id);
        if (pickedIds.has(sid)) continue;
        if (!usedNames.has(candidate.cls.publicName.toLowerCase())) {
          picked.push(candidate);
          pickedIds.add(sid);
          usedNames.add(candidate.cls.publicName.toLowerCase());
        }
      }
      for (const candidate of byReliability) {
        if (picked.length >= quota) break;
        const sid = Number(candidate.row.service_id);
        if (pickedIds.has(sid)) continue;
        picked.push(candidate);
        pickedIds.add(sid);
      }
    }

    picked.forEach((p, idx) => {
      rawWinners.push({
        row: p.row,
        cls: p.cls,
        bucketKey,
        productKey: `${p.cls.platform}|${p.cls.metric}|${p.cls.targetKind}|${p.cls.inputKind ?? "default"}`,
        score: p.score,
        slotRank: idx + 1,
      });
    });
  }

  if (rawWinners.length <= maxTotal) {
    return rawWinners.sort((a, b) => b.score - a.score || Number(a.row.service_id) - Number(b.row.service_id));
  }

  // Guarantee at least 1 active winner per unique product so zero platforms/metrics disappear.
  const selected: PoolWinner[] = [];
  const selectedIds = new Set<number>();
  const byProduct = new Map<string, PoolWinner[]>();
  for (const w of rawWinners) {
    const arr = byProduct.get(w.productKey) ?? [];
    arr.push(w);
    byProduct.set(w.productKey, arr);
  }
  for (const list of byProduct.values()) {
    list.sort((a, b) => b.score - a.score || Number(a.row.service_id) - Number(b.row.service_id));
    const best = list[0];
    if (best && selected.length < maxTotal) {
      selected.push(best);
      selectedIds.add(Number(best.row.service_id));
    }
  }

  const remaining = rawWinners
    .filter((w) => !selectedIds.has(Number(w.row.service_id)))
    .sort((a, b) => {
      const coreDiff = Number(CORE_PLATFORMS.has(b.cls.platform)) - Number(CORE_PLATFORMS.has(a.cls.platform));
      if (coreDiff !== 0) return coreDiff;
      if (a.slotRank !== b.slotRank) return a.slotRank - b.slotRank;
      if (b.score !== a.score) return b.score - a.score;
      return Number(a.row.service_id) - Number(b.row.service_id);
    });

  for (const w of remaining) {
    if (selected.length >= maxTotal) break;
    selected.push(w);
    selectedIds.add(Number(w.row.service_id));
  }

  return selected;
}

type CanonicalProductEntry = {
  id: number;
  slug: string;
  packages: number[];
  step: number;
  managed: string;
  descriptionMd: string;
};

type CanonicalProductIndex = {
  byKey: Map<string, CanonicalProductEntry>;
  byCommentKey: Map<string, CanonicalProductEntry>;
  bySlug: Map<string, CanonicalProductEntry>;
  byId: Map<number, CanonicalProductEntry>;
};

async function loadCanonicalProductIndex(db: DatabaseAccess): Promise<CanonicalProductIndex> {
  const rows = await db.queryAll(
    `SELECT id, slug, platform, metric, target_kind, packages_json, step, managed, description_md
       FROM pedia_products
      ORDER BY CASE WHEN slug NOT LIKE 'auto-%' THEN 0 ELSE 1 END,
               CASE WHEN managed='curated' THEN 0 ELSE 1 END,
               id ASC`,
  );
  const byKey = new Map<string, CanonicalProductEntry>();
  const byCommentKey = new Map<string, CanonicalProductEntry>();
  const bySlug = new Map<string, CanonicalProductEntry>();
  const byId = new Map<number, CanonicalProductEntry>();
  for (const row of rows) {
    let pkgs: number[] = [];
    try {
      const parsed = JSON.parse(String(row.packages_json ?? "[]"));
      if (Array.isArray(parsed)) pkgs = parsed.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    } catch {
      pkgs = [];
    }
    const entry: CanonicalProductEntry = {
      id: Number(row.id),
      slug: String(row.slug),
      packages: pkgs,
      step: Math.max(1, Number(row.step ?? 1)),
      managed: String(row.managed ?? "curated"),
      descriptionMd: String(row.description_md ?? ""),
    };
    bySlug.set(entry.slug, entry);
    byId.set(entry.id, entry);

    const platform = String(row.platform);
    const metric = String(row.metric);
    const targetKind = String(row.target_kind);
    const key = `${platform}|${metric}|${targetKind}`;
    const isCustomSlug = entry.slug.includes("custom");
    const isAutoSlug = entry.slug.startsWith("auto-");

    if (metric === "comments") {
      // For Custom Comments products, strongly prefer canonical `comments-custom-*` over generic/auto slugs.
      const prevC = byCommentKey.get(key);
      if (
        !prevC ||
        (!isAutoSlug && isCustomSlug && (!prevC.slug.includes("custom") || prevC.slug.startsWith("auto-"))) ||
        (!isAutoSlug && prevC.slug.startsWith("auto-"))
      ) {
        byCommentKey.set(key, entry);
      }
      if (!byKey.has(key) && !isCustomSlug) {
        byKey.set(key, entry);
      }
    } else if (!byKey.has(key)) {
      byKey.set(key, entry);
    }
  }
  return { byKey, byCommentKey, bySlug, byId };
}

function findCanonicalExistingProduct(
  cls: ClassifiedIndoSmmService,
  index: CanonicalProductIndex,
  preferCanonical: boolean,
): CanonicalProductEntry | undefined {
  if (!preferCanonical) {
    return index.bySlug.get(cls.productSlug);
  }
  const key = `${cls.platform}|${cls.metric}|${cls.targetKind}`;
  if (cls.inputKind === "comments") {
    return index.byCommentKey.get(key) ?? index.bySlug.get(cls.productSlug);
  }
  return index.byKey.get(key) ?? index.bySlug.get(cls.productSlug);
}

async function resolveOrCreateProductForService(
  db: DatabaseAccess,
  cls: ClassifiedIndoSmmService,
  index: CanonicalProductIndex,
  preferCanonical = true,
): Promise<CanonicalProductEntry | null> {
  const existing = findCanonicalExistingProduct(cls, index, preferCanonical);
  if (existing) return existing;

  const key = `${cls.platform}|${cls.metric}|${cls.targetKind}`;
  const defaultPkgs =
    cls.inputKind === "comments" ? PEDIA_AUTO_COMMENT_PACKAGES : PEDIA_AUTO_DEFAULT_PACKAGES;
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
       name=excluded.name,
       description_md=CASE WHEN pedia_products.managed='auto' THEN excluded.description_md ELSE pedia_products.description_md END,
       checklist_json=CASE WHEN pedia_products.managed='auto' THEN excluded.checklist_json ELSE pedia_products.checklist_json END,
       updated_at=datetime('now')`,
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
    "SELECT id, slug, packages_json, step, managed, description_md FROM pedia_products WHERE slug=?",
    cls.productSlug,
  );
  if (!inserted?.id) return null;
  let loadedPkgs = defaultPkgs;
  try {
    const p = JSON.parse(String(inserted.packages_json ?? "[]"));
    if (Array.isArray(p) && p.length > 0) loadedPkgs = p.map(Number).filter((n) => n > 0);
  } catch {
    loadedPkgs = defaultPkgs;
  }
  const entry: CanonicalProductEntry = {
    id: Number(inserted.id),
    slug: String(inserted.slug),
    packages: loadedPkgs,
    step: Math.max(1, Number(inserted.step ?? 1)),
    managed: String(inserted.managed ?? "auto"),
    descriptionMd: String(inserted.description_md ?? cls.descriptionMd),
  };
  index.bySlug.set(entry.slug, entry);
  index.byId.set(entry.id, entry);
  if (cls.inputKind === "comments") {
    if (!index.byCommentKey.has(key)) index.byCommentKey.set(key, entry);
  } else if (!index.byKey.has(key)) {
    index.byKey.set(key, entry);
  }
  return entry;
}

export type RebalancePoolResult = {
  ok: true;
  skippedThrottle?: boolean;
  totalMirrorServices: number;
  targetPoolSize: number;
  retiredCount: number;
  upsertedCount: number;
  remainingToSync: number;
  activeAfter: number;
  done: boolean;
};

/** Clear the 6h rebalance cooldown so the next cron tick promotes replacement services immediately. */
export async function invalidatePediaPoolRebalanceCheckpoint(db: DatabaseAccess): Promise<void> {
  if (!db.d1 || !db.canSpend(1)) return;
  await db
    .execRun(`DELETE FROM store_settings WHERE key=?`, PEDIA_POOL_REBALANCED_AT_KEY)
    .catch(() => null);
}

/**
 * Self-healing catalog pool rebalancer (~450–520 active services across 33 platforms):
 * - Re-evaluates ALL present IndoSMM services + 7d health metrics in memory.
 * - Retires bloated/stale/degraded tiers in 1 SQL statement (never deleting rows so order FKs stay intact).
 * - Promotes top healthy candidates & replacements into canonical products with clean AXVARA names and G2 dynamic pricing.
 * - Respects `auto_disabled_reason='manual'` so admin manual pauses are never re-enabled.
 */
export async function rebalancePediaCuratedPool(
  db: DatabaseAccess,
  opts?: {
    recureLegacy?: boolean;
    maxUpserts?: number;
    maxTotal?: number;
    force?: boolean;
  },
): Promise<RebalancePoolResult> {
  const recureLegacy = opts?.recureLegacy !== false;
  const maxUpserts = Math.min(Math.max(1, opts?.maxUpserts ?? 20), 250);
  const maxTotal = Math.max(1, opts?.maxTotal ?? PEDIA_POOL_TARGET_MAX);

  if (!opts?.force && db.canSpend(1)) {
    const fresh = await db
      .queryFirst(
        `SELECT 1 AS fresh FROM store_settings
          WHERE key=? AND datetime(value) > datetime('now', '-${PEDIA_POOL_REBALANCE_INTERVAL_HOURS} hours')`,
        PEDIA_POOL_REBALANCED_AT_KEY,
      )
      .catch(() => null);
    if (fresh) {
      return {
        ok: true,
        skippedThrottle: true,
        totalMirrorServices: 0,
        targetPoolSize: 0,
        retiredCount: 0,
        upsertedCount: 0,
        remainingToSync: 0,
        activeAfter: 0,
        done: true,
      };
    }
  }

  const mirrorRows = (await db
    .queryAll(
      `SELECT s.service_id, s.name, s.category, s.type, s.rate_idr_per_1k,
              s.min_qty, s.max_qty, s.api_refill, s.api_cancel, s.present,
              st.orders_7d, st.success_rate, st.cancel_rate, st.ai_score
         FROM pedia_supplier_services s
         LEFT JOIN pedia_service_stats st ON st.supplier=s.supplier AND st.service_id=s.service_id
        WHERE s.supplier=? AND s.present=1 AND s.rate_idr_per_1k>0
          AND s.type IN ('Default','Custom Comments')`,
      PEDIA_SALE_PROVIDER,
    )
    .catch(() => [])) as unknown as PoolCandidateRow[];

  const existingTierRows = await db
    .queryAll(
      `SELECT t.id, t.product_id, t.supplier_service_id, t.is_active, t.managed,
              t.auto_disabled_reason, t.public_name, t.description_md, t.rate_snapshot, t.refill_days,
              p.slug AS product_slug, p.platform
         FROM pedia_tiers t
         JOIN pedia_products p ON p.id=t.product_id
        WHERE t.supplier=?`,
      PEDIA_SALE_PROVIDER,
    )
    .catch(() => []);

  type ExistingTierSnapshot = {
    id: number;
    productId: number;
    isActive: number;
    managed: string;
    autoDisabledReason: string | null;
    publicName: string;
    descriptionMd: string;
    rateSnapshot: number;
    refillDays: number;
    productSlug: string;
    platform: string;
  };

  const manuallyPausedIds = new Set<number>();
  const existingRowsByServiceId = new Map<number, ExistingTierSnapshot[]>();

  for (const r of existingTierRows) {
    const sid = Number(r.supplier_service_id ?? 0);
    if (!Number.isSafeInteger(sid) || sid <= 0) continue;
    const reason = r.auto_disabled_reason ? String(r.auto_disabled_reason) : null;
    if (reason === "manual") manuallyPausedIds.add(sid);
    const snap: ExistingTierSnapshot = {
      id: Number(r.id),
      productId: Number(r.product_id),
      isActive: Number(r.is_active ?? 0),
      managed: String(r.managed ?? "curated"),
      autoDisabledReason: reason,
      publicName: String(r.public_name ?? ""),
      descriptionMd: String(r.description_md ?? ""),
      rateSnapshot: Number(r.rate_snapshot ?? 0),
      refillDays: Number(r.refill_days ?? 0),
      productSlug: String(r.product_slug ?? ""),
      platform: String(r.platform ?? ""),
    };
    const arr = existingRowsByServiceId.get(sid) ?? [];
    arr.push(snap);
    existingRowsByServiceId.set(sid, arr);
  }

  const winners = selectPediaPoolWinners(mirrorRows, {
    maxTotal,
    excludedServiceIds: manuallyPausedIds,
  });
  const winnerIds = winners.map((w) => Number(w.row.service_id));

  // 1. Retire bloated / stale / degraded active tiers not in the winning pool (single statement!)
  let retiredCount = 0;
  if (db.canSpend(2)) {
    const retireSql = winnerIds.length
      ? `UPDATE pedia_tiers
            SET is_active=0,
                auto_disabled_reason=CASE
                  WHEN EXISTS(SELECT 1 FROM pedia_supplier_services s WHERE s.supplier=pedia_tiers.supplier AND s.service_id=pedia_tiers.supplier_service_id AND s.present=0) THEN 'service_missing'
                  WHEN EXISTS(SELECT 1 FROM pedia_service_stats st WHERE st.supplier=pedia_tiers.supplier AND st.service_id=pedia_tiers.supplier_service_id AND st.orders_7d>=3 AND (COALESCE(st.cancel_rate,0)>=40 OR (st.ai_score IS NOT NULL AND st.ai_score<55))) THEN 'health_degraded'
                  ELSE 'pool_replaced'
                END,
                updated_at=datetime('now')
          WHERE supplier=? AND is_active=1
            ${recureLegacy ? "" : "AND managed='auto'"}
            AND supplier_service_id NOT IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`
      : `UPDATE pedia_tiers
            SET is_active=0, auto_disabled_reason='pool_replaced', updated_at=datetime('now')
          WHERE supplier=? AND is_active=1 ${recureLegacy ? "" : "AND managed='auto'"}`;

    const retiredRes = winnerIds.length
      ? await db.execRun(retireSql, PEDIA_SALE_PROVIDER, JSON.stringify(winnerIds)).catch(() => ({ changes: 0 }))
      : await db.execRun(retireSql, PEDIA_SALE_PROVIDER).catch(() => ({ changes: 0 }));
    retiredCount = Number((retiredRes as { changes?: number })?.changes ?? 0);
  }

  // 2. Load canonical product index first so winners stuck on duplicate `auto-*` products are consolidated cleanly.
  const productIndex = db.canSpend(3) ? await loadCanonicalProductIndex(db) : null;

  const needsSync = winners.filter((w) => {
    const sid = Number(w.row.service_id);
    const rows = existingRowsByServiceId.get(sid) ?? [];
    if (rows.some((r) => r.autoDisabledReason === "manual")) return false;
    if (rows.length === 0) return true;

    const targetProd = productIndex ? findCanonicalExistingProduct(w.cls, productIndex, true) : undefined;
    if (!targetProd) return true;

    // Must have an active row on the canonical product and NO stray active rows on duplicate products
    const hasStrayActive = rows.some((r) => r.isActive === 1 && r.productId !== targetProd.id);
    if (hasStrayActive) return true;

    const onTarget = rows.find((r) => r.productId === targetProd.id);
    if (!onTarget) return true;
    if (onTarget.isActive !== 1) return true;
    if (recureLegacy && onTarget.managed !== "auto") return true;
    if (onTarget.publicName !== w.cls.publicName) return true;
    if (onTarget.descriptionMd !== w.cls.descriptionMd) return true;
    if (targetProd.managed === "auto" && targetProd.descriptionMd !== w.cls.descriptionMd) return true;
    if (onTarget.refillDays !== w.cls.refillDays) return true;
    if (Math.abs(onTarget.rateSnapshot - Number(w.row.rate_idr_per_1k)) >= 1) return true;
    return false;
  });

  const minOrderRp = pediaEffectiveMinOrderRp({ managed: "auto" });
  const serviceUpdatesBatch: PediaServiceUpdateInput[] = [];
  let upsertedCount = 0;
  let attemptedCount = 0;

  if (productIndex) {
    for (const w of needsSync) {
      if (upsertedCount >= maxUpserts || !db.canSpend(6)) break;
      attemptedCount++;
      const sid = Number(w.row.service_id);
      const rows = existingRowsByServiceId.get(sid) ?? [];
      const cls = w.cls;

      // Always consolidate onto the canonical product (never leave tiers stranded on duplicate `auto-*` slugs)
      const prod = await resolveOrCreateProductForService(db, cls, productIndex, true);
      if (!prod) continue;

      if (prod.managed === "auto" && prod.descriptionMd !== cls.descriptionMd && db.canSpend(2)) {
        const refreshedChecklist = JSON.stringify([
          { id: "public", label: "Pastikan akun/target bersifat publik (tidak dikunci)" },
          { id: "link", label: cls.instructionsMd },
        ]);
        await db
          .execRun(
            `UPDATE pedia_products
                SET description_md=?, checklist_json=?, updated_at=datetime('now')
              WHERE id=? AND managed='auto'`,
            cls.descriptionMd,
            refreshedChecklist,
            prod.id,
          )
          .catch(() => null);
        prod.descriptionMd = cls.descriptionMd;
      }

      const prevOnTarget = rows.find((r) => r.productId === prod.id);
      const prevAnyActive = rows.find((r) => r.isActive === 1);
      const prev = prevOnTarget ?? prevAnyActive;

      const cappedMax =
        cls.inputKind === "comments"
          ? Math.min(Number(w.row.max_qty), CUSTOM_COMMENT_MAX_LINES)
          : Number(w.row.max_qty);
      const limits = pediaBounds({ min_qty: w.row.min_qty, max_qty: cappedMax }, { quantity_step: 1 }, prod.step);
      if (!limits || limits.min > limits.max) continue;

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
          supplierRatePer1k: Number(w.row.rate_idr_per_1k),
          quantity: qty,
          markupPct: PEDIA_AUTO_MARKUP_PCT,
          minProfitRp: PEDIA_AUTO_MIN_PROFIT_RP,
          minOrderRp,
        });
      }

      const isRecommended =
        Number(w.row.orders_7d ?? 0) >= 10 &&
        Number(w.row.success_rate ?? 0) >= 95 &&
        Number(w.row.ai_score ?? 0) >= 85
          ? 1
          : 0;

      // FK-safe consolidation: retire any duplicate active tier rows for this service on other (e.g. `auto-*`) products
      if (rows.some((r) => r.isActive === 1 && r.productId !== prod.id)) {
        const dedupRes = await db
          .execRun(
            `UPDATE pedia_tiers
                SET is_active=0, auto_disabled_reason='pool_replaced', updated_at=datetime('now')
              WHERE supplier=? AND supplier_service_id=? AND product_id!=? AND is_active=1`,
            PEDIA_SALE_PROVIDER,
            sid,
            prod.id,
          )
          .catch(() => ({ changes: 0 }));
        retiredCount += Number((dedupRes as { changes?: number })?.changes ?? 0);
      }

      if (prevOnTarget) {
        await db.execRun(
          `UPDATE pedia_tiers
              SET tier=?, label_note=?, price_group='G2', markup_pct=?, min_profit_rp=?,
                  refill_days=?, package_prices_json=?, rate_snapshot=?,
                  is_active=CASE WHEN auto_disabled_reason='manual' THEN 0 ELSE 1 END,
                  auto_disabled_reason=CASE WHEN auto_disabled_reason='manual' THEN 'manual' ELSE NULL END,
                  public_name=?, description_md=?, terms_md=?, instructions_md=?,
                  region=?, quality=?, drop_risk=?, is_recommended=?, drop_label=?,
                  speed_per_day=?, input_kind=?, managed='auto', updated_at=datetime('now')
            WHERE id=?`,
          cls.tier,
          cls.publicName.slice(0, 120),
          PEDIA_AUTO_MARKUP_PCT,
          PEDIA_AUTO_MIN_PROFIT_RP,
          cls.refillDays,
          JSON.stringify(prices),
          Number(w.row.rate_idr_per_1k),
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
          prevOnTarget.id,
        );
      } else {
        await db.execRun(
          `INSERT INTO pedia_tiers (
             product_id, tier, label_note, supplier, supplier_service_id,
             price_group, markup_pct, min_profit_rp, refill_days,
             package_prices_json, rate_snapshot, is_active, auto_disabled_reason,
             public_name, description_md, terms_md, instructions_md,
             quantity_step, target_format, refill_anchor, region, quality,
             drop_risk, is_recommended, sort_order, drop_label, speed_per_day,
             input_kind, managed, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'G2', ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, 1, 'url', 'created', ?, ?, ?, ?, 100, ?, ?, ?, 'auto', datetime('now'))
           ON CONFLICT(product_id, supplier, supplier_service_id) DO UPDATE SET
             tier=excluded.tier,
             label_note=excluded.label_note,
             price_group='G2',
             markup_pct=excluded.markup_pct,
             min_profit_rp=excluded.min_profit_rp,
             refill_days=excluded.refill_days,
             package_prices_json=excluded.package_prices_json,
             rate_snapshot=excluded.rate_snapshot,
             is_active=CASE WHEN pedia_tiers.auto_disabled_reason='manual' THEN 0 ELSE 1 END,
             auto_disabled_reason=CASE WHEN pedia_tiers.auto_disabled_reason='manual' THEN 'manual' ELSE NULL END,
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
          sid,
          PEDIA_AUTO_MARKUP_PCT,
          PEDIA_AUTO_MIN_PROFIT_RP,
          cls.refillDays,
          JSON.stringify(prices),
          Number(w.row.rate_idr_per_1k),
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
      }

      upsertedCount++;

      if (serviceUpdatesBatch.length < 20) {
        const newPricePer1k = computePediaPrice({
          supplierRatePer1k: Number(w.row.rate_idr_per_1k),
          quantity: 1000,
          markupPct: PEDIA_AUTO_MARKUP_PCT,
          minProfitRp: PEDIA_AUTO_MIN_PROFIT_RP,
          minOrderRp,
        });
        if (!prev) {
          serviceUpdatesBatch.push({
            productSlug: prod.slug,
            platform: cls.platform,
            serviceName: cls.publicName,
            changeType: "service_added",
            newPricePer1k,
            detailNote: "Layanan terpilih masuk katalog aktif",
          });
        } else if (prev.isActive === 0) {
          serviceUpdatesBatch.push({
            tierId: prev.id,
            productSlug: prod.slug,
            platform: cls.platform,
            serviceName: cls.publicName,
            changeType: "service_reenabled",
            newPricePer1k,
            detailNote: "Diaktifkan kembali oleh kurasi otomatis",
          });
        } else if (prev.rateSnapshot > 0) {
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
              productSlug: prod.slug,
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
  }

  if (serviceUpdatesBatch.length > 0 && db.canSpend(2)) {
    await recordPediaServiceUpdates(db, serviceUpdatesBatch);
  }

  // 3. Keep product activation strictly aligned with active tiers
  if (db.canSpend(2)) {
    await db
      .execRun(
        `UPDATE pedia_products
            SET is_active=1, updated_at=datetime('now')
          WHERE is_active=0
            AND EXISTS (SELECT 1 FROM pedia_tiers t WHERE t.product_id=pedia_products.id AND t.is_active=1)`,
      )
      .catch(() => null);
    await db
      .execRun(
        `UPDATE pedia_products
            SET is_active=0, updated_at=datetime('now')
          WHERE is_active=1
            AND NOT EXISTS (SELECT 1 FROM pedia_tiers t WHERE t.product_id=pedia_products.id AND t.is_active=1)`,
      )
      .catch(() => null);
  }

  const remainingToSync = Math.max(0, needsSync.length - attemptedCount);
  const done = remainingToSync === 0;

  if (done && db.canSpend(1)) {
    await db
      .execRun(
        `INSERT INTO store_settings(key,value,updated_at) VALUES(?,datetime('now'),datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
        PEDIA_POOL_REBALANCED_AT_KEY,
      )
      .catch(() => null);
  }

  if ((retiredCount > 0 || upsertedCount > 0) && db.canSpend(1)) {
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("pedia", db);
  }

  const activeCountRow = db.canSpend(1)
    ? await db
        .queryFirst(
          `SELECT COUNT(*) AS n FROM pedia_tiers WHERE supplier=? AND is_active=1`,
          PEDIA_SALE_PROVIDER,
        )
        .catch(() => null)
    : null;

  return {
    ok: true,
    totalMirrorServices: mirrorRows.length,
    targetPoolSize: winners.length,
    retiredCount,
    upsertedCount,
    remainingToSync,
    activeAfter: Number(activeCountRow?.n ?? winners.length),
    done,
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

/**
 * Single-batch / targeted materializer used by `/api/supplier-sync` diff hooks and targeted unit tests.
 * Uses the same clean AXVARA display name formatter, `api_refill=1` enforcement, and canonical product resolution.
 */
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
        const cleanIds = [
          ...new Set(opts!.serviceIds!.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)),
        ].slice(0, 100);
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

  const productIndex = await loadCanonicalProductIndex(db);
  const minOrderRp = pediaEffectiveMinOrderRp({ managed: "auto" });
  const batchSvcIds = serviceRows
    .map((r) => Number(r.service_id))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  const prevTierBySvc = new Map<
    number,
    {
      id: number;
      productId: number;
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
        `SELECT t.id, t.product_id, t.supplier_service_id, t.rate_snapshot, t.is_active, t.auto_disabled_reason,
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
          productId: Number(pr.product_id ?? 0),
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
    const prev = prevTierBySvc.get(svcId);
    const prod =
      (prev ? [...productIndex.bySlug.values()].find((p) => p.id === prev.productId) : null) ??
      (await resolveOrCreateProductForService(db, cls, productIndex, false));
    if (!prod) continue;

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
      const nextActive = prev?.autoDisabledReason === "manual" ? 0 : degraded ? 0 : 1;
      if (!prev) {
        if (!degraded) {
          serviceUpdatesBatch.push({
            productSlug: prod.slug,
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
          productSlug: prod.slug,
          platform: cls.platform,
          serviceName: cls.publicName,
          changeType: "service_disabled",
          detailNote: "Dijeda sementara oleh proteksi kualitas",
        });
      } else if (prev.isActive === 0 && nextActive === 1) {
        serviceUpdatesBatch.push({
          tierId: prev.id,
          productSlug: prod.slug,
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
            productSlug: prod.slug,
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
