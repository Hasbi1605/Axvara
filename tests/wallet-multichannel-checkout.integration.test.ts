import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture, insertTestProduct, stubFulfillmentKey } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { creditWallet, getWalletSnapshot } from "@/lib/wallet";
import { createGamesQuoteToken } from "@/lib/games/quote";
import { gamesSkContractDigest } from "@/lib/games/registry";
import { createPediaQuoteToken } from "@/lib/pedia/quote";
import { homeKeyboard, paymentMethodOfferKeyboard } from "@/lib/telegram/keyboards";
import { handleCallback } from "@/lib/telegram/handlers/callback";
import { showPaymentMethodOffer } from "@/lib/telegram/handlers/payment-methods";
import { checkoutApprovalTag } from "@/lib/telegram/checkout-approval";
import { gamesApprovalTag } from "@/lib/telegram/games-checkout";
import { pediaApprovalTag } from "@/lib/telegram/pedia-checkout";
import { parsePayq1State } from "@/lib/telegram/payment-quote";

const clerkMock = vi.hoisted(() => ({
  userId: "user_wallet_mc_01" as string | null,
  sessionId: "sess_mc_01" as string | null,
}));

const dbState = vi.hoisted(() => ({
  d1: undefined as unknown,
}));

const tgApiMock = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  safeEditOrSend: vi.fn(),
  answerCallbackQuery: vi.fn(),
}));

const fulfillmentMock = vi.hoisted(() => ({
  schedulePaidFulfillment: vi.fn(async () => undefined),
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({
    env: { DB: dbState.d1 },
    ctx: { waitUntil: vi.fn() },
  }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({
    userId: clerkMock.userId,
    sessionId: clerkMock.sessionId,
  })),
}));

vi.mock("@/lib/telegram/api", () => ({
  sendMessage: tgApiMock.sendMessage,
  safeEditOrSend: tgApiMock.safeEditOrSend,
  answerCallbackQuery: tgApiMock.answerCallbackQuery,
  sendPhoto: vi.fn(async () => ({ ok: true })),
  sendChatAction: vi.fn(async () => ({ ok: true })),
  deleteMessage: vi.fn(async () => ({ ok: true })),
  editMessageMedia: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/payments/paid-fulfillment", () => ({
  schedulePaidFulfillment: fulfillmentMock.schedulePaidFulfillment,
}));

let fx: ReturnType<typeof createD1Fixture>;

function seedBuyer(buyerId: string, balanceIdr: number, telegramUserId?: string) {
  fx.sql
    .prepare(
      `INSERT INTO buyer_users (id, email, name, referral_code, created_at, updated_at)
       VALUES (?, ?, 'Tester Member', 'TESTREF1', datetime('now'), datetime('now'))`,
    )
    .run(buyerId, `${buyerId}@example.com`);
  if (telegramUserId) {
    fx.sql
      .prepare(`INSERT INTO telegram_users(user_id, chat_id, first_name, locale, buyer_email) VALUES(?, ?, 'Tester', 'id', ?)`)
      .run(telegramUserId, telegramUserId, `${buyerId}@example.com`);
    fx.sql
      .prepare(`INSERT INTO wallet_accounts(buyer_id, telegram_user_id) VALUES(?, ?)`)
      .run(buyerId, telegramUserId);
  }
  return balanceIdr > 0
    ? creditWallet(createDatabaseAccess(), {
        identity: { kind: "buyer", id: buyerId },
        wallet: "shopping",
        amount: balanceIdr,
        reason: "topup",
        reference: `SEED-${buyerId}`,
        idempotencyKey: `seed:${buyerId}:${balanceIdr}`,
      })
    : Promise.resolve("applied" as const);
}

