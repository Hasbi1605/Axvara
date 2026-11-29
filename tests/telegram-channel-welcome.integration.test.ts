import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { createAdminToken, createIdleToken } from "@/lib/auth";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { POST as webhookPost } from "@/app/api/telegram/webhook/route";
import { POST as channelApiPost } from "@/app/api/admin/telegram/channel/route";
import {
  clearTelegramChannelConfigMemo,
  readTelegramChannelConfig,
  saveTelegramChannelConfig,
} from "@/lib/telegram/force-sub";

type TgCall = { method: string; body: Record<string, unknown> };

const LINK = "https://t.me/+AbCdEf123456";
const CHANNEL = { id: -1001234567890, type: "channel", title: "Axvara Official", username: "AxvaraTech" };

function webhookReq(update: Record<string, unknown>) {
  return new NextRequest("https://axvara.tech/api/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
    body: JSON.stringify(update),
  });
}

function joinRequest(updateId: number, overrides: Record<string, unknown> = {}, from: Record<string, unknown> = {}) {
  return {
    update_id: updateId,
    chat_join_request: {
      chat: CHANNEL,
      from: { id: 9001, is_bot: false, first_name: "Budi", language_code: "id", ...from },
      user_chat_id: 9001,
      date: 1_764_000_000,
      invite_link: { invite_link: LINK, creates_join_request: true },
      ...overrides,
    },
  };
}

