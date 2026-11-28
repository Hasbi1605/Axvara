import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createAdminToken, createIdleToken } from "@/lib/auth";
import { POST as channelApiPost } from "@/app/api/admin/telegram/channel/route";
import { createDatabaseAccess } from "@/lib/db-access";
import { UUID } from "@/lib/broadcasts/model";
import { processBroadcasts } from "@/lib/broadcasts/worker";
import { promoCampaignId } from "@/lib/telegram/promo-broadcast";
import {
  enqueueDueGamesPediaPromo,
  gamesPediaCampaignId,
  gamesPediaExpiresAt,
  gamesPediaSlotAt,
  gamesPromoChannelKeyboard,
  loadGamesPromoGames,
  loadPediaPromoRows,
  pediaPromoChannelKeyboard,
  type GamesPediaPromoLoaders,
} from "@/lib/telegram/promo-games-pedia-broadcast";
import {
  clearTelegramChannelConfigMemo,
  defaultTelegramChannelConfig,
  parseTelegramChannelConfig,
  readTelegramChannelConfig,
  saveTelegramChannelConfig,
} from "@/lib/telegram/force-sub";
import type { GamesPromoGame, PediaPromoRow } from "@/lib/telegram/promo-games-pedia";
import { createD1Fixture } from "./helpers/d1-fixture";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const GAMES: GamesPromoGame[] = [{
  slug: "mobile-legends",
  name: "Mobile Legends",
  currency: "diamond",
  minPrice: 1500,
  nominals: [
    { name: "86 Diamonds", price: 21000, category: "topup" },
    { name: "172 Diamonds", price: 41000, category: "topup" },
  ],
}];
const PEDIA: PediaPromoRow[] = [
  { platform: "instagram", metric: "followers", per1k: 15000 },
  { platform: "tiktok", metric: "views", per1k: 800 },
];
const loaders = (over: GamesPediaPromoLoaders = {}) => ({
  games: vi.fn(async () => GAMES),
  pedia: vi.fn(async () => PEDIA),
  ...over,
});

// 13:05 WIB / 15:05 WIB pada 29 Nov 2026.
const AT_13 = new Date("2026-11-29T06:05:00Z");
const AT_15 = new Date("2026-11-29T08:05:00Z");

function setup(config: Record<string, unknown> | null = { channelUsername: "axvaratech", channelPromoEnabled: true }) {
  const fx = createD1Fixture();
  fx.sql.exec(`
    INSERT INTO telegram_users(user_id, chat_id, is_blocked, broadcast_opt_out) VALUES ('101', '101', 0, 0), ('102', '102', 0, 0);
  `);
  if (config) {
    fx.sql.prepare("INSERT INTO store_settings(key, value) VALUES ('telegram_channel_config', ?)").run(JSON.stringify(config));
  }
  vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot-token");
  return { fx, db: createDatabaseAccess(fx.db) };
}

