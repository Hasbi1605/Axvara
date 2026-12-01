// tests/telegram-games-pedia-h02-h05.test.ts — Focused regression proof for
// Wave P0: H-05 (cross-user AXG-/AXP- code disclosure) and
// H-02 (premature cancellation / concurrent winner-cancel / duplicate-invoice
// race) in the Telegram Games & Pedia QRIS checkouts.
// Real SQLite D1 fixture; outgoing Telegram API + QRIS creation are mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { calculateCrc16 } from "@/lib/payments/qris";

const tg = vi.hoisted(() => ({
  sendMessage: vi.fn<(p?: Record<string, unknown>) => Promise<{ ok: boolean; result: { message_id: number } }>>(async () => ({ ok: true, result: { message_id: 201 } })),
  sendPhoto: vi.fn<(p?: Record<string, unknown>) => Promise<{ ok: boolean; result: { message_id: number; photo: { file_id: string; width: number; height: number }[] } }>>(async () => ({
    ok: true,
    result: { message_id: 202, photo: [{ file_id: "AgAC-mock-photo", width: 800, height: 800 }] },
  })),
  sendChatAction: vi.fn<(chatId?: number | string, action?: string) => Promise<{ ok: boolean }>>(async () => ({ ok: true })),
}));

const qrisMock = vi.hoisted(() => ({
  createActiveQrisInvoice: vi.fn(),
}));

vi.mock("@/lib/telegram/api", () => tg);
vi.mock("@/lib/payments/qris", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payments/qris")>();
  return {
    ...actual,
    createActiveQrisInvoice: qrisMock.createActiveQrisInvoice,
    isActiveQrisConfigured: () => true,
  };
});

import { gamesSkContractDigest } from "@/lib/games/registry";
import {
  createGamesTelegramOrderAtomic,
  gamesApprovalTag,
  startGamesQrisFromOffer,
} from "@/lib/telegram/games-checkout";
import {
  createPediaTelegramOrderAtomic,
  pediaApprovalTag,
  startPediaQrisFromOffer,
} from "@/lib/telegram/pedia-checkout";
import type { Payq1GamesSource, Payq1PediaSource } from "@/lib/telegram/payment-quote";

let fx: ReturnType<typeof createD1Fixture>;
const buyer = { id: 991001, first_name: "Budi", username: "buditest" };
const intruder = { id: 991002, first_name: "Mallory", username: "mallory" };
const QR_BASE = "00020101021126610014COM.GO-JEK.WWW01189360091431111111110210G1111111110303UMI53033605802ID6304";

const ML_FIELDS = JSON.stringify({
  version: 1,
  fields: [
    { key: "note", label: "User ID", required: true, input: "text", min: 1, max: 20 },
    { key: "zone_id", label: "Zone ID", required: true, input: "text", min: 1, max: 10 },
  ],
  requires_zone_id: true,
  validation_available: true,
  open_denom: false,
  supported: true,
  reason: null,
});

const TARGET = "https://www.instagram.com/reel/ABCDE12345/";

function seedGames() {
  fx.sql.prepare(
    `INSERT INTO games_meta (slug, display_name, publisher, icon_url, featured_rank, hidden)
     VALUES ('mobile-legends', 'Mobile Legends', 'Moonton', '', 1, 0)`,
  ).run();
  fx.sql.prepare(
    `INSERT INTO games_products
       (id, buyer_sku_code, game_brand, product_type, product_name, cost, sell_price, enabled,
        stock, display_group, supplier, supplier_active, seller_active, sk_variant_id, sk_sku,
        sk_product_id, sk_product_name, game_slug, product_type_name, required_fields_json, min_order)
     VALUES (1, 'SK-ML-86-ID', 'Mobile Legends', 'Top Up', 'Mobile Legends 86 Diamonds', 15000, 18500, 1,
        -1, 'topup', 'sekalipay', 1, 1, 5001, 'ML86', 101, 'Mobile Legends Indonesia', 'mobile-legends', 'Indonesia', ?, 1)`,
  ).run(ML_FIELDS);
}

