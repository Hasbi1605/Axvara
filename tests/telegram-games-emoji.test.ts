import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GAME_ITEM_EMOJI, GAME_ITEM_EMOJI_ANIMATED, GAME_LOGO_EMOJI, GAME_LOGO_EMOJI_ANIMATED, GAMES_MARK_EMOJI_ANIMATED,
  gameItemIcon, gameLogoHtml, gameLogoIcon, gamesMarkHtml,
} from "@/lib/telegram/games-emoji";
import fs from "node:fs";

beforeEach(() => vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on"));
afterEach(() => vi.unstubAllEnvs());

describe("AXVARA Games custom emoji packs", () => {
  it("covers every game logo and item icon shipped on the web", () => {
    const logos = fs.readdirSync("public/brand/games").filter((f) => f.endsWith("-icon.webp")).map((f) => f.replace(/-icon\.webp$/, ""));
    const items = fs.readdirSync("public/brand/games/items").filter((f) => f.endsWith(".webp")).map((f) => f.replace(/\.webp$/, ""));
    expect(logos.filter((s) => !GAME_LOGO_EMOJI[s])).toEqual([]);
    expect(items.filter((k) => !GAME_ITEM_EMOJI[k])).toEqual([]);
  });

  it("puts the game logo on buttons and in captions", () => {
    expect(gameLogoIcon("mobile-legends")).toEqual({ icon_custom_emoji_id: GAME_LOGO_EMOJI["mobile-legends"] });
    expect(gameLogoIcon("unknown-game")).toEqual({});
    expect(gameLogoHtml("free-fire")).toBe(`<tg-emoji emoji-id="${GAME_LOGO_EMOJI_ANIMATED["free-fire"]}">🎮</tg-emoji>`);
    expect(gameLogoHtml("unknown-game")).toBe("🎮");
  });

  it("prefers the animated 3D logo in HTML and falls back to the static pack (owner 29 Nov 2026)", () => {
    const promo = ["mobile-legends", "free-fire", "pubg-mobile", "genshin-impact", "honor-of-kings", "valorant", "call-of-duty-mobile", "honkai-star-rail", "magic-chess-go-go"];
    for (const slug of promo) {
      expect(GAME_LOGO_EMOJI_ANIMATED[slug]).toMatch(/^\d+$/);
      expect(GAME_LOGO_EMOJI_ANIMATED[slug]).not.toBe(GAME_LOGO_EMOJI[slug]);
      expect(gameLogoHtml(slug)).toContain(`emoji-id="${GAME_LOGO_EMOJI_ANIMATED[slug]}"`);
    }
    // Every animated logo belongs to a game that also has the static logo.
    expect(Object.keys(GAME_LOGO_EMOJI_ANIMATED).filter((s) => !GAME_LOGO_EMOJI[s])).toEqual([]);
    // Games without an animated version keep the static logo; buttons keep the static icon.
    expect(gameLogoHtml("zepeto")).toBe(`<tg-emoji emoji-id="${GAME_LOGO_EMOJI["zepeto"]}">🎮</tg-emoji>`);
    expect(gameLogoIcon("mobile-legends")).toEqual({ icon_custom_emoji_id: GAME_LOGO_EMOJI["mobile-legends"] });
    expect(gamesMarkHtml()).toBe(`<tg-emoji emoji-id="${GAMES_MARK_EMOJI_ANIMATED}">🎮</tg-emoji>`);
  });

  it("has animated item icons for every icon the 9 promo games can hit; buttons stay static", () => {
    const prefixes = ["mlbb-diamond", "ml-", "ff-", "pubg-", "genshin-", "hok-token", "valorant-points", "codm-cp", "hsr-"];
    const generic = ["member", "pass", "gift", "pack", "promo", "special"];
    const wanted = Object.keys(GAME_ITEM_EMOJI).filter((k) => generic.includes(k) || prefixes.some((p) => k.startsWith(p)));
    expect(wanted.filter((k) => !GAME_ITEM_EMOJI_ANIMATED[k])).toEqual([]);
    expect(Object.keys(GAME_ITEM_EMOJI_ANIMATED).filter((k) => !GAME_ITEM_EMOJI[k])).toEqual([]);
    for (const k of Object.keys(GAME_ITEM_EMOJI_ANIMATED)) expect(GAME_ITEM_EMOJI_ANIMATED[k]).not.toBe(GAME_ITEM_EMOJI[k]);
    const dm = { name: "5 Diamonds", category: "topup" } as never;
    expect(gameItemIcon("mobile-legends", dm)).toEqual({ icon_custom_emoji_id: GAME_ITEM_EMOJI["mlbb-diamond-1"] });
  });

  it("picks the same package icon as the web (tier by price rank, named passes)", () => {
    const dm = { name: "5 Diamonds", category: "topup", currency: "diamond" } as never;
    expect(gameItemIcon("mobile-legends", dm, { index: 0, total: 9 })).toEqual({ icon_custom_emoji_id: GAME_ITEM_EMOJI["mlbb-diamond-1"] });
    expect(gameItemIcon("mobile-legends", dm, { index: 8, total: 9 })).toEqual({ icon_custom_emoji_id: GAME_ITEM_EMOJI["mlbb-diamond-3"] });
    const wdp = { name: "Weekly Diamond Pass", category: "pass" } as never;
    expect(gameItemIcon("mobile-legends", wdp)).toEqual({ icon_custom_emoji_id: GAME_ITEM_EMOJI["ml-weekly-diamond-pass"] });
    const uc = { name: "60 UC", category: "topup" } as never;
    expect(gameItemIcon("pubg-mobile", uc)).toEqual({ icon_custom_emoji_id: GAME_ITEM_EMOJI["pubg-uc-1"] });
  });

  it("respects TELEGRAM_CUSTOM_EMOJI=off", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "off");
    expect(gameLogoIcon("mobile-legends")).toEqual({});
    expect(gameLogoHtml("mobile-legends")).toBe("🎮");
    expect(gamesMarkHtml()).toBe("🎮");
    expect(gameItemIcon("mobile-legends", { name: "5 Diamonds", category: "topup" } as never)).toEqual({});
  });
});

