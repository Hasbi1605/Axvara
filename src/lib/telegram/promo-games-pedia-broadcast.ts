// src/lib/telegram/promo-games-pedia-broadcast.ts — Promo harian Channel untuk
// AXVARA Games (13.00 WIB, format A) dan Axvara Pedia (15.00 WIB, format A).
// Keputusan owner 29 Nov 2026. Hanya channel (tanpa DM), jalur SAMA dengan promo
// Market: antrean siaran + `sendChannelPromoViaUserbot` (emoji animasi, fallback
// bot), tombol dipasang lewat editMessageReplyMarkup, status kirim dicatat
// `recordChannelPromoDelivery` (slot "games"/"pedia") dan alert admin.
//
// Idempoten per (businessDate, slot) lewat id kampanye deterministik. Data kosong
// (game tutup/tak ada nominal, Pedia nonaktif) = tidak mengirim apa pun; alasan
// dicatat di `store_settings` agar tick berikutnya hari itu tidak mengulang scan.

import type { DatabaseAccess } from "@/lib/db-access";
import { SITE } from "@/lib/site";
import { siteOrigin } from "@/lib/site-url";
import {
  TELEGRAM_PROMO_TEMPLATE_ID,
  type BroadcastSnapshot,
} from "@/lib/broadcasts/model";
import {
  BROADCAST_QUEUE_MODE_KEY,
  enqueueCampaignDeliveriesToQueue,
} from "@/lib/broadcasts/queue";
import { contentFingerprint } from "@/lib/broadcasts/store";
import {
  TELEGRAM_CHANNEL_CONFIG_KEY,
  parseTelegramChannelConfig,
} from "@/lib/telegram/force-sub";
import { TELEGRAM_PROMO_BANNER_PATH } from "@/lib/telegram/promo-broadcast";
import {
  GAMES_PROMO_GAME_ORDER,
  gamesPromoA,
  gamesPromoGameFromDetail,
  gamesPromoKeyboard,
  pediaPromoA,
  pediaPromoKeyboard,
  pediaPromoRowsFromCatalog,
  type GamesPromoGame,
  type PediaPromoRow,
} from "@/lib/telegram/promo-games-pedia";
import {
  GAMES_PEDIA_SLOT_HOUR,
  gamesPediaSlotAt,
  gamesPediaCampaignId,
  gamesPediaCampaignTitle,
  gamesPediaExpiresAt,
  type GamesPediaPromoSlot,
} from "@/lib/telegram/promo-games-pedia-slot";
import type { InlineKeyboardMarkup } from "@/lib/telegram/types";

export {
  GAMES_PEDIA_SLOT_HOUR,
  gamesPediaSlotAt,
  gamesPediaCampaignId,
  gamesPediaCampaignTitle,
  gamesPediaExpiresAt,
  type GamesPediaPromoSlot,
};

export const TELEGRAM_PROMO_SKIP_KEY_PREFIX = "telegram_promo_skip_";

export type GamesPediaEnqueueResult = {
  due: boolean;
  enqueued: number;
  slot?: GamesPediaPromoSlot;
  campaignId?: string;
  queuedMessages?: number;
  skipped?: "disabled" | "already_enqueued" | "no_data" | "query_budget" | "no_d1";
  /** Alasan rinci saat `skipped` (mis. `games_ordering_closed`, `no_live_data`). */
  reason?: string;
};

export type GamesPediaPromoLoaders = {
  games?: () => Promise<GamesPromoGame[]>;
  pedia?: () => Promise<PediaPromoRow[]>;
};

/**
 * Tombol Website memakai URL kanonis subdomain (`SITE.gamesUrl` / `SITE.pediaUrl`):
 * `axvara.tech/games|pedia` hanya 308 ke sana (middleware), jadi tidak dipakai di channel.
 */
function withCanonicalWebsite(keyboard: InlineKeyboardMarkup, url: string): InlineKeyboardMarkup {
  return {
    inline_keyboard: keyboard.inline_keyboard.map((row) =>
      row.map((button) => (button.text.includes("Website") ? { ...button, url } : button)),
    ),
  };
}

export function gamesPromoChannelKeyboard(): InlineKeyboardMarkup {
  return withCanonicalWebsite(gamesPromoKeyboard(), `${SITE.gamesUrl}/`);
}

