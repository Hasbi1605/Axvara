import { afterEach, describe, expect, it, vi } from "vitest";
import { channelWelcomeKeyboard, channelWelcomeMessage } from "@/lib/telegram/messages/channel-welcome";
import {
  channelJoinUrl,
  defaultTelegramChannelConfig,
  forceSubGateKeyboard,
  normalizeWelcomeInviteLink,
  parseTelegramChannelConfig,
  type TelegramChannelConfig,
} from "@/lib/telegram/force-sub";
import { TELEGRAM_WEBHOOK_ALLOWED_UPDATES, buildCanonicalWebhookParams } from "@/lib/telegram/api";

afterEach(() => vi.unstubAllGlobals());

const LINK = "https://t.me/+AbCdEf123456";

describe("channelWelcomeMessage / channelWelcomeKeyboard", () => {
  it("dm (id): greets by name, keeps owner-approved Indonesian copy and escapes HTML in the name", () => {
    const text = channelWelcomeMessage({ variant: "dm", locale: "id", firstName: "<b>Budi</b> & co", channelUsername: "axvaratech", whatsappGroupUrl: "https://chat.whatsapp.com/ABC" });
    expect(text).toContain("👋 <b>Halo, &lt;b&gt;Budi&lt;/b&gt; &amp; co! Selamat datang di AXVARA</b> ✨");
    expect(text).not.toContain("<b>Budi</b>");
    expect(text).toContain("Gerbang semua tools premium, optimasi medsos, dan top up games — bergaransi, otomatis 24/7.");
    expect(text).toContain("📢 Info restok & promo harian di channel @axvaratech");
    expect(text).toContain('<a href="https://chat.whatsapp.com/ABC">grup WhatsApp AXVARA</a>');
    expect(text).toContain("🛒 Mau langsung belanja? Ketuk tombol di bawah 👇");
  });

  it("dm (en): English copy with name; falls back to a nameless greeting", () => {
    const en = channelWelcomeMessage({ variant: "dm", locale: "en", firstName: "Sam" });
    expect(en).toContain("👋 <b>Hi, Sam! Welcome to AXVARA</b> ✨");
    expect(en).toContain("📢 Daily restocks & promos on @axvaratech");
    expect(channelWelcomeMessage({ variant: "dm", locale: "en", firstName: "  " })).toContain("<b>Hi! Welcome to AXVARA</b>");
    expect(channelWelcomeMessage({ variant: "dm", firstName: null })).toContain("<b>Halo! Selamat datang di AXVARA</b>");
  });

  it("pin variant has no personal name; DM keyboard has Menu Bot, pin keyboard is URL-only without it", () => {
    const pin = channelWelcomeMessage({ variant: "pin", firstName: "Budi" });
    expect(pin).toContain("<b>Halo, selamat datang di AXVARA</b>");
    expect(pin).not.toContain("Budi");

    const dm = channelWelcomeKeyboard({ variant: "dm", locale: "id" }).inline_keyboard.flat();
    expect(dm.map((b) => b.text)).toContain("🏠 Menu Bot");
    expect(dm.some((b) => b.callback_data)).toBe(true);

    const pinKb = channelWelcomeKeyboard({ variant: "pin", locale: "id", botUsername: "@Axvara_bot" }).inline_keyboard.flat();
    expect(pinKb.map((b) => b.text)).not.toContain("🏠 Menu Bot");
    expect(pinKb.every((b) => typeof b.url === "string" && !b.callback_data)).toBe(true);
    expect(pinKb[0].url).toBe("https://t.me/Axvara_bot");
  });
});

describe("telegram_channel_config welcome fields", () => {
  it("defaults to disabled and parses old configs (no welcome keys) without losing anything", () => {
    expect(defaultTelegramChannelConfig()).toMatchObject({ welcomeEnabled: false, welcomeInviteLink: null });
    const legacy = parseTelegramChannelConfig(JSON.stringify({
      channelUsername: "axvaratech", channelTitle: "Axvara Official", forceSubEnabled: true, channelPromoEnabled: true, cacheTtlSeconds: 21600,
    }));
    expect(legacy).toEqual({
      channelUsername: "axvaratech", channelTitle: "Axvara Official", forceSubEnabled: true, channelPromoEnabled: true,
      gamesPromoEnabled: true, pediaPromoEnabled: true,
      cacheTtlSeconds: 21600, welcomeEnabled: false, welcomeInviteLink: null,
    });
  });

  it("accepts only https://t.me/+… invite links and strict boolean welcomeEnabled", () => {
    expect(parseTelegramChannelConfig({ welcomeEnabled: true, welcomeInviteLink: LINK })).toMatchObject({ welcomeEnabled: true, welcomeInviteLink: LINK });
    expect(parseTelegramChannelConfig({ welcomeEnabled: "true", welcomeInviteLink: "https://evil.example/+AbCdEf123456" }))
      .toMatchObject({ welcomeEnabled: false, welcomeInviteLink: null });
    expect(normalizeWelcomeInviteLink("http://t.me/+AbCdEf123456")).toBeNull();
    expect(normalizeWelcomeInviteLink("https://t.me/axvaratech")).toBeNull();
    expect(normalizeWelcomeInviteLink(` ${LINK} `)).toBe(LINK);
  });
});

describe("force-sub join button URL", () => {
  const base: TelegramChannelConfig = { ...defaultTelegramChannelConfig(), forceSubEnabled: true };
  const joinUrl = (config: TelegramChannelConfig) => forceSubGateKeyboard(config, "id").inline_keyboard[0][0].url;

  it("uses the public link by default and the welcome invite link only when welcome is enabled and a link exists", () => {
    expect(joinUrl(base)).toBe("https://t.me/axvaratech");
    expect(joinUrl({ ...base, welcomeEnabled: true, welcomeInviteLink: null })).toBe("https://t.me/axvaratech");
    expect(joinUrl({ ...base, welcomeEnabled: false, welcomeInviteLink: LINK })).toBe("https://t.me/axvaratech");
    expect(joinUrl({ ...base, welcomeEnabled: true, welcomeInviteLink: LINK })).toBe(LINK);
    expect(channelJoinUrl({ ...base, welcomeEnabled: true, welcomeInviteLink: LINK })).toBe(LINK);
  });
});

describe("webhook registration", () => {
  it("subscribes to chat_join_request", () => {
    expect(TELEGRAM_WEBHOOK_ALLOWED_UPDATES).toContain("chat_join_request");
    expect(buildCanonicalWebhookParams("s").allowed_updates).toEqual(["message", "callback_query", "chat_join_request"]);
  });
});