function seedPedia() {
  fx.sql.prepare(
    `INSERT INTO pedia_products (id, slug, platform, metric, target_kind, name, packages_json, step, sort_order, is_active, is_featured)
     VALUES (1, 'instagram-likes', 'instagram', 'likes', 'post', 'Instagram Likes', '[100,500]', 10, 1, 1, 1)`,
  ).run();
  fx.sql.prepare(
    `INSERT INTO pedia_supplier_services (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, api_refill, present)
     VALUES ('indosmm', 8001, 'IG Likes Indo Real R30', 'Instagram', 'Default', 10000, 50, 50000, 1, 1)`,
  ).run();
  fx.sql.prepare(
    `INSERT INTO pedia_tiers
       (id, product_id, tier, label_note, supplier, supplier_service_id, price_group,
        markup_pct, min_profit_rp, refill_days, eta_start, eta_finish, package_prices_json,
        is_active, public_name, region, quality, is_recommended, sort_order, input_kind, target_format)
     VALUES (11, 1, 'premium', 'Indo Real R30', 'indosmm', 8001, 'G1', 50, 1500, 30, '0-1 jam', '1-6 jam', '{"100":3500,"500":8500}',
        1, 'Likes Indo Real Bergaransi', 'indonesia', 'real', 1, 1, NULL, 'url')`,
  ).run();
}

async function gamesSource(): Promise<{ source: Payq1GamesSource; tag: string }> {
  const digest = await gamesSkContractDigest(ML_FIELDS);
  const source: Payq1GamesSource = {
    kind: "games",
    productId: 1,
    skVariantId: 5001,
    sku: "SK-ML-86-ID",
    slug: "mobile-legends",
    note: "12345678",
    zoneId: "1234",
    contractDigest: digest,
    costSnapshot: 15000,
  };
  const tag = await gamesApprovalTag({
    productId: 1,
    skVariantId: 5001,
    price: 18500,
    cost: 15000,
    contractDigest: digest,
    display: "12345678|1234",
  });
  return { source, tag };
}

async function pediaSource(): Promise<{ source: Payq1PediaSource; tag: string; total: number }> {
  const source: Payq1PediaSource = {
    kind: "pedia",
    productId: 1,
    tierId: 11,
    qty: 100,
    targetRaw: TARGET,
    targetNormalized: TARGET,
    supplier: "indosmm",
    supplierServiceId: 8001,
    supplierRateSnapshot: 10000,
  };
  // computePediaPrice parity: freshTotal from preflight (rate 10000/1k, qty 100,
  // markup 50%, min_profit 1500) — read it via the approval tag inputs instead
  // of hardcoding: tag is computed over the fresh total inside preflight only
  // when expectedSubtotal matches. Derive total the same way pricing does.
  const { computePediaPrice } = await import("@/lib/pedia/pricing");
  const { pediaMinOrderRp } = await import("@/lib/pedia/ops-config");
  const total = computePediaPrice({
    supplierRatePer1k: 10000,
    quantity: 100,
    markupPct: 50,
    minProfitRp: 1500,
    minOrderRp: pediaMinOrderRp(),
  });
  const tag = await pediaApprovalTag({
    productId: 1,
    tierId: 11,
    qty: 100,
    total,
    targetNormalized: TARGET,
    supplier: "indosmm",
    supplierServiceId: 8001,
  });
  return { source, tag, total };
}

function gamesOrderParams(over: Partial<Parameters<typeof createGamesTelegramOrderAtomic>[0]>, source: Payq1GamesSource, tag: string) {
  return {
    orderCode: "AXG-20261201-AAAA0001",
    idempotencyKey: `tg:games:qris:${buyer.id}:n1`,
    source,
    expectedSubtotal: 18500,
    expectedTag: tag,
    locale: "id" as const,
    ownerUserId: String(buyer.id),
    chatId: String(buyer.id),
    customerName: "Budi",
    paymentMethod: "qris",
    paymentAccount: "GoPay Merchant",
    orderWindowMinutes: 15,
    ...over,
  };
}