export function pediaPromoChannelKeyboard(): InlineKeyboardMarkup {
  return withCanonicalWebsite(pediaPromoKeyboard(), `${SITE.pediaUrl}/`);
}

/**
 * Game yang dipromosikan: hanya saat gerbang order Games terbuka, hanya game
 * dengan varian bisa-dijual, nominal dari detail publik (internal, bukan HTTP).
 * Sekitar 1 + 1 query per game sekali sehari.
 */
export async function loadGamesPromoGames(): Promise<GamesPromoGame[]> {
  const { gamesOrderingOpen } = await import("@/lib/games/ordering");
  if (!gamesOrderingOpen()) return [];
  const { getGamesCatalog, getGamesDetail } = await import("@/lib/games/catalog");
  const catalog = await getGamesCatalog();
  const wanted = GAMES_PROMO_GAME_ORDER
    .map((slug) => catalog.find((game) => game.slug === slug))
    .filter((game): game is NonNullable<typeof game> => Boolean(game) && (game?.sellable_count ?? 0) > 0);
  const games = await Promise.all(wanted.map(async (meta) => {
    const detail = await getGamesDetail(meta.slug, "id");
    if (!detail) return null;
    return gamesPromoGameFromDetail(
      { slug: meta.slug, name: meta.name, currency: meta.currency },
      detail.products,
      meta.min_price,
    );
  }));
  return games.filter((game): game is GamesPromoGame => game !== null);
}

/** Baris harga Pedia dari katalog publik (kosong bila Pedia nonaktif / katalog gagal). */
export async function loadPediaPromoRows(): Promise<PediaPromoRow[]> {
  const { loadPublicPediaProducts } = await import("@/lib/pedia/public-catalog");
  return pediaPromoRowsFromCatalog(await loadPublicPediaProducts());
}

