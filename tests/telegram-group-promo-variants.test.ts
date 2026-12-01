// Share promo ke grup Telegram — varian teks (text / en / en_text) dari HTML promo
// channel nyata (builder promo-digest + promo-games-pedia dengan data fixture).
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildEnglishLinkVariant,
  buildEnglishTextVariant,
  enLinkCta,
  fitVisible,
  textCta,
  toEnglish,
  toTextVariant,
} from "@/lib/telegram/group-promo/variants";
import { promoChannelMessages, telegramVisibleLength, promoTelegramMessages } from "@/lib/telegram/promo-digest";
import {
  gamesPromoA, gamesPromoB, gamesPromoC, pediaPromoA, pediaPromoB, pediaPromoC,
  type GamesPromoGame, type PediaPromoPackage, type PediaPromoRow,
} from "@/lib/telegram/promo-games-pedia";
import type { FxSnapshot } from "@/lib/payments/fx";

const NOW = Date.parse("2026-11-29T05:00:00Z");
const fx = (over: Partial<FxSnapshot> = {}): FxSnapshot => ({
  rateText: "16000", rateNum: "16000", rateDen: "1", effectiveAt: new Date(NOW - 3_600_000).toISOString(),
  source: "nowpayments-estimate", ...over,
});

afterEach(() => vi.unstubAllEnvs());

const products = [
  { id: 1, name: "ChatGPT Plus", category: "AI & Chatbot", price: 89000 },
  { id: 2, name: "Netflix Premium", category: "Streaming & Hiburan", price: 20500 },
  { id: 3, name: "Canva Pro", category: "Desain & Video", price: 12345 },
  { id: 4, name: "Office 365", category: "Produktivitas & Office", price: 99000 },
  { id: 5, name: "Cursor Pro", category: "Developer & Tools", price: 150000 },
  { id: 6, name: "Mega Bundle", category: "Bundle Hemat", price: 250000 },
  { id: 7, name: "Misc Tool", category: "Produk Premium", price: 5000 },
];
const ml: GamesPromoGame = {
  slug: "mobile-legends", name: "Mobile Legends", currency: "diamond", minPrice: 1700,
  nominals: [{ name: "86 Diamonds", price: 25300 }, { name: "172 Diamonds", price: 49900 }],
  pass: { name: "Weekly Diamond Pass", price: 26900, category: "pass" },
};
const ff: GamesPromoGame = {
  slug: "free-fire", name: "Free Fire", currency: "diamond", minPrice: 1600,
  nominals: [{ name: "70 Diamonds", price: 10000 }],
};
const unknownGame: GamesPromoGame = {
  slug: "some-new-game", name: "Some New Game", currency: "coin", minPrice: 5000,
  nominals: [{ name: "100 Coins", price: 15000 }],
};
const rows: PediaPromoRow[] = [
  { platform: "instagram", metric: "followers", per1k: 12000 },
  { platform: "instagram", metric: "views", per1k: 1200 },
  { platform: "tiktok", metric: "views", per1k: 1200 },
  { platform: "spotify", metric: "listeners", per1k: 9000 },
];
const pkg: PediaPromoPackage = {
  platform: "instagram", metric: "followers", title: "Real Followers", qty: 1000, price: 30000,
  per1k: 30000, refillDays: 90, speed: null, region: "mixed", dropLabel: "less_drop",
};
const pkgLifetime: PediaPromoPackage = { ...pkg, platform: "tiktok", metric: "views", refillDays: 3650, region: "indonesia", dropLabel: "no_drop" };

/** Frasa Indonesia tetap yang tidak boleh tersisa di keluaran EN. */
const ID_LEFTOVERS = [
  /\bdan\b/i, /\buntuk\b/i, /\byang\b/i, /\bbayar\b/i, /\btombol\b/i, /\bmulai\b/i, /\btinggal\b/i, /\bpilih\b/i,
  /\bhari ini\b/i, /\bpagi\b/, /\bsore\b/, /\bmurah\b/i, /\bbergaransi\b/i, /\botomatis\b/i, /\bkamu\b/i, /\banda\b/i,
  /\bsedia\b/i, /\bnaikkan\b/i, /\bharga\b/i, /\blayanan\b/i, /\bseumur\b/i, /\bHiburan\b/i, /\bDesain\b/i,
  /\bProduktivitas\b/i, /\bTayangan\b/i, /\bHemat\b/i, /\bMasukkan\b/i, /\bTempel\b/i, /\bRp\s?\d/,
];

