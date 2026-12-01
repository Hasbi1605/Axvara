// Share promo ke grup Telegram — migrasi 0174, klasifikasi respons userbot dan tick
// cron (discover -> kirim -> cek hapus). Fixture D1: SQLite nyata dari drizzle/schema.sql;
// batas jaringan (fetch proxy userbot + Bot API) dimock.
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createBudgetedDatabase, createDatabaseAccess } from "@/lib/db-access";
import { TELEGRAM_PROMO_TEMPLATE_ID } from "@/lib/broadcasts/model";
import { promoCampaignId } from "@/lib/telegram/promo-broadcast";
import { gamesPediaCampaignId } from "@/lib/telegram/promo-games-pedia-slot";
import {
  classifyGroupCheckResponse,
  classifyGroupForwardResponse,
  textVariantFor,
} from "@/lib/telegram/group-promo/classify";
import {
  GROUP_PROMO_CONFIG_KEY,
  GROUP_PROMO_LAST_SENT_KEY,
  GROUP_PROMO_PAUSE_KEY,
  groupIdempotencyKey,
  parseGroupPromoConfig,
  parseGroupPromoPause,
} from "@/lib/telegram/group-promo/config";
import { runGroupPromoTick } from "@/lib/telegram/group-promo/tick";

const send = vi.hoisted(() => vi.fn());
const getChatMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: send,
  getChat: getChatMock,
  sendPhoto: vi.fn(async () => ({ ok: true })),
  editMessageReplyMarkup: vi.fn(async () => ({ ok: true })),
}));

const STAGING = "-1001234567890";
const CHANNEL = "-1009876543210";
const ADMIN_CHAT = "-1005555555555";
const T0 = new Date("2026-11-29T03:05:00Z"); // 10.05 WIB, slot pagi
const DATE = "2026-11-29";
const MIN = 60_000;
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("classifyGroupForwardResponse", () => {
  const c = (status: number, body: unknown, variant: "forward" | "text" | "en" | "en_text" = "forward") =>
    classifyGroupForwardResponse(status, body, variant);

  it("maps userbot proxy responses to actions", () => {
    expect(c(200, { ok: true, messageId: 77 })).toEqual({ kind: "sent", messageId: "77" });
    expect(c(200, { ok: true })).toEqual({ kind: "unknown", reason: "missing_message_id" });
    for (const rpc of ["CHAT_SEND_WEBPAGE_FORBIDDEN", "CHAT_SEND_MEDIA_FORBIDDEN", "CHAT_SEND_PHOTOS_FORBIDDEN", "CHAT_SEND_INLINE_FORBIDDEN"]) {
      expect(c(409, { rpc })).toEqual({ kind: "switch_to_text", rpc });
      expect(c(409, { rpc }, "en")).toEqual({ kind: "switch_to_text", rpc });
      // Sudah varian teks: bukan alasan beralih lagi -> kegagalan lunak.
      expect(c(409, { rpc }, "text")).toEqual({ kind: "soft_fail", rpc });
    }
    expect(c(409, { rpc: "SLOWMODE_WAIT", retryAfter: 12 })).toEqual({ kind: "slowmode", retryAfter: 12 });
    expect(c(409, { rpc: "SLOWMODE_WAIT" })).toEqual({ kind: "slowmode", retryAfter: 60 });
    expect(c(409, { rpc: "FLOOD_WAIT", retryAfter: 4000 })).toEqual({ kind: "flood_wait", retryAfter: 4000 });
    expect(c(409, { rpc: "PEER_FLOOD" })).toEqual({ kind: "peer_flood" });
    for (const rpc of ["CHAT_WRITE_FORBIDDEN", "USER_BANNED_IN_CHANNEL", "CHANNEL_PRIVATE", "CHAT_ADMIN_REQUIRED", "USER_NOT_PARTICIPANT",
      "CHANNEL_INVALID", "CHAT_RESTRICTED", "CHAT_GUEST_SEND_FORBIDDEN", "CHAT_SEND_PLAIN_FORBIDDEN", "ALLOW_PAYMENT_REQUIRED", "TOPIC_CLOSED"]) {
      expect(c(409, { rpc })).toEqual({ kind: "disable_group", reason: rpc });
    }
    for (const rpc of ["BALANCE_TOO_LOW", "STARS_BALANCE_TOO_LOW", "BOT_STARS_NOT_ENOUGH"]) {
      expect(c(409, { rpc })).toEqual({ kind: "stars_balance_low", rpc });
    }
    expect(c(409, { rpc: "MESSAGE_TOO_LONG" })).toEqual({ kind: "soft_fail", rpc: "MESSAGE_TOO_LONG" });
    // Userbot lama: nama generik gramjs "FLOOD" (slow mode/flood wait) = tunda, bukan gagal.
    expect(c(409, { rpc: "FLOOD", retryAfter: 9 })).toEqual({ kind: "slowmode", retryAfter: 9 });
    expect(c(409, { rpc: "FLOOD" })).toEqual({ kind: "slowmode", retryAfter: 60 });
    expect(c(409, { rpc: "FLOOD", retryAfter: 900 })).toEqual({ kind: "flood_wait", retryAfter: 900 });
    expect(c(409, {})).toEqual({ kind: "soft_fail", rpc: "telegram_rejected" });
    expect(c(429, { error: "rate_limited", retryAfter: 20 })).toEqual({ kind: "rate_limited", retryAfter: 20 });
    expect(c(429, { error: "group_paused", retryAfter: 3600 })).toEqual({ kind: "group_paused", retryAfter: 3600 });
    expect(c(403, { error: "forbidden_chat" })).toEqual({ kind: "forbidden_chat" });
    expect(c(503, { error: "userbot_not_ready" })).toEqual({ kind: "retry_later", seconds: 300, reason: "userbot_not_ready" });
    expect(c(400, { error: "invalid_request" })).toEqual({ kind: "failed", reason: "invalid_request" });
    expect(c(502, { error: "outcome_unknown" })).toEqual({ kind: "unknown", reason: "outcome_unknown" });
    expect(c(500, null)).toEqual({ kind: "unknown", reason: "proxy_500" });
    expect(c(404, null)).toMatchObject({ kind: "retry_later", reason: "proxy_404" });
  });

  it("maps check responses and variants", () => {
    expect(classifyGroupCheckResponse(200, { ok: true, exists: true })).toEqual({ kind: "exists" });
    expect(classifyGroupCheckResponse(200, { ok: true, exists: false })).toEqual({ kind: "deleted" });
    expect(classifyGroupCheckResponse(409, { rpc: "CHANNEL_PRIVATE" })).toEqual({ kind: "error" });
    expect(classifyGroupCheckResponse(200, { ok: true })).toEqual({ kind: "error" });
    expect(textVariantFor("forward")).toBe("text");
    expect(textVariantFor("en")).toBe("en_text");
    expect(textVariantFor("text")).toBe("text");
    expect(groupIdempotencyKey(DATE, "morning", 7, "en_text")).toBe("grp:2026-11-29:morning:7:en_text");
    expect(groupIdempotencyKey("a b/c", "x", 1, "forward")).toBe("grp:abc:x:1:forward");
    expect(groupIdempotencyKey(DATE, "morning", 7, "x".repeat(300)).length).toBe(128);
  });

  it("parses config/pause defensively", () => {
    expect(parseGroupPromoConfig(null)).toEqual({ enabled: true, slots: { morning: true, games: true, pedia: true, evening: true }, minGapSec: 60, dailyStarsCap: 8 });
    expect(parseGroupPromoConfig("{bad")).toMatchObject({ enabled: true });
    expect(parseGroupPromoConfig(JSON.stringify({ enabled: false, slots: { pedia: false }, minGapSec: 5 })))
      .toEqual({ enabled: false, slots: { morning: true, games: true, pedia: false, evening: true }, minGapSec: 30, dailyStarsCap: 8 });
    expect(parseGroupPromoConfig(JSON.stringify({ dailyStarsCap: 500 })).dailyStarsCap).toBe(100);
    expect(parseGroupPromoConfig(JSON.stringify({ dailyStarsCap: 0 })).dailyStarsCap).toBe(0);
    expect(parseGroupPromoConfig(JSON.stringify({ dailyStarsCap: "x" })).dailyStarsCap).toBe(8);
    expect(parseGroupPromoPause('{"until":"2026-11-30T00:00:00Z","reason":"flood wait!"}')).toEqual({ until: "2026-11-30T00:00:00.000Z", reason: "flood wait" });
    expect(parseGroupPromoPause('{"until":"nope"}')).toBeNull();
    expect(parseGroupPromoPause(null)).toBeNull();
  });
});

