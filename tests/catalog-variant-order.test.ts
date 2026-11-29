// N11 — urutan varian pembeli: tersedia dulu, durasi pendek→panjang, harga naik.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { getProductDetail } from "@/lib/catalog";
import { variantsKeyboard } from "@/lib/telegram/keyboards";
import { daysFromText, sortBuyerVariants, variantDurationDays, type OrderableVariant } from "@/lib/catalog-variant-order";

let n = 0;
const v = (label: string, price: number, over: Partial<OrderableVariant> = {}): OrderableVariant =>
  ({ id: ++n, label, price, stock: 5, sort_order: 0, ...over });
const order = (xs: OrderableVariant[]) => sortBuyerVariants(xs).map((x) => x.label);

describe("daysFromText", () => {
  it.each([
    ["7 Hari", 7], ["1 Bulan", 30], ["Pro 6–7 Bulan", 180], ["12 Bulan", 360], ["1 Tahun", 365],
    ["2 Minggu", 14], ["3 Months", 90],
  ])("%s", (t, d) => expect(daysFromText(t)).toBe(d));
  it("lifetime terpanjang, tanpa durasi null", () => {
    expect(daysFromText("Lifetime")).toBeGreaterThan(365 * 100);
    expect(daysFromText("Premium")).toBeNull();
    expect(daysFromText("1000 Credits")).toBeNull();
  });
  it("duration_* terstruktur menang atas label", () => {
    expect(variantDurationDays(v("X", 1, { duration_value: 2, duration_unit: "month" }))).toBe(60);
    expect(variantDurationDays(v("X", 1, { duration_unit: "lifetime" }))).toBeGreaterThan(36500);
  });
});

describe("sortBuyerVariants", () => {
  it("contoh CapCut", () => {
    const out = order([
      v("7 Hari Sharing", 6000), v("Pro 6–7 Bulan Individual", 185800), v("7 Hari Private", 9500),
      v("1 Bulan Sharing", 20000), v("1 Bulan Private", 30000),
      v("14 Hari Private", 12000, { stock: 0 }), v("Team 1 Bulan", 25000, { stock: 0 }),
      v("28 Hari", 18000, { stock: 0 }), v("15 Hari Private", 13000, { stock: 0 }),
    ]);
    expect(out).toEqual([
      "7 Hari Sharing", "7 Hari Private", "1 Bulan Sharing", "1 Bulan Private", "Pro 6–7 Bulan Individual",
      "14 Hari Private", "15 Hari Private", "28 Hari", "Team 1 Bulan",
    ]);
  });
  it("tanpa durasi → harga naik; lifetime terakhir di antara durasi; tanpa durasi setelahnya", () => {
    expect(order([v("Pro", 300), v("Basic", 100), v("Plus", 200)])).toEqual(["Basic", "Plus", "Pro"]);
    expect(order([v("Premium", 1), v("Lifetime", 500), v("1 Tahun", 400), v("1 Bulan", 900)]))
      .toEqual(["1 Bulan", "1 Tahun", "Lifetime", "Premium"]);
  });
  it("tie-break sort_order lalu id", () => {
    const a = v("A 1 Bulan", 10, { sort_order: 2 }), b = v("B 1 Bulan", 10, { sort_order: 1 });
    expect(sortBuyerVariants([a, b]).map((x) => x.label)).toEqual(["B 1 Bulan", "A 1 Bulan"]);
  });
  it("unique tanpa inventory dianggap habis", () => {
    expect(order([v("1 Bulan U", 1, { fulfillment_mode: "unique", inventory_available: 0 }), v("1 Tahun", 9)]))
      .toEqual(["1 Tahun", "1 Bulan U"]);
  });
});

describe("integrasi getProductDetail + keyboard bot", () => {
  let fx: ReturnType<typeof createD1Fixture>;
  beforeEach(() => {
    fx = createD1Fixture();
    vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
    fx.sql.exec(`
      INSERT OR IGNORE INTO categories(id, name, slug, sort_order) VALUES (1, 'Editing', 'editing', 1);
      INSERT INTO products(id, category_id, name, slug, price, stock, is_active, telegram_enabled, sort_order) VALUES (1, 1, 'CapCut', 'capcut', 6000, 5, 1, 1, 1);
      INSERT INTO product_variants(id, product_id, sku, label, price, stock, min_qty, is_active, sort_order, fulfillment_mode) VALUES
        (1, 1, 'A', '12 Bulan', 100000, 5, 1, 1, 0, 'manual'),
        (2, 1, 'B', '7 Hari', 6000, 0, 1, 1, 1, 'manual'),
        (3, 1, 'C', '1 Bulan', 30000, 5, 1, 1, 2, 'manual'),
        (4, 1, 'D', '1 Bulan Murah', 20000, 5, 1, 1, 3, 'manual'),
        (5, 1, 'E', '7 Hari Basic', 7000, 5, 1, 1, 4, 'manual');
    `);
  });
  afterEach(() => { fx.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("detail mengikuti urutan pembeli dan keyboard bot mempertahankannya", async () => {
    const detail = await getProductDetail(1);
    expect(detail!.variants.map((x) => x.label)).toEqual(["7 Hari Basic", "1 Bulan Murah", "1 Bulan", "12 Bulan", "7 Hari"]);
    const kb = variantsKeyboard(1, detail!.variants.map((x) => ({ ...x })));
    const texts = kb.inline_keyboard.slice(0, 5).map((r) => r[0].text);
    expect(texts[0]).toContain("7 Hari Basic");
    expect(texts[3]).toContain("12 Bulan");
    expect(texts[4]).toContain("❌");
  });
});