describe("Games screens copy (owner 28 Nov 2026)", () => {
  it("shows region flag + currency on the game detail caption", async () => {
    const { gamesDetailMessage } = await import("@/lib/telegram/messages/games");
    const msg = gamesDetailMessage({ gameName: "Mobile Legends", activeTypeLabel: "Indonesia", regionFlag: "🇮🇩", currencyLabel: "💎 Diamond", shownCount: 10, totalInScope: 20, page: 0, totalPages: 2, orderingOpen: true, locale: "id" });
    expect(msg).toContain("🇮🇩 Indonesia · 💎 Diamond");
  });

  it("puts the game logo on input/review titles and shows the full ID guide", async () => {
    const { gamesAccountInputPromptMessage, gamesReviewMessage } = await import("@/lib/telegram/messages/games");
    const guide = "Buka profil di pojok kiri atas. ".repeat(10).trim();
    const input = gamesAccountInputPromptMessage({ gameName: "Mobile Legends", gameSlug: "mobile-legends", packageName: "5 Diamonds", price: 2000, requiresZone: true, noteLabel: "User ID", zoneLabel: "Zone ID", idGuide: guide });
    expect(input).toContain(`<b><tg-emoji emoji-id="${GAME_LOGO_EMOJI_ANIMATED["mobile-legends"]}">🎮</tg-emoji> Mobile Legends</b>`);
    expect(input).toContain("💡 <b>Cara cek ID:</b>");
    expect(input).toContain(guide);
    const review = gamesReviewMessage({ gameName: "Mobile Legends", gameSlug: "mobile-legends", packageName: "5 Diamonds", accountDisplay: "123 (45)", total: 2000 });
    expect(review).toContain(`Game     : <tg-emoji emoji-id="${GAME_LOGO_EMOJI_ANIMATED["mobile-legends"]}">🎮</tg-emoji> <b>Mobile Legends</b>`);
  });

  it("drops the currency word when the region/type label already says it", async () => {
    const { sameAsTypeLabel } = await import("@/lib/telegram/handlers/games");
    expect(sameAsTypeLabel("💎 Diamond", "Diamond")).toBe(true);
    expect(sameAsTypeLabel("🪙 UC", "UC")).toBe(true);
    expect(sameAsTypeLabel("💎 Diamond", "Indonesia")).toBe(false);
    expect(sameAsTypeLabel(null, "Diamond")).toBe(false);
  });

});

describe("SKU button labels (owner 28 Nov 2026)", () => {
  it("replaces the region name with its flag", async () => {
    const { compactSkuButtonLabel } = await import("@/lib/telegram/handlers/games");
    const ctx = { locale: "en", displayCurrency: "IDR" } as never;
    expect(compactSkuButtonLabel("5 Diamonds (Indonesia)", 1500, ctx)).toMatch(/^5 DM 🇮🇩 · /);
    expect(compactSkuButtonLabel("14 Diamonds (Malaysia)", 1500, ctx)).toMatch(/^14 DM 🇲🇾 · /);
    expect(compactSkuButtonLabel("86 Diamonds (5+0)", 1500, ctx)).toMatch(/^86 DM \(5\+0\) · /);
    expect(compactSkuButtonLabel("Weekly Diamond Pass", 1500, ctx)).toMatch(/^WDP · /);
  });
});

describe("Region flag icons (owner 28 Nov 2026)", () => {
  it("maps ISO-2, Europe and global regions to animated flags/globe", async () => {
    const { FLAG_EMOJI, regionIcon, regionFlagHtml } = await import("@/lib/telegram/flag-emoji");
    const { CUSTOM_EMOJI_MAP } = await vi.importActual<typeof import("@/lib/telegram/custom-emoji-map")>("@/lib/telegram/custom-emoji-map");
    for (const c of ["ID", "MY", "SG", "PH", "TH", "BR", "BD", "EU"]) expect(FLAG_EMOJI[c]).toMatch(/^\d+$/);
    expect(regionIcon("MY", "Malaysia")).toEqual({ icon_custom_emoji_id: FLAG_EMOJI.MY });
    expect(regionIcon(null, "Europe")).toEqual({ icon_custom_emoji_id: FLAG_EMOJI.EU });
    expect(regionIcon("GLOBAL", "Global")).toEqual({ icon_custom_emoji_id: CUSTOM_EMOJI_MAP["🌏"] });
    expect(regionIcon(null, "Latin America")).toEqual({ icon_custom_emoji_id: CUSTOM_EMOJI_MAP["🌏"] });
    expect(regionIcon(null, "Diamond")).toEqual({});
    expect(regionFlagHtml("ID", "Indonesia")).toBe(`<tg-emoji emoji-id="${FLAG_EMOJI.ID}">🇮🇩</tg-emoji>`);
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "off");
    expect(regionIcon("MY", "Malaysia")).toEqual({});
    expect(regionFlagHtml("ID", "Indonesia")).toBe("🇮🇩");
  });
});