beforeEach(async () => {
  vi.clearAllMocks();
  clearRateLimitBucketsForTest();
  fx = createD1Fixture();
  dbState.d1 = fx.db;
  clerkMock.userId = "user_wallet_mc_01";
  stubFulfillmentKey();
  vi.stubEnv("BUYER_ACCOUNT_ENABLED", "true");
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_ZnVua3kta2l0dGVuLTQ0MDEuY2xlcmsuYWNjb3VudHMuZGV2JA");
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture_key");
  vi.stubEnv("ADMIN_JWT_SECRET", "mc-wallet-test-secret-key-32-chars!!");
  vi.stubEnv("BUYER_ORDER_ACCESS_SECRET", "mc-buyer-access-secret-32-chars!!");
  vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MAINTENANCE", "false");
  vi.stubEnv("GAMES_SK_ENABLED", "true");
  vi.stubEnv("SEKALIPAY_ENABLED", "true");
  vi.stubEnv("SEKALIPAY_API_KEY", "sk-test-key");
  vi.stubEnv("SEKALIPAY_SANDBOX", "false");
  vi.stubEnv("PEDIA_ENABLED", "true");
  vi.stubEnv("PEDIA_ORDERS_ENABLED", "true");
  tgApiMock.sendMessage.mockResolvedValue({ ok: true, result: { message_id: 10 } });
  tgApiMock.safeEditOrSend.mockResolvedValue({ ok: true, result: { message_id: 10 } });
  tgApiMock.answerCallbackQuery.mockResolvedValue({ ok: true });
});