describe("Channel welcome via join requests", () => {
  let fx: ReturnType<typeof createD1Fixture>;
  let calls: TgCall[];
  let sendOk: boolean;
  let approveResponse: Record<string, unknown>;

  const methods = () => calls.map((c) => c.method);
  const db = () => createDatabaseAccess(fx.db);
  const enableWelcome = (extra: Record<string, unknown> = {}) =>
    saveTelegramChannelConfig({ welcomeEnabled: true, welcomeInviteLink: LINK, ...extra }, db());

  beforeEach(() => {
    fx = createD1Fixture();
    clearTelegramChannelConfigMemo();
    clearRateLimitBucketsForTest();
    calls = [];
    sendOk = true;
    approveResponse = { ok: true, result: true };
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot-token-fixture");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "test-webhook-secret");
    vi.stubEnv("SITE_URL", "https://axvara.tech");
    vi.stubEnv("ADMIN_EMAIL", "admin@axvara.tech");
    vi.stubEnv("ADMIN_PASSWORD_SHA256", "a".repeat(64));
    vi.stubEnv("ADMIN_JWT_SECRET", "welcome-test-jwt-secret-123456789");
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/tgu/forward")) {
        calls.push({ method: "tgu/forward", body: JSON.parse(String(init?.body)) });
        return Response.json({ ok: true, messageId: 555 });
      }
      if (!u.includes("api.telegram.org")) throw new Error(`Unexpected fetch: ${u}`);
      const method = u.split("/").pop() || "";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ method, body });
      if (method === "approveChatJoinRequest") return Response.json(approveResponse);
      if (method === "sendMessage" && !sendOk && body.chat_id === 9001) {
        return Response.json({ ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" });
      }
      if (method === "createChatInviteLink") {
        return Response.json({ ok: true, result: { invite_link: LINK, name: "AXVARA welcome", creates_join_request: true } });
      }
      if (method === "getChat") return Response.json({ ok: true, result: { id: CHANNEL.id, type: "channel" } });
      if (method === "pinChatMessage") return Response.json({ ok: true, result: true });
      return Response.json({ ok: true, result: { message_id: 700 + calls.length } });
    }));
  });

  afterEach(() => {
    clearTelegramChannelConfigMemo();
    fx.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("DMs the dm variant first, then approves the request (matching username is case-insensitive)", async () => {
    await enableWelcome();
    const res = await webhookPost(webhookReq(joinRequest(1)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "join_request_welcomed" });
    expect(methods()).toEqual(["sendMessage", "approveChatJoinRequest"]);
    expect(calls[0].body).toMatchObject({ chat_id: 9001, parse_mode: "HTML", disable_web_page_preview: true });
    expect(String(calls[0].body.text)).toContain("Halo, Budi! Selamat datang di AXVARA");
    expect(JSON.stringify(calls[0].body.reply_markup)).toContain("Menu Bot");
    expect(calls[1].body).toEqual({ chat_id: CHANNEL.id, user_id: 9001 });
  });

  it("uses English for language_code en, but the saved profile locale wins for existing users", async () => {
    await enableWelcome();
    await webhookPost(webhookReq(joinRequest(2, {}, { id: 9002, language_code: "en-US" })));
    expect(String(calls[0].body.text)).toContain("Welcome to AXVARA");
    expect(String(calls[0].body.text)).toContain("Daily restocks");

    calls.length = 0;
    fx.sql.exec("INSERT INTO telegram_users(user_id, chat_id, first_name, locale) VALUES ('9003', '9003', 'Dewi', 'id')");
    await webhookPost(webhookReq(joinRequest(3, { user_chat_id: 9003 }, { id: 9003, first_name: "Dewi", language_code: "en" })));
    expect(String(calls[0].body.text)).toContain("Selamat datang di AXVARA");
  });

  it("approves even when the DM fails, and never leaves the user pending", async () => {
    await enableWelcome();
    sendOk = false;
    const res = await webhookPost(webhookReq(joinRequest(4)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "join_request_welcomed" });
    expect(methods()).toEqual(["sendMessage", "approveChatJoinRequest"]);
  });

  it("ignores join requests for other chats and does not touch the request", async () => {
    await enableWelcome();
    const res = await webhookPost(webhookReq(joinRequest(5, { chat: { id: -100777, type: "supergroup", title: "Other", username: "othergroup" } })));
    expect(await res.json()).toMatchObject({ status: "join_request_ignored" });
    expect(calls).toEqual([]);
  });

  it("when welcome is disabled: approves only via our invite link, without DM; ignores other links", async () => {
    await saveTelegramChannelConfig({ welcomeEnabled: false, welcomeInviteLink: LINK }, db());
    await webhookPost(webhookReq(joinRequest(6)));
    expect(methods()).toEqual(["approveChatJoinRequest"]);

    calls.length = 0;
    const res = await webhookPost(webhookReq(joinRequest(7, { invite_link: { invite_link: "https://t.me/+SomeoneElse99" } }, { id: 9010 })));
    expect(await res.json()).toMatchObject({ status: "join_request_ignored" });
    expect(calls).toEqual([]);

    const noLink = await webhookPost(webhookReq(joinRequest(8, { invite_link: undefined }, { id: 9011 })));
    expect(await noLink.json()).toMatchObject({ status: "join_request_ignored" });
    expect(calls).toEqual([]);
  });

  it("dedupes a repeated request from the same user within 10 minutes (new update_id): one DM, approve still runs", async () => {
    await enableWelcome();
    await webhookPost(webhookReq(joinRequest(10)));
    await webhookPost(webhookReq(joinRequest(11)));
    expect(methods()).toEqual(["sendMessage", "approveChatJoinRequest", "approveChatJoinRequest"]);

    // After the window the claim is released and the user is welcomed again.
    fx.sql.exec("UPDATE telegram_updates SET created_at=datetime('now','-11 minutes') WHERE update_id LIKE 'jr:%'");
    calls.length = 0;
    await webhookPost(webhookReq(joinRequest(12)));
    expect(methods()).toEqual(["sendMessage", "approveChatJoinRequest"]);
  });

  it("answers an identical redelivery (same update_id) with already_processed and no second DM", async () => {
    await enableWelcome();
    await webhookPost(webhookReq(joinRequest(20)));
    calls.length = 0;
    const res = await webhookPost(webhookReq(joinRequest(20)));
    expect(await res.json()).toMatchObject({ status: "already_processed" });
    expect(calls).toEqual([]);
  });

  it("asks Telegram to retry (500) on a transient approve failure but a retry does not DM twice", async () => {
    await enableWelcome();
    approveResponse = { ok: false, error_code: 502, description: "Bad Gateway" };
    const first = await webhookPost(webhookReq(joinRequest(30)));
    expect(first.status).toBe(500);
    approveResponse = { ok: true, result: true };
    calls.length = 0;
    const retry = await webhookPost(webhookReq(joinRequest(30)));
    expect(retry.status).toBe(200);
    expect(methods()).toEqual(["approveChatJoinRequest"]);
  });

  it("treats permanent approve rejections as handled (no 500 loop)", async () => {
    await enableWelcome();
    approveResponse = { ok: false, error_code: 400, description: "Bad Request: not enough rights to manage chat invite link" };
    const res = await webhookPost(webhookReq(joinRequest(31)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "join_request_welcomed" });
  });

  describe("admin API", () => {
    async function adminPost(body: Record<string, unknown>) {
      const { token, sid } = await createAdminToken("admin@axvara.tech");
      const cookie = `axvara_admin_token=${encodeURIComponent(token)}; axvara_idle=${encodeURIComponent(await createIdleToken(sid))}`;
      return channelApiPost(new NextRequest("https://axvara.tech/api/admin/telegram/channel", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      }));
    }

    it("requires admin for the new actions", async () => {
      const res = await channelApiPost(new NextRequest("https://axvara.tech/api/admin/telegram/channel", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "create_welcome_invite" }),
      }));
      expect(res.status).toBe(401);
      expect(calls).toEqual([]);
    });

    it("save persists welcomeEnabled (and keeps it when omitted later); link is never settable via save", async () => {
      const base = { action: "save", channelUsername: "axvaratech", forceSubEnabled: false, channelPromoEnabled: false };
      expect((await (await adminPost({ ...base, welcomeEnabled: true })).json()).config.welcomeEnabled).toBe(true);
      expect((await readTelegramChannelConfig(db(), { bypassMemo: true })).welcomeEnabled).toBe(true);
      expect((await (await adminPost(base)).json()).config.welcomeEnabled).toBe(true);
      expect((await adminPost({ ...base, welcomeInviteLink: LINK })).status).toBe(400);
    });

    it("create_welcome_invite creates a join-request link for @channel and stores it", async () => {
      const res = await adminPost({ action: "create_welcome_invite" });
      expect(res.status).toBe(200);
      expect((await res.json()).config.welcomeInviteLink).toBe(LINK);
      expect(calls[0]).toEqual({
        method: "createChatInviteLink",
        body: { chat_id: "@axvaratech", name: "AXVARA welcome", creates_join_request: true },
      });
      expect((await readTelegramChannelConfig(db(), { bypassMemo: true })).welcomeInviteLink).toBe(LINK);
    });

    it("create_welcome_invite surfaces Telegram failures without storing anything", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, error_code: 400, description: "Bad Request: not enough rights" })));
      const res = await adminPost({ action: "create_welcome_invite" });
      expect(res.status).toBe(502);
      expect((await res.json()).error).toContain("not enough rights");
      expect((await readTelegramChannelConfig(db(), { bypassMemo: true })).welcomeInviteLink).toBeNull();
    });

    it("post_welcome_pin posts the pin variant via the bot (no userbot) and pins it silently", async () => {
      const res = await adminPost({ action: "post_welcome_pin" });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ ok: true, pinned: true });
      const send = calls.find((c) => c.method === "sendMessage")!;
      expect(send.body.chat_id).toBe("@axvaratech");
      expect(String(send.body.text)).toContain("Halo, selamat datang di AXVARA");
      expect(String(send.body.text)).not.toContain("Budi");
      const kb = JSON.stringify(send.body.reply_markup);
      expect(kb).toContain("Website");
      expect(kb).not.toContain("Menu Bot");
      const pin = calls.find((c) => c.method === "pinChatMessage")!;
      expect(pin.body).toEqual({ chat_id: "@axvaratech", message_id: body.messageId, disable_notification: true });
    });

    it("post_welcome_pin via userbot keeps the forwarded message id and pins that id", async () => {
      vi.stubEnv("TELEGRAM_CHANNEL_USERBOT_ENABLED", "true");
      vi.stubEnv("TELEGRAM_PROMO_STAGING_CHAT_ID", "-1009876543210");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example.test");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "proxy-token");
      const res = await adminPost({ action: "post_welcome_pin" });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, messageId: 555, pinned: true });
      expect(methods()).toContain("tgu/forward");
      expect(calls.find((c) => c.method === "pinChatMessage")!.body.message_id).toBe(555);
    });

    it("post_welcome_pin reports when pinning fails but the post exists", async () => {
      const inner = globalThis.fetch as unknown as (u: unknown, i?: RequestInit) => Promise<Response>;
      vi.stubGlobal("fetch", vi.fn(async (u: unknown, i?: RequestInit) =>
        String(u).endsWith("/pinChatMessage")
          ? Response.json({ ok: false, error_code: 400, description: "Bad Request: not enough rights to pin a message" })
          : inner(u, i)));
      const res = await adminPost({ action: "post_welcome_pin" });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, pinned: false, pinError: expect.stringContaining("not enough rights") });
    });

    it("save with welcomeEnabled=true auto-syncs webhook allowed_updates when chat_join_request is missing", async () => {
      const inner = globalThis.fetch as unknown as (u: unknown, i?: RequestInit) => Promise<Response>;
      vi.stubGlobal("fetch", vi.fn(async (u: unknown, i?: RequestInit) => {
        if (String(u).endsWith("/getWebhookInfo")) {
          calls.push({ method: "getWebhookInfo", body: {} });
          return Response.json({
            ok: true,
            result: {
              url: "https://axvara.tech/api/telegram/webhook",
              has_custom_certificate: false,
              pending_update_count: 0,
              allowed_updates: ["message", "callback_query"],
            },
          });
        }
        return inner(u, i);
      }));
      const res = await adminPost({
        action: "save",
        channelUsername: "axvaratech",
        forceSubEnabled: true,
        channelPromoEnabled: true,
        welcomeEnabled: true,
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ ok: true, webhook_synced: true, webhook_missing_updates: [] });
      const setCall = calls.find((c) => c.method === "setWebhook");
      expect(setCall?.body).toMatchObject({
        url: "https://axvara.tech/api/telegram/webhook",
        allowed_updates: ["message", "callback_query", "chat_join_request"],
        drop_pending_updates: false,
      });
    });

    it("rate limits the new write actions", async () => {
      let last = 200;
      for (let i = 0; i < 25; i++) last = (await adminPost({ action: "create_welcome_invite" })).status;
      expect(last).toBe(429);
    });
  });
});
