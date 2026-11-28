import { afterEach, describe, expect, it, vi } from "vitest";
import {
  gamesPromoA, gamesPromoB, gamesPromoC, gamesPromoGameFromDetail, gamesPromoKeyboard,
  pediaPromoA, pediaPromoB, pediaPromoC, pediaPromoKeyboard,
  pediaPromoPackagesFromCatalog, pediaPromoRowsFromCatalog, pickGamesSpotlight, gamesPromoPassFromDetail,
  type GamesPromoGame, type PediaPromoPackage, type PediaPromoRow,
} from "@/lib/telegram/promo-games-pedia";
import { telegramVisibleLength } from "@/lib/telegram/promo-digest";
import { GAME_ITEM_EMOJI, GAME_ITEM_EMOJI_ANIMATED, GAME_LOGO_EMOJI_ANIMATED, GAMES_MARK_EMOJI_ANIMATED } from "@/lib/telegram/games-emoji";
import { CUSTOM_EMOJI_MAP } from "@/lib/telegram/custom-emoji-map";

afterEach(() => vi.unstubAllEnvs());

const ml: GamesPromoGame = {
  slug: "mobile-legends", name: "Mobile Legends", currency: "diamond", minPrice: 1600,
  nominals: [{ name: "86 Diamond", price: 25300 }, { name: "172 Diamond", price: 49900 }],
};
const hsr: GamesPromoGame = {
  slug: "honkai-star-rail", name: "Honkai Star Rail", currency: "topup", minPrice: 16300,
  nominals: [{ name: "60 Oneiric Shard (ID)", price: 16300, regionCode: "ID" }],
};
const rows: PediaPromoRow[] = [
  { platform: "instagram", metric: "followers", per1k: 12000 },
  { platform: "instagram", metric: "likes", per1k: 3900 },
  { platform: "tiktok", metric: "views", per1k: 1200 },
];
const pkg: PediaPromoPackage = {
  platform: "instagram", metric: "followers", title: "Followers Global Real", qty: 1000, price: 30000,
  per1k: 30000, refillDays: 90, speed: "Mulai 0–4 jam", region: "global", dropLabel: "less_drop",
};