afterEach(() => {
  fx.close();
  dbState.d1 = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function seedGamesFixture() {
  const fieldsJson = JSON.stringify({
    version: 1,
    supported: true,
    requires_zone_id: true,
    validation_available: true,
    open_denom: false,
    reason: null,
    fields: [
      { key: "note", label: "User ID", required: true, input: "text", min: 1, max: 50 },
      { key: "zone_id", label: "Zone ID", required: true, input: "text", min: 1, max: 20 },
    ],
  });
  fx.sql
    .prepare(
      `INSERT INTO games_products (id, buyer_sku_code, product_name, game_brand, game_slug, display_group, cost, sell_price, supplier, supplier_active, stock, min_order, required_fields_json, enabled, sk_variant_id)
       VALUES (501, 'sk:501', '86 Diamonds', 'Mobile Legends', 'mobile-legends', 'topup', 20000, 25000, 'sekalipay', 1, -1, 1, ?, 1, 9501)`,
    )
    .run(fieldsJson);
  const digest = await gamesSkContractDigest(fieldsJson);
  return { fieldsJson, digest };
}

function seedPediaFixture() {
  fx.sql
    .prepare(
      `INSERT INTO pedia_products (id, slug, name, platform, metric, target_kind, step, is_active)
       VALUES (601, 'followers-ig', 'Followers Instagram', 'instagram', 'followers', 'profile', 1, 1)`,
    )
    .run();
  fx.sql
    .prepare(
      `INSERT INTO pedia_supplier_services (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, present)
       VALUES ('indosmm', 7701, 'IG Followers HQ', 'Instagram', 'Default', 10000, 100, 10000, 1)`,
    )
    .run();
  fx.sql
    .prepare(
      `INSERT INTO pedia_tiers (id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, min_qty_override, max_qty_override, is_active, input_kind)
       VALUES (611, 601, 'standar', 'indosmm', 7701, 'G1', 50, 2000, 100, 5000, 1, NULL)`,
    )
    .run();
}

describe("Web atomic wallet payment for Games and Pedia", () => {
  it("Games pay-wallet creates paid AXG order, queues item, debits wallet atomically, and blocks duplicate without debit", async () => {
    await seedBuyer("user_wallet_mc_01", 50_000);
    const { digest } = await seedGamesFixture();

    const { token: quoteToken } = await createGamesQuoteToken({
      slug: "mobile-legends",
      product_id: 501,
      buyer_sku_code: "sk:501",
      customer_no: "123456|7890",
      customer_nickname: "ProPlayer",
      unit_price: 25_000,
      total: 25_000,
      cost_snapshot: 20_000,
      supplier: "sekalipay",
      sk_variant_id: 9501,
      target_snapshot: { note: "123456", zone_id: "7890" },
      contract_digest: digest,
      locale: "id",
      methods: ["qris"],
      payment_methods: [{ id: "qris", kind: "qris", account_number: "", available: true }],
    });

    const { POST } = await import("@/lib/buyer-account/routes/games-pay-wallet");
    const makeReq = (token: string) =>
      new NextRequest("https://axvara.tech/api/account/games/pay-wallet", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://axvara.tech",
          host: "axvara.tech",
        },
        body: JSON.stringify({
          quote_token: token,
          whatsapp: "081234567890",
          email: "buyer@example.com",
        }),
      });

    const res = await POST(makeReq(quoteToken));
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(String(body.code)).toMatch(/^AXG-/);
    expect(body.paid).toBe(true);
    expect(body.payment_method).toBe("wallet");

    const orderRow = fx.sql.prepare(`SELECT status, payment_status, payment_method, buyer_user_id FROM orders WHERE code=?`).get(String(body.code)) as Record<string, unknown>;
    expect(orderRow).toMatchObject({
      status: "lunas",
      payment_status: "paid",
      payment_method: "wallet",
      buyer_user_id: "user_wallet_mc_01",
    });
    const itemRow = fx.sql.prepare(`SELECT status FROM games_order_items WHERE order_code=?`).get(String(body.code)) as Record<string, unknown>;
    expect(itemRow.status).toBe("queued");

    const snap1 = await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_wallet_mc_01" });
    expect(snap1.shopping).toBe(25_000);
    expect(fulfillmentMock.schedulePaidFulfillment).toHaveBeenCalledWith(String(body.code), "games", "wallet");

    // Idempotent replay of the exact same quote_token does NOT double-debit
    const replay = await POST(makeReq(quoteToken));
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as Record<string, unknown>;
    expect(replayBody.code).toBe(body.code);
    expect(replayBody.reused).toBe(true);
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_wallet_mc_01" })).shopping).toBe(25_000);

    // Second different quote for SAME active target must fail 409 duplicate_active_order with ZERO debit!
    const { token: dupToken } = await createGamesQuoteToken({
      slug: "mobile-legends",
      product_id: 501,
      buyer_sku_code: "sk:501",
      customer_no: "123456|7890",
      customer_nickname: "ProPlayer",
      unit_price: 25_000,
      total: 25_000,
      cost_snapshot: 20_000,
      supplier: "sekalipay",
      sk_variant_id: 9501,
      target_snapshot: { note: "123456", zone_id: "7890" },
      contract_digest: digest,
      locale: "id",
      methods: ["qris"],
      payment_methods: [{ id: "qris", kind: "qris", account_number: "", available: true }],
    });
    const dupRes = await POST(makeReq(dupToken));
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { error: string }).error).toBe("duplicate_active_order");
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_wallet_mc_01" })).shopping).toBe(25_000);
  });

  it("Pedia pay-wallet creates paid AXP order, debits wallet atomically, and blocks duplicate/insufficient safely", async () => {
    await seedBuyer("user_wallet_mc_01", 20_000);
    seedPediaFixture();

    // qty=1000 @ 10,000/1k + 50% markup = 15,000 (margin 5,000 >= 2,000)
    const { token: quoteToken } = await createPediaQuoteToken({
      product_id: 601,
      tier_id: 611,
      supplier: "indosmm",
      supplier_service_id: 7701,
      supplier_rate_snapshot: 10000,
      quantity: 1000,
      unit_price: 15,
      total: 15_000,
      credit_code_hash: null,
      credit_used: 0,
      target_raw: "https://instagram.com/axvaratest",
      target_normalized: "instagram.com/axvaratest",
      locale: "id",
    });

    const { POST } = await import("@/lib/buyer-account/routes/pedia-pay-wallet");
    const makeReq = (token: string) =>
      new NextRequest("https://axvara.tech/api/account/pedia/pay-wallet", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://axvara.tech",
          host: "axvara.tech",
        },
        body: JSON.stringify({
          quote_token: token,
          customer_wa: "081234567890",
          customer_email: "buyer@example.com",
        }),
      });

    const res = await POST(makeReq(quoteToken));
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(String(body.code)).toMatch(/^AXP-/);
    expect(body.paid).toBe(true);
    expect(typeof body.buyer_access_session).toBe("string");

    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_wallet_mc_01" })).shopping).toBe(5_000);
    expect(fulfillmentMock.schedulePaidFulfillment).toHaveBeenCalledWith(String(body.code), "pedia", "wallet");

    // Duplicate target with a new quote (different user with enough balance or same user with 5,000) -> 409 insufficient_funds first
    const { token: lowToken } = await createPediaQuoteToken({
      product_id: 601,
      tier_id: 611,
      supplier: "indosmm",
      supplier_service_id: 7701,
      supplier_rate_snapshot: 10000,
      quantity: 1000,
      unit_price: 15,
      total: 15_000,
      credit_code_hash: null,
      credit_used: 0,
      target_raw: "https://instagram.com/axvaratest2",
      target_normalized: "instagram.com/axvaratest2",
      locale: "id",
    });
    const lowRes = await POST(makeReq(lowToken));
    expect(lowRes.status).toBe(409);
    expect(((await lowRes.json()) as { reason: string }).reason).toBe("insufficient_funds");
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_wallet_mc_01" })).shopping).toBe(5_000);
  });
});

