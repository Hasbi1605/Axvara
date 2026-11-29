// N6 — Kartu restok DM Telegram (migrasi 0172): builder, jam senyap, detektor
// pusat (snapshot + jendela gabung 10 menit), urutan penerima, dan sender.
// Fixture D1: SQLite nyata dari drizzle/schema.sql.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { UUID, type BroadcastSnapshot } from "@/lib/broadcasts/model";
import { cb } from "@/lib/telegram/keyboards";
import {
  isRestockQuietHours,
  restockCampaignId,
  restockCardHtml,
  restockCardKeyboard,
  restockCardPrice,
} from "@/lib/telegram/restock-card";
import { tgDisplayPrice } from "@/lib/telegram/render-prefs";
import type { FxSnapshot } from "@/lib/payments/fx";
import {
  RESTOCK_CARD_LOW_STOCK_MIN_DELTA,
  RESTOCK_CARD_LOW_STOCK_THRESHOLD,
  RESTOCK_CARD_MERGE_WINDOW_MS,
  RESTOCK_CARD_SUPPLIER_COOLDOWN_MS,
  RESTOCK_CARD_SUPPLIER_LARGE_COOLDOWN_MS,
  TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY,
  detectRestockCards,
} from "@/lib/telegram/restock-card-detector";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: send,
  sendPhoto: vi.fn(async () => ({ ok: true })),
  editMessageReplyMarkup: vi.fn(async () => ({ ok: true })),
  getChat: vi.fn(async () => ({ ok: false })),
}));

const T0 = new Date("2026-11-29T03:00:00Z"); // 10.00 WIB
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

describe("restockCardHtml / keyboard", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("renders the owner-approved Indonesian card with the app logo", () => {
    vi.stubEnv("TELEGRAM_CUSTOM_EMOJI", "on");
    const html = restockCardHtml({ productName: "Netflix Premium", variantLabel: "1 Bulan", price: 20500, added: 8, total: 12, locale: "id" });
    expect(html).toBe([
      "🔔 <b>RESTOK!</b>",
      '<tg-emoji emoji-id="5366477429223209600">✅</tg-emoji> <b>Netflix Premium — 1 Bulan</b>',
      "💰 Harga: Rp20.500",
      "➕ Ditambah: +8 stok",
      "📊 Total tersedia: 12",
    ].join("\n"));
  });

  it("renders the English card and falls back to ✅ for unknown apps", () => {
    const html = restockCardHtml({ productName: "Zzz Tool", variantLabel: "1 Month", price: 1234567, added: 1200, total: 1500, locale: "en" });
    expect(html).toBe([
      "🔔 <b>NEW STOCK ADDED!</b>",
      "✅ <b>Zzz Tool — 1 Month</b>",
      "💰 Price: Rp1.234.567",
      "➕ Added: +1,200 stock",
      "📊 Total available: 1,500",
    ].join("\n"));
  });

  it("renders the English card in USD when a fresh FX snapshot is given, matching tgDisplayPrice", () => {
    const fx: FxSnapshot = {
      rateText: "18363.07",
      rateNum: "1836307",
      rateDen: "100",
      effectiveAt: T0.toISOString(),
      source: "nowpayments-estimate",
    };
    const expectedUsd = tgDisplayPrice(24800, { locale: "en", displayCurrency: "USD", fx });
    expect(expectedUsd).toBe("$1.35");
    const enHtml = restockCardHtml({ productName: "ExpressVPN", variantLabel: "1 Month", price: 24800, added: 1, total: 1, locale: "en", fx });
    expect(enHtml).toContain("💰 Price: $1.35");
    expect(restockCardPrice(29800, "en", fx)).toEqual({ text: "$1.62", currency: "USD" });
    // ID selalu Rupiah walau FX diberikan.
    const idHtml = restockCardHtml({ productName: "ExpressVPN", variantLabel: "1 Bulan", price: 24800, added: 1, total: 1, locale: "id", fx });
    expect(idHtml).toContain("💰 Harga: Rp24.800");
    expect(restockCardPrice(24800, "id", fx)).toEqual({ text: "Rp24.800", currency: "IDR" });
    // FX rusak fallback jujur ke Rupiah tanpa throw.
    const brokenFx: FxSnapshot = { ...fx, rateNum: "0" };
    expect(restockCardPrice(24800, "en", brokenFx)).toEqual({ text: "Rp24.800", currency: "IDR" });
  });

  it("escapes HTML in product/variant names and drops a duplicate variant label", () => {
    const html = restockCardHtml({ productName: "A<b>&\"C", variantLabel: "x</b><i>", price: 1, added: 1, total: 1, locale: "id" });
    expect(html).toContain("<b>A&lt;b&gt;&amp;&quot;C — x&lt;/b&gt;&lt;i&gt;</b>");
    expect(html).not.toContain("<i>");
    const same = restockCardHtml({ productName: "Canva Pro", variantLabel: "canva pro", price: 1, added: 1, total: 1, locale: "id" });
    expect(same).toContain("<b>Canva Pro</b>");
  });

  it("buy button opens the variant (same callback as cb.variant) with success style", () => {
    expect(restockCardKeyboard(42, "id")).toEqual({ inline_keyboard: [[{ text: "🛒 Beli sekarang", callback_data: cb.variant(42), style: "success" }]] });
    expect(restockCardKeyboard(42, "en").inline_keyboard[0][0].text).toBe("🛒 Buy now");
  });
});