describe("migration 0174", () => {
  it("seeds 39 groups (36 enabled) and the default config idempotently", () => {
    const fx = createD1Fixture();
    try {
      const sql = fs.readFileSync("drizzle/migrations/0174_telegram_group_promo.sql", "utf8");
      fx.sql.exec(sql);
      fx.sql.exec(sql); // aman diulang
      const count = fx.sql.prepare(`SELECT COUNT(*) AS n, SUM(enabled) AS e FROM telegram_promo_groups`).get() as { n: number; e: number };
      expect(count).toEqual({ n: 39, e: 36 });
      expect(fx.sql.prepare(`SELECT mode, enabled, notes FROM telegram_promo_groups WHERE chat_id='-1003964040672'`).get())
        .toEqual({ mode: "en", enabled: 1, notes: "slowmode 5s" });
      expect(fx.sql.prepare(`SELECT enabled FROM telegram_promo_groups WHERE chat_id='-1001915142805'`).get()).toEqual({ enabled: 0 });
      const modes = fx.sql.prepare(`SELECT mode, COUNT(*) AS n FROM telegram_promo_groups GROUP BY mode ORDER BY mode`).all() as { mode: string; n: number }[];
      expect(Object.fromEntries(modes.map((m) => [m.mode, m.n]))).toMatchObject({ forward: expect.any(Number), text: expect.any(Number), en: expect.any(Number), en_text: 1 });
      expect(parseGroupPromoConfig((fx.sql.prepare(`SELECT value FROM store_settings WHERE key=?`).get(GROUP_PROMO_CONFIG_KEY) as { value: string }).value))
        .toMatchObject({ enabled: true, minGapSec: 60 });
      expect(() => fx.sql.prepare(`INSERT INTO telegram_promo_groups(chat_id,title,mode,created_at,updated_at) VALUES('12345','x','forward','a','b')`).run()).toThrow();
      expect(() => fx.sql.prepare(`INSERT INTO telegram_promo_groups(chat_id,title,mode,created_at,updated_at) VALUES('-100999','x','bogus','a','b')`).run()).toThrow();
    } finally { fx.close(); }
  });
});

describe("migration 0175", () => {
  it("adds paid_stars (default 0, 0-10) and prices Gemini GPT Upgrade at 2 Stars while keeping it disabled", () => {
    const fx = createD1Fixture();
    try {
      fx.sql.exec("DROP TABLE telegram_promo_group_deliveries; DROP TABLE telegram_promo_groups;");
      fx.sql.exec(fs.readFileSync("drizzle/migrations/0174_telegram_group_promo.sql", "utf8").replace(/CREATE TABLE IF NOT EXISTS telegram_promo_group_sources[\s\S]*?\);\n/, ""));
      fx.sql.prepare(`UPDATE telegram_promo_groups SET enabled=0, disabled_reason='ALLOW_PAYMENT_REQUIRED', consecutive_failures=2 WHERE chat_id='-1003812308476'`).run();
      fx.sql.exec(fs.readFileSync("drizzle/migrations/0175_telegram_group_promo_paid_stars.sql", "utf8"));
      expect(fx.sql.prepare(`SELECT paid_stars, enabled, disabled_reason, consecutive_failures FROM telegram_promo_groups WHERE chat_id='-1003812308476'`).get())
        .toEqual({ paid_stars: 2, enabled: 0, disabled_reason: 'ALLOW_PAYMENT_REQUIRED', consecutive_failures: 0 });
      expect(fx.sql.prepare(`SELECT COUNT(*) AS n FROM telegram_promo_groups WHERE paid_stars=0`).get()).toEqual({ n: 38 });
      expect(() => fx.sql.prepare(`UPDATE telegram_promo_groups SET paid_stars=11 WHERE id=1`).run()).toThrow();
    } finally { fx.close(); }
  });
});

describe("migration 0176", () => {
  it("adds cta_channel (default 1, 0/1 only), nc staging columns and turns it off for harmegiddo1", () => {
    const fx = createD1Fixture();
    try {
      fx.sql.exec("ALTER TABLE telegram_promo_groups DROP COLUMN cta_channel; ALTER TABLE telegram_promo_groups DROP COLUMN custom_emoji; ALTER TABLE telegram_promo_group_sources DROP COLUMN staging_extra;");
      fx.sql.exec(`INSERT INTO telegram_promo_groups(chat_id,username,title,mode,created_at,updated_at) VALUES('-1001','harmegiddo1','H','text','a','b'),('-1002','other','O','text','a','b'),('-1003','lpmshinobu','L','text','a','b')`);
      fx.sql.exec(fs.readFileSync("drizzle/migrations/0176_telegram_group_promo_cta_channel.sql", "utf8"));
      const rows = fx.sql.prepare(`SELECT username, cta_channel, custom_emoji FROM telegram_promo_groups`).all() as { username: string | null; cta_channel: number; custom_emoji: number }[];
      expect(rows.filter((r) => r.cta_channel === 0).map((r) => r.username)).toEqual(["harmegiddo1"]);
      expect(rows.filter((r) => r.custom_emoji === 0).map((r) => r.username)).toEqual(["lpmshinobu"]);
      expect(rows).toHaveLength(3);
      expect(() => fx.sql.prepare(`UPDATE telegram_promo_groups SET custom_emoji=2 WHERE chat_id='-1001'`).run()).toThrow();
      expect(() => fx.sql.prepare(`UPDATE telegram_promo_groups SET cta_channel=2 WHERE chat_id='-1001'`).run()).toThrow();
      expect(fx.sql.prepare(`SELECT staging_extra FROM telegram_promo_group_sources LIMIT 1`).all()).toEqual([]);
    } finally { fx.close(); }
  });
});