describe("promo Games", () => {
  it("A memformat harga Rp bertitik dan tetap di bawah 4096", () => {
    const text = gamesPromoA([ml, hsr]);
    expect(text).toContain("Rp25.300");
    expect(text).toContain("Rp49.900");
    expect(text).toContain("86 Diamond");
    expect(text).toContain("Oneiric Shard");
    expect(text).not.toContain("(ID)");
    expect(telegramVisibleLength(text)).toBeLessThanOrEqual(4096);
  });
  it("A memakai logo AXVARA Games + logo game berputar dan ikon item animasi per nominal", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on");
    const text = gamesPromoA([ml, hsr]);
    expect(text.startsWith(`<tg-emoji emoji-id="${GAMES_MARK_EMOJI_ANIMATED}">🎮</tg-emoji> <b>`)).toBe(true);
    expect(text).toContain(`<tg-emoji emoji-id="${GAME_LOGO_EMOJI_ANIMATED["mobile-legends"]}">🎮</tg-emoji> <b>MOBILE LEGENDS</b>`);
    const icon = (key: string, glyph: string) => `<tg-emoji emoji-id="${GAME_ITEM_EMOJI_ANIMATED[key]}">${glyph}</tg-emoji>`;
    // Tier ikon mengikuti peringkat harga di daftar (sama seperti web): 1 diamond → tumpukan.
    expect(text).toContain(`${icon("mlbb-diamond-1", "💎")} 86 Diamond — Rp25.300`);
    expect(text).toContain(`${icon("mlbb-diamond-2", "💎")} 172 Diamond — Rp49.900`);
    expect(text).toContain(`${icon("hsr-shard-1", "🪙")} 60 Oneiric Shard`);
    expect(text).not.toContain(CUSTOM_EMOJI_MAP["💎"]);
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "off");
    const plain = gamesPromoA([ml, hsr]);
    expect(plain).not.toContain("<tg-emoji");
    expect(plain).toContain("💎 86 Diamond — Rp25.300");
  });
  it("ikon item memakai versi animasi dan jatuh ke pack statis bila belum ada", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on");
    const roblox: GamesPromoGame = { slug: "roblox", name: "Roblox", currency: "robux", minPrice: 1, nominals: [{ name: "80 Robux", price: 15000 }] };
    expect(GAME_ITEM_EMOJI_ANIMATED["robux-1"]).toBeUndefined();
    expect(gamesPromoA([roblox])).toContain(`<tg-emoji emoji-id="${GAME_ITEM_EMOJI["robux-1"]}">🪙</tg-emoji> 80 Robux`);
  });
  it("A menaruh 1 membership/pass sebagai baris terakhir tanpa mengurangi 4 nominal", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on");
    const four: GamesPromoGame = {
      ...ml,
      nominals: [{ name: "5 Diamond", price: 1700 }, { name: "86 Diamond", price: 25300 }, { name: "172 Diamond", price: 49900 }, { name: "344 Diamond", price: 104400 }],
      pass: { name: "Weekly Diamond Pass", price: 26900, regionCode: null, category: "pass" },
    };
    const block = gamesPromoA([four]).split("MOBILE LEGENDS</b>\n")[1].split("\n\n")[0].split("\n");
    expect(block).toHaveLength(5);
    expect(block[4]).toBe(`<tg-emoji emoji-id="${GAME_ITEM_EMOJI_ANIMATED["ml-weekly-diamond-pass"]}">💎</tg-emoji> Weekly Diamond Pass — Rp26.900`);
    expect(gamesPromoA([{ ...four, pass: null }]).split("MOBILE LEGENDS</b>\n")[1].split("\n\n")[0].split("\n")).toHaveLength(4);
  });
  it("pemilih pass: preferensi per game, tanpa bundel/region lain, null bila tidak ada", () => {
    const sku = (name: string, price: number, category = "pass", region_code: string | null = null, type_label: string | null = "Membership", available = true) =>
      ({ name, price, available, category, region_code, type_label });
    expect(gamesPromoPassFromDetail("mobile-legends", [
      sku("Weekly Diamond Pass (Brazil)", 23600, "pass", "BR", "Brasil"),
      sku("Weekly Diamond Pass", 26900),
      sku("Weekly Diamond Pass (Indonesia)", 32400, "pass", "ID", "Indonesia"),
      sku("Weekly Diamond Pass 2x", 20000),
      sku("Twilight Pass", 15000),
      sku("5 Diamond", 1700, "topup", null, null),
    ])).toMatchObject({ name: "Weekly Diamond Pass", price: 26900, regionCode: null });
    expect(gamesPromoPassFromDetail("free-fire", [
      sku("Level Up Pass - Level 6", 4900),
      sku("Europe Weekly Lite", 5600, "pass", null, "Europe"),
      sku("Membership Mingguan", 26600),
      sku("Membership Mingguan X2", 20000),
      sku("Membership Bulanan", 77600),
    ])?.name).toBe("Membership Mingguan");
    expect(gamesPromoPassFromDetail("genshin-impact", [
      sku("60 Chronal Nexus", 16800, "other", null, "Chronal Nexus"),
      sku("Blessing Of The Welkin Moon", 80700, "other"),
      sku("Blessing Of The Welkin Moon 2x", 70000, "other"),
    ])?.name).toBe("Blessing Of The Welkin Moon");
    expect(gamesPromoPassFromDetail("honkai-star-rail", [
      sku("Express Supply Pass (PH)", 80400, "pass", "PH", "Filipina"),
      sku("Express Supply Pass (ID)", 85200, "pass", "ID", "Indonesia"),
      sku("Express Supply Pass", 87400),
    ])).toMatchObject({ name: "Express Supply Pass (ID)", regionCode: "ID" });
    // Game tanpa preferensi → pass standar termurah; first top up bukan pass.
    expect(gamesPromoPassFromDetail("honor-of-kings", [
      sku("Weekly Card Plus", 55100), sku("Weekly Card", 18800), sku("First Top Up 50", 9000, "first_topup"),
    ])?.name).toBe("Weekly Card");
    expect(gamesPromoPassFromDetail("pubg-mobile", [sku("PUBG Royale Pass", 196000, "pass", null, "UC", false)])).toBeNull();
    expect(gamesPromoPassFromDetail("valorant", [sku("475 VP", 54700, "topup", null, "Points")])).toBeNull();
    // gamesPromoGameFromDetail mengisi pass tanpa memotong nominal reguler.
    const game = gamesPromoGameFromDetail({ slug: "honor-of-kings", name: "Honor of Kings" }, [
      sku("8 Tokens", 1600, "topup", null, "Tokens"), sku("80 + 8 Tokens", 16300, "topup", null, "Tokens"),
      sku("240 Tokens", 48300, "topup", null, "Tokens"), sku("400 Tokens", 80800, "topup", null, "Tokens"),
      sku("Weekly Card", 18800),
    ], 1600);
    expect(game.nominals).toHaveLength(4);
    expect(game.pass?.name).toBe("Weekly Card");
  });
  it("A membuang blok paling bawah bila melewati batas", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ ...ml, slug: `g${i}`, name: `Game ${i}` }));
    const text = gamesPromoA(many);
    expect(telegramVisibleLength(text)).toBeLessThanOrEqual(4096);
    expect(text).toContain("GAME 0");
    expect(text).not.toContain("GAME 79");
  });
  it("B menyorot satu game; C satu baris per game", () => {
    const b = gamesPromoB(ml);
    expect(b).toContain("MOBILE LEGENDS");
    expect(b).toContain("Mulai dari Rp1.600");
    const c = gamesPromoC([ml, hsr]);
    expect(c.match(/mulai Rp/g)).toHaveLength(2);
    expect(c).toContain("Rp16.300");
  });
  it("input kosong menghasilkan string kosong", () => {
    expect(gamesPromoA([])).toBe("");
    expect(gamesPromoA([{ ...ml, nominals: [] }])).toBe("");
    expect(gamesPromoB(null)).toBe("");
    expect(gamesPromoB({ ...ml, nominals: [] })).toBe("");
    expect(gamesPromoC([])).toBe("");
    expect(pickGamesSpotlight([])).toBeNull();
  });
  it("spotlight berotasi per hari dari game yang punya nominal", () => {
    const list = [ml, { ...ml, slug: "free-fire", name: "Free Fire" }, { ...ml, slug: "x", nominals: [] }];
    const a = pickGamesSpotlight(list, new Date("2026-11-29T03:00:00Z"));
    const b = pickGamesSpotlight(list, new Date("2026-11-30T03:00:00Z"));
    expect(a?.slug).not.toBe(b?.slug);
    expect(a?.nominals.length).toBeGreaterThan(0);
  });
  it("pemilih nominal memakai target populer, varian termurah, dan hanya yang tersedia", () => {
    const game = gamesPromoGameFromDetail({ slug: "mobile-legends", name: "Mobile Legends", currency: "diamond" }, [
      { name: "86 Diamond", price: 26000, available: true, category: "topup", region_code: null },
      { name: "86 Diamond", price: 25300, available: true, category: "topup", region_code: null },
      { name: "172 Diamond", price: 50000, available: false, category: "topup", region_code: null },
      { name: "257 Diamond", price: 78300, available: true, category: "topup", region_code: "BR" },
      { name: "344 Diamond", price: 104400, available: true, category: "topup", region_code: "ID" },
    ], 1600);
    expect(game.nominals.map((n) => [n.name, n.price])).toEqual([["86 Diamond", 25300], ["344 Diamond", 104400]]);
  });
  it("fallback memilih varian termurah >= Rp5.000 bila game tak punya target", () => {
    const game = gamesPromoGameFromDetail({ slug: "baru", name: "Game Baru" }, [
      { name: "5 Diamond", price: 800, available: true },
      { name: "20 Diamond", price: 6000, available: true },
      { name: "40 Diamond", price: 12000, available: true },
      { name: "80 Diamond", price: 24000, available: true },
      { name: "160 Diamond", price: 48000, available: true },
    ], 800);
    expect(game.nominals.map((n) => n.price)).toEqual([800, 6000, 12000]);
  });
  it("nominal tersebar: entry termurah, 2 populer, 1 paket besar, tanpa jumlah kembar (owner 29 Nov 2026)", () => {
    const sku = (name: string, price: number, region_code: string | null = null, category = "topup") =>
      ({ name, price, available: true, category, region_code });
    const game = gamesPromoGameFromDetail({ slug: "mobile-legends", name: "Mobile Legends", currency: "diamond" }, [
      sku("5 Diamonds (Filipina)", 1600, "PH"),
      sku("3 Diamond", 1700),
      sku("5 Diamond", 1700),
      sku("5 Diamonds (Indonesia)", 1800, "ID"),
      sku("Weekly Diamond Pass", 1500, null, "pass"),
      sku("86 Diamond", 25300),
      sku("86 Diamonds (Indonesia)", 24900, "ID"),
      sku("172 Diamond", 49900),
      sku("257 Diamond", 74800),
      sku("344 Diamond", 104400),
      sku("1.412 Diamond", 420000),
    ], 1600);
    expect(game.nominals.map((n) => [n.name, n.price])).toEqual([
      ["5 Diamond", 1700],
      ["86 Diamonds (Indonesia)", 24900],
      ["172 Diamond", 49900],
      ["344 Diamond", 104400],
    ]);
    expect(game.nominals[0].regionCode).toBeNull();
    // "300+30" dan "330" adalah jumlah yang sama: hanya yang lebih murah tampil.
    const other = gamesPromoGameFromDetail({ slug: "baru", name: "Game Baru" }, [
      sku("10 Crystal", 2000),
      sku("300+30 Crystal", 6000),
      sku("330 Crystal", 5500),
      sku("980+110 Crystal", 20000),
    ], 2000);
    expect(other.nominals.map((n) => n.name)).toEqual(["10 Crystal", "330 Crystal", "980+110 Crystal"]);
  });
  it("keyboard Games memuat bot dan website /games", () => {
    const row = gamesPromoKeyboard().inline_keyboard[0];
    expect(row[0].text).toBe("🎮 Top Up di Bot");
    expect(row[1].url).toMatch(/\/games$/);
  });
});