function expectEnglish(text: string) {
  for (const marker of ID_LEFTOVERS) expect(text, String(marker)).not.toMatch(marker);
  expect(text).toContain("$");
  expect(telegramVisibleLength(text)).toBeLessThanOrEqual(4096);
}

describe("toTextVariant", () => {
  it("strips anchors and bare URLs, keeps b/i/tg-emoji, appends mention CTA", () => {
    const html = [
      '<tg-emoji emoji-id="123">🔥</tg-emoji> <b>JUDUL</b> <i>miring</i>',
      'Order: <a href="https://t.me/Axvara_bot?start=beli">klik di sini</a>',
      "Pedia: naikkan followers: https://pedia.axvara.tech?utm_source=digest",
    ].join("\n");
    const out = toTextVariant(html, { botUsername: "Axvara_bot", channelUsername: "axvaratech" });
    expect(out).toContain('<tg-emoji emoji-id="123">🔥</tg-emoji> <b>JUDUL</b> <i>miring</i>');
    expect(out).toContain("Order: klik di sini");
    expect(out).not.toMatch(/<a\b|<\/a>|https?:\/\//);
    expect(out).toContain("Pedia: naikkan followers");
    expect(out.endsWith("\n\n🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech")).toBe(true);
    expect(textCta()).toBe("\n\n🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech");
  });

  it("rewrites 'tombol di bawah' references because buttons are lost on drop_author forwards", () => {
    const out = toTextVariant(gamesPromoA([ml]));
    expect(out).not.toMatch(/tombol/);
    expect(out).toContain("link di bawah");
  });

  it("keeps visible length within 4096 including the CTA by dropping trailing product lines", () => {
    const many = Array.from({ length: 160 }, (_, i) => ({ id: i, name: `App Number ${i}`, category: "AI & Chatbot", price: 1000 + i }));
    const html = promoTelegramMessages("morning", many, 1_000_000, { includeCtaLinks: false })[0];
    expect(telegramVisibleLength(html)).toBeGreaterThan(4096);
    const out = toTextVariant(html);
    expect(telegramVisibleLength(out)).toBeLessThanOrEqual(4096);
    expect(out).toContain("App Number 0 ");
    expect(out).not.toContain("App Number 159 ");
    expect(out.endsWith("📢 Channel: @axvaratech")).toBe(true);
    // Tag tetap seimbang: tidak ada baris yang terpotong separuh.
    expect((out.match(/<b>/g) ?? []).length).toBe((out.match(/<\/b>/g) ?? []).length);
  });
});

describe("enLinkCta", () => {
  it("builds the exact links line", () => {
    expect(enLinkCta("https://axvara.tech")).toBe(
      '\n\n🛒 <a href="https://t.me/Axvara_bot?start=beli">Order via Bot</a> · 🌐 <a href="https://axvara.tech">Website</a> · 📢 <a href="https://t.me/axvaratech">Channel</a>',
    );
  });
});

describe("toEnglish — real template output", () => {
  const morning = promoChannelMessages("morning", products)[0];
  const evening = promoChannelMessages("evening", products)[0];
  const cases: Array<[string, () => string]> = [
    ["market morning", () => morning],
    ["market evening", () => evening],
    ["games A", () => gamesPromoA([ml, ff, unknownGame])],
    ["games B (known hook)", () => gamesPromoB(ml)],
    ["games B (default hook)", () => gamesPromoB(unknownGame)],
    ["games C", () => gamesPromoC([ml, ff])],
    ["pedia A", () => pediaPromoA(rows)],
    ["pedia B", () => pediaPromoB([pkg, pkgLifetime])],
    ["pedia C", () => pediaPromoC(rows)],
  ];

  it.each(cases)("%s: translated, USD prices, no leftover Indonesian phrases", (_name, make) => {
    const html = make();
    expect(html).toMatch(/Rp\d/);
    const out = toEnglish(html, fx(), { nowMs: NOW });
    expect(out).not.toBeNull();
    expectEnglish(out as string);
  });

  it("converts every IDR amount with idrToUsdCents rounding and keeps emoji tags untouched", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on");
    const html = gamesPromoA([ml]);
    const out = toEnglish(html, fx(), { nowMs: NOW }) as string;
    expect(out).toContain("86 Diamonds — $1.58"); // 25300 / 16000 = 1.58125
    expect(out).toContain("172 Diamonds — $3.12"); // 49900 / 16000 = 3.119
    expect(out).toContain("Weekly Diamond Pass — $1.68"); // 26900 / 16000 = 1.68125
    expect([...html.matchAll(/<tg-emoji[^>]*>/g)].map((m) => m[0])).toEqual([...out.matchAll(/<tg-emoji[^>]*>/g)].map((m) => m[0]));
  });

  it("translates headings, categories and keeps casing style (upper/title)", () => {
    const out = toEnglish(morning, fx(), { nowMs: NOW }) as string;
    expect(out).toContain("<b>AXVARA PRODUCTS READY THIS MORNING</b>");
    expect(out).toContain("Everything you need in your favorite premium apps and tools.");
    expect(out).toContain("<b>STREAMING &amp; ENTERTAINMENT</b>");
    expect(out).toContain("<b>DESIGN &amp; VIDEO</b>");
    expect(out).toContain("<b>BUNDLE DEALS</b>");
    expect(out).toContain("<b>PRODUCTIVITY &amp; OFFICE</b>");
    expect(out).toContain("<b>PREMIUM PRODUCTS</b>");
    expect(out).toContain("Canva Pro — $0.77"); // 12345 / 16000 = 0.7716
    expect(toEnglish(evening, fx(), { nowMs: NOW })).toContain("AXVARA PRODUCTS READY THIS EVENING");
  });

  it("translates Pedia metric labels, per-1,000 quantities, refill and region perks", () => {
    const a = toEnglish(pediaPromoA(rows), fx(), { nowMs: NOW }) as string;
    expect(a).toContain("Views — from $0.08/1,000");
    expect(a).toContain("Monthly listeners — from $0.56/1,000");
    expect(a).toContain("it doesn't have to be 1,000");
    const b = toEnglish(pediaPromoB([pkg, pkgLifetime]), fx(), { nowMs: NOW }) as string;
    expect(b).toContain("1,000 followers — $1.88");
    expect(b).toContain("90-day refill");
    expect(b).toContain("Lifetime refill");
    expect(b).toContain("Low drop");
    expect(b).toContain("Mixed");
    expect(b).toContain("1,000 views — $1.88");
    const c = toEnglish(pediaPromoC(rows), fx(), { nowMs: NOW }) as string;
    expect(c).toContain("PRICE PER 1,000");
  });

  it("returns null when the FX snapshot is missing, stale, or from the future", () => {
    const html = gamesPromoA([ml]);
    expect(toEnglish(html, null, { nowMs: NOW })).toBeNull();
    expect(toEnglish(html, undefined, { nowMs: NOW })).toBeNull();
    expect(toEnglish(html, fx({ effectiveAt: new Date(NOW - 25 * 3_600_000).toISOString() }), { nowMs: NOW })).toBeNull();
    expect(toEnglish(html, fx({ effectiveAt: new Date(NOW + 60_000).toISOString() }), { nowMs: NOW })).toBeNull();
    expect(toEnglish(html, fx({ effectiveAt: "not-a-date" }), { nowMs: NOW })).toBeNull();
  });

  it("does not translate inside tag attributes", () => {
    const out = toEnglish('<a href="https://x.test/mulai?harga=Rp5.000">Rp5.000 mulai Rp1.000</a>', fx(), { nowMs: NOW }) as string;
    expect(out).toContain('href="https://x.test/mulai?harga=Rp5.000"');
    expect(out).toContain(">$0.31 from $0.06<");
  });
});

