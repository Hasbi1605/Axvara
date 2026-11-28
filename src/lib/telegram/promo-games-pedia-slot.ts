// src/lib/telegram/promo-games-pedia-slot.ts — Jadwal ringan promo harian Channel
// Games (13.00 WIB) dan Pedia (15.00 WIB). Tanpa import berat agar cron lite
// bisa memeriksa jam tanpa memuat builder/katalog di tiap tick.

export type GamesPediaPromoSlot = "games" | "pedia";

/** Jam WIB (jendela 60 menit) tiap slot: tick cron pertama pada jam ini yang mengantre. */
export const GAMES_PEDIA_SLOT_HOUR: Readonly<Record<GamesPediaPromoSlot, number>> = Object.freeze({
  games: 13,
  pedia: 15,
});

/** Kedaluwarsa = akhir jendela + 1 jam (baris yang belum terkirim dilewati, bukan telat). */
const SLOT_EXPIRES_HOUR: Readonly<Record<GamesPediaPromoSlot, string>> = Object.freeze({
  games: "15",
  pedia: "17",
});

const SLOT_CAMPAIGN_SUFFIX: Readonly<Record<GamesPediaPromoSlot, string>> = Object.freeze({
  games: "3",
  pedia: "4",
});

export function gamesPediaSlotAt(now = new Date()): { businessDate: string; slot: GamesPediaPromoSlot } | null {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = Number(value("hour"));
  const slot: GamesPediaPromoSlot | null =
    hour === GAMES_PEDIA_SLOT_HOUR.games ? "games" : hour === GAMES_PEDIA_SLOT_HOUR.pedia ? "pedia" : null;
  return slot ? { businessDate: `${value("year")}-${value("month")}-${value("day")}`, slot } : null;
}

export function gamesPediaCampaignId(businessDate: string, slot: GamesPediaPromoSlot): string {
  const digits = businessDate.replaceAll("-", "");
  if (!/^\d{8}$/.test(digits)) throw new Error(`Invalid businessDate: ${businessDate}`);
  return `00000000-0000-4000-8000-${digits}000${SLOT_CAMPAIGN_SUFFIX[slot]}`;
}

export function gamesPediaCampaignTitle(businessDate: string, slot: GamesPediaPromoSlot): string {
  return `Promo ${slot === "games" ? "Games" : "Pedia"} harian ${businessDate}`;
}

export function gamesPediaExpiresAt(businessDate: string, slot: GamesPediaPromoSlot): string {
  return `${businessDate}T${SLOT_EXPIRES_HOUR[slot]}:00:00+07:00`;
}