describe("Telegram checkout with Saldo AXVARA (Market, Games, Pedia + home balance)", () => {
  it("shows balance in homeKeyboard and places Saldo AXVARA row #0 in paymentMethodOfferKeyboard", () => {
    const homeWithBal = homeKeyboard("id", { walletBalance: 355_000 });
    expect(homeWithBal.inline_keyboard.flat().find((b) => b.callback_data === "wl:home")?.text).toBe(
      "👛 Wallet · Rp355.000",
    );

    const kbReady = paymentMethodOfferKeyboard(
      {
        nonce: "0123456789abcdef",
        methods: [{ id: "qris", kind: "qris", label: "QRIS" }],
        idrSubtotal: 20_000,
        wallet: { status: "ready", balance: 120_000 },
      },
      { locale: "id" },
    );
    expect(kbReady.inline_keyboard[0][0]).toMatchObject({
      text: "⚡ Saldo AXVARA · Rp120.000",
      callback_data: "pmw:0123456789abcdef:pay",
      style: "success",
    });
    expect(kbReady.inline_keyboard[1][0].callback_data).toBe("pm:0123456789abcdef:0");
  });

  it("pays Market, Games, and Pedia Telegram offers atomically via pmw:<nonce>:pay -> confirm", async () => {
    const tgId = 88001;
    const from = { id: tgId, first_name: "Tester" };
    await seedBuyer("user_tg_wallet_1", 100_000, String(tgId));
    await insertTestProduct(fx.sql);
    fx.sql.exec(`UPDATE products SET is_active=1, telegram_enabled=1, require_email=0 WHERE id=1; UPDATE product_variants SET price=10000, stock=5 WHERE id=1;`);
    const { digest } = await seedGamesFixture();
    seedPediaFixture();

    // 1. Market single-item wallet checkout
    const marketTag = await checkoutApprovalTag([{ productId: 1, variantId: 1, qty: 2, price: 10_000 }]);
    await showPaymentMethodOffer(tgId, 10, from, {
      mode: "single",
      productId: 1,
      variantId: 1,
      qty: 2,
      tag: marketTag,
      productName: "Fixture · Variant 1 ×2",
      subtotal: 20_000,
      identity: { kind: "single", productId: 1, variantId: 1, qty: 2 },
      contactEmail: "buyer@example.com",
    });
    const raw1 = String((fx.sql.prepare(`SELECT pending_action FROM telegram_users WHERE user_id=?`).get(String(tgId)) as { pending_action: string }).pending_action);
    const st1 = parsePayq1State(raw1)!;
    await handleCallback(`pmw:${st1.nonce}:pay`, tgId, 10, from, "cb-1");
    expect(String(tgApiMock.safeEditOrSend.mock.calls.at(-1)?.[0]?.text)).toContain("Konfirmasi Bayar Saldo AXVARA");
    await handleCallback(`pmw:${st1.nonce}:confirm`, tgId, 10, from, "cb-2");
    expect(String(tgApiMock.safeEditOrSend.mock.calls.at(-1)?.[0]?.text)).toContain("Pembayaran Saldo AXVARA Berhasil");
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_tg_wallet_1" })).shopping).toBe(80_000);
    expect((fx.sql.prepare(`SELECT stock FROM product_variants WHERE id=1`).get() as { stock: number }).stock).toBe(3);

    // 2. Games wallet checkout via Telegram
    const gamesTag = await gamesApprovalTag({
      productId: 501,
      skVariantId: 9501,
      cost: 20_000,
      display: "123456|7890",
      price: 25_000,
      contractDigest: digest,
    });
    await showPaymentMethodOffer(tgId, 11, from, {
      mode: "single",
      productId: 501,
      variantId: 9501,
      qty: 1,
      tag: gamesTag,
      productName: "Mobile Legends — 86 Diamonds",
      subtotal: 25_000,
      identity: {
        kind: "games",
        productId: 501,
        skVariantId: 9501,
        sku: "sk:501",
        slug: "mobile-legends",
        note: "123456",
        zoneId: "7890",
        contractDigest: digest,
        costSnapshot: 20_000,
      },
      contactEmail: null,
    });
    const raw2 = String((fx.sql.prepare(`SELECT pending_action FROM telegram_users WHERE user_id=?`).get(String(tgId)) as { pending_action: string }).pending_action);
    const st2 = parsePayq1State(raw2)!;
    await handleCallback(`pmw:${st2.nonce}:confirm`, tgId, 11, from, "cb-3");
    expect(String(tgApiMock.safeEditOrSend.mock.calls.at(-1)?.[0]?.text)).toContain("AXG-");
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_tg_wallet_1" })).shopping).toBe(55_000);

    // 3. Pedia wallet checkout via Telegram
    const pediaTag = await pediaApprovalTag({
      productId: 601,
      tierId: 611,
      qty: 1000,
      total: 15_000,
      targetNormalized: "instagram.com/tgmember",
      supplier: "indosmm",
      supplierServiceId: 7701,
    });
    await showPaymentMethodOffer(tgId, 12, from, {
      mode: "single",
      productId: 601,
      variantId: 611,
      qty: 1000,
      tag: pediaTag,
      productName: "Followers Instagram · 1.000",
      subtotal: 15_000,
      identity: {
        kind: "pedia",
        productId: 601,
        tierId: 611,
        qty: 1000,
        targetRaw: "https://instagram.com/tgmember",
        targetNormalized: "instagram.com/tgmember",
        supplier: "indosmm",
        supplierServiceId: 7701,
        supplierRateSnapshot: 10000,
      },
      contactEmail: null,
    });
    const raw3 = String((fx.sql.prepare(`SELECT pending_action FROM telegram_users WHERE user_id=?`).get(String(tgId)) as { pending_action: string }).pending_action);
    const st3 = parsePayq1State(raw3)!;
    await handleCallback(`pmw:${st3.nonce}:confirm`, tgId, 12, from, "cb-4");
    expect(String(tgApiMock.safeEditOrSend.mock.calls.at(-1)?.[0]?.text)).toContain("AXP-");
    expect((await getWalletSnapshot(createDatabaseAccess(), { kind: "buyer", id: "user_tg_wallet_1" })).shopping).toBe(40_000);
  });
});