function pediaOrderParams(over: Partial<Parameters<typeof createPediaTelegramOrderAtomic>[0]>, source: Payq1PediaSource, tag: string, total: number) {
  return {
    orderCode: "AXP-20261201-AAAA0001",
    idempotencyKey: `tg:pedia:qris:${buyer.id}:n1`,
    source,
    expectedSubtotal: total,
    expectedTag: tag,
    locale: "id" as const,
    ownerUserId: String(buyer.id),
    chatId: String(buyer.id),
    customerName: "Budi",
    paymentMethod: "qris",
    paymentAccount: "GoPay Merchant",
    orderWindowMinutes: 60,
    ...over,
  };
}

function seedActiveGamesOrder(code: string, userId: string, channel: string) {
  fx.sql.prepare(
    `INSERT INTO orders (code, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status,
       sales_channel, order_kind, telegram_user_id, telegram_chat_id, expires_at)
     VALUES (?, 'Other', '', '[]', 18500, 'qris', 'pending', 'pending', ?, 'games', ?, ?, datetime('now', '+15 minutes'))`,
  ).run(code, channel, userId, channel === "telegram" ? userId : "");
  fx.sql.prepare(
    `INSERT INTO games_order_items (order_code, product_id, buyer_sku_code, customer_no, quantity, unit_price, total, cost_snapshot, max_price, status, supplier)
     VALUES (?, 1, 'SK-ML-86-ID', '12345678|1234', 1, 18500, 18500, 15000, 18500, 'awaiting_payment', 'sekalipay')`,
  ).run(code);
}

function seedActivePediaOrder(code: string, userId: string, channel: string) {
  fx.sql.prepare(
    `INSERT INTO orders (code, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status,
       sales_channel, order_kind, telegram_user_id, telegram_chat_id, expires_at)
     VALUES (?, 'Other', '', '[]', 3500, 'qris', 'pending', 'pending', ?, 'pedia', ?, ?, datetime('now', '+60 minutes'))`,
  ).run(code, channel, userId, channel === "telegram" ? userId : "");
  fx.sql.prepare(
    `INSERT INTO pedia_order_items (order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
     VALUES (?, 1, 11, '{}', ?, ?, 100, 35, 3500, 'indosmm', 8001, 10000, 'queued')`,
  ).run(code, TARGET, TARGET);
}

function seedLiveTx(code: string, status = "pending") {
  fx.sql.prepare(
    `INSERT INTO payment_transactions (order_code, provider, provider_mode, provider_order_id, merchant_id, requested_amount, payable_amount, unique_code, status, qris_url, expires_at)
     VALUES (?, 'gopay', 'dynamic-qris', ?, 'gopay-merchant', 18500, 18555, 55, ?, 'https://axvara.tech/api/payments/qris/x/image', datetime('now', '+15 minutes'))`,
  ).run(code, code, status);
}

function orderStatus(code: string): string {
  return String((fx.sql.prepare("SELECT status FROM orders WHERE code=?").get(code) as { status: string }).status);
}
function gamesItemStatus(code: string): string {
  return String((fx.sql.prepare("SELECT status FROM games_order_items WHERE order_code=?").get(code) as { status: string }).status);
}
function pediaItemStatus(code: string): string {
  return String((fx.sql.prepare("SELECT status FROM pedia_order_items WHERE order_code=?").get(code) as { status: string }).status);
}
function sentAt(code: string): unknown {
  return (fx.sql.prepare("SELECT telegram_invoice_sent_at AS s FROM orders WHERE code=?").get(code) as { s: unknown }).s;
}
function allSentTexts(): string {
  return [
    ...tg.sendMessage.mock.calls.map((c) => String((c[0] as Record<string, unknown>)?.text ?? "")),
    ...tg.sendPhoto.mock.calls.map((c) => String((c[0] as Record<string, unknown>)?.caption ?? "")),
  ].join("\n");
}