export async function enqueueDueGamesPediaPromo(
  database: DatabaseAccess,
  now = new Date(),
  loaders: GamesPediaPromoLoaders = {},
): Promise<GamesPediaEnqueueResult> {
  const due = gamesPediaSlotAt(now);
  if (!due) return { due: false, enqueued: 0 };
  const { businessDate, slot } = due;
  if (process.env.TELEGRAM_BOT_ENABLED !== "true" || !process.env.TELEGRAM_BOT_TOKEN) {
    return { due: true, enqueued: 0, slot, skipped: "disabled" };
  }
  const d1 = database.getD1();
  if (!d1) return { due: true, enqueued: 0, slot, skipped: "no_d1" };
  if (!database.canSpend(1)) return { due: true, enqueued: 0, slot, skipped: "query_budget" };

  const campaignId = gamesPediaCampaignId(businessDate, slot);
  const skipKey = `${TELEGRAM_PROMO_SKIP_KEY_PREFIX}${slot}`;
  const guard = await database.queryFirst(
    `SELECT
       (SELECT status FROM broadcast_campaigns WHERE id=?) AS campaign_status,
       (SELECT value FROM store_settings WHERE key=?) AS queue_mode,
       (SELECT value FROM store_settings WHERE key=?) AS channel_config,
       (SELECT value FROM store_settings WHERE key=?) AS skip_marker`,
    campaignId,
    BROADCAST_QUEUE_MODE_KEY,
    TELEGRAM_CHANNEL_CONFIG_KEY,
    skipKey,
  );
  const channelCfg = parseTelegramChannelConfig(guard?.channel_config);
  const kindEnabled = slot === "games" ? channelCfg.gamesPromoEnabled : channelCfg.pediaPromoEnabled;
  if (!channelCfg.channelPromoEnabled || !channelCfg.channelUsername || !kindEnabled) {
    return { due: true, enqueued: 0, slot, skipped: "disabled" };
  }
  if (guard?.campaign_status) {
    return { due: true, enqueued: 0, slot, campaignId, skipped: "already_enqueued" };
  }
  // Penanda skip hari ini ("YYYY-MM-DD:alasan"): jangan scan katalog lagi sampai jendela habis.
  const marker = String(guard?.skip_marker ?? "");
  if (marker.startsWith(`${businessDate}:`)) {
    return { due: true, enqueued: 0, slot, skipped: "no_data", reason: marker.slice(businessDate.length + 1) };
  }
  if (!database.canSpend(5)) return { due: true, enqueued: 0, slot, skipped: "query_budget" };

  let text = "";
  let reason = "no_live_data";
  let replyMarkup: InlineKeyboardMarkup;
  if (slot === "games") {
    replyMarkup = gamesPromoChannelKeyboard();
    const games = await (loaders.games ?? loadGamesPromoGames)();
    text = gamesPromoA(games);
    if (!text) reason = "games_no_live_data";
  } else {
    replyMarkup = pediaPromoChannelKeyboard();
    const rows = await (loaders.pedia ?? loadPediaPromoRows)();
    text = pediaPromoA(rows);
    if (!text) reason = "pedia_no_live_data";
  }
  if (!text) {
    // Alasan tercatat; tulis best-effort (kegagalan tulis hanya berarti scan diulang).
    await database.execRun(
      `INSERT INTO store_settings(key, value, updated_at) VALUES(?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
      skipKey,
      `${businessDate}:${reason}`,
    ).catch(() => undefined);
    return { due: true, enqueued: 0, slot, skipped: "no_data", reason };
  }

  const title = gamesPediaCampaignTitle(businessDate, slot);
  const destination = `@${channelCfg.channelUsername}`;
  const snapshot: BroadcastSnapshot = {
    name: title,
    title,
    body: text,
    cta_label: "",
    cta_url: "",
    tgChannel: { destination, title: channelCfg.channelTitle },
    promo: {
      kind: "telegram_promo",
      businessDate,
      slot,
      // Tidak dipakai (bannerMode 'none'); tetap diisi karena field wajib.
      bannerUrl: `${siteOrigin()}${TELEGRAM_PROMO_BANNER_PATH}`,
      bannerMode: "none",
      captionHtml: "",
      messagesHtml: [text],
      channelMessagesHtml: [text],
      channelReplyMarkup: replyMarkup,
      expiresAt: gamesPediaExpiresAt(businessDate, slot),
    },
  };
  const fingerprint = await contentFingerprint({ kind: "telegram_promo", businessDate, slot });
  const nowIso = now.toISOString();
  const batchResults = await d1.batch([
    d1.prepare(
      `INSERT OR IGNORE INTO broadcast_templates(id, name, title, body, cta_label, cta_url, archived)
       VALUES (?, 'Promo Otomatis Telegram', 'Promo Otomatis Telegram', 'Template sistem promo otomatis Telegram.', '', '', 1)`,
    ).bind(TELEGRAM_PROMO_TEMPLATE_ID),
    d1.prepare(
      `INSERT OR IGNORE INTO broadcast_campaigns(id, fingerprint, template_id, template_revision, snapshot_json, channels_json, status, created_by, created_at)
       VALUES (?, ?, ?, 1, ?, ?, 'preparing', 'cron:promo', ?)`,
    ).bind(campaignId, fingerprint, TELEGRAM_PROMO_TEMPLATE_ID, JSON.stringify(snapshot), JSON.stringify(["telegram_channel"]), nowIso),
    d1.prepare(
      `INSERT OR IGNORE INTO broadcast_deliveries(campaign_id, channel, recipient_id, destination, next_attempt_at, updated_at)
       SELECT id, 'telegram_channel', 'channel', ?, ?, ?
         FROM broadcast_campaigns
        WHERE id=? AND status='preparing'`,
    ).bind(destination, nowIso, nowIso, campaignId),
    d1.prepare(
      `UPDATE broadcast_campaigns SET status='queued' WHERE id=? AND status='preparing'`,
    ).bind(campaignId),
  ]);
  if (!Number(batchResults[1]?.meta?.changes ?? 0)) {
    return { due: true, enqueued: 0, slot, campaignId, skipped: "already_enqueued" };
  }
  const enqueued = Number(batchResults[2]?.meta?.changes ?? 0);
  let queuedMessages = 0;
  if (enqueued > 0) {
    const queueRes = await enqueueCampaignDeliveriesToQueue(campaignId, database, {
      modeValue: guard?.queue_mode ?? null,
    });
    queuedMessages = queueRes.enqueuedMessages;
  }
  return { due: true, enqueued, slot, campaignId, ...(queuedMessages > 0 ? { queuedMessages } : {}) };
}