const count = (fx: ReturnType<typeof createD1Fixture>, table: string) =>
  (fx.sql.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("Games/Pedia daily channel promo — slot timing", () => {
  it("Games = 13.00-13.59 WIB, Pedia = 15.00-15.59 WIB, nothing else", () => {
    const wib = (h: number, m: number) => new Date(Date.UTC(2026, 10, 29, h - 7, m));
    expect(gamesPediaSlotAt(wib(12, 59))).toBeNull();
    expect(gamesPediaSlotAt(wib(13, 0))).toEqual({ businessDate: "2026-11-29", slot: "games" });
    expect(gamesPediaSlotAt(wib(13, 59))).toEqual({ businessDate: "2026-11-29", slot: "games" });
    expect(gamesPediaSlotAt(wib(14, 0))).toBeNull();
    expect(gamesPediaSlotAt(wib(15, 0))).toEqual({ businessDate: "2026-11-29", slot: "pedia" });
    expect(gamesPediaSlotAt(wib(15, 59))).toEqual({ businessDate: "2026-11-29", slot: "pedia" });
    expect(gamesPediaSlotAt(wib(16, 0))).toBeNull();
    // Slot Market (pagi 9-12, sore 17-20) tidak bersinggungan.
    for (const h of [9, 10, 11, 17, 18, 19]) expect(gamesPediaSlotAt(wib(h, 30))).toBeNull();
  });

  it("uses the WIB business date across UTC midnight and distinct valid campaign ids", () => {
    // 29 Nov 13:10 WIB masih 29 Nov; 15:00 WIB tidak pernah melewati tengah malam UTC.
    expect(gamesPediaSlotAt(new Date("2026-11-30T06:10:00Z"))?.businessDate).toBe("2026-11-30");
    const ids = new Set([
      gamesPediaCampaignId("2026-11-29", "games"),
      gamesPediaCampaignId("2026-11-29", "pedia"),
      promoCampaignId("2026-11-29", "morning"),
      promoCampaignId("2026-11-29", "evening"),
    ]);
    expect(ids.size).toBe(4);
    for (const id of ids) expect(UUID.test(id)).toBe(true);
    expect(gamesPediaExpiresAt("2026-11-29", "games")).toBe("2026-11-29T15:00:00+07:00");
    expect(gamesPediaExpiresAt("2026-11-29", "pedia")).toBe("2026-11-29T17:00:00+07:00");
  });
});

describe("Games/Pedia daily channel promo — enqueue", () => {
  it("returns not due outside the windows without touching D1", async () => {
    const { fx, db } = setup();
    try {
      const spy = vi.spyOn(db, "queryFirst");
      const l = loaders();
      expect(await enqueueDueGamesPediaPromo(db, new Date("2026-11-29T05:05:00Z"), l)).toEqual({ due: false, enqueued: 0 });
      expect(spy).not.toHaveBeenCalled();
      expect(l.games).not.toHaveBeenCalled();
    } finally { fx.close(); }
  });

  it("enqueues Games once per day: channel-only delivery, text-only snapshot, canonical website button", async () => {
    const { fx, db } = setup();
    try {
      const l = loaders();
      const first = await enqueueDueGamesPediaPromo(db, AT_13, l);
      expect(first).toMatchObject({ due: true, enqueued: 1, slot: "games", campaignId: gamesPediaCampaignId("2026-11-29", "games") });
      // Idempotent: tick berikutnya di jendela yang sama tidak menyentuh katalog lagi.
      const second = await enqueueDueGamesPediaPromo(db, new Date(AT_13.getTime() + 60_000), l);
      expect(second).toMatchObject({ enqueued: 0, skipped: "already_enqueued" });
      expect(l.games).toHaveBeenCalledTimes(1);
      expect(count(fx, "broadcast_campaigns")).toBe(1);
      // Hanya baris channel; 2 pengguna DM yang ada tidak dapat apa-apa.
      expect(fx.sql.prepare("SELECT channel, destination FROM broadcast_deliveries").all()).toEqual([
        { channel: "telegram_channel", destination: "@axvaratech" },
      ]);
      const row = fx.sql.prepare("SELECT snapshot_json, channels_json FROM broadcast_campaigns").get() as { snapshot_json: string; channels_json: string };
      expect(JSON.parse(row.channels_json)).toEqual(["telegram_channel"]);
      const snap = JSON.parse(row.snapshot_json);
      expect(snap.title).toBe("Promo Games harian 2026-11-29");
      expect(snap.promo).toMatchObject({
        kind: "telegram_promo", slot: "games", businessDate: "2026-11-29", bannerMode: "none",
        expiresAt: "2026-11-29T15:00:00+07:00",
      });
      expect(snap.promo.channelMessagesHtml).toHaveLength(1);
      expect(snap.promo.channelMessagesHtml[0]).toContain("HARGA TOP UP GAME HARI INI");
      expect(snap.promo.channelMessagesHtml[0]).toContain("MOBILE LEGENDS");
      const buttons = snap.promo.channelReplyMarkup.inline_keyboard[0];
      expect(buttons.map((b: { text: string }) => b.text)).toEqual(["🎮 Top Up di Bot", "🌐 Website"]);
      expect(buttons[1].url).toBe("https://games.axvara.tech/");
    } finally { fx.close(); }
  });

  it("enqueues Pedia at 15.00 as its own campaign with Order di Bot + canonical Pedia website", async () => {
    const { fx, db } = setup();
    try {
      const l = loaders();
      await enqueueDueGamesPediaPromo(db, AT_13, l);
      const res = await enqueueDueGamesPediaPromo(db, AT_15, l);
      expect(res).toMatchObject({ enqueued: 1, slot: "pedia", campaignId: gamesPediaCampaignId("2026-11-29", "pedia") });
      expect(count(fx, "broadcast_campaigns")).toBe(2);
      const snap = JSON.parse((fx.sql.prepare("SELECT snapshot_json FROM broadcast_campaigns WHERE id=?").get(res.campaignId) as { snapshot_json: string }).snapshot_json);
      expect(snap.promo).toMatchObject({ slot: "pedia", bannerMode: "none", expiresAt: "2026-11-29T17:00:00+07:00" });
      expect(snap.promo.channelMessagesHtml[0]).toContain("AXVARA PEDIA");
      const buttons = snap.promo.channelReplyMarkup.inline_keyboard[0];
      expect(buttons.map((b: { text: string }) => b.text)).toEqual(["📈 Order di Bot", "🌐 Website"]);
      expect(buttons[1].url).toBe("https://pedia.axvara.tech/");
      // Hari berikutnya = kampanye baru.
      const next = await enqueueDueGamesPediaPromo(db, new Date(AT_13.getTime() + 86_400_000), l);
      expect(next).toMatchObject({ enqueued: 1, slot: "games", campaignId: gamesPediaCampaignId("2026-11-30", "games") });
    } finally { fx.close(); }
  });

  it("keyboards keep the bot button from the shared builders and only canonicalise the website URL", () => {
    expect(gamesPromoChannelKeyboard().inline_keyboard[0][0].text).toBe("🎮 Top Up di Bot");
    expect(pediaPromoChannelKeyboard().inline_keyboard[0][0].text).toBe("📈 Order di Bot");
    expect(gamesPromoChannelKeyboard().inline_keyboard[0][0].url).toMatch(/^https:\/\/t\.me\/.+\?start=beli$/);
  });

  it("is disabled without the bot env, without D1 rows for the config, or when channelPromoEnabled is off", async () => {
    const off = setup({ channelUsername: "axvaratech", channelPromoEnabled: false });
    try {
      const l = loaders();
      expect(await enqueueDueGamesPediaPromo(off.db, AT_13, l)).toMatchObject({ enqueued: 0, skipped: "disabled" });
      expect(l.games).not.toHaveBeenCalled();
      expect(count(off.fx, "broadcast_campaigns")).toBe(0);
      vi.stubEnv("TELEGRAM_BOT_ENABLED", "false");
      expect(await enqueueDueGamesPediaPromo(off.db, AT_13, l)).toMatchObject({ skipped: "disabled" });
    } finally { off.fx.close(); }
    // Tanpa baris config = default channelPromoEnabled:false.
    const none = setup(null);
    try {
      expect(await enqueueDueGamesPediaPromo(none.db, AT_13, loaders())).toMatchObject({ skipped: "disabled" });
    } finally { none.fx.close(); }
  });

  it("per-kind toggles gate Games and Pedia independently; old configs without the keys default to enabled", async () => {
    const gamesOff = setup({ channelUsername: "axvaratech", channelPromoEnabled: true, gamesPromoEnabled: false });
    try {
      const l = loaders();
      expect(await enqueueDueGamesPediaPromo(gamesOff.db, AT_13, l)).toMatchObject({ enqueued: 0, skipped: "disabled", slot: "games" });
      expect(l.games).not.toHaveBeenCalled();
      expect(await enqueueDueGamesPediaPromo(gamesOff.db, AT_15, l)).toMatchObject({ enqueued: 1, slot: "pedia" });
    } finally { gamesOff.fx.close(); }

    const pediaOff = setup({ channelUsername: "axvaratech", channelPromoEnabled: true, pediaPromoEnabled: false });
    try {
      const l = loaders();
      expect(await enqueueDueGamesPediaPromo(pediaOff.db, AT_15, l)).toMatchObject({ enqueued: 0, skipped: "disabled", slot: "pedia" });
      expect(l.pedia).not.toHaveBeenCalled();
      expect(await enqueueDueGamesPediaPromo(pediaOff.db, AT_13, l)).toMatchObject({ enqueued: 1, slot: "games" });
    } finally { pediaOff.fx.close(); }

    // Config lama (tanpa kunci baru) = keduanya aktif selama channelPromoEnabled true.
    const legacy = setup({ channelUsername: "axvaratech", channelTitle: "Axvara Official", forceSubEnabled: true, channelPromoEnabled: true, cacheTtlSeconds: 21600 });
    try {
      const l = loaders();
      expect(await enqueueDueGamesPediaPromo(legacy.db, AT_13, l)).toMatchObject({ enqueued: 1 });
      expect(await enqueueDueGamesPediaPromo(legacy.db, AT_15, l)).toMatchObject({ enqueued: 1 });
    } finally { legacy.fx.close(); }
  });

  it("skips without sending when there is no live data, records the reason and does not rescan the same day", async () => {
    const { fx, db } = setup();
    try {
      const l = loaders({ games: vi.fn(async () => []) });
      const first = await enqueueDueGamesPediaPromo(db, AT_13, l);
      expect(first).toMatchObject({ due: true, enqueued: 0, slot: "games", skipped: "no_data", reason: "games_no_live_data" });
      expect(count(fx, "broadcast_campaigns")).toBe(0);
      expect(count(fx, "broadcast_deliveries")).toBe(0);
      expect(fx.sql.prepare("SELECT value FROM store_settings WHERE key='telegram_promo_skip_games'").get()).toEqual({
        value: "2026-11-29:games_no_live_data",
      });
      const second = await enqueueDueGamesPediaPromo(db, new Date(AT_13.getTime() + 60_000), l);
      expect(second).toMatchObject({ skipped: "no_data", reason: "games_no_live_data" });
      expect(l.games).toHaveBeenCalledTimes(1);
      // Hari berikutnya memindai lagi dan mengirim bila data sudah ada.
      const recovered = loaders();
      const nextDay = await enqueueDueGamesPediaPromo(db, new Date(AT_13.getTime() + 86_400_000), recovered);
      expect(nextDay).toMatchObject({ enqueued: 1, slot: "games" });
      expect(recovered.games).toHaveBeenCalledTimes(1);
    } finally { fx.close(); }
  });

  it("Pedia with no catalog rows also skips with its own reason", async () => {
    const { fx, db } = setup();
    try {
      const res = await enqueueDueGamesPediaPromo(db, AT_15, loaders({ pedia: vi.fn(async () => []) }));
      expect(res).toMatchObject({ enqueued: 0, skipped: "no_data", reason: "pedia_no_live_data" });
      expect(count(fx, "broadcast_campaigns")).toBe(0);
    } finally { fx.close(); }
  });
});

describe("Games/Pedia daily channel promo — admin config", () => {
  it("defaults are enabled, parse is back-compatible and strict false disables", () => {
    expect(defaultTelegramChannelConfig()).toMatchObject({ gamesPromoEnabled: true, pediaPromoEnabled: true });
    expect(parseTelegramChannelConfig("{}")).toMatchObject({ gamesPromoEnabled: true, pediaPromoEnabled: true });
    expect(parseTelegramChannelConfig(JSON.stringify({ channelUsername: "axvaratech", gamesPromoEnabled: false })))
      .toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: true });
    expect(parseTelegramChannelConfig(JSON.stringify({ channelUsername: "axvaratech", pediaPromoEnabled: "no" })))
      .toMatchObject({ gamesPromoEnabled: true, pediaPromoEnabled: true });
  });

  it("saveTelegramChannelConfig stores the toggles and leaves them untouched when omitted", async () => {
    const { fx, db } = setup(null);
    try {
      const saved = await saveTelegramChannelConfig({ channelUsername: "axvaratech", gamesPromoEnabled: false }, db);
      expect(saved).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: true });
      const kept = await saveTelegramChannelConfig({ channelUsername: "axvaratech", channelPromoEnabled: true }, db);
      expect(kept).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: true, channelPromoEnabled: true });
      const stored = JSON.parse((fx.sql.prepare("SELECT value FROM store_settings WHERE key='telegram_channel_config'").get() as { value: string }).value);
      expect(stored).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: true });
    } finally { fx.close(); }
  });
});

