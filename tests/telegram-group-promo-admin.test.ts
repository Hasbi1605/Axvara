// /api/admin/telegram/group-promo — keamanan (admin saja, no-store, body kecil),
// validasi ketat dan aksi kelola grup/konfigurasi/jeda. Fixture D1 = schema.sql nyata.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createAdminToken, createIdleToken } from "@/lib/auth";
import { GET, POST } from "@/app/api/admin/telegram/group-promo/route";
import { GROUP_PROMO_CONFIG_KEY, GROUP_PROMO_PAUSE_KEY, GROUP_PROMO_STARS_SPENT_KEY, parseGroupPromoPause } from "@/lib/telegram/group-promo/config";

const getChatMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/telegram/api", () => ({ getChat: getChatMock }));

const URL_ = "https://axvara.tech/api/admin/telegram/group-promo";
let fx: ReturnType<typeof createD1Fixture>;
let cookie = "";

const get = (headers: Record<string, string> = { cookie }) => GET(new NextRequest(URL_, { headers }));
const post = (body: unknown, headers: Record<string, string> = { cookie, "content-type": "application/json" }) =>
  POST(new NextRequest(URL_, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
const setting = (key: string) => (fx.sql.prepare(`SELECT value FROM store_settings WHERE key=?`).get(key) as { value: string } | undefined)?.value;
const groups = () => fx.sql.prepare(`SELECT * FROM telegram_promo_groups ORDER BY id`).all() as Record<string, unknown>[];
const NOW = "2026-11-29T00:00:00.000Z";
const addRow = (chat: string, title: string, mode = "forward", enabled = 1) =>
  fx.sql.prepare(`INSERT INTO telegram_promo_groups(chat_id,username,title,mode,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
    .run(chat, "usr", title, mode, enabled, NOW, NOW);

beforeEach(async () => {
  vi.stubEnv("ADMIN_EMAIL", "admin@axvara.tech");
  vi.stubEnv("ADMIN_PASSWORD_SHA256", "a".repeat(64));
  vi.stubEnv("ADMIN_JWT_SECRET", "group-promo-test-jwt-secret-123456");
  vi.stubEnv("SITE_URL", "https://axvara.tech");
  getChatMock.mockReset();
  fx = createD1Fixture();
  const { token, sid } = await createAdminToken("admin@axvara.tech");
  cookie = `axvara_admin_token=${encodeURIComponent(token)}; axvara_idle=${encodeURIComponent(await createIdleToken(sid))}`;
});
afterEach(() => { fx.close(); vi.unstubAllEnvs(); });

describe("/api/admin/telegram/group-promo", () => {
  it("rejects unauthenticated GET and POST without touching the database", async () => {
    addRow("-1001111111", "Alpha");
    expect((await get({})).status).toBe(401);
    expect((await post({ action: "pause", hours: 1 }, { "content-type": "application/json" })).status).toBe(401);
    expect(setting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    expect(getChatMock).not.toHaveBeenCalled();
  });

  it("GET returns config defaults, groups with stats, today's counts per slot and recent deliveries (no-store)", async () => {
    const a = addRow("-1001111111", "Alpha");
    const b = addRow("-1002222222", "Beta", "text", 0);
    const todayWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    const ins = fx.sql.prepare(`INSERT INTO telegram_promo_group_deliveries(business_date,slot,group_id,variant,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`);
    ins.run(todayWib, "morning", Number(a.lastInsertRowid), "forward", "sent", NOW, "2026-11-29T01:00:00.000Z");
    ins.run(todayWib, "morning", Number(b.lastInsertRowid), "text", "pending", NOW, "2026-11-29T02:00:00.000Z");
    ins.run("2020-01-01", "evening", Number(a.lastInsertRowid), "forward", "failed", NOW, "2026-11-29T03:00:00.000Z");
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.config).toEqual({ enabled: true, slots: { morning: true, games: true, pedia: true, evening: true }, minGapSec: 60, dailyStarsCap: 8 });
    expect(body.starsSpentToday).toBe(0);
    expect(body.groups[0].paid_stars).toBe(0);
    expect(body.pause).toBeNull();
    expect(body.businessDate).toBe(todayWib);
    expect(body.groups).toHaveLength(2);
    expect(body.groups[0]).toMatchObject({ title: "Alpha", enabled: 1, sent_total: 1, failed_total: 1 });
    expect(body.groups[1]).toMatchObject({ title: "Beta", enabled: 0, sent_total: 0 });
    expect(body.today.morning).toEqual({ sent: 1, pending: 1 });
    expect(body.today.evening).toEqual({});
    expect(body.recent).toHaveLength(3);
    expect(body.recent[0]).toMatchObject({ group_title: "Alpha", status: "failed" });
  });

  it("save_config validates strictly and persists", async () => {
    const good = { action: "save_config", enabled: false, slots: { morning: true, games: false, pedia: true, evening: false }, minGapSec: 90 };
    const res = await post(good);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(JSON.parse(setting(GROUP_PROMO_CONFIG_KEY)!)).toEqual({ enabled: false, slots: good.slots, minGapSec: 90, dailyStarsCap: 8 });
    expect((await res.json()).config).toMatchObject({ enabled: false, minGapSec: 90 });
    for (const bad of [
      { ...good, minGapSec: 29 }, { ...good, minGapSec: 601 }, { ...good, minGapSec: 60.5 },
      { ...good, enabled: "yes" }, { ...good, extra: 1 }, { ...good, slots: { morning: true } },
      { ...good, slots: { ...good.slots, night: true } },
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect(JSON.parse(setting(GROUP_PROMO_CONFIG_KEY)!).minGapSec).toBe(90);
  });

  it("pause / resume emergency stop", async () => {
    const before = Date.now();
    const res = await post({ action: "pause", hours: 6 });
    expect(res.status).toBe(200);
    const pause = parseGroupPromoPause(setting(GROUP_PROMO_PAUSE_KEY))!;
    expect(pause.reason).toBe("admin");
    expect(Date.parse(pause.until) - before).toBeGreaterThanOrEqual(6 * 3_600_000 - 1000);
    expect((await res.json()).pause).toMatchObject({ active: true, reason: "admin" });
    for (const hours of [0, 73, 1.5, "2"]) expect((await post({ action: "pause", hours })).status).toBe(400);
    const resumed = await post({ action: "resume" });
    expect((await resumed.json()).pause).toBeNull();
    expect(setting(GROUP_PROMO_PAUSE_KEY)).toBeUndefined();
    expect((await post({ action: "resume", x: 1 })).status).toBe(400);
  });

  it("add_group: needs a supergroup resolved by the bot; stores title/username/chat_id", async () => {
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -1003000000001, type: "supergroup", title: "Promo Hub", username: "promohub" } });
    const res = await post({ action: "add_group", username: "https://t.me/promohub", mode: "en", notes: "uji" });
    expect(res.status).toBe(200);
    expect(getChatMock).toHaveBeenCalledWith("@promohub");
    expect(groups()).toHaveLength(1);
    expect(groups()[0]).toMatchObject({ chat_id: "-1003000000001", username: "promohub", title: "Promo Hub", mode: "en", enabled: 1, notes: "uji" });
    expect((await res.json()).groups).toHaveLength(1);

    // Duplikat
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -1003000000001, type: "supergroup", title: "Promo Hub" } });
    expect((await post({ action: "add_group", username: "@promohub", mode: "forward" })).status).toBe(409);

    // Lewat chat_id
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -1003000000002, type: "supergroup", title: "By Id" } });
    expect((await post({ action: "add_group", chat_id: "-1003000000002", mode: "text" })).status).toBe(200);
    expect(getChatMock).toHaveBeenLastCalledWith("-1003000000002");
    expect(groups()[1]).toMatchObject({ chat_id: "-1003000000002", username: null, mode: "text" });
  });

  it("add_group rejects channels/basic groups/unknown chats and malformed input", async () => {
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -1003000000009, type: "channel", title: "News" } });
    expect((await post({ action: "add_group", username: "newschannel", mode: "forward" })).status).toBe(400);
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -4001, type: "group", title: "Old" } });
    expect((await post({ action: "add_group", chat_id: "-1003000000010", mode: "forward" })).status).toBe(400);
    getChatMock.mockResolvedValueOnce({ ok: false, description: "chat not found" });
    expect((await post({ action: "add_group", username: "ghostgroup", mode: "forward" })).status).toBe(400);
    getChatMock.mockResolvedValueOnce({ ok: true, result: { id: -1003000000011, type: "supergroup", title: "" } });
    expect((await post({ action: "add_group", username: "notitle", mode: "forward" })).status).toBe(400);
    getChatMock.mockClear();
    for (const bad of [
      { action: "add_group", mode: "forward" },
      { action: "add_group", username: "abcde", chat_id: "-1003000000010", mode: "forward" },
      { action: "add_group", chat_id: "12345", mode: "forward" },
      { action: "add_group", username: "no spaces!", mode: "forward" },
      { action: "add_group", username: "abcde", mode: "broadcast" },
      { action: "add_group", username: "abcde", mode: "forward", extra: true },
    ]) {
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(getChatMock).not.toHaveBeenCalled();
    expect(groups()).toHaveLength(0);
  });

  it("update_group: mode/notes/enabled; re-enabling clears disabled_reason and failures; disabling skips pending work", async () => {
    const g = Number(addRow("-1001111111", "Alpha", "forward", 0).lastInsertRowid);
    fx.sql.prepare(`UPDATE telegram_promo_groups SET disabled_reason='CHAT_WRITE_FORBIDDEN', consecutive_failures=3 WHERE id=?`).run(g);
    const res = await post({ action: "update_group", id: g, enabled: true, mode: "text", notes: " catatan " });
    expect(res.status).toBe(200);
    expect(groups()[0]).toMatchObject({ enabled: 1, disabled_reason: null, consecutive_failures: 0, mode: "text", notes: "catatan" });

    const ins = fx.sql.prepare(`INSERT INTO telegram_promo_group_deliveries(business_date,slot,group_id,variant,status,created_at,updated_at) VALUES(?,?,?,?, 'pending', ?, ?)`);
    ins.run("2026-11-29", "morning", g, "forward", NOW, NOW);
    expect((await post({ action: "update_group", id: g, mode: "en_text" })).status).toBe(200);
    expect(fx.sql.prepare(`SELECT variant, status FROM telegram_promo_group_deliveries`).get()).toEqual({ variant: "en_text", status: "pending" });
    expect((await post({ action: "update_group", id: g, enabled: false, notes: null })).status).toBe(200);
    expect(groups()[0]).toMatchObject({ enabled: 0, disabled_reason: "admin", notes: null });
    expect(fx.sql.prepare(`SELECT status, error FROM telegram_promo_group_deliveries`).get()).toEqual({ status: "skipped", error: "group_disabled" });

    expect((await post({ action: "update_group", id: g })).status).toBe(400);
    expect((await post({ action: "update_group", id: g, mode: "nope" })).status).toBe(400);
    expect((await post({ action: "update_group", id: 999, enabled: true })).status).toBe(404);
  });

  it("remove_group deletes the group and its deliveries", async () => {
    const a = Number(addRow("-1001111111", "Alpha").lastInsertRowid);
    addRow("-1002222222", "Beta");
    fx.sql.prepare(`INSERT INTO telegram_promo_group_deliveries(business_date,slot,group_id,variant,status,created_at,updated_at) VALUES('2026-11-29','morning',?, 'forward','sent',?,?)`).run(a, NOW, NOW);
    expect((await post({ action: "remove_group", id: a })).status).toBe(200);
    expect(groups().map((g) => g.title)).toEqual(["Beta"]);
    expect(fx.sql.prepare(`SELECT COUNT(*) AS n FROM telegram_promo_group_deliveries`).get()).toEqual({ n: 0 });
    expect((await post({ action: "remove_group", id: "x" })).status).toBe(400);
  });

  it("rejects unknown actions, oversized and non-JSON bodies", async () => {
    expect((await post({ action: "send_now" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    expect((await post("{not json")).status).toBeGreaterThanOrEqual(400);
    const big = await post({ action: "pause", hours: 1, pad: "x".repeat(5000) });
    expect(big.status).toBe(413);
  });
  it("save_config accepts dailyStarsCap 0-100 and rejects the rest; GET reports spend for today only", async () => {
    const base = { action: "save_config", enabled: true, slots: { morning: true, games: true, pedia: true, evening: true }, minGapSec: 60 };
    expect((await post({ ...base, dailyStarsCap: 20 })).status).toBe(200);
    expect(JSON.parse(setting(GROUP_PROMO_CONFIG_KEY)!).dailyStarsCap).toBe(20);
    // tanpa dailyStarsCap = nilai tersimpan dipertahankan
    expect((await post(base)).status).toBe(200);
    expect(JSON.parse(setting(GROUP_PROMO_CONFIG_KEY)!).dailyStarsCap).toBe(20);
    for (const bad of [-1, 101, 2.5, "8"]) expect((await post({ ...base, dailyStarsCap: bad })).status).toBe(400);
    const todayWib = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
    fx.sql.prepare(`INSERT INTO store_settings(key,value) VALUES(?,?)`).run(GROUP_PROMO_STARS_SPENT_KEY, JSON.stringify({ date: todayWib, stars: 6 }));
    expect((await (await get()).json()).starsSpentToday).toBe(6);
    fx.sql.prepare(`UPDATE store_settings SET value=? WHERE key=?`).run(JSON.stringify({ date: "2020-01-01", stars: 6 }), GROUP_PROMO_STARS_SPENT_KEY);
    expect((await (await get()).json()).starsSpentToday).toBe(0);
  });

  it("update_group sets paid_stars 0-10 only", async () => {
    const r = addRow("-1001111111", "Alpha");
    const id = Number(r.lastInsertRowid);
    expect((await post({ action: "update_group", id, paid_stars: 3 })).status).toBe(200);
    expect(groups()[0].paid_stars).toBe(3);
    for (const bad of [-1, 11, 1.5, "2"]) expect((await post({ action: "update_group", id, paid_stars: bad })).status).toBe(400);
    expect(groups()[0].paid_stars).toBe(3);
    expect((await post({ action: "update_group", id, paid_stars: 0 })).status).toBe(200);
    expect(groups()[0].paid_stars).toBe(0);
  });

  it("update_group sets cta_channel (0/1/boolean) and GET returns it", async () => {
    const r = addRow("-1001111111", "Alpha");
    const id = Number(r.lastInsertRowid);
    expect(groups()[0].cta_channel).toBe(1);
    expect((await post({ action: "update_group", id, cta_channel: false })).status).toBe(200);
    expect(groups()[0].cta_channel).toBe(0);
    expect((await post({ action: "update_group", id, cta_channel: 1 })).status).toBe(200);
    expect(groups()[0].cta_channel).toBe(1);
    expect((await post({ action: "update_group", id, cta_channel: 0 })).status).toBe(200);
    expect(groups()[0].cta_channel).toBe(0);
    for (const bad of [2, "0", null]) expect((await post({ action: "update_group", id, cta_channel: bad })).status).toBe(400);
    expect(groups()[0].cta_channel).toBe(0);
    const got = await (await get()).json() as { groups: { id: number; cta_channel: number }[] };
    expect(got.groups.find((g) => g.id === id)?.cta_channel).toBe(0);
  });

  it("update_group sets custom_emoji (0/1/boolean) and GET returns it", async () => {
    const r = addRow("-1001111111", "Alpha");
    const id = Number(r.lastInsertRowid);
    expect(groups()[0].custom_emoji).toBe(1);
    expect((await post({ action: "update_group", id, custom_emoji: false })).status).toBe(200);
    expect(groups()[0].custom_emoji).toBe(0);
    expect((await post({ action: "update_group", id, custom_emoji: 1 })).status).toBe(200);
    expect(groups()[0].custom_emoji).toBe(1);
    for (const bad of [2, "0", null]) expect((await post({ action: "update_group", id, custom_emoji: bad })).status).toBe(400);
    await post({ action: "update_group", id, custom_emoji: 0 });
    const got = await (await get()).json() as { groups: { id: number; custom_emoji: number }[] };
    expect(got.groups.find((g) => g.id === id)?.custom_emoji).toBe(0);
  });
});
