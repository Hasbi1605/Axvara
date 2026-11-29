// src/lib/telegram/group-promo/config.ts — Konfigurasi + jeda darurat share promo
// channel ke grup Telegram (userbot). Murni (tanpa D1): parser/validator saja.

export type GroupPromoSlot = "morning" | "games" | "pedia" | "evening";
export type GroupPromoVariant = "forward" | "text" | "en" | "en_text";

export const GROUP_PROMO_SLOTS: readonly GroupPromoSlot[] = ["morning", "games", "pedia", "evening"];
export const GROUP_PROMO_VARIANTS: readonly GroupPromoVariant[] = ["forward", "text", "en", "en_text"];

export const GROUP_PROMO_CONFIG_KEY = "telegram_group_promo_config";
export const GROUP_PROMO_PAUSE_KEY = "telegram_group_promo_pause";
export const GROUP_PROMO_LAST_SENT_KEY = "telegram_group_promo_last_sent_at";

export const GROUP_PROMO_STARS_SPENT_KEY = "telegram_group_promo_stars_spent";
export const GROUP_PROMO_DAILY_STARS_CAP_MAX = 100;
export const GROUP_PROMO_DEFAULT_DAILY_STARS_CAP = 8;
export const GROUP_PROMO_PAID_STARS_MAX = 10;

export const GROUP_PROMO_MIN_GAP_SEC_MIN = 30;
export const GROUP_PROMO_MIN_GAP_SEC_MAX = 600;
export const GROUP_PROMO_DEFAULT_MIN_GAP_SEC = 60;

export type GroupPromoConfig = {
  enabled: boolean;
  slots: Record<GroupPromoSlot, boolean>;
  minGapSec: number;
  /** Batas harian total Stars yang boleh dibelanjakan untuk grup berbayar (0 = tidak boleh). */
  dailyStarsCap: number;
};

export type GroupPromoPause = { until: string; reason: string };

export function defaultGroupPromoConfig(): GroupPromoConfig {
  return {
    enabled: true,
    slots: { morning: true, games: true, pedia: true, evening: true },
    minGapSec: GROUP_PROMO_DEFAULT_MIN_GAP_SEC,
    dailyStarsCap: GROUP_PROMO_DEFAULT_DAILY_STARS_CAP,
  };
}

export function clampMinGapSec(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return GROUP_PROMO_DEFAULT_MIN_GAP_SEC;
  return Math.min(GROUP_PROMO_MIN_GAP_SEC_MAX, Math.max(GROUP_PROMO_MIN_GAP_SEC_MIN, Math.round(n)));
}

export function clampDailyStarsCap(value: unknown): number {
  const n = Number(value);
  if (value == null || value === "" || !Number.isFinite(n)) return GROUP_PROMO_DEFAULT_DAILY_STARS_CAP;
  return Math.min(GROUP_PROMO_DAILY_STARS_CAP_MAX, Math.max(0, Math.round(n)));
}

/** Belanja Stars hari ini (tanggal WIB); tanggal lain/rusak = 0. */
export function parseStarsSpentToday(raw: unknown, businessDate: string): number {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  try {
    const parsed = JSON.parse(raw) as { date?: unknown; stars?: unknown } | null;
    if (!parsed || parsed.date !== businessDate) return 0;
    const n = Number(parsed.stars);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** Config lama/rusak = default; hanya `false` eksplisit yang mematikan (fail-safe ke default). */
export function parseGroupPromoConfig(raw: unknown): GroupPromoConfig {
  const fallback = defaultGroupPromoConfig();
  if (raw == null || String(raw).trim() === "") return fallback;
  try {
    const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
    const slots = (parsed.slots && typeof parsed.slots === "object" ? parsed.slots : {}) as Record<string, unknown>;
    return {
      enabled: parsed.enabled !== false,
      slots: {
        morning: slots.morning !== false,
        games: slots.games !== false,
        pedia: slots.pedia !== false,
        evening: slots.evening !== false,
      },
      minGapSec: parsed.minGapSec === undefined ? GROUP_PROMO_DEFAULT_MIN_GAP_SEC : clampMinGapSec(parsed.minGapSec),
      dailyStarsCap: clampDailyStarsCap(parsed.dailyStarsCap),
    };
  } catch {
    return fallback;
  }
}

export function parseGroupPromoPause(raw: unknown): GroupPromoPause | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GroupPromoPause> | null;
    if (!parsed || typeof parsed.until !== "string" || !Number.isFinite(Date.parse(parsed.until))) return null;
    const reason = typeof parsed.reason === "string" ? parsed.reason.replace(/[^A-Za-z0-9_:. -]/g, "").slice(0, 60) : "";
    return { until: new Date(Date.parse(parsed.until)).toISOString(), reason: reason || "unknown" };
  } catch {
    return null;
  }
}

export function isGroupPromoPaused(pause: GroupPromoPause | null, nowMs: number): boolean {
  return Boolean(pause && Date.parse(pause.until) > nowMs);
}

/** Tanggal bisnis WIB (YYYY-MM-DD) untuk `now`. */
export function wibBusinessDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** Kunci idempotensi VPS: hanya [A-Za-z0-9:_-], maks 128. */
export function groupIdempotencyKey(businessDate: string, slot: string, groupId: number, variant: string): string {
  return `grp:${businessDate}:${slot}:${groupId}:${variant}`.replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 128);
}