describe("Games/Pedia daily channel promo — admin channel route", () => {
  it("save accepts the two booleans, persists them, keeps them when omitted and rejects non-boolean values", async () => {
    const { fx, db } = setup(null);
    try {
      clearTelegramChannelConfigMemo();
      vi.stubEnv("ADMIN_EMAIL", "admin@axvara.tech");
      vi.stubEnv("ADMIN_PASSWORD_SHA256", "a".repeat(64));
      vi.stubEnv("ADMIN_JWT_SECRET", "games-pedia-test-jwt-secret-123456");
      const { token, sid } = await createAdminToken("admin@axvara.tech");
      const cookie = `axvara_admin_token=${encodeURIComponent(token)}; axvara_idle=${encodeURIComponent(await createIdleToken(sid))}`;
      const post = (body: Record<string, unknown>) => channelApiPost(new NextRequest("https://axvara.tech/api/admin/telegram/channel", {
        method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body),
      }));
      const base = { action: "save", channelUsername: "axvaratech", forceSubEnabled: false, channelPromoEnabled: true };

      const off = await post({ ...base, gamesPromoEnabled: false, pediaPromoEnabled: false });
      expect(off.status).toBe(200);
      expect((await off.json()).config).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: false });
      expect(await readTelegramChannelConfig(db, { bypassMemo: true })).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: false });

      const omitted = await post(base);
      expect((await omitted.json()).config).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: false });

      const partial = await post({ ...base, pediaPromoEnabled: true });
      expect((await partial.json()).config).toMatchObject({ gamesPromoEnabled: false, pediaPromoEnabled: true });

      expect((await post({ ...base, gamesPromoEnabled: "yes" })).status).toBe(400);
    } finally { fx.close(); clearTelegramChannelConfigMemo(); }
  });
});

