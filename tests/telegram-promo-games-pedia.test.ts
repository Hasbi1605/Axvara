import { describe, expect, it } from "vitest";
import {
  gamesPromoA, gamesPromoB, gamesPromoC, gamesPromoGameFromDetail, gamesPromoKeyboard,
  pediaPromoA, pediaPromoB, pediaPromoC, pediaPromoKeyboard,
  pediaPromoPackagesFromCatalog, pediaPromoRowsFromCatalog, pickGamesSpotlight,
  type GamesPromoGame, type PediaPromoPackage, type PediaPromoRow,
} from "@/lib/telegram/promo-games-pedia";
import { telegramVisibleLength } from "@/lib/telegram/promo-digest";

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
    expect(game.nominals.map((n) => n.price)).toEqual([6000, 12000, 24000]);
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