beforeEach(() => {
  vi.clearAllMocks();
  fx = createD1Fixture();
  vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MAINTENANCE", "false");
  vi.stubEnv("GAMES_SK_ENABLED", "true");
  vi.stubEnv("SEKALIPAY_ENABLED", "true");
  vi.stubEnv("SEKALIPAY_SANDBOX", "false");
  vi.stubEnv("SEKALIPAY_API_KEY", "sk-fixture-key");
  vi.stubEnv("SEKALIPAY_SECRET_KEY", "sk-fixture-secret");
  vi.stubEnv("QRIS_ACTIVE_PROVIDER", "gopay");
  vi.stubEnv("GOPAY_QRIS_ENABLED", "true");
  vi.stubEnv("GOPAY_STATIC_QRIS", QR_BASE + calculateCrc16(QR_BASE));
  vi.stubEnv("GOPAY_POLLER_SECRET", "gopay-fixture-secret");
  vi.stubEnv("PEDIA_ENABLED", "true");
  vi.stubEnv("PEDIA_ORDERS_ENABLED", "true");
  seedGames();
  seedPedia();
  qrisMock.createActiveQrisInvoice.mockReset();
  qrisMock.createActiveQrisInvoice.mockResolvedValue({
    orderCode: "x",
    requestedAmount: 18500,
    payableAmount: 18555,
    uniqueCode: 55,
    qrisPayload: "",
    qrisUrl: "https://axvara.tech/api/payments/qris/x/image",
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    isExisting: false,
  });
});

afterEach(() => {
  fx.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("H-05 cross-user AXG-/AXP- disclosure", () => {
  it("Games: same Telegram user sees their own active AXG- code", async () => {
    const { source, tag } = await gamesSource();
    seedActiveGamesOrder("AXG-20261201-OWN00001", String(buyer.id), "telegram");
    // Different chat (e.g. second device) so the per-chat pending guard does
    // not fire first; ownership is proven via telegram_user_id alone.
    fx.sql.prepare("UPDATE orders SET telegram_chat_id='424242' WHERE code='AXG-20261201-OWN00001'").run();
    const res = await createGamesTelegramOrderAtomic(
      gamesOrderParams({ orderCode: "AXG-20261201-NEW00001", idempotencyKey: "tg:games:qris:991001:same" }, source, tag),
    );
    expect(res).toMatchObject({ ok: false, reason: "duplicate_active_order", existingOrderCode: "AXG-20261201-OWN00001" });
  });

  it("Games: another Telegram user's active order hides the AXG- code", async () => {
    const { source, tag } = await gamesSource();
    seedActiveGamesOrder("AXG-20261201-OTHER001", String(intruder.id), "telegram");
    const res = await createGamesTelegramOrderAtomic(
      gamesOrderParams({ orderCode: "AXG-20261201-NEW00002", idempotencyKey: "tg:games:qris:991001:cross" }, source, tag),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("duplicate_active_order");
      expect(res.existingOrderCode).toBeUndefined();
    }
  });

  it("Games: a web-channel active order hides the AXG- code", async () => {
    const { source, tag } = await gamesSource();
    seedActiveGamesOrder("AXG-20261201-WEB00001", String(buyer.id), "web");
    const res = await createGamesTelegramOrderAtomic(
      gamesOrderParams({ orderCode: "AXG-20261201-NEW00003", idempotencyKey: "tg:games:qris:991001:web" }, source, tag),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("duplicate_active_order");
      expect(res.existingOrderCode).toBeUndefined();
    }
  });

  it("Games bot flow: cross-user duplicate shows generic message + minimal menu, never the foreign code", async () => {
    const { source, tag } = await gamesSource();
    seedActiveGamesOrder("AXG-20261201-LEAK0001", String(intruder.id), "telegram");
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "leak1",
    });
    const texts = allSentTexts();
    expect(texts).not.toContain("AXG-20261201-LEAK0001");
    const last = tg.sendMessage.mock.calls.at(-1)?.[0] as { reply_markup?: unknown } | undefined;
    expect(JSON.stringify(last?.reply_markup ?? {})).not.toContain("AXG-20261201-LEAK0001");
  });

  it("Pedia: same Telegram user sees their own active AXP- code", async () => {
    const { source, tag, total } = await pediaSource();
    seedActivePediaOrder("AXP-20261201-OWN00001", String(buyer.id), "telegram");
    // Different chat (e.g. second device) so the per-chat pending guard does
    // not fire first; ownership is proven via telegram_user_id alone.
    fx.sql.prepare("UPDATE orders SET telegram_chat_id='424242' WHERE code='AXP-20261201-OWN00001'").run();
    const res = await createPediaTelegramOrderAtomic(
      pediaOrderParams({ orderCode: "AXP-20261201-NEW00001", idempotencyKey: "tg:pedia:qris:991001:same" }, source, tag, total),
    );
    expect(res).toMatchObject({ ok: false, reason: "duplicate_active_order", existingOrderCode: "AXP-20261201-OWN00001" });
  });

  it("Pedia: another Telegram user's active order hides the AXP- code", async () => {
    const { source, tag, total } = await pediaSource();
    seedActivePediaOrder("AXP-20261201-OTHER001", String(intruder.id), "telegram");
    const res = await createPediaTelegramOrderAtomic(
      pediaOrderParams({ orderCode: "AXP-20261201-NEW00002", idempotencyKey: "tg:pedia:qris:991001:cross" }, source, tag, total),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("duplicate_active_order");
      expect(res.existingOrderCode).toBeUndefined();
    }
  });

  it("Pedia: a web-channel active order hides the AXP- code", async () => {
    const { source, tag, total } = await pediaSource();
    seedActivePediaOrder("AXP-20261201-WEB00001", String(buyer.id), "web");
    const res = await createPediaTelegramOrderAtomic(
      pediaOrderParams({ orderCode: "AXP-20261201-NEW00003", idempotencyKey: "tg:pedia:qris:991001:web" }, source, tag, total),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("duplicate_active_order");
      expect(res.existingOrderCode).toBeUndefined();
    }
  });

  it("Pedia bot flow: cross-user duplicate never leaks the foreign AXP- code", async () => {
    const { source, tag, total } = await pediaSource();
    seedActivePediaOrder("AXP-20261201-LEAK0001", String(intruder.id), "telegram");
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "leak1",
    });
    expect(allSentTexts()).not.toContain("AXP-20261201-LEAK0001");
  });
});