describe("runGroupPromoTick", () => {
  let fx: ReturnType<typeof createD1Fixture>;
  let proxy: Mock<(url: string, init: RequestInit) => Promise<Response>>;
  let proxyReply: (body: Record<string, unknown>) => { status: number; body: unknown } | Error;
  const db = () => createDatabaseAccess(fx.db);
  const run = (now: Date = T0, random = () => 0) => runGroupPromoTick(db(), now, { random });
  const proxyBodies = () => proxy.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string) as Record<string, unknown>);
  const adminAlerts = () => send.mock.calls.map((c) => c[0] as { chat_id: string; text: string }).filter((p) => p.chat_id === ADMIN_CHAT).map((p) => p.text);
  const stagingSends = () => send.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((p) => p.chat_id === STAGING);

  const setting = (key: string, value: string) => fx.sql.prepare(
    `INSERT INTO store_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
  ).run(key, value);
  const getSetting = (key: string) => (fx.sql.prepare(`SELECT value FROM store_settings WHERE key=?`).get(key) as { value: string } | undefined)?.value;
  let nextChat = 1000000;
  const group = (title: string, mode = "forward", extra: Partial<{ enabled: number; failures: number; deleted: number }> = {}) => {
    const chat = `-100${nextChat++}`;
    const r = fx.sql.prepare(
      `INSERT INTO telegram_promo_groups(chat_id,username,title,mode,enabled,consecutive_failures,deleted_count,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(chat, title.toLowerCase().replace(/\W/g, "x").padEnd(6, "x"), title, mode, extra.enabled ?? 1, extra.failures ?? 0, extra.deleted ?? 0, "2026-11-29T00:00:00.000Z", "2026-11-29T00:00:00.000Z");
    return { id: Number(r.lastInsertRowid), chat };
  };
  const seedChannelPost = (opts: {
    slot?: "morning" | "evening" | "games" | "pedia"; date?: string; html?: string; progress?: Record<string, unknown> | null;
    status?: string; updatedAt?: string; bannerMode?: "link_preview" | "none"; template?: string; destination?: string;
  } = {}) => {
    const slot = opts.slot ?? "morning";
    const date = opts.date ?? DATE;
    const id = slot === "morning" || slot === "evening" ? promoCampaignId(date, slot) : gamesPediaCampaignId(date, slot);
    const html = opts.html ?? '🔥 <b>PRODUK AXVARA READY PAGI INI</b>\n✅ Netflix Premium — Rp20.500\n\n🌐 <b>Order melalui Website:</b> https://axvara.tech';
    const snapshot = {
      name: "Promo", title: "Promo", body: "", cta_label: "", cta_url: "",
      promo: {
        kind: "telegram_promo", businessDate: date, slot, bannerUrl: "https://axvara.tech/banners/ready-promo.jpg",
        bannerMode: opts.bannerMode ?? "link_preview", captionHtml: "", messagesHtml: ["DM"], channelMessagesHtml: [html, "chunk-2"], expiresAt: `${date}T12:00:00+07:00`,
      },
    };
    fx.sql.prepare(`INSERT OR IGNORE INTO broadcast_templates(id,name,title,body,cta_label,cta_url,archived) VALUES(?, 'p','p','p','','',1)`)
      .run(opts.template ?? TELEGRAM_PROMO_TEMPLATE_ID);
    if (fx.sql.prepare(`SELECT 1 AS x FROM broadcast_campaigns WHERE id=?`).get(id)) return id;
    fx.sql.prepare(`INSERT INTO broadcast_campaigns(id,fingerprint,template_id,template_revision,snapshot_json,channels_json,status,created_by,created_at) VALUES(?,?,?,1,?,?, 'queued','cron:promo',?)`)
      .run(id, `fp-${id}`, opts.template ?? TELEGRAM_PROMO_TEMPLATE_ID, JSON.stringify(snapshot), '["telegram_channel"]', T0.toISOString());
    const progress = opts.progress === null ? null : JSON.stringify(opts.progress ?? { photoId: null, sentChunks: 1, lastMessageId: "555", channelChatId: CHANNEL, stagingMessageId: "9", channelMessageId: "555" });
    fx.sql.prepare(`INSERT INTO broadcast_deliveries(campaign_id,channel,recipient_id,destination,status,provider_id,updated_at) VALUES(?, 'telegram_channel','channel',?,?,?,?)`)
      .run(id, opts.destination ?? "@axvaratech", opts.status ?? "sent", progress, opts.updatedAt ?? T0.toISOString());
    return id;
  };
  const deliveries = () => fx.sql.prepare(`SELECT d.*, g.title FROM telegram_promo_group_deliveries d JOIN telegram_promo_groups g ON g.id=d.group_id ORDER BY d.id`).all() as Record<string, unknown>[];
  const delivery = (groupId: number) => fx.sql.prepare(`SELECT * FROM telegram_promo_group_deliveries WHERE group_id=?`).get(groupId) as Record<string, unknown> | undefined;
  const grp = (id: number) => fx.sql.prepare(`SELECT * FROM telegram_promo_groups WHERE id=?`).get(id) as Record<string, unknown>;
  const source = (slot = "morning") => fx.sql.prepare(`SELECT * FROM telegram_promo_group_sources WHERE business_date=? AND slot=?`).get(DATE, slot) as Record<string, unknown> | undefined;
  const seedFx = (effectiveAt = new Date(T0.getTime() - 3_600_000).toISOString()) =>
    fx.sql.prepare(
      `INSERT INTO crypto_market_snapshot(id,fx_rate_text,fx_source,fx_effective_at) VALUES(1,'16000','nowpayments-estimate',?)
       ON CONFLICT(id) DO UPDATE SET fx_rate_text=excluded.fx_rate_text, fx_effective_at=excluded.fx_effective_at`,
    ).run(effectiveAt);
  const markSent = (deliveryId: number, ageMs: number, extra: { checked?: boolean; messageId?: string } = {}) =>
    fx.sql.prepare(`UPDATE telegram_promo_group_deliveries SET status='sent', message_id=?, sent_at=?, checked_at=? WHERE id=?`)
      .run(extra.messageId ?? "321", new Date(T0.getTime() - ageMs).toISOString(), extra.checked ? T0.toISOString() : null, deliveryId);

  beforeEach(() => {
    vi.clearAllMocks();
    nextChat = 1000000;
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot-token");
    vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", ADMIN_CHAT);
    vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_PROMO_STAGING_CHAT_ID", STAGING);
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example.test");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "proxy-secret-token");
    send.mockReset();
    let staged = 900;
    send.mockImplementation(async (p: { chat_id: string }) => ({ ok: true, result: { message_id: p.chat_id === STAGING ? ++staged : 1 } }));
    getChatMock.mockReset();
    getChatMock.mockResolvedValue({ ok: true, result: { id: Number(CHANNEL), type: "channel" } });
    proxyReply = () => ({ status: 200, body: { ok: true, messageId: 4242, replay: false } });
    proxy = vi.fn(async (_url: string, init: RequestInit) => {
      const out = proxyReply(JSON.parse(init.body as string));
      if (out instanceof Error) throw out;
      return new Response(JSON.stringify(out.body), { status: out.status });
    });
    vi.stubGlobal("fetch", proxy);
    fx = createD1Fixture();
  });
  afterEach(() => { fx.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("gates: no userbot config, disabled config, no D1", async () => {
    vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "false");
    group("A");
    seedChannelPost();
    fx.control.queries = 0;
    expect(await run()).toEqual({ skipped: "no_userbot" });
    expect(fx.control.queries).toBe(0);
    vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "true");
    setting(GROUP_PROMO_CONFIG_KEY, JSON.stringify({ enabled: false, slots: {}, minGapSec: 60 }));
    expect(await run()).toEqual({ skipped: "disabled" });
    expect(proxy).not.toHaveBeenCalled();
    expect(source()).toBeUndefined();
    expect(await runGroupPromoTick({ ...createDatabaseAccess(null), getD1: () => null } as never, T0)).toEqual({ skipped: "no_d1" });
  });

  describe("paid Stars groups", () => {
    const paid = (title: string, stars: number) => {
      const g = group(title);
      fx.sql.prepare(`UPDATE telegram_promo_groups SET paid_stars=? WHERE id=?`).run(stars, g.id);
      return g;
    };
    const spent = () => JSON.parse(getSetting("telegram_group_promo_stars_spent") ?? "null");

    it("sends allowPaidStars only for paid groups and counts the spend on success", async () => {
      const a = paid("Alpha", 2);
      seedChannelPost();
      await run();
      expect(proxyBodies()[0]).toMatchObject({ op: "group_forward", allowPaidStars: 2 });
      expect(delivery(a.id)).toMatchObject({ status: "sent" });
      expect(spent()).toEqual({ date: DATE, stars: 2 });
    });

    it("unpaid groups send no allowPaidStars and record no spend", async () => {
      group("Free");
      seedChannelPost();
      await run();
      expect(proxyBodies()[0]).not.toHaveProperty("allowPaidStars");
      expect(getSetting("telegram_group_promo_stars_spent")).toBeUndefined();
    });

    it("skips with stars_cap_reached when spend + price exceeds the daily cap (no fetch)", async () => {
      const a = paid("Alpha", 2);
      seedChannelPost();
      setting("telegram_group_promo_stars_spent", JSON.stringify({ date: DATE, stars: 7 }));
      expect(await run()).toMatchObject({ send: "stars_cap_reached" });
      expect(proxy).not.toHaveBeenCalled();
      expect(delivery(a.id)).toMatchObject({ status: "skipped", error: "stars_cap_reached" });
      expect(spent()).toEqual({ date: DATE, stars: 7 });
    });

    it("spend from a previous WIB date does not count; cap 0 blocks all paid sends", async () => {
      const a = paid("Alpha", 2);
      const b = paid("Beta", 1);
      seedChannelPost();
      setting("telegram_group_promo_stars_spent", JSON.stringify({ date: "2026-11-28", stars: 8 }));
      await run();
      expect(delivery(a.id)).toMatchObject({ status: "sent" });
      expect(spent()).toEqual({ date: DATE, stars: 2 });
      setting(GROUP_PROMO_CONFIG_KEY, JSON.stringify({ enabled: true, slots: {}, minGapSec: 30, dailyStarsCap: 0 }));
      await run(at(2 * MIN));
      expect(delivery(b.id)).toMatchObject({ status: "skipped", error: "stars_cap_reached" });
    });

    it("counts spend on unknown outcomes but not on definite rejections", async () => {
      const a = paid("Alpha", 2);
      const b = paid("Beta", 3);
      const c = paid("Gamma", 1);
      seedChannelPost();
      proxyReply = () => ({ status: 502, body: { error: "outcome_unknown" } });
      await run();
      expect(delivery(a.id)).toMatchObject({ status: "unknown" });
      expect(spent()).toEqual({ date: DATE, stars: 2 });
      proxyReply = () => ({ status: 409, body: { rpc: "MESSAGE_TOO_LONG" } });
      await run(at(2 * MIN));
      expect(delivery(b.id)).toMatchObject({ status: "failed" });
      proxyReply = () => ({ status: 400, body: { error: "invalid_request" } });
      await run(at(4 * MIN));
      expect(delivery(c.id)).toMatchObject({ status: "failed" });
      expect(spent()).toEqual({ date: DATE, stars: 2 });
    });

    it("BALANCE rpc fails the delivery, disables the group as STARS_BALANCE_LOW and alerts without spend", async () => {
      const a = paid("Alpha", 2);
      seedChannelPost();
      proxyReply = () => ({ status: 409, body: { rpc: "BALANCE_TOO_LOW" } });
      await run();
      expect(delivery(a.id)).toMatchObject({ status: "failed", error: "STARS_BALANCE_LOW" });
      expect(grp(a.id)).toMatchObject({ enabled: 0, disabled_reason: "STARS_BALANCE_LOW" });
      expect(adminAlerts()).toEqual([expect.stringContaining("Saldo Stars Axvara Support habis/kurang")]);
      expect(adminAlerts()[0]).toContain("Alpha");
      expect(getSetting("telegram_group_promo_stars_spent")).toBeUndefined();
    });

    it("ALLOW_PAYMENT_REQUIRED on a paid group disables it with a price-above-allowance alert", async () => {
      const a = paid("Alpha", 2);
      seedChannelPost();
      proxyReply = () => ({ status: 409, body: { rpc: "ALLOW_PAYMENT_REQUIRED" } });
      await run();
      expect(grp(a.id)).toMatchObject({ enabled: 0, disabled_reason: "ALLOW_PAYMENT_REQUIRED" });
      expect(adminAlerts()[0]).toContain("melebihi");
      expect(spent()).toBeNull();
    });
  });

  it("discovers the slot post, queues enabled groups with their mode, and forwards the oldest from the channel", async () => {
    const a = group("Alpha", "forward");
    const b = group("Beta", "text");
    group("Gamma Off", "forward", { enabled: 0 });
    seedChannelPost();
    const out = await run();
    expect(out).toMatchObject({ discovered: "morning:queued", send: "sent", check: "idle" });
    expect(source()).toMatchObject({
      channel_chat_id: CHANNEL, channel_message_id: "555", campaign_id: promoCampaignId(DATE, "morning"),
      banner_url: "https://axvara.tech/banners/ready-promo.jpg", en_status: "pending",
    });
    expect(String(source()!.channel_html)).toContain("PRODUK AXVARA READY PAGI INI");
    expect(String(source()!.channel_html)).not.toBe("chunk-2");
    expect(deliveries().map((d) => [d.group_id, d.variant])).toEqual([[a.id, "forward"], [b.id, "text"]]);

    expect(proxy).toHaveBeenCalledTimes(1);
    const [url, init] = proxy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://proxy.example.test/tgu/forward");
    expect((init.headers as Record<string, string>)["x-proxy-token"]).toBe("proxy-secret-token");
    expect(proxyBodies()[0]).toEqual({
      op: "group_forward", fromChatId: CHANNEL, messageId: 555, toChatId: a.chat,
      idempotencyKey: `grp:${DATE}:morning:${a.id}:forward`, dropAuthor: false,
    });
    expect(delivery(a.id)).toMatchObject({ status: "sent", message_id: "4242", attempts: 1, error: null });
    expect(delivery(a.id)!.sent_at).toBe(T0.toISOString());
    expect(grp(a.id)).toMatchObject({ last_status: "sent", last_sent_at: T0.toISOString(), consecutive_failures: 0 });
    expect(delivery(b.id)).toMatchObject({ status: "pending" });
    expect(getSetting(GROUP_PROMO_LAST_SENT_KEY)).toBe(T0.toISOString());
    expect(getChatMock).not.toHaveBeenCalled();
    expect(JSON.stringify(proxyBodies())).not.toContain("proxy-secret-token");
  });

  it("skips send and check when the cron step deadline is too close", async () => {
    const a = group("Alpha");
    seedChannelPost();
    const out = await runGroupPromoTick(db(), T0, { random: () => 0, deadline: Date.now() + 5_000 });
    expect(out).toMatchObject({ send: "no_time", check: "no_time" });
    expect(proxy).not.toHaveBeenCalled();
    expect(delivery(a.id)).toMatchObject({ status: "pending" });
  });

  it("paces sends (minGap + jitter) and discovers a slot only once", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    await run();
    expect(await run(at(30_000))).toMatchObject({ send: "paced" });
    expect(await run(at(59_000), () => 0)).toMatchObject({ send: "paced" });
    // Jitter acak 29 dtk menambah jeda: 60 + 29 dtk belum cukup.
    expect(await run(at(80_000), () => 0.99)).toMatchObject({ send: "paced" });
    expect(proxy).toHaveBeenCalledTimes(1);
    const out = await run(at(61_000), () => 0);
    expect(out).toMatchObject({ send: "sent" });
    expect(out.discovered).toBeUndefined();
    expect(delivery(b.id)).toMatchObject({ status: "sent" });
    expect(delivery(a.id)).toMatchObject({ status: "sent" });
    expect((fx.sql.prepare(`SELECT COUNT(*) AS n FROM telegram_promo_group_sources`).get() as { n: number }).n).toBe(1);
    expect(await run(at(5 * MIN))).toMatchObject({ send: "idle" });
  });

  it("honours a custom minGapSec", async () => {
    group("Alpha"); group("Beta");
    setting(GROUP_PROMO_CONFIG_KEY, JSON.stringify({ enabled: true, slots: { morning: true, games: true, pedia: true, evening: true }, minGapSec: 300 }));
    seedChannelPost();
    await run();
    expect(await run(at(4 * MIN))).toMatchObject({ send: "paced" });
    expect(await run(at(5 * MIN + 1000))).toMatchObject({ send: "sent" });
  });

  it("text variant: stages the stripped ID text once, forwards from staging with dropAuthor", async () => {
    const a = group("Alpha", "text");
    const b = group("Beta", "text");
    seedChannelPost({ html: '<b>PROMO</b>\nOrder <a href="https://t.me/Axvara_bot">di bot</a> https://axvara.tech' });
    await run();
    await run(at(2 * MIN));
    const staged = stagingSends();
    expect(staged).toHaveLength(1);
    expect(staged[0]).toMatchObject({ chat_id: STAGING, parse_mode: "HTML", disable_web_page_preview: true });
    expect(staged[0].link_preview_options).toBeUndefined();
    expect(String(staged[0].text)).toContain("Order di bot");
    expect(String(staged[0].text)).not.toMatch(/<a\b|https?:\/\//);
    expect(String(staged[0].text).endsWith("🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech")).toBe(true);
    expect(source()).toMatchObject({ staging_text_id: "901" });
    expect(proxyBodies().map((p) => [p.fromChatId, p.messageId, p.dropAuthor, p.toChatId])).toEqual([
      [STAGING, 901, true, a.chat], [STAGING, 901, true, b.chat],
    ]);
  });

  it("cta_channel=0 text groups use a separate lazily-created nc staging and distinct idempotency key", async () => {
    const a = group("Alpha", "text");
    const b = group("Beta", "text");
    const c = group("Gamma", "text");
    fx.sql.prepare(`UPDATE telegram_promo_groups SET cta_channel=0 WHERE id IN (?,?)`).run(b.id, c.id);
    seedChannelPost({ html: "<b>PROMO</b>\n✅ Netflix Premium — Rp20.500" });
    await run();
    await run(at(2 * MIN));
    await run(at(4 * MIN));
    const staged = stagingSends();
    expect(staged).toHaveLength(2);
    expect(String(staged[0].text).endsWith("📢 Channel: @axvaratech")).toBe(true);
    expect(String(staged[1].text).endsWith("🛒 Order: @Axvara_bot")).toBe(true);
    expect(String(staged[1].text)).not.toMatch(/channel/i);
    expect(source()).toMatchObject({ staging_text_id: "901", staging_extra: JSON.stringify({ "text:nc": "902" }) });
    const bodies = proxyBodies();
    expect(bodies.map((p) => [p.messageId, p.toChatId])).toEqual([[901, a.chat], [902, b.chat], [902, c.chat]]);
    const keys = bodies.map((p) => String(p.idempotencyKey));
    expect(keys[1]).toContain(":text:nc");
    expect(keys[0]).not.toContain(":nc");
  });

  it("custom_emoji=0 and combined flags stage separate plain-emoji / combined variants, each once", async () => {
    const html = '<tg-emoji emoji-id="5368324170671202286">🔥</tg-emoji> <b>PROMO</b>\n✅ Netflix Premium — Rp20.500';
    const a = group("Alpha", "text");
    const b = group("Beta", "text");
    const c = group("Gamma", "text");
    const d = group("Delta", "text");
    fx.sql.prepare(`UPDATE telegram_promo_groups SET custom_emoji=0 WHERE id IN (?,?)`).run(b.id, d.id);
    fx.sql.prepare(`UPDATE telegram_promo_groups SET cta_channel=0 WHERE id IN (?,?)`).run(c.id, d.id);
    seedChannelPost({ html });
    for (let i = 0; i < 4; i++) await run(at(i * 2 * MIN));
    const texts = stagingSends().map((p) => String(p.text));
    expect(texts).toHaveLength(4);
    expect(texts[0]).toContain("<tg-emoji");
    expect(texts[1]).not.toContain("<tg-emoji");
    expect(texts[1]).toContain("🔥");
    expect(texts[1]).toContain("Channel: @axvaratech");
    expect(texts[2]).toContain("<tg-emoji");
    expect(texts[2]).not.toMatch(/channel/i);
    expect(texts[3]).not.toContain("<tg-emoji");
    expect(texts[3]).not.toMatch(/channel/i);
    expect(JSON.parse(String(source()?.staging_extra))).toEqual({ "text:pe": "902", "text:nc": "903", "text:nc:pe": "904" });
    const keys = proxyBodies().map((p) => String(p.idempotencyKey));
    expect(keys[0]).toMatch(/:text$/);
    expect(keys[1]).toMatch(/:text:pe$/);
    expect(keys[2]).toMatch(/:text:nc$/);
    expect(keys[3]).toMatch(/:text:nc:pe$/);
    expect(new Set(keys).size).toBe(4);
    expect([a.id, b.id, c.id, d.id]).toHaveLength(4);
  });

  it.each(["text", "en_text"])("preserves the %s plain-emoji variant in the Bot API request body", async (variant) => {
    const previous = process.env.TELEGRAM_CUSTOM_EMOJI;
    process.env.TELEGRAM_CUSTOM_EMOJI = "on";
    try {
      const { sendMessage } = await vi.importActual<typeof import("@/lib/telegram/api")>("@/lib/telegram/api");
      send.mockImplementation(sendMessage);
      const animated = group("Animated", variant);
      const plain = group("Plain", variant);
      fx.sql.prepare(`UPDATE telegram_promo_groups SET custom_emoji=0 WHERE id=?`).run(plain.id);
      seedFx();
      seedChannelPost({ html: '\u2063<tg-emoji emoji-id="5368324170671202286">🔥</tg-emoji> <b>PRODUK AXVARA READY PAGI INI</b>\n✅ Netflix Premium — Rp20.500' });
      const payloads: Record<string, unknown>[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/tgu/forward")) return proxy(url, init);
        expect(new URL(url).origin).toBe("https://api.telegram.org");
        expect(url).toMatch(/\/sendMessage$/);
        expect(init.method).toBe("POST");
        payloads.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, result: { message_id: 900 + payloads.length } });
      }));

      expect(await run()).toMatchObject({ send: "sent" });
      expect(await run(at(2 * MIN))).toMatchObject({ send: "sent" });
      expect(payloads).toHaveLength(2);
      expect(payloads[0].text).toMatch(/<tg-emoji\b[^>]*>🛒<\/tg-emoji> Order:/);
      expect(payloads[1].text).not.toMatch(/<tg-emoji|\u2063/);
      expect(payloads[1].text).toContain("🔥");
      expect(payloads[1].text).toContain("🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech");
      if (variant === "en_text") expect(payloads[1].text).toContain("Netflix Premium — $1.28");
      for (const body of payloads) {
        expect(body).toMatchObject({ chat_id: STAGING, parse_mode: "HTML" });
        expect(body).not.toHaveProperty("plainEmoji");
      }
      expect(proxyBodies().map((p) => [p.messageId, p.toChatId])).toEqual([[901, animated.chat], [902, plain.chat]]);
      expect(source()?.staging_extra).toBe(JSON.stringify({ [`${variant}:pe`]: "902" }));
    } finally {
      if (previous === undefined) delete process.env.TELEGRAM_CUSTOM_EMOJI;
      else process.env.TELEGRAM_CUSTOM_EMOJI = previous;
    }
  });

  it("cta_channel=0 en_text group stages a separate no-channel USD message", async () => {
    seedFx();
    group("Alpha", "en_text");
    const b = group("Beta", "en_text");
    fx.sql.prepare(`UPDATE telegram_promo_groups SET cta_channel=0 WHERE id=?`).run(b.id);
    seedChannelPost({ html: "🔥 <b>PRODUK AXVARA READY PAGI INI</b>\n✅ Netflix Premium — Rp20.500" });
    await run();
    await run(at(2 * MIN));
    const [withCh, noCh] = stagingSends();
    expect(String(withCh.text)).toContain("Channel: @axvaratech");
    expect(String(noCh.text)).toContain("$1.28");
    expect(String(noCh.text)).not.toMatch(/channel/i);
    expect(source()).toMatchObject({ staging_en_text_id: "901", staging_extra: JSON.stringify({ "en_text:nc": "902" }) });
    expect(String(proxyBodies()[1].idempotencyKey)).toContain(":en_text:nc");
  });

  it("en / en_text variants: USD staging with banner preview + link CTA, or mentions only", async () => {
    seedFx();
    const a = group("Alpha", "en");
    const b = group("Beta", "en_text");
    seedChannelPost({ html: "🔥 <b>PRODUK AXVARA READY PAGI INI</b>\n✅ Netflix Premium — Rp20.500" });
    await run();
    await run(at(2 * MIN));
    const [en, enText] = stagingSends();
    expect(String(en.text)).toContain("AXVARA PRODUCTS READY THIS MORNING");
    expect(String(en.text)).toContain("Netflix Premium — $1.28");
    expect(String(en.text)).toContain('<a href="https://t.me/Axvara_bot?start=beli">Order via Bot</a>');
    expect(en.link_preview_options).toEqual({ url: "https://axvara.tech/banners/ready-promo.jpg", prefer_large_media: true, show_above_text: true });
    expect(String(enText.text)).toContain("Netflix Premium — $1.28");
    expect(String(enText.text)).not.toMatch(/<a\b|https?:\/\//);
    expect(enText.link_preview_options).toBeUndefined();
    expect(enText.disable_web_page_preview).toBe(true);
    expect(source()).toMatchObject({ staging_en_id: "901", staging_en_text_id: "902", en_status: "ready" });
    expect(proxyBodies().map((p) => [p.messageId, p.dropAuthor, p.toChatId])).toEqual([[901, true, a.chat], [902, true, b.chat]]);
  });

  it("en without banner mode (games/pedia) stages with preview disabled", async () => {
    seedFx();
    group("Alpha", "en");
    seedChannelPost({ slot: "games", bannerMode: "none", html: "🎮 <b>HARGA TOP UP GAME HARI INI</b>\n💎 86 Diamonds — Rp25.300", updatedAt: at(4 * 60 * MIN - 10 * MIN).toISOString() });
    await run(at(4 * 60 * MIN)); // 14.05 WIB: dalam jendela
    const [en] = stagingSends();
    expect(en.link_preview_options).toBeUndefined();
    expect(en.disable_web_page_preview).toBe(true);
    expect(source("games")).toMatchObject({ banner_url: null });
  });

  it("skips EN deliveries (fx_unavailable) but still sends the others when FX is missing or stale", async () => {
    const a = group("Alpha", "en");
    const b = group("Beta", "en_text");
    const c = group("Gamma", "forward");
    fx.sql.prepare(`INSERT INTO crypto_market_snapshot(id,fx_rate_text,fx_source,fx_effective_at) VALUES(1,'16000','nowpayments-estimate',?)`)
      .run(new Date(T0.getTime() - 30 * 3_600_000).toISOString());
    seedChannelPost();
    expect(await run()).toMatchObject({ send: "fx_unavailable" });
    expect(source()).toMatchObject({ en_status: "unavailable" });
    expect(delivery(a.id)).toMatchObject({ status: "skipped", error: "fx_unavailable" });
    expect(delivery(b.id)).toMatchObject({ status: "skipped", error: "fx_unavailable" });
    expect(proxy).not.toHaveBeenCalled();
    expect(stagingSends()).toHaveLength(0);
    expect(await run(at(MIN))).toMatchObject({ send: "sent" });
    expect(delivery(c.id)).toMatchObject({ status: "sent" });
  });

  it("auto-switches forward -> text on CHAT_SEND_WEBPAGE_FORBIDDEN, alerts once, then sends the text variant", async () => {
    const a = group("Link <Ban>", "forward");
    seedChannelPost();
    proxyReply = (body) => body.dropAuthor === false
      ? { status: 409, body: { ok: false, error: "telegram_rejected", rpc: "CHAT_SEND_WEBPAGE_FORBIDDEN" } }
      : { status: 200, body: { ok: true, messageId: 77 } };
    expect(await run()).toMatchObject({ send: "switch_to_text" });
    expect(grp(a.id)).toMatchObject({ mode: "text", auto_switched_at: T0.toISOString(), last_status: "switched" });
    expect(delivery(a.id)).toMatchObject({ status: "pending", variant: "text" });
    expect(adminAlerts()).toHaveLength(1);
    expect(adminAlerts()[0]).toContain("Link &lt;Ban&gt;");
    expect(adminAlerts()[0]).toContain("text");
    expect(await run(at(2 * MIN))).toMatchObject({ send: "sent" });
    expect(proxyBodies()[1]).toMatchObject({ fromChatId: STAGING, dropAuthor: true, idempotencyKey: `grp:${DATE}:morning:${a.id}:text` });
    expect(delivery(a.id)).toMatchObject({ status: "sent", message_id: "77", attempts: 2 });
  });

  it("an en group switches to en_text and its other pending deliveries follow", async () => {
    seedFx();
    const a = group("Alpha", "en");
    seedChannelPost();
    // Antrean slot lain yang masih pending ikut berganti varian.
    seedChannelPost({ slot: "evening" });
    proxyReply = () => ({ status: 409, body: { rpc: "CHAT_SEND_MEDIA_FORBIDDEN" } });
    await run();
    expect(grp(a.id)).toMatchObject({ mode: "en_text" });
    expect(fx.sql.prepare(`SELECT variant FROM telegram_promo_group_deliveries WHERE group_id=?`).all(a.id)).toEqual([{ variant: "en_text" }]);
  });

  it("PEER_FLOOD pauses 24h, keeps the delivery pending and alerts; paused ticks send nothing", async () => {
    const a = group("Alpha");
    group("Beta");
    seedChannelPost();
    proxyReply = () => ({ status: 409, body: { rpc: "PEER_FLOOD" } });
    expect(await run()).toMatchObject({ send: "peer_flood" });
    expect(delivery(a.id)).toMatchObject({ status: "pending", error: "PEER_FLOOD" });
    const pause = parseGroupPromoPause(getSetting(GROUP_PROMO_PAUSE_KEY));
    expect(pause).toMatchObject({ reason: "peer_flood" });
    expect(Date.parse(pause!.until) - T0.getTime()).toBe(24 * 3_600_000);
    expect(adminAlerts()).toHaveLength(1);
    expect(adminAlerts()[0]).toContain("24 jam");
    const out = await run(at(10 * MIN));
    expect(out).toMatchObject({ paused: true });
    expect(out.send).toBeUndefined();
    expect(proxy).toHaveBeenCalledTimes(1);
    // Jeda habis -> lanjut.
    expect(await run(at(24 * 3_600_000 + MIN))).toMatchObject({ expired: expect.any(Number) });
  });

  it("FLOOD_WAIT from one group defers only that group; other groups keep sending", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    proxyReply = (body) => body.toChatId === a.chat
      ? { status: 409, body: { rpc: "FLOOD_WAIT", retryAfter: 120 } }
      : { status: 200, body: { messageId: 7 } };
    await run();
    expect(getSetting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    expect(delivery(a.id)).toMatchObject({ status: "pending", error: "FLOOD_WAIT", next_attempt_at: new Date(T0.getTime() + 125_000).toISOString() });
    expect(grp(a.id)).toMatchObject({ consecutive_failures: 1, last_status: "flood_wait", enabled: 1 });
    expect(await run(at(2 * MIN))).toMatchObject({ send: "sent" });
    expect(delivery(b.id)).toMatchObject({ status: "sent" });
    expect(adminAlerts()).toHaveLength(0);
  });

  it("long FLOOD_WAIT skips that group's slot; repeated FLOOD_WAIT disables the group", async () => {
    const a = group("Alpha");
    seedChannelPost();
    proxyReply = () => ({ status: 409, body: { rpc: "FLOOD_WAIT", retryAfter: 28_800 } });
    fx.sql.prepare(`UPDATE telegram_promo_groups SET consecutive_failures=2 WHERE id=?`).run(a.id);
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "skipped", error: "FLOOD_WAIT" });
    expect(grp(a.id)).toMatchObject({ enabled: 0, disabled_reason: "failures:FLOOD_WAIT" });
    expect(getSetting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    expect(adminAlerts()).toHaveLength(1);
    expect(adminAlerts()[0]).toContain("FLOOD_WAIT 3x");
  });

  it("FLOOD_WAIT on two different groups within 15 minutes pauses all group sharing (account-wide)", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    proxyReply = () => ({ status: 409, body: { rpc: "FLOOD_WAIT", retryAfter: 7200 } });
    await run();
    expect(getSetting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    await run(at(2 * MIN));
    expect(parseGroupPromoPause(getSetting(GROUP_PROMO_PAUSE_KEY))).toMatchObject({ reason: "flood_wait" });
    expect(adminAlerts()).toHaveLength(1);
    expect(adminAlerts()[0]).toContain("2 jam");
    void a; void b;
  });

  it("SLOWMODE_WAIT retries the same delivery after retryAfter + 5s without touching group health", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    proxyReply = (body) => body.toChatId === a.chat ? { status: 409, body: { rpc: "SLOWMODE_WAIT", retryAfter: 10 } } : { status: 200, body: { messageId: 5 } };
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "pending", next_attempt_at: new Date(T0.getTime() + 15_000).toISOString(), error: "SLOWMODE_WAIT" });
    expect(grp(a.id)).toMatchObject({ enabled: 1, consecutive_failures: 0 });
    // Tick berikut: grup B (jatuh tempo lebih dulu) terkirim, A masih menunggu.
    await run(at(61_000));
    expect(delivery(b.id)).toMatchObject({ status: "sent" });
    expect(delivery(a.id)).toMatchObject({ status: "pending" });
    proxyReply = () => ({ status: 200, body: { messageId: 6 } });
    await run(at(125_000));
    expect(delivery(a.id)).toMatchObject({ status: "sent", message_id: "6", attempts: 2 });
  });

  it("disables a group on fatal rpc, skips its other pending work and alerts", async () => {
    const a = group("Alpha");
    seedChannelPost();
    seedChannelPost({ slot: "evening" });
    proxyReply = () => ({ status: 409, body: { rpc: "CHAT_WRITE_FORBIDDEN" } });
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "failed", error: "CHAT_WRITE_FORBIDDEN" });
    expect(grp(a.id)).toMatchObject({ enabled: 0, disabled_reason: "CHAT_WRITE_FORBIDDEN" });
    expect(adminAlerts()).toHaveLength(1);
    expect(adminAlerts()[0]).toContain("CHAT_WRITE_FORBIDDEN");
  });

  it("other 409 errors fail the delivery and disable the group at the 3rd consecutive failure", async () => {
    const a = group("Alpha", "forward", { failures: 1 });
    const b = group("Beta", "forward", { failures: 2 });
    seedChannelPost();
    proxyReply = () => ({ status: 409, body: { rpc: "MESSAGE_ID_INVALID" } });
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "failed", error: "MESSAGE_ID_INVALID" });
    expect(grp(a.id)).toMatchObject({ enabled: 1, consecutive_failures: 2 });
    expect(adminAlerts()).toHaveLength(0);
    await run(at(2 * MIN));
    expect(grp(b.id)).toMatchObject({ enabled: 0, consecutive_failures: 3 });
    expect(adminAlerts()).toHaveLength(1);
  });

  it("429 rate_limited requeues without spending an attempt; group_paused also pauses and alerts", async () => {
    const a = group("Alpha");
    seedChannelPost();
    proxyReply = () => ({ status: 429, body: { ok: false, error: "rate_limited", retryAfter: 20 } });
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "pending", attempts: 0, next_attempt_at: new Date(T0.getTime() + 20_000).toISOString() });
    expect(getSetting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    proxyReply = () => ({ status: 429, body: { ok: false, error: "group_paused", retryAfter: 1800 } });
    await run(at(2 * MIN));
    expect(delivery(a.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(parseGroupPromoPause(getSetting(GROUP_PROMO_PAUSE_KEY))).toMatchObject({ reason: "group_paused", until: new Date(T0.getTime() + 2 * MIN + 1_800_000).toISOString() });
    expect(adminAlerts()).toHaveLength(1);
    await run(at(5 * MIN));
    expect(adminAlerts()).toHaveLength(1); // paused: tidak ada alert/kirim berulang
  });

  it("403 forbidden_chat disables the group; 400 only fails the delivery", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    proxyReply = (body) => body.toChatId === a.chat ? { status: 403, body: { error: "forbidden_chat" } } : { status: 400, body: { error: "invalid_request" } };
    await run();
    expect(grp(a.id)).toMatchObject({ enabled: 0, disabled_reason: "not_allowed_by_userbot" });
    expect(delivery(a.id)).toMatchObject({ status: "failed", error: "forbidden_chat" });
    expect(adminAlerts()).toHaveLength(1);
    await run(at(2 * MIN));
    expect(delivery(b.id)).toMatchObject({ status: "failed", error: "invalid_request" });
    expect(grp(b.id)).toMatchObject({ enabled: 1 });
  });

  it("503 requeues in 5 minutes without spending an attempt", async () => {
    const a = group("Alpha");
    seedChannelPost();
    proxyReply = () => ({ status: 503, body: { error: "userbot_not_ready" } });
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "pending", attempts: 0, next_attempt_at: new Date(T0.getTime() + 5 * MIN).toISOString(), error: "userbot_not_ready" });
    expect(await run(at(2 * MIN))).toMatchObject({ send: "idle" });
    expect(await run(at(5 * MIN))).toMatchObject({ send: "retry_later" });
  });

  it("502 and transport timeouts end as 'unknown' and are never retried automatically", async () => {
    const a = group("Alpha");
    const b = group("Beta");
    seedChannelPost();
    proxyReply = () => ({ status: 502, body: { error: "outcome_unknown" } });
    await run();
    expect(delivery(a.id)).toMatchObject({ status: "unknown", error: "outcome_unknown", attempts: 1 });
    proxyReply = () => Object.assign(new Error("aborted"), { name: "AbortError" });
    await run(at(2 * MIN));
    expect(delivery(b.id)).toMatchObject({ status: "unknown", error: "fetch_timeout" });
    expect(await run(at(10 * MIN))).toMatchObject({ send: "idle" });
    expect(proxy).toHaveBeenCalledTimes(2);
  });

  it("claims a delivery atomically before the network call and marks stale 'sending' rows unknown", async () => {
    const a = group("Alpha");
    seedChannelPost();
    let statusDuringFetch = "";
    proxyReply = () => {
      statusDuringFetch = (fx.sql.prepare(`SELECT status FROM telegram_promo_group_deliveries WHERE group_id=?`).get(a.id) as { status: string }).status;
      return { status: 200, body: { messageId: 1 } };
    };
    await run();
    expect(statusDuringFetch).toBe("sending");
    fx.sql.prepare(`UPDATE telegram_promo_group_deliveries SET status='sending', updated_at=? WHERE group_id=?`).run(new Date(T0.getTime() - 10 * MIN).toISOString(), a.id);
    await run(at(0));
    expect(delivery(a.id)).toMatchObject({ status: "unknown", error: "sending_stale" });
  });

  it("ignores channel posts older than the 2h discover window", async () => {
    group("Alpha");
    seedChannelPost({ updatedAt: new Date(T0.getTime() - 3 * 3_600_000).toISOString() });
    await run();
    expect(source()).toBeUndefined();
    expect(deliveries()).toHaveLength(0);
  });

  it("a newly discovered slot supersedes pending deliveries of an older slot", async () => {
    const a = group("Alpha");
    group("Beta");
    seedChannelPost({ slot: "games", updatedAt: new Date(T0.getTime() - 30 * MIN).toISOString() });
    proxyReply = () => ({ status: 429, body: { error: "rate_limited", retryAfter: 3600 } });
    await run();
    seedChannelPost({ slot: "pedia" });
    await run(at(MIN));
    const rows = deliveries().map((d) => [d.slot, d.status, d.error]);
    expect(rows.filter((r) => r[0] === "games")).toEqual([["games", "skipped", "superseded"], ["games", "skipped", "superseded"]]);
    expect(rows.filter((r) => r[0] === "pedia").every((r) => r[1] === "pending" || r[1] === "sending" || r[1] === "sent")).toBe(true);
    void a;
  });

  it("expires pending deliveries once the source is older than 4 hours", async () => {
    const a = group("Alpha");
    group("Beta");
    seedChannelPost();
    proxyReply = () => ({ status: 429, body: { error: "rate_limited", retryAfter: 3600 * 6 } });
    await run();
    const later = at(4 * 3_600_000 + MIN);
    expect(await run(later)).toMatchObject({ expired: 2 });
    expect(deliveries().map((d) => [d.status, d.error])).toEqual([["skipped", "slot_expired"], ["skipped", "slot_expired"]]);
    expect(await run(at(5 * 3_600_000))).not.toHaveProperty("expired");
    void a;
  });

  it("slot disabled in config: source recorded (no re-discovery) but nothing queued", async () => {
    group("Alpha");
    setting(GROUP_PROMO_CONFIG_KEY, JSON.stringify({ enabled: true, slots: { morning: false, games: true, pedia: true, evening: true }, minGapSec: 60 }));
    seedChannelPost();
    expect(await run()).toMatchObject({ discovered: "morning:slot_off", send: "idle" });
    expect(source()).toBeDefined();
    expect(deliveries()).toHaveLength(0);
    expect(await run(at(MIN))).not.toHaveProperty("discovered");
  });

  it("discover: one source per tick, ignores unsent/other-template/old posts, resolves channel via getChat when missing", async () => {
    group("Alpha");
    seedChannelPost({ slot: "morning", progress: { photoId: null, sentChunks: 1, lastMessageId: "600" } });
    seedChannelPost({ slot: "evening", status: "pending" });
    seedChannelPost({ slot: "games", template: "00000000-0000-4000-8000-0000000000ff" });
    seedChannelPost({ slot: "pedia", updatedAt: new Date(T0.getTime() - 7 * 3_600_000).toISOString() });
    expect(await run()).toMatchObject({ discovered: "morning:queued" });
    expect(getChatMock).toHaveBeenCalledWith("@axvaratech");
    expect(source()).toMatchObject({ channel_chat_id: CHANNEL, channel_message_id: "600" });
    expect((fx.sql.prepare(`SELECT COUNT(*) AS n FROM telegram_promo_group_sources`).get() as { n: number }).n).toBe(1);
    // Hanya post yang benar-benar terkirim di jendela 6 jam yang diambil.
    await run(at(2 * MIN));
    expect((fx.sql.prepare(`SELECT COUNT(*) AS n FROM telegram_promo_group_sources`).get() as { n: number }).n).toBe(1);
  });

  it("discover: missing message id records the source without queueing; failed channel lookup is retried", async () => {
    group("Alpha");
    seedChannelPost({ progress: null });
    expect(await run()).toMatchObject({ discovered: "morning:no_message_id" });
    expect(deliveries()).toHaveLength(0);

    const fx2 = fx;
    fx2.sql.prepare(`DELETE FROM telegram_promo_group_sources`).run();
    fx2.sql.prepare(`UPDATE broadcast_deliveries SET provider_id=?`).run(JSON.stringify({ lastMessageId: "600" }));
    getChatMock.mockResolvedValueOnce({ ok: false });
    expect(await run(at(MIN))).toMatchObject({ discovered: "channel_lookup_failed" });
    expect(source()).toBeUndefined();
    expect(await run(at(2 * MIN))).toMatchObject({ discovered: "morning:queued" });
  });

  it("runs within the 40-statement cron budget even when discovering, sending and checking in one tick", async () => {
    seedFx();
    const a = group("Alpha", "en");
    group("Beta", "forward");
    seedChannelPost();
    // Satu pesan lama yang sudah jatuh tempo dicek.
    const old = group("Old", "forward");
    fx.sql.prepare(`INSERT INTO telegram_promo_group_deliveries(business_date,slot,group_id,variant,status,created_at,updated_at) VALUES('2026-11-28','evening',?,?, 'sent','x','x')`).run(old.id, "forward");
    markSent(Number((fx.sql.prepare(`SELECT id FROM telegram_promo_group_deliveries WHERE group_id=?`).get(old.id) as { id: number }).id), 30 * MIN);
    proxyReply = (body) => body.op === "group_check" ? { status: 200, body: { ok: true, exists: true } } : { status: 200, body: { messageId: 12 } };
    const budget = createBudgetedDatabase(40, 2, fx.db);
    const out = await runGroupPromoTick(budget.access, T0, { random: () => 0 });
    expect(out).toMatchObject({ send: "sent", check: "exists" });
    expect(out.error).toBeUndefined();
    expect(budget.used).toBeLessThanOrEqual(38);
    void a;
  });

  describe("deletion check", () => {
    const sentGroup = (mode: string, variant: string, extra: { deleted?: number; ageMs?: number; checked?: boolean } = {}) => {
      const g = group(`G-${mode}-${variant}`, mode, { deleted: extra.deleted ?? 0 });
      seedChannelPost();
      fx.sql.prepare(`INSERT INTO telegram_promo_group_deliveries(business_date,slot,group_id,variant,status,created_at,updated_at) VALUES(?, 'morning', ?, ?, 'pending','x','x')`).run(DATE, g.id, variant);
      const d = delivery(g.id)!;
      markSent(Number(d.id), extra.ageMs ?? 30 * MIN, { checked: extra.checked });
      // Cegah kirim tick yang sama: tak ada pending lain.
      return g;
    };

    it("flags a deleted forward, switches the group to text and alerts; a surviving message is only marked checked", async () => {
      const g = sentGroup("forward", "forward");
      proxyReply = () => ({ status: 200, body: { ok: true, exists: false } });
      expect(await run()).toMatchObject({ check: "deleted" });
      expect(proxyBodies().find((b) => b.op === "group_check")).toEqual({ op: "group_check", chatId: g.chat, messageId: 321 });
      expect(delivery(g.id)).toMatchObject({ status: "deleted", checked_at: T0.toISOString() });
      expect(grp(g.id)).toMatchObject({ mode: "text", deleted_count: 1, auto_switched_at: T0.toISOString() });
      expect(adminAlerts()).toHaveLength(1);

      const ok = sentGroup("forward", "forward");
      proxyReply = () => ({ status: 200, body: { ok: true, exists: true } });
      expect(await run(at(MIN))).toMatchObject({ check: "exists" });
      expect(delivery(ok.id)).toMatchObject({ status: "sent", checked_at: new Date(at(MIN)).toISOString() });
      expect(grp(ok.id)).toMatchObject({ mode: "forward", deleted_count: 0 });
    });

    it("en deleted -> en_text; text deleted the 2nd time disables the group", async () => {
      const en = sentGroup("en", "en");
      const tx = sentGroup("text", "text", { deleted: 1 });
      const first = sentGroup("text", "text", { deleted: 0 });
      proxyReply = () => ({ status: 200, body: { ok: true, exists: false } });
      await run();
      await run(at(MIN));
      await run(at(2 * MIN));
      expect(grp(en.id)).toMatchObject({ mode: "en_text" });
      expect(grp(tx.id)).toMatchObject({ enabled: 0, disabled_reason: "messages_deleted", deleted_count: 2 });
      expect(grp(first.id)).toMatchObject({ enabled: 1, deleted_count: 1, mode: "text" });
      expect(adminAlerts()).toHaveLength(2);
    });

    it("only checks messages 10–90 minutes old and only once; errors just set checked_at", async () => {
      const young = sentGroup("forward", "forward", { ageMs: 5 * MIN });
      const ancient = sentGroup("forward", "forward", { ageMs: 2 * 3_600_000 });
      const done = sentGroup("forward", "forward", { checked: true });
      expect(await run()).toMatchObject({ check: "idle" });
      expect(proxy).not.toHaveBeenCalled();
      const due = sentGroup("forward", "forward");
      proxyReply = () => ({ status: 409, body: { ok: false, rpc: "CHANNEL_PRIVATE" } });
      expect(await run(at(MIN))).toMatchObject({ check: "error" });
      expect(delivery(due.id)).toMatchObject({ status: "sent", checked_at: expect.any(String) });
      expect(await run(at(2 * MIN))).toMatchObject({ check: "idle" });
      expect(proxy).toHaveBeenCalledTimes(1);
      void young; void ancient; void done;
    });

    it("does one send AND one check in the same tick, and skips checks while paused", async () => {
      const g = group("Alpha");
      seedChannelPost();
      const sent = sentGroup("forward", "forward");
      proxyReply = (body) => body.op === "group_check" ? { status: 200, body: { ok: true, exists: true } } : { status: 200, body: { messageId: 9 } };
      const out = await run();
      expect(out).toMatchObject({ send: "sent", check: "exists" });
      expect(proxyBodies().map((b) => b.op)).toEqual(["group_forward", "group_check"]);
      expect(delivery(g.id)).toMatchObject({ status: "sent" });
      void sent;

      const late = sentGroup("forward", "forward");
      setting(GROUP_PROMO_PAUSE_KEY, JSON.stringify({ until: new Date(T0.getTime() + 3_600_000).toISOString(), reason: "admin" }));
      await run(at(5 * MIN));
      expect(delivery(late.id)).toMatchObject({ checked_at: null });
    });
  });

  it("is wired into the cron-lite promo job and never breaks it", async () => {
    group("Alpha");
    seedChannelPost();
    const { run: runPromoJob } = await import("@/lib/cron/lite/jobs/promo");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/tgu/forward")) return new Response(JSON.stringify({ ok: true, messageId: 31 }), { status: 200 });
      void init;
      return Response.json({ ok: true, ready: true, result: {} });
    }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    try {
      const result = await runPromoJob({ job: "promo", db: db(), deadline: Date.now() + 30_000, result: {}, failedCore: [] } as never);
      expect(result.group_promo).toMatchObject({ discovered: "morning:queued", send: "sent" });
      expect(delivery(1)).toMatchObject({ status: "sent" });
      vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "false");
      expect(await runPromoJob({ job: "promo", db: db(), deadline: Date.now() + 30_000, result: {}, failedCore: [] } as never)).not.toHaveProperty("group_promo");
    } finally { vi.useRealTimers(); }
  });
});