describe("Games/Pedia daily channel promo — data loaders", () => {
  it("Games loader returns nothing while ordering is closed and never reads the catalog", async () => {
    vi.stubEnv("GAMES_SK_ENABLED", "false");
    expect(await loadGamesPromoGames()).toEqual([]);
  });

  it("Pedia loader returns nothing while Pedia is disabled", async () => {
    vi.stubEnv("PEDIA_ENABLED", "false");
    expect(await loadPediaPromoRows()).toEqual([]);
  });
});

describe("Games/Pedia daily channel promo — delivery path", () => {
  function stubTelegram(options: { userbot: boolean }) {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url: u, body });
      if (u.endsWith("/tgu/forward")) return Response.json({ ok: true, messageId: 4242 });
      if (u.endsWith("/getChat")) return Response.json({ ok: true, result: { id: -1009876543210, type: "channel" } });
      if (u.endsWith("/editMessageReplyMarkup")) return Response.json({ ok: true, result: true });
      if (u.includes("api.telegram.org")) return Response.json({ ok: true, result: { message_id: 55 } });
      throw new Error(`unexpected fetch ${u}`);
    }));
    if (options.userbot) {
      vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "true");
      vi.stubEnv("TELEGRAM_PROMO_STAGING_CHAT_ID", "-1001234567890");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example.test");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "proxy-token");
    }
    return calls;
  }

  it("Games goes through the userbot forward (staged text-only, then buttons attached) and records the delivery", async () => {
    const { fx, db } = setup();
    try {
      await enqueueDueGamesPediaPromo(db, AT_13, loaders());
      const calls = stubTelegram({ userbot: true });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(AT_13);
      expect(await processBroadcasts(db, 8, 20_000)).toMatchObject({ sent: 1, failed: 0, unknown: 0 });

      const staged = calls.find((c) => c.url.endsWith("/sendMessage"));
      expect(staged?.body).toMatchObject({ chat_id: "-1001234567890", parse_mode: "HTML", disable_web_page_preview: true });
      expect(staged?.body).not.toHaveProperty("link_preview_options");
      expect(String(staged?.body.text)).toContain("HARGA TOP UP GAME HARI INI");
      const forward = calls.find((c) => c.url === "https://proxy.example.test/tgu/forward");
      expect(forward?.body).toMatchObject({ fromChatId: "-1001234567890", messageId: 55, toChatId: "-1009876543210" });
      expect(String(forward?.body.idempotencyKey)).toContain("2026-11-29:games");
      const edit = calls.find((c) => c.url.endsWith("/editMessageReplyMarkup"));
      expect(edit?.body).toMatchObject({ chat_id: "-1009876543210", message_id: 4242 });
      expect(JSON.stringify(edit?.body.reply_markup)).toContain("Top Up di Bot");
      expect(calls.some((c) => c.url.endsWith("/sendPhoto"))).toBe(false);

      const last = JSON.parse((fx.sql.prepare("SELECT value FROM store_settings WHERE key='telegram_channel_last_delivery'").get() as { value: string }).value);
      expect(last).toMatchObject({ slot: "games", businessDate: "2026-11-29", via: "userbot", state: "sent", buttons: "attached" });
    } finally { fx.close(); }
  });

  it("Pedia without userbot falls back to a single text-only bot message with the buttons (no banner photo)", async () => {
    const { fx, db } = setup();
    try {
      await enqueueDueGamesPediaPromo(db, AT_15, loaders());
      const calls = stubTelegram({ userbot: false });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(AT_15);
      expect(await processBroadcasts(db, 8, 20_000)).toMatchObject({ sent: 1, failed: 0 });
      expect(calls.filter((c) => c.url.endsWith("/sendPhoto"))).toHaveLength(0);
      const sends = calls.filter((c) => c.url.endsWith("/sendMessage"));
      expect(sends).toHaveLength(1);
      expect(sends[0].body).toMatchObject({ chat_id: "@axvaratech", parse_mode: "HTML", disable_web_page_preview: true });
      expect(JSON.stringify(sends[0].body.reply_markup)).toContain("Order di Bot");
      const last = JSON.parse((fx.sql.prepare("SELECT value FROM store_settings WHERE key='telegram_channel_last_delivery'").get() as { value: string }).value);
      expect(last).toMatchObject({ slot: "pedia", via: "bot", state: "sent" });
    } finally { fx.close(); }
  });

  it("a promo that is not delivered by its expiry (15.00 / 17.00 WIB) is skipped instead of sent late", async () => {
    const { fx, db } = setup();
    try {
      await enqueueDueGamesPediaPromo(db, AT_13, loaders());
      const calls = stubTelegram({ userbot: false });
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-29T08:01:00Z")); // 15.01 WIB
      const res = await processBroadcasts(db, 8, 20_000);
      expect(res).toMatchObject({ sent: 0 });
      expect(res.skipped).toBeGreaterThanOrEqual(1);
      expect(calls).toHaveLength(0);
    } finally { fx.close(); }
  });
});

describe("Games/Pedia daily channel promo — cron promo job wiring", () => {
  it("runs the Games promo scan only inside the window and reports the skip reason", async () => {
    const { fx, db } = setup();
    try {
      vi.stubEnv("GAMES_SK_ENABLED", "false"); // gerbang tutup → data kosong → skip tercatat
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, result: {} })));
      const { run } = await import("@/lib/cron/lite/jobs/promo");
      const ctx = (now: Date) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        return { job: "promo", db, deadline: Date.now() + 30_000, result: {}, failedCore: [] } as never;
      };
      const outside = await run(ctx(new Date("2026-11-29T05:05:00Z")));
      expect(outside).not.toHaveProperty("games_pedia");
      const inside = await run(ctx(AT_13));
      expect(inside.games_pedia).toMatchObject({ slot: "games", enqueued: 0, skipped: "no_data", reason: "games_no_live_data" });
      expect(count(fx, "broadcast_campaigns")).toBe(0);
    } finally { fx.close(); }
  });
});