describe("promo Pedia", () => {
  it("A mengelompokkan per platform dengan harga per 1.000", () => {
    const text = pediaPromoA(rows);
    expect(text).toContain("INSTAGRAM");
    expect(text).toContain("Followers — mulai Rp12.000/1.000");
    expect(text).toContain("TIKTOK");
    expect(telegramVisibleLength(text)).toBeLessThanOrEqual(4096);
  });
  it("B memuat manfaat refill nyata dan angka Rp bertitik", () => {
    const text = pediaPromoB([pkg]);
    expect(text).toContain("1.000 followers — Rp30.000");
    expect(text).toContain("Refill 90 hari");
    expect(text).toContain("Drop rendah");
    expect(pediaPromoB([{ ...pkg, refillDays: 3650 }])).toContain("Refill seumur hidup");
    expect(pediaPromoB([{ ...pkg, refillDays: 0, dropLabel: "unknown" }])).not.toContain("Refill");
  });
  it("C satu baris per platform", () => {
    const text = pediaPromoC(rows);
    expect(text).toContain("Followers Rp12.000 · Likes Rp3.900");
    expect(text.split("\n").filter((l) => l.includes("—"))).toHaveLength(2);
  });
  it("input kosong menghasilkan string kosong dan escape HTML aman", () => {
    expect(pediaPromoA([])).toBe("");
    expect(pediaPromoB([])).toBe("");
    expect(pediaPromoC([])).toBe("");
    expect(pediaPromoB([{ ...pkg, title: "A <b> & B" }])).toContain("A &lt;b&gt; &amp; B");
  });
  it("B dan A tetap di bawah 4096 untuk input besar", () => {
    const manyRows = Array.from({ length: 300 }, (_, i) => ({ platform: `p${i}`, metric: "followers", per1k: 1000 + i }));
    expect(telegramVisibleLength(pediaPromoA(manyRows))).toBeLessThanOrEqual(4096);
    expect(telegramVisibleLength(pediaPromoC(manyRows))).toBeLessThanOrEqual(4096);
    const manyGames = Array.from({ length: 300 }, (_, i) => ({ ...ml, slug: `g${i}`, name: `Game ${i}` }));
    expect(telegramVisibleLength(gamesPromoC(manyGames))).toBeLessThanOrEqual(4096);
  });
  it("mapper katalog: harga terendah per 1.000 dan tier refill termurah", () => {
    const tier = (o: Record<string, unknown>) => ({ refill_days: 0, prices: { "1000": 1 }, price_per_1k: 1, ...o });
    const products = [
      { slug: "followers-instagram", platform: "instagram", metric: "followers", tiers: [
        tier({ price_per_1k: 14000, refill_days: 0, refill_mode: "none", public_name: "Murah", prices: { "1000": 14000 } }),
        tier({ price_per_1k: 30000, refill_days: 90, refill_mode: "manual", public_name: "Refill", prices: { "1000": 30000 } }),
        tier({ price_per_1k: 20000, refill_days: 60, refill_mode: "api", drop_label: "high_drop", public_name: "Drop", prices: { "1000": 20000 } }),
      ] },
    ];
    expect(pediaPromoRowsFromCatalog(products)).toEqual([{ platform: "instagram", metric: "followers", per1k: 14000 }]);
    const [p] = pediaPromoPackagesFromCatalog(products);
    expect(p).toMatchObject({ title: "Refill", price: 30000, refillDays: 90 });
    expect(pediaPromoKeyboard().inline_keyboard[0][1].url).toMatch(/\/pedia$/);
  });
});