describe("build English variants", () => {
  it("en: translated + links CTA, within 4096", () => {
    const out = buildEnglishLinkVariant(gamesPromoA([ml, ff]), fx(), "https://axvara.tech", undefined, NOW) as string;
    expect(out.endsWith(enLinkCta("https://axvara.tech"))).toBe(true);
    expect(out).toContain("TODAY'S GAME TOP-UP PRICES");
    expect(telegramVisibleLength(out)).toBeLessThanOrEqual(4096);
    expect(buildEnglishLinkVariant(gamesPromoA([ml]), null, "https://axvara.tech", undefined, NOW)).toBeNull();
  });

  it("en_text: translated, no anchors/URLs, mention CTA, within 4096 for huge catalogs", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ id: i, name: `App Number ${i}`, category: "AI & Chatbot", price: 1000 + i }));
    const html = promoTelegramMessages("morning", many, 1_000_000, { includeCtaLinks: false })[0];
    const out = buildEnglishTextVariant(html, fx(), undefined, NOW) as string;
    expect(out).not.toMatch(/<a\b|https?:\/\//);
    expect(out.endsWith("\n\n🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech")).toBe(true);
    expect(telegramVisibleLength(out)).toBeLessThanOrEqual(4096);
    expect(buildEnglishTextVariant(html, null, undefined, NOW)).toBeNull();
  });
});