describe("isRestockQuietHours (Asia/Jakarta 22.00–07.00)", () => {
  it.each([
    ["2026-11-29T14:59:00Z", false], // 21.59 WIB
    ["2026-11-29T15:00:00Z", true], // 22.00 WIB
    ["2026-11-29T23:59:00Z", true], // 06.59 WIB
    ["2026-11-30T00:00:00Z", false], // 07.00 WIB
  ])("%s → %s", (iso, quiet) => {
    expect(isRestockQuietHours(new Date(iso))).toBe(quiet);
  });
});

describe("restockCampaignId", () => {
  it("is a deterministic UUID-v4-shaped id per variant/window/locale", async () => {
    const a = await restockCampaignId(7, T0.toISOString(), "id");
    expect(a).toMatch(UUID);
    expect(await restockCampaignId(7, T0.toISOString(), "id")).toBe(a);
    expect(await restockCampaignId(7, T0.toISOString(), "en")).not.toBe(a);
    expect(await restockCampaignId(8, T0.toISOString(), "id")).not.toBe(a);
  });
});

describe("detectRestockCards", () => {
  let fx: ReturnType<typeof createD1Fixture>;
  const db = () => createDatabaseAccess(fx.db);
  const run = (now: Date) => detectRestockCards(db(), now);
  const setFlag = (value: string) => fx.sql.prepare(
    `INSERT INTO store_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
  ).run(TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY, value);
  const product = (id: number, name: string, extra: Partial<{ is_active: number; telegram_enabled: number }> = {}) =>
    fx.sql.prepare(`INSERT INTO products(id,name,slug,price,stock,is_active,telegram_enabled) VALUES(?,?,?,1000,0,?,?)`)
      .run(id, name, `p-${id}`, extra.is_active ?? 1, extra.telegram_enabled ?? 1);
  const variant = (id: number, productId: number, stock: number, mode = "shared", extra: { wr?: string; label?: string } = {}) =>
    fx.sql.prepare(`INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active,wr_variant_id) VALUES(?,?,?,?,20500,?,?,1,?)`)
      .run(id, productId, `SKU-${id}`, extra.label ?? "1 Bulan", stock, mode, extra.wr ?? null);
  const setStock = (id: number, stock: number) => fx.sql.prepare(`UPDATE product_variants SET stock=? WHERE id=?`).run(stock, id);
  const user = (id: string, opts: { locale?: string | null; currency?: string | null; optOut?: number; blocked?: number } = {}) =>
    fx.sql.prepare(`INSERT INTO telegram_users(user_id,chat_id,locale,display_currency,broadcast_opt_out,is_blocked) VALUES(?,?,?,?,?,?)`)
      .run(id, id, opts.locale ?? null, opts.currency ?? null, opts.optOut ?? 0, opts.blocked ?? 0);
  const seedFx = (rateText: string, effectiveAt: string) =>
    fx.sql.prepare(
      `INSERT INTO crypto_market_snapshot(id,fx_rate_text,fx_source,fx_effective_at) VALUES(1,?,'nowpayments-estimate',?)
       ON CONFLICT(id) DO UPDATE SET fx_rate_text=excluded.fx_rate_text, fx_source=excluded.fx_source, fx_effective_at=excluded.fx_effective_at`,
    ).run(rateText, effectiveAt);
  const campaigns = () => fx.sql.prepare(`SELECT id, snapshot_json, status, created_by FROM broadcast_campaigns ORDER BY id`).all() as { id: string; snapshot_json: string; status: string; created_by: string }[];
  const state = (id: number) => fx.sql.prepare(`SELECT * FROM restock_card_state WHERE variant_id=?`).get(id) as Record<string, unknown> | undefined;
  const snapshots = () => campaigns().map((c) => JSON.parse(c.snapshot_json) as BroadcastSnapshot);
  const addUnits = (productId: number, variantId: number, n: number, status = "available") => {
    for (let i = 0; i < n; i++) {
      fx.sql.prepare(`INSERT INTO fulfillment_inventory(product_id,variant_id,secret_ciphertext,secret_iv,secret_fingerprint,status) VALUES(?,?,?,?,?,?)`)
        .run(productId, variantId, "c", "iv", `fp-${variantId}-${Math.random()}`, status);
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network disabled"); }));
    fx = createD1Fixture();
    product(1, "Netflix Premium");
    variant(10, 1, 2);
    user("100");
  });
  afterEach(() => { fx.close(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("first run only seeds the snapshot, even with the flag on", async () => {
    setFlag("true");
    const out = await run(T0);
    expect(out).toMatchObject({ seeded: true, enabled: false, written: 1, cards: 0 });
    expect(state(10)).toMatchObject({ level: 2, pending_since: null });
    expect(campaigns()).toHaveLength(0);
  });

  it("merges a burst inside the 3-minute window into ONE card per locale with the latest totals", async () => {
    expect(RESTOCK_CARD_MERGE_WINDOW_MS).toBe(3 * MIN);
    user("200", { locale: "en" });
    await run(T0);
    setFlag("true");
    setStock(10, 10);
    expect(await run(at(MIN))).toMatchObject({ opened: 1, cards: 0 });
    setStock(10, 13);
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 0, cards: 0 });
    expect(state(10)).toMatchObject({ pending_added: 11, level: 13 });
    expect(campaigns()).toHaveLength(0);

    const out = await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    expect(out).toMatchObject({ cards: 1, campaigns: 2, deliveries: 2 });
    const snaps = snapshots();
    const id = snaps.find((s) => s.restock?.locale === "id")!;
    const en = snaps.find((s) => s.restock?.locale === "en")!;
    expect(id.restock!.messageHtml).toContain("➕ Ditambah: +11 stok");
    expect(id.restock!.messageHtml).toContain("📊 Total tersedia: 13");
    expect(id.restock!.replyMarkup.inline_keyboard[0][0].callback_data).toBe("var:10");
    expect(en.restock!.messageHtml).toContain("➕ Added: +11 stock");
    expect(campaigns().every((c) => c.status === "queued" && c.created_by === "cron:restock")).toBe(true);
    const rows = fx.sql.prepare(`SELECT c.snapshot_json, d.recipient_id FROM broadcast_deliveries d JOIN broadcast_campaigns c ON c.id=d.campaign_id`).all() as { snapshot_json: string; recipient_id: string }[];
    expect(rows.map((r) => [JSON.parse(r.snapshot_json).restock.locale, r.recipient_id]).sort()).toEqual([["en", "200"], ["id", "100"]]);
    expect(state(10)).toMatchObject({ pending_added: 0, pending_since: null });

    // Ulang tick yang sama / berikutnya tidak membuat kartu kedua.
    expect(await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS + 1))).toMatchObject({ cards: 0 });
    expect(campaigns()).toHaveLength(2);
  });

  it("caps added stock to total available when fast sales reduce stock before the window closes", async () => {
    setStock(10, 0);
    await run(T0);
    setFlag("true");
    // Supplier tambah 40 unit, lalu dalam jendela 3 menit laku 30 sehingga sisa 10.
    setStock(10, 40);
    expect(await run(at(MIN))).toMatchObject({ opened: 1, cards: 0 });
    setStock(10, 10);
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 0, cards: 0 });
    const out = await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    expect(out).toMatchObject({ cards: 1, campaigns: 2 });
    const id = snapshots().find((s) => s.restock?.locale === "id")!;
    expect(id.restock!.messageHtml).toContain("➕ Ditambah: +10 stok");
    expect(id.restock!.messageHtml).toContain("📊 Total tersedia: 10");
  });

  it("drops the window when the variant sells out again before it closes", async () => {
    await run(T0);
    setFlag("true");
    setStock(10, 5);
    await run(at(MIN));
    setStock(10, 0);
    expect(await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS))).toMatchObject({ dropped: 1, cards: 0 });
    expect(campaigns()).toHaveLength(0);
  });

  it("notifies own manual products with finite stock, while ignoring unlimited stock and supplier Made-By-Order variants", async () => {
    product(2, "Canva Pro");
    variant(20, 2, -1); // shared unlimited → diabaikan
    product(3, "Google AI Invite Manual");
    variant(30, 3, 0, "manual", { label: "Invite 12 Bulan" }); // manual berstok terbatas → ikut notif
    variant(31, 3, -1, "manual", { label: "Unlimited Manual" }); // manual tak terbatas → diabaikan
    fx.sql.prepare(`INSERT INTO wr_products(wr_product_id,wr_product_name) VALUES('WPM','WR MBO')`).run();
    fx.sql.prepare(`INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock,wr_delivery_class) VALUES('WVM','WPM','v',1,0,'made_by_order')`).run();
    product(4, "WR MBO Product");
    variant(40, 4, 0, "manual", { wr: "WVM" }); // supplier Made-By-Order → tetap diabaikan
    await run(T0);
    setFlag("true");
    setStock(20, -1);
    setStock(30, 5);
    setStock(31, -1);
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=10 WHERE wr_variant_id='WVM'`).run();
    setStock(40, 10);
    expect(await run(at(MIN))).toMatchObject({ opened: 1 });
    expect(state(30)).toMatchObject({ level: 5, pending_added: 5 });
    expect(state(31)).toMatchObject({ level: -1, pending_since: null });
    expect(state(40)).toMatchObject({ level: 10, pending_since: null });
    const out = await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    expect(out).toMatchObject({ cards: 1 });
    const card = snapshots().find((s) => s.restock?.variantId === 30 && s.restock?.locale === "id")!;
    expect(card.restock!.messageHtml).toContain("Google AI Invite Manual — Invite 12 Bulan");
    expect(card.restock!.messageHtml).toContain("➕ Ditambah: +5 stok");
    expect(card.restock!.messageHtml).toContain("📊 Total tersedia: 5");
  });

  it("does not treat released reservations (cancelled/expired orders) as a restock", async () => {
    setStock(10, 10);
    await run(T0);
    setFlag("true");
    // Order pending memegang 2 unit: stok 8, level (stok + reservasi) tetap 10.
    fx.sql.prepare(`INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status) VALUES('A1','x','0',?,1,'qris','pending','unpaid')`)
      .run(JSON.stringify([{ product_id: 1, variant_id: 10, qty: 2 }]));
    setStock(10, 8);
    expect(await run(at(MIN))).toMatchObject({ opened: 0 });
    // Order kedaluwarsa: stok kembali 10, reservasi lepas → level tetap 10.
    fx.sql.prepare(`UPDATE orders SET status='kadaluarsa', payment_status='expired' WHERE code='A1'`).run();
    setStock(10, 10);
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 0 });
    expect(state(10)).toMatchObject({ level: 10, pending_since: null });
  });

  it("counts only NEW inventory units for unique variants (reservation flips ignored)", async () => {
    product(4, "ChatGPT Plus");
    variant(40, 4, -1, "unique");
    addUnits(4, 40, 2);
    await run(T0);
    setFlag("true");
    fx.sql.prepare(`UPDATE fulfillment_inventory SET status='reserved' WHERE variant_id=40`).run();
    await run(at(MIN));
    fx.sql.prepare(`UPDATE fulfillment_inventory SET status='available' WHERE variant_id=40`).run();
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 0 });
    addUnits(4, 40, 3);
    expect(await run(at(3 * MIN))).toMatchObject({ opened: 1 });
    await run(at(3 * MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const card = snapshots().find((s) => s.restock?.locale === "id")!;
    expect(card.restock!.messageHtml).toContain("➕ Ditambah: +3 stok");
    expect(card.restock!.messageHtml).toContain("📊 Total tersedia: 5");
  });

  it("uses supplier-reported WR stock, not the locally reserved variant column", async () => {
    fx.sql.prepare(`INSERT INTO wr_products(wr_product_id,wr_product_name) VALUES('WP','WR')`).run();
    fx.sql.prepare(`INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock,wr_delivery_class) VALUES('WV','WP','v',1,4,'restock')`).run();
    product(5, "Spotify Premium");
    variant(50, 5, 4, "manual", { wr: "WV" });
    await run(T0);
    setFlag("true");
    setStock(50, 3); // reservasi lokal
    setStock(50, 4); // dilepas
    expect(await run(at(MIN))).toMatchObject({ opened: 0 });
    // Lonjakan kecil (+5 dari stok menipis 4) tidak memicu kartu supplier; lonjakan signifikan (+10) memicu.
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=14 WHERE wr_variant_id='WV'`).run();
    setStock(50, 14);
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 1 });
    expect(state(50)).toMatchObject({ level: 14, pending_added: 10 });
  });

  it("filters supplier noise (+1/+3 on ample or low stock), allowing 0->ready and low-stock large restock (+10)", async () => {
    expect(RESTOCK_CARD_LOW_STOCK_THRESHOLD).toBe(5);
    expect(RESTOCK_CARD_LOW_STOCK_MIN_DELTA).toBe(10);
    fx.sql.prepare(`INSERT INTO wr_products(wr_product_id,wr_product_name) VALUES('WP1','WR1')`).run();
    fx.sql.prepare(`INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock,wr_delivery_class) VALUES
      ('W_AMPLE','WP1','ample',1,70,'restock'),
      ('W_LOW_NOISE','WP1','low',1,3,'restock'),
      ('W_LOW_BIG','WP1','lowbig',1,3,'restock'),
      ('W_OOS','WP1','oos',1,0,'restock')`).run();
    product(51, "Alight Motion");
    variant(510, 51, 70, "manual", { wr: "W_AMPLE" });
    product(52, "ChatGPT Business");
    variant(520, 52, 3, "manual", { wr: "W_LOW_NOISE" });
    product(53, "Zoom Pro");
    variant(530, 53, 3, "manual", { wr: "W_LOW_BIG" });
    product(54, "CapCut Pro");
    variant(540, 54, 0, "manual", { wr: "W_OOS" });

    await run(T0);
    setFlag("true");

    // (1) Stok melimpah (70) naik +1 maupun +50 → diabaikan (tidak spam).
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=71 WHERE wr_variant_id='W_AMPLE'`).run();
    setStock(510, 71);
    // (2) Stok menipis (3) tapi cuma naik +2 → diabaikan (noise batalan).
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=5 WHERE wr_variant_id='W_LOW_NOISE'`).run();
    setStock(520, 5);
    // (3) Stok menipis (3) naik besar +10 → buka jendela.
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=13 WHERE wr_variant_id='W_LOW_BIG'`).run();
    setStock(530, 13);
    // (4) Habis (0) jadi ready (+1) → buka jendela.
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=1 WHERE wr_variant_id='W_OOS'`).run();
    setStock(540, 1);

    expect(await run(at(MIN))).toMatchObject({ opened: 2 });
    expect(state(510)).toMatchObject({ level: 71, pending_since: null });
    expect(state(520)).toMatchObject({ level: 5, pending_since: null });
    expect(state(530)).toMatchObject({ level: 13, pending_added: 10 });
    expect(state(540)).toMatchObject({ level: 1, pending_added: 1 });

    // Stok melimpah (71) naik besar +50 pun tetap diabaikan karena stok sebelumnya > 5.
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=121 WHERE wr_variant_id='W_AMPLE'`).run();
    setStock(510, 121);
    expect(await run(at(2 * MIN))).toMatchObject({ opened: 0 });
    expect(state(510)).toMatchObject({ level: 121, pending_since: null });

    const out = await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    expect(out).toMatchObject({ cards: 2 });
    const sentVariantIds = [...new Set(snapshots().map((s) => s.restock?.variantId))].sort((a, b) => (a ?? 0) - (b ?? 0));
    expect(sentVariantIds).toEqual([530, 540]);
  });

  it("enforces 2-tier supplier cooldown (2h for large >=+10, 6h for small 0->1..9) while keeping own manual stock exempt", async () => {
    expect(RESTOCK_CARD_SUPPLIER_COOLDOWN_MS).toBe(6 * 3_600_000);
    expect(RESTOCK_CARD_SUPPLIER_LARGE_COOLDOWN_MS).toBe(2 * 3_600_000);
    fx.sql.prepare(`INSERT INTO wr_products(wr_product_id,wr_product_name) VALUES('WP2','WR2')`).run();
    fx.sql.prepare(`INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock,wr_delivery_class) VALUES
      ('W_FLAP','WP2','flap',1,0,'restock'),
      ('W_MUSE','WP2','muse',1,0,'restock')`).run();
    product(55, "ExpressVPN");
    variant(550, 55, 0, "manual", { wr: "W_FLAP" });
    product(57, "Muse AI");
    variant(570, 57, 0, "manual", { wr: "W_MUSE" });
    product(56, "Manual Invite Sendiri");
    variant(560, 56, 10, "manual", { label: "1 Bulan" }); // produk manual milik sendiri dengan stok masih 10

    await run(T0);
    setFlag("true");

    // Kartu pertama: ExpressVPN 0->1, Muse AI 0->500, manual 10->12 → ketiganya kirim.
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=1 WHERE wr_variant_id='W_FLAP'`).run();
    setStock(550, 1);
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=500 WHERE wr_variant_id='W_MUSE'`).run();
    setStock(570, 500);
    setStock(560, 12);
    expect(await run(at(MIN))).toMatchObject({ opened: 3 });
    const firstSentAt = MIN + RESTOCK_CARD_MERGE_WINDOW_MS;
    expect(await run(at(firstSentAt))).toMatchObject({ cards: 3 });

    // 1 jam kemudian (< 2 jam): Muse AI ludes (0) lalu isi +500 & ExpressVPN 0->1 → KEDUANYA ditahan.
    // Produk manual milik sendiri ditambah +2 (12->14) → TETAP kirim kartu (tanpa cooldown).
    const oneHourLater = firstSentAt + 60 * MIN;
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=0 WHERE wr_variant_id IN ('W_FLAP','W_MUSE')`).run();
    setStock(550, 0);
    setStock(570, 0);
    await run(at(oneHourLater));
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=1 WHERE wr_variant_id='W_FLAP'`).run();
    setStock(550, 1);
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=500 WHERE wr_variant_id='W_MUSE'`).run();
    setStock(570, 500);
    setStock(560, 14);
    expect(await run(at(oneHourLater + MIN))).toMatchObject({ opened: 1 });
    expect(state(550)).toMatchObject({ level: 1, pending_since: null });
    expect(state(570)).toMatchObject({ level: 500, pending_since: null });
    expect(state(560)).toMatchObject({ level: 14, pending_added: 2 });
    expect(await run(at(oneHourLater + MIN + RESTOCK_CARD_MERGE_WINDOW_MS))).toMatchObject({ cards: 1 });

    // 2 jam sejak kartu pertama (masih < 6 jam):
    // - Muse AI ludes (0) lalu restok besar +500 → LOLOS (cooldown restok besar 2 jam sudah lewat)!
    // - ExpressVPN ludes (0) lalu restok kecil +1 → MASIH DITAHAN (cooldown restok kecil 6 jam).
    const twoHoursLater = firstSentAt + RESTOCK_CARD_SUPPLIER_LARGE_COOLDOWN_MS;
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=0 WHERE wr_variant_id IN ('W_FLAP','W_MUSE')`).run();
    setStock(550, 0);
    setStock(570, 0);
    await run(at(twoHoursLater));
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=1 WHERE wr_variant_id='W_FLAP'`).run();
    setStock(550, 1);
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=500 WHERE wr_variant_id='W_MUSE'`).run();
    setStock(570, 500);
    expect(await run(at(twoHoursLater + MIN))).toMatchObject({ opened: 1 });
    expect(state(550)).toMatchObject({ level: 1, pending_since: null });
    expect(state(570)).toMatchObject({ level: 500, pending_added: 500 });
    // Pastikan jendela Muse AI yang baru dibuka tidak gugur saat tutup 3 menit kemudian (masih < 6 jam!).
    expect(await run(at(twoHoursLater + MIN + RESTOCK_CARD_MERGE_WINDOW_MS))).toMatchObject({ cards: 1, dropped: 0 });

    // Setelah >= 6 jam dari kartu pertama: ExpressVPN habis (0) lalu restok kecil (0->5) → boleh kirim lagi.
    const afterSmallCooldown = firstSentAt + RESTOCK_CARD_SUPPLIER_COOLDOWN_MS;
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=0 WHERE wr_variant_id='W_FLAP'`).run();
    setStock(550, 0);
    await run(at(afterSmallCooldown));
    fx.sql.prepare(`UPDATE wr_variants SET wr_stock=5 WHERE wr_variant_id='W_FLAP'`).run();
    setStock(550, 5);
    expect(await run(at(afterSmallCooldown + MIN))).toMatchObject({ opened: 1 });
    expect(await run(at(afterSmallCooldown + MIN + RESTOCK_CARD_MERGE_WINDOW_MS))).toMatchObject({ cards: 1 });
  });

  it("hides group losers and merge_variants slot losers, shows merged variants under the winner", async () => {
    // Grup mode winner: produk 6 kalah dari 1 → tersembunyi.
    product(6, "Netflix Loser");
    variant(60, 6, 0);
    fx.sql.prepare(`INSERT INTO product_groups(id,name,winner_product_id,mode) VALUES(1,'G',1,'winner')`).run();
    fx.sql.prepare(`INSERT INTO product_group_members(group_id,product_id) VALUES(1,1),(1,6)`).run();
    // Grup merge_variants: produk 7 (wakil) + 8 (anggota); varian 81 kalah slot dari 80.
    // Nama kartu = nama grup merge_variants (keputusan owner 29 Nov 2026), bukan nama produk wakil.
    product(7, "YouTube Premium (SK)");
    product(8, "YouTube Member");
    variant(70, 7, 0);
    variant(80, 8, 0, "shared", { label: "Family" });
    variant(81, 8, 0, "shared", { label: "Family B" });
    fx.sql.prepare(`INSERT INTO product_groups(id,name,winner_product_id,mode) VALUES(2,'YouTube Premium',7,'merge_variants')`).run();
    fx.sql.prepare(`INSERT INTO product_group_members(group_id,product_id) VALUES(2,7),(2,8)`).run();
    fx.sql.prepare(`INSERT INTO product_group_slots(id,group_id,name,winner_variant_id) VALUES(1,2,'Family',80)`).run();
    fx.sql.prepare(`INSERT INTO product_group_slot_members(slot_id,variant_id) VALUES(1,80),(1,81)`).run();
    await run(T0);
    setFlag("true");
    setStock(60, 5);
    setStock(80, 5);
    setStock(81, 5);
    expect(await run(at(MIN))).toMatchObject({ opened: 1 });
    expect(state(60)).toMatchObject({ level: 5, pending_since: null });
    expect(state(81)).toMatchObject({ level: 5, pending_since: null });
    await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const card = snapshots().find((s) => s.restock?.locale === "id")!;
    expect(card.restock).toMatchObject({ variantId: 80, productId: 7 });
    expect(card.restock!.messageHtml).toContain("YouTube Premium — Family");
  });

  it("flag off: snapshot advances but nothing is enqueued; enabling later does not replay it", async () => {
    await run(T0);
    setStock(10, 20);
    expect(await run(at(MIN))).toMatchObject({ enabled: false, opened: 0, written: 1 });
    expect(state(10)).toMatchObject({ level: 20, pending_since: null });
    setFlag("true");
    expect(await run(at(2 * MIN))).toMatchObject({ enabled: true, opened: 0 });
    expect(await run(at(2 * MIN + RESTOCK_CARD_MERGE_WINDOW_MS))).toMatchObject({ cards: 0 });
    expect(campaigns()).toHaveLength(0);
  });

  it("puts 🔔 restock subscribers first, marks their alert sent and never doubles them", async () => {
    user("300");
    user("150");
    user("400", { optOut: 1 });
    user("500", { blocked: 1 });
    fx.sql.prepare(`INSERT INTO telegram_restock_alerts(user_id,product_id,status) VALUES('300',1,'pending'),('400',1,'pending')`).run();
    await run(T0);
    setFlag("true");
    setStock(10, 6);
    await run(at(MIN));
    await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const ids = fx.sql.prepare(`SELECT d.recipient_id FROM broadcast_deliveries d JOIN broadcast_campaigns c ON c.id=d.campaign_id
      WHERE json_extract(c.snapshot_json,'$.restock.locale')='id' ORDER BY d.id`).all().map((r) => (r as { recipient_id: string }).recipient_id);
    expect(ids).toEqual(["300", "100", "150"]);
    const alerts = fx.sql.prepare(`SELECT user_id,status FROM telegram_restock_alerts ORDER BY user_id`).all();
    expect(alerts).toEqual([{ user_id: "300", status: "sent" }, { user_id: "400", status: "pending" }]);
  });

  it("formats EN restock cards in USD and ID cards in IDR from D1 FX snapshot, ignoring stale display_currency", async () => {
    fx.sql.prepare(`UPDATE product_variants SET price=24800 WHERE id=10`).run();
    user("101", { locale: "id", currency: "USD" }); // legacy display_currency diabaikan (ikut locale id → IDR)
    user("200", { locale: "en", currency: "USD" });
    user("201", { locale: "en", currency: "IDR" }); // pindah bahasa ID→EN: tetap ikut locale en → USD
    seedFx("18363.07", T0.toISOString());
    await run(T0);
    setFlag("true");
    setStock(10, 5);
    await run(at(MIN));
    const out = await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    expect(out).toMatchObject({ cards: 1, campaigns: 2, deliveries: 4 });
    const snaps = snapshots();
    const idSnap = snaps.find((s) => s.restock?.locale === "id")!;
    const enSnap = snaps.find((s) => s.restock?.locale === "en")!;
    expect(idSnap.restock).toMatchObject({ locale: "id", currency: "IDR" });
    expect(idSnap.restock!.messageHtml).toContain("💰 Harga: Rp24.800");
    expect(enSnap.restock).toMatchObject({ locale: "en", currency: "USD" });
    expect(enSnap.restock!.messageHtml).toContain("💰 Price: $1.35");
    expect(enSnap.restock!.messageHtml).not.toContain("Rp");
    const rows = fx.sql.prepare(`SELECT c.snapshot_json, d.recipient_id FROM broadcast_deliveries d JOIN broadcast_campaigns c ON c.id=d.campaign_id`).all() as { snapshot_json: string; recipient_id: string }[];
    expect(rows.map((r) => [JSON.parse(r.snapshot_json).restock.currency, r.recipient_id]).sort()).toEqual([
      ["IDR", "100"],
      ["IDR", "101"],
      ["USD", "200"],
      ["USD", "201"],
    ]);
  });

  it("falls back to IDR on EN restock cards when the D1 FX snapshot is stale (>24h)", async () => {
    fx.sql.prepare(`UPDATE product_variants SET price=24800 WHERE id=10`).run();
    user("200", { locale: "en", currency: "USD" });
    seedFx("18363.07", new Date(T0.getTime() - 25 * 3_600_000).toISOString());
    await run(T0);
    setFlag("true");
    setStock(10, 5);
    await run(at(MIN));
    await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const enSnap = snapshots().find((s) => s.restock?.locale === "en")!;
    expect(enSnap.restock).toMatchObject({ locale: "en", currency: "IDR" });
    expect(enSnap.restock!.messageHtml).toContain("💰 Price: Rp24.800");
  });

  it("uses emergency USD_IDR_RATE env when D1 FX snapshot is absent", async () => {
    fx.sql.prepare(`UPDATE product_variants SET price=16000 WHERE id=10`).run();
    user("200", { locale: "en" });
    vi.stubEnv("USD_IDR_RATE", "16000");
    vi.stubEnv("USD_FX_EFFECTIVE_AT", T0.toISOString());
    await run(T0);
    setFlag("true");
    setStock(10, 5);
    await run(at(MIN));
    await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const enSnap = snapshots().find((s) => s.restock?.locale === "en")!;
    expect(enSnap.restock).toMatchObject({ locale: "en", currency: "USD" });
    expect(enSnap.restock!.messageHtml).toContain("💰 Price: $1.00");
  });

  it("uses productDisplayName for EN restock cards when name_en is empty (translates Indonesian tokens)", async () => {
    product(9, "ChatGPT Go 3 Bulan");
    variant(90, 9, 0, "shared", { label: "3 Bulan" });
    user("200", { locale: "en" });
    await run(T0);
    setFlag("true");
    setStock(90, 4);
    await run(at(MIN));
    await run(at(MIN + RESTOCK_CARD_MERGE_WINDOW_MS));
    const idSnap = snapshots().find((s) => s.restock?.variantId === 90 && s.restock?.locale === "id")!;
    const enSnap = snapshots().find((s) => s.restock?.variantId === 90 && s.restock?.locale === "en")!;
    expect(idSnap.restock!.messageHtml).toContain("<b>ChatGPT Go 3 Bulan — 3 Bulan</b>");
    expect(enSnap.restock!.messageHtml).toContain("<b>ChatGPT Go 3 Months — 3 Months</b>");
  });

  it("sends nothing while the Telegram bot is disabled", async () => {
    await run(T0);
    setFlag("true");
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "false");
    setStock(10, 9);
    expect(await run(at(MIN))).toMatchObject({ enabled: false, opened: 0 });
    expect(state(10)).toMatchObject({ level: 9 });
  });
});

describe("sendBroadcast restock card", () => {
  const restock = (expiresAt: string): BroadcastSnapshot => ({
    name: "r", title: "r", body: "b", cta_label: "", cta_url: "",
    restock: {
      kind: "telegram_restock", variantId: 10, productId: 1, locale: "id",
      messageHtml: "🔔 <b>RESTOK!</b>", replyMarkup: restockCardKeyboard(10, "id"), expiresAt,
    },
  });
  const row = { campaign_id: "c", recipient_id: "100", destination: "100" };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
    send.mockResolvedValue({ ok: true, result: { message_id: 77 } });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it("sends one HTML message with the buy button, audible during the day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { sendBroadcast } = await import("@/lib/broadcasts/sender");
    const out = await sendBroadcast("telegram", row, restock(at(3600_000).toISOString()));
    expect(out).toEqual({ state: "sent", providerId: "77" });
    expect(send).toHaveBeenCalledTimes(1);
    const params = send.mock.calls[0][0];
    expect(params).toMatchObject({ chat_id: "100", parse_mode: "HTML", reply_markup: restockCardKeyboard(10, "id") });
    expect(params).not.toHaveProperty("disable_notification");
  });

  it("sends silently between 22.00 and 07.00 WIB", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const night = new Date("2026-11-29T16:30:00Z"); // 23.30 WIB
    vi.setSystemTime(night);
    const { sendBroadcast } = await import("@/lib/broadcasts/sender");
    await sendBroadcast("telegram", row, restock(new Date(night.getTime() + 3600_000).toISOString()));
    expect(send.mock.calls[0][0]).toMatchObject({ disable_notification: true });
  });

  it("skips expired cards and classifies a blocked recipient", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const { sendBroadcast } = await import("@/lib/broadcasts/sender");
    expect(await sendBroadcast("telegram", row, restock(at(-1).toISOString()))).toEqual({ state: "skipped", error: "restock_card_expired" });
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce({ ok: false, error_code: 403 });
    expect(await sendBroadcast("telegram", row, restock(at(3600_000).toISOString()))).toMatchObject({ state: "skipped", blocked: true });
  });
});