describe("H-02 premature cancellation / winner-cancel race", () => {
  it("Games: ambiguous klikqris error does NOT cancel order or expire item", async () => {
    const { source, tag } = await gamesSource();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_network_ambiguous"));
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "amb1",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='games'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("pending");
    expect(gamesItemStatus(row.code)).toBe("awaiting_payment");
  });

  it("Games: fresh order with live payment_transactions row created before error does NOT cancel", async () => {
    const { source, tag } = await gamesSource();
    qrisMock.createActiveQrisInvoice.mockImplementationOnce(async (code: string) => {
      seedLiveTx(code, "initializing");
      throw new Error("klikqris_http_500");
    });
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "fresh-live-tx",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='games'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("pending");
    expect(gamesItemStatus(row.code)).toBe("awaiting_payment");
  });

  it("Games: isExisting winner does NOT invoke createActiveQrisInvoice, wipe telegram_invoice_sent_at, or send a second photo", async () => {
    const { source, tag } = await gamesSource();
    const created = await createGamesTelegramOrderAtomic(
      gamesOrderParams({ orderCode: "AXG-20261201-WIN00002", idempotencyKey: "tg:games:qris:991001:win2" }, source, tag),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    seedLiveTx(created.code, "pending");
    fx.sql.prepare("UPDATE orders SET telegram_invoice_sent_at=datetime('now') WHERE code=?").run(created.code);
    const before = sentAt(created.code);
    expect(before).toBeTruthy();
    qrisMock.createActiveQrisInvoice.mockClear();
    tg.sendPhoto.mockClear();
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "win2",
    });
    expect(qrisMock.createActiveQrisInvoice).not.toHaveBeenCalled();
    expect(sentAt(created.code)).toBe(before);
    expect(orderStatus(created.code)).toBe("pending");
    expect(tg.sendPhoto).not.toHaveBeenCalled();
  });

  it("Games: isExisting winner + invoice failure mock never runs createActiveQrisInvoice and does NOT cancel the winner", async () => {
    const { source, tag } = await gamesSource();
    const created = await createGamesTelegramOrderAtomic(
      gamesOrderParams({ orderCode: "AXG-20261201-WIN00003", idempotencyKey: "tg:games:qris:991001:win3" }, source, tag),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    qrisMock.createActiveQrisInvoice.mockClear();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_http_500"));
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "win3",
    });
    expect(qrisMock.createActiveQrisInvoice).not.toHaveBeenCalled();
    expect(orderStatus(created.code)).toBe("pending");
    expect(gamesItemStatus(created.code)).toBe("awaiting_payment");
  });

  it("Games: definitive pre-claim failure still cancels + expires (guard preserved)", async () => {
    const { source, tag } = await gamesSource();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_invoice_mismatch"));
    await startGamesQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: 18500, nonce: "def1",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='games'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("dibatalkan");
    expect(gamesItemStatus(row.code)).toBe("expired");
  });

  it("Pedia: ambiguous klikqris error does NOT cancel order or expire item", async () => {
    const { source, tag, total } = await pediaSource();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_network_ambiguous"));
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "amb1",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='pedia'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("pending");
    expect(pediaItemStatus(row.code)).toBe("queued");
  });

  it("Pedia: fresh order with live payment_transactions row created before error does NOT cancel", async () => {
    const { source, tag, total } = await pediaSource();
    qrisMock.createActiveQrisInvoice.mockImplementationOnce(async (code: string) => {
      seedLiveTx(code, "initializing");
      throw new Error("klikqris_http_500");
    });
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "fresh-live-tx",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='pedia'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("pending");
    expect(pediaItemStatus(row.code)).toBe("queued");
  });

  it("Pedia: isExisting winner does NOT invoke createActiveQrisInvoice, wipe telegram_invoice_sent_at, or send a second photo", async () => {
    const { source, tag, total } = await pediaSource();
    const created = await createPediaTelegramOrderAtomic(
      pediaOrderParams({ orderCode: "AXP-20261201-WIN00002", idempotencyKey: "tg:pedia:qris:991001:win2" }, source, tag, total),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    seedLiveTx(created.code, "pending");
    fx.sql.prepare("UPDATE orders SET telegram_invoice_sent_at=datetime('now') WHERE code=?").run(created.code);
    const before = sentAt(created.code);
    expect(before).toBeTruthy();
    qrisMock.createActiveQrisInvoice.mockClear();
    tg.sendPhoto.mockClear();
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "win2",
    });
    expect(qrisMock.createActiveQrisInvoice).not.toHaveBeenCalled();
    expect(sentAt(created.code)).toBe(before);
    expect(orderStatus(created.code)).toBe("pending");
    expect(tg.sendPhoto).not.toHaveBeenCalled();
  });

  it("Pedia: isExisting winner + invoice failure mock never runs createActiveQrisInvoice and does NOT cancel the winner", async () => {
    const { source, tag, total } = await pediaSource();
    const created = await createPediaTelegramOrderAtomic(
      pediaOrderParams({ orderCode: "AXP-20261201-WIN00003", idempotencyKey: "tg:pedia:qris:991001:win3" }, source, tag, total),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    qrisMock.createActiveQrisInvoice.mockClear();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_http_500"));
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "win3",
    });
    expect(qrisMock.createActiveQrisInvoice).not.toHaveBeenCalled();
    expect(orderStatus(created.code)).toBe("pending");
    expect(pediaItemStatus(created.code)).toBe("queued");
  });

  it("Pedia: definitive pre-claim failure still cancels + expires (guard preserved)", async () => {
    const { source, tag, total } = await pediaSource();
    qrisMock.createActiveQrisInvoice.mockRejectedValueOnce(new Error("klikqris_invoice_mismatch"));
    await startPediaQrisFromOffer(buyer.id, 55, buyer, {
      source, tag, locale: "id", idrSubtotal: total, nonce: "def1",
    });
    const row = fx.sql.prepare("SELECT code FROM orders WHERE order_kind='pedia'").get() as { code: string };
    expect(orderStatus(row.code)).toBe("dibatalkan");
    expect(pediaItemStatus(row.code)).toBe("expired");
  });
});