describe("no-channel text variants (includeChannel=false)", () => {
  const off = { includeChannel: false };
  it("textCta keeps only the bot line; default unchanged", () => {
    expect(textCta(undefined, off)).toBe("\n\n🛒 Order: @Axvara_bot");
    expect(textCta(undefined, { includeChannel: true })).toBe("\n\n🛒 Order: @Axvara_bot\n📢 Channel: @axvaratech");
  });

  it("toTextVariant / en_text end with the bot line only and drop channel mentions from the body", () => {
    const html = "<b>PROMO</b>\n📢 Join Channel kami @axvaratech\n✅ Netflix Premium — Rp20.500";
    const id = toTextVariant(html, undefined, off);
    expect(id.endsWith("\n\n🛒 Order: @Axvara_bot")).toBe(true);
    expect(id).toContain("Netflix Premium");
    expect(id).not.toMatch(/channel|axvaratech/i);
    const en = buildEnglishTextVariant(html, fx(), undefined, NOW, off) as string;
    expect(en.endsWith("\n\n🛒 Order: @Axvara_bot")).toBe(true);
    expect(en).toContain("$1.28");
    expect(en).not.toMatch(/channel|axvaratech/i);
    expect(toTextVariant(html)).toContain("Channel: @axvaratech");
  });
});

describe("plainEmoji option", () => {
  const html = '<tg-emoji emoji-id="123">🔥</tg-emoji> <b>PROMO</b>\n✅ Netflix Premium — Rp20.500';
  it("replaces tg-emoji with the fallback char, independent of the channel flag", () => {
    for (const includeChannel of [true, false]) {
      const id = toTextVariant(html, undefined, { includeChannel, plainEmoji: true });
      expect(id).not.toContain("tg-emoji");
      expect(id.startsWith("🔥 <b>PROMO</b>")).toBe(true);
      expect(id.includes("Channel: @axvaratech")).toBe(includeChannel);
      const en = buildEnglishTextVariant(html, fx(), undefined, NOW, { includeChannel, plainEmoji: true }) as string;
      expect(en).not.toContain("tg-emoji");
      expect(en).toContain("🔥");
    }
    expect(toTextVariant(html)).toContain('<tg-emoji emoji-id="123">🔥</tg-emoji>');
  });
});

describe("fitVisible", () => {
  it("is a no-op when short and drops empty category headers when trimming", () => {
    expect(fitVisible("<b>hi</b>", 100)).toBe("<b>hi</b>");
    const html = ["head", "⁣<b>CAT A</b>", "✅ a1 — Rp1.000", "", "⁣<b>CAT B</b>", "✅ b1 — Rp2.000", "", "footer"].join("\n");
    const out = fitVisible(html, telegramVisibleLength(html) - 5);
    expect(out).not.toContain("b1");
    expect(out).not.toContain("CAT B");
    expect(out).toContain("a1");
    expect(out).toContain("footer");
  });
});
