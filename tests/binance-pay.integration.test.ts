import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import {
  BINANCE_PAY_ORDER_TTL_MS,
  binancePayPricing,
  buildBinancePayOffer,
  formatBinancePayUniqueAmount,
} from "@/lib/payments/binance-pay-pricing";
import {
  createBinancePayInvoice,
  fetchBinancePayTransactions,
  reconcileBinancePayOrder,
  reconcileDueBinancePayPayments,
  verifyBinancePayByOrderId,
} from "@/lib/payments/binance-pay";
import { buildBinancePayPaymentView, cancelGuardForBinancePayRow } from "@/lib/payments/payment-view";
import { resetCryptoMarketMemo } from "@/lib/payments/market-snapshot";
import {
  cancelWebWalletTopup,
  getOrCreateWebWalletTopup,
  listWalletTopupOptions,
  verifyWebWalletTopupBinanceOrderId,
} from "@/lib/wallet/topups";
import { readBuyerWallet } from "@/lib/wallet/link";
import { POST as verifyRoute } from "@/app/api/payments/binance-pay/verify/route";
import type { FxSnapshot } from "@/lib/payments/fx";

const mocks = vi.hoisted(() => ({
  ensure: vi.fn(async () => true),
  send: vi.fn(async () => ({ ok: true })),
  pedia: vi.fn(async () => ({})),
  wrCreate: vi.fn(async () => 0),
  wrProcess: vi.fn(async () => ({})),
  skCreate: vi.fn(async () => 0),
  skProcess: vi.fn(async () => ({})),
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => {
    throw new Error("No Pages context in fixture");
  },
}));
vi.mock("@/lib/fulfillment/deliver", () => ({ ensureFulfillmentForPaidOrder: mocks.ensure }));
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: mocks.send,
  sendPhoto: vi.fn(async () => ({ ok: true })),
  sendChatAction: vi.fn(),
  showLoadingBar: vi.fn(async () => {}),
  safeEditOrSend: vi.fn(),
}));
vi.mock("@/lib/warung-rebahan/order", () => ({ createWrOrderLinksForOrder: mocks.wrCreate, processWrPendingOrders: mocks.wrProcess }));
vi.mock("@/lib/warung-rebahan/client", () => ({ isWrAutoOrderEnabled: () => false }));
vi.mock("@/lib/sekalipay/order", () => ({ createSkOrderLinksForOrder: mocks.skCreate, processSkPendingOrders: mocks.skProcess }));
vi.mock("@/lib/sekalipay/client", () => ({ isSkAutoOrderEnabled: () => false }));
vi.mock("@/lib/pedia/dispatch", () => ({ processPediaPaidOrders: mocks.pedia }));

const FX: FxSnapshot = {
  rateText: "16000",
  rateNum: "16000",
  rateDen: "1",
  effectiveAt: new Date().toISOString(),
  source: "nowpayments-estimate",
};

const ENV_KEYS = [
  "BINANCE_PAY_ENABLED",
  "BINANCE_PAY_API_KEY",
  "BINANCE_PAY_API_SECRET",
  "BINANCE_PAY_RECIPIENT_ID",
  "BINANCE_PAY_RECIPIENT_NAME",
  "BINANCE_PAY_API_BASE_URL",
  "BINANCE_PAY_PROXY_URL",
  "BINANCE_PAY_PROXY_TOKEN",
  "SEKALIPAY_PROXY_URL",
  "SEKALIPAY_PROXY_TOKEN",
  "NOWPAYMENTS_ENABLED",
  "NOWPAYMENTS_API_KEY",
  "NOWPAYMENTS_IPN_SECRET",
  "NOWPAYMENTS_OUTCOME_CURRENCY",
  "BUYER_ACCOUNT_ENABLED",
] as const;

let fixture: ReturnType<typeof createD1Fixture>;
const savedEnv: Record<string, string | undefined> = {};

function seedSnapshot(coins: { ticker: string; min_usd_text: string }[]) {
  const now = new Date().toISOString();
  fixture.sql
    .prepare(
      `INSERT OR REPLACE INTO crypto_market_snapshot(id,fx_rate_text,fx_source,fx_effective_at,coins_json,coins_refreshed_at)
       VALUES(1,'16000','nowpayments-estimate',?,?,?)`,
    )
    .run(now, JSON.stringify(coins), now);
  resetCryptoMarketMemo();
}

function makeOrder(code: string, subtotal: number, extra: { contact?: string; email?: string; status?: string; expiresModifier?: string } = {}) {
  fixture.sql
    .prepare(
      `INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
       VALUES(?,'Test Buyer',?,?,?,?,'binance_pay',?,datetime('now',?))`,
    )
    .run(
      code,
      extra.contact ?? "081234567890",
      extra.email ?? "buyer@example.test",
      JSON.stringify([{ product_id: 101, name: "Test Prod", price: subtotal, qty: 1 }]),
      subtotal,
      extra.status ?? "pending",
      extra.expiresModifier ?? "+15 minutes",
    );
}

function bpPayload(rows: Array<{
  orderType?: string;
  transactionId: string;
  orderId: string;
  transactionTime?: number;
  amount: string;
  currency?: string;
}>) {
  return {
    code: "000000",
    message: "success",
    success: true,
    data: rows.map((r) => ({
      orderType: r.orderType ?? "C2C",
      transactionId: r.transactionId,
      orderId: r.orderId,
      transactionTime: r.transactionTime ?? Date.now() + 5_000,
      amount: r.amount,
      currency: r.currency ?? "USDT",
    })),
  };
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.BINANCE_PAY_ENABLED = "true";
  process.env.BINANCE_PAY_API_KEY = "test-api-key";
  process.env.BINANCE_PAY_API_SECRET = "test-api-secret";
  process.env.BINANCE_PAY_RECIPIENT_ID = "465516220";
  process.env.BINANCE_PAY_RECIPIENT_NAME = "AXVARA";
  process.env.BINANCE_PAY_API_BASE_URL = "https://api.binance.test";
  delete process.env.BINANCE_PAY_PROXY_URL;
  delete process.env.BINANCE_PAY_PROXY_TOKEN;
  delete process.env.SEKALIPAY_PROXY_URL;
  delete process.env.SEKALIPAY_PROXY_TOKEN;
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  fixture = createD1Fixture();
  resetCryptoMarketMemo();
  vi.clearAllMocks();
});

afterEach(() => {
  fixture.close();
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("Binance Pay pricing (owner-approved IDR cashout buffer tiers)", () => {
  it("applies 3c + 1..299 ten-thousandths for micro orders (< Rp10.000) and 6c + 1..599 for standard (>= Rp10.000)", () => {
    const micro = binancePayPricing(5_000, FX);
    expect(micro).not.toBeNull();
    expect(micro!.baseCents).toBe(BigInt(31)); // round half-up(5000*100/16000) = 31c
    expect(micro!.surchargeCents).toBe(BigInt(3));
    expect(micro!.totalCents).toBe(BigInt(34));
    expect(micro!.maxUniqueTenThousandths).toBe(299);
    expect(micro!.amountText).toBe("0.34");

    const std = binancePayPricing(25_000, FX);
    expect(std).not.toBeNull();
    expect(std!.baseCents).toBe(BigInt(156));
    expect(std!.surchargeCents).toBe(BigInt(6));
    expect(std!.totalCents).toBe(BigInt(162));
    expect(std!.maxUniqueTenThousandths).toBe(599);
    expect(std!.amountText).toBe("1.62");

    const offer = buildBinancePayOffer(25_000, FX);
    expect(offer).toMatchObject({
      id: "binance_pay",
      kind: "binance_pay",
      amount_text: "1.62",
      base_cents: 156,
      surcharge_cents: 6,
      total_cents: 162,
      available: true,
    });
  });

  it("formats exact 4dp unique amounts and rejects multiples of 100", () => {
    expect(formatBinancePayUniqueAmount(BigInt(163), 1)).toBe("1.6301");
    expect(formatBinancePayUniqueAmount(BigInt(163), 47)).toBe("1.6347");
    expect(formatBinancePayUniqueAmount(BigInt(163), 599)).toBe("1.6899");
    expect(() => formatBinancePayUniqueAmount(BigInt(163), 100)).toThrow("binance_pay_invalid_unique_code");
    expect(() => formatBinancePayUniqueAmount(BigInt(163), 200)).toThrow("binance_pay_invalid_unique_code");
    expect(() => formatBinancePayUniqueAmount(BigInt(163), 0)).toThrow("binance_pay_invalid_unique_code");
  });
});

describe("Binance Pay invoice creation, batch auto-detection, and Order ID verification", () => {
  it("creates unique 4dp invoices, strips trailing zero mismatch via BigInt, and settles atomically in 1 GET for N orders", async () => {
    const codeA = "AXV-20261205-BNP00001";
    const codeB = "AXV-20261205-BNP00002";
    makeOrder(codeA, 20_000);
    fixture.sql.exec(`INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
      VALUES('${codeB}','Buyer B','081234567891','b@example.test','[{"product_id":101,"name":"Test Prod","price":20000,"qty":1}]',20000,'binance_pay','pending',datetime('now','+15 minutes'))`);

    const offer = buildBinancePayOffer(20_000, FX)!;
    const expectedUsd = {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 20_000,
    };

    const invA = await createBinancePayInvoice(codeA, 20_000, expectedUsd);
    const invB = await createBinancePayInvoice(codeB, 20_000, expectedUsd);
    expect(invA.payAmountText).toMatch(/^\d+\.\d{4}$/);
    expect(invB.payAmountText).toMatch(/^\d+\.\d{4}$/);
    expect(invA.payAmountText).not.toBe(invB.payAmountText);
    expect(invA.uniqueCode % 100).not.toBe(0);
    expect(Date.parse(invA.expiresAt) - Date.now()).toBeLessThanOrEqual(BINANCE_PAY_ORDER_TTL_MS + 5_000);

    // Strip trailing zeros just like Binance live API ("1.3210" -> "1.321")
    const strippedA = invA.payAmountText.replace(/0+$/, "");
    // Different unique amount (guaranteed valid & distinct from both A and B) must NEVER settle Order B!
    const wrongUnique = [1, 2, 3, 4, 5].find((u) => u !== invA.uniqueCode && u !== invB.uniqueCode)!;
    const wrongForB = formatBinancePayUniqueAmount(BigInt(offer.total_cents), wrongUnique);
    let fetchCount = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      fetchCount += 1;
      return Response.json(bpPayload([
        // Outgoing transfer (negative) — must be ignored!
        { transactionId: "TXOUT1", orderId: "111111111111111111", amount: `-${strippedA}` },
        // Non-USDT transfer — must be ignored!
        { transactionId: "TXUSDC1", orderId: "222222222222222222", amount: strippedA, currency: "USDC" },
        // Unclaimed transfer with wrong amount (off by 0.0001 from Order B) — must NEVER settle Order B!
        { transactionId: "TXWRONGAMT999999", orderId: "444444444444444444", amount: wrongForB, currency: "USDT" },
        // Valid incoming USDT C2C transfer for order A (with trailing zeros stripped!)
        { transactionId: "TXVALIDA123456789", orderId: "382194712345678901", amount: strippedA, currency: "USDT" },
      ]));
    }));

    const summary = await reconcileDueBinancePayPayments(createDatabaseAccess(fixture.db));
    expect(fetchCount).toBe(1);
    expect(summary).toMatchObject({ binance_pay_checked: 2, binance_pay_confirmed: 1 });

    const rowA = fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(codeA) as Record<string, string>;
    const rowB = fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(codeB) as Record<string, string>;
    expect(rowA).toEqual({ status: "lunas", payment_status: "paid" });
    expect(rowB).toEqual({ status: "pending", payment_status: "unpaid" });

    // Re-running poller with Order B still pending does NOT replay TXVALIDA123456789 or accept wrongForB.
    fixture.sql.prepare("UPDATE payment_transactions SET last_checked_at=datetime('now','-1 minute') WHERE order_code=?").run(codeB);
    const summary2 = await reconcileDueBinancePayPayments(createDatabaseAccess(fixture.db));
    expect(summary2.binance_pay_confirmed).toBe(0);
    expect(fetchCount).toBe(2);

    // Reused unique-amount edge case: suppose Order C happens to get the exact same amount as already-paid Order A
    // within the 2m clock skew window, and both TXVALIDA123456789 (claimed by A) and TXVALIDC (fresh for C) appear.
    // Poller must skip TXVALIDA (already_used) and settle Order C with TXVALIDC!
    const codeC = "AXV-20261205-BNP00003";
    fixture.sql.exec(`INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
      VALUES('${codeC}','Buyer C','081234567899','c@example.test','[{"product_id":101,"name":"Test Prod","price":20000,"qty":1}]',20000,'binance_pay','pending',datetime('now','+15 minutes'))`);
    await createBinancePayInvoice(codeC, 20_000, expectedUsd);
    fixture.sql.prepare("UPDATE payment_transactions SET pay_amount_text=? WHERE order_code=?").run(invA.payAmountText, codeC);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      { transactionId: "TXVALIDA123456789", orderId: "382194712345678901", amount: strippedA, currency: "USDT" },
      { transactionId: "TXVALIDC987654321", orderId: "582194712345678903", amount: strippedA, currency: "USDT" },
    ]))));
    const summary3 = await reconcileDueBinancePayPayments(createDatabaseAccess(fixture.db));
    expect(summary3.binance_pay_confirmed).toBe(1);
    const rowC = fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(codeC) as Record<string, string>;
    expect(rowC).toEqual({ status: "lunas", payment_status: "paid" });

    // Build payment view reflects paid state and hides recipient_id/qr_image_url once paid.
    const viewA = await buildBinancePayPaymentView(codeA);
    expect(viewA).toMatchObject({ kind: "binance_pay", state: "paid", recipient_id: "", qr_image_url: "" });
  });

  it("makes ZERO Binance API calls when no pending Binance Pay orders exist", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const summary = await reconcileDueBinancePayPayments(createDatabaseAccess(fixture.db));
    expect(summary).toMatchObject({ binance_pay_checked: 0, binance_pay_confirmed: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("supports Order ID fallback for rounded transfers >= price_amount_text, rejects underpaid & replay, and marks late transfers manual_review", async () => {
    const code1 = "AXV-20261205-BNPFALL1";
    const code2 = "AXV-20261205-BNPFALL2";
    const codeLate = "AXV-20261205-BNPLATE1";
    makeOrder(code1, 16_000);
    fixture.sql.exec(`INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
      VALUES('${code2}','Buyer 2','081234567892','b2@example.test','[{"product_id":101,"name":"Test Prod","price":16000,"qty":1}]',16000,'binance_pay','pending',datetime('now','+15 minutes')),
            ('${codeLate}','Buyer Late','081234567893','late@example.test','[{"product_id":101,"name":"Test Prod","price":16000,"qty":1}]',16000,'binance_pay','pending',datetime('now','+15 minutes'))`);

    const offer = buildBinancePayOffer(16_000, FX)!; // base 100c + 6c = 1.06 USD
    const expectedUsd = {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 16_000,
    };

    await createBinancePayInvoice(code1, 16_000, expectedUsd);
    await createBinancePayInvoice(code2, 16_000, expectedUsd);
    await createBinancePayInvoice(codeLate, 16_000, expectedUsd);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      // Underpaid transfer (1.00 < 1.06)
      { transactionId: "TXUNDER000001", orderId: "555555555555555551", amount: "1.00" },
      // Buyer rounded to 1.06 (no unique 4dp suffix, but >= price_amount_text 1.06!)
      { transactionId: "TXROUND000002", orderId: "555555555555555552", amount: "1.06" },
      // Late transfer (timestamp beyond 15m deadline while order check runs)
      { transactionId: "TXLATE0000003", orderId: "555555555555555553", amount: "1.10", transactionTime: Date.now() + 20 * 60_000 },
    ]))));

    // Underpaid rejected
    const under = await verifyBinancePayByOrderId(code1, "555555555555555551");
    expect(under).toMatchObject({ ok: false, status: "underpaid", received: "1.00", minimum: "1.06" });

    // Immediate retry within 5s cooldown returns rate_limited
    const throttled = await verifyBinancePayByOrderId(code1, "555555555555555552");
    expect(throttled).toEqual({ ok: false, status: "rate_limited" });

    // After 5s cooldown, rounded transfer is accepted via Order ID!
    fixture.sql.prepare("UPDATE payment_transactions SET last_checked_at=datetime('now','-10 seconds') WHERE order_code=?").run(code1);
    const ok = await verifyBinancePayByOrderId(code1, "555555555555555552");
    expect(ok).toEqual({ ok: true, status: "paid", amount: "1.06" });
    expect(fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(code1)).toEqual({
      status: "lunas",
      payment_status: "paid",
    });

    // Anti-replay: trying same Order ID OR same transactionId on order 2 fails with already_used!
    const replayByOrderId = await verifyBinancePayByOrderId(code2, "555555555555555552");
    expect(replayByOrderId).toEqual({ ok: false, status: "already_used" });
    const replayByTxId = await verifyBinancePayByOrderId(code2, "TXROUND000002");
    expect(replayByTxId).toEqual({ ok: false, status: "already_used" });

    // Transfer whose timestamp is past deadline -> flagged manual_review and NOT auto-paid
    const late = await verifyBinancePayByOrderId(codeLate, "555555555555555553");
    expect(late).toEqual({ ok: false, status: "manual_review" });
    const lateRow = fixture.sql.prepare("SELECT status, last_error, provider_payment_id FROM payment_transactions WHERE order_code=?").get(codeLate) as Record<string, unknown>;
    expect(String(lateRow.last_error)).toContain("binance_pay_late_manual_review");
    expect(cancelGuardForBinancePayRow({ provider: "binance_pay", ...lateRow }).cancelBlocked).toBe(true);

    // Expired order (no manual_review) fails closed with "expired" without hitting Binance
    fixture.sql.prepare("UPDATE payment_transactions SET expires_at=datetime('now','-1 minute') WHERE order_code=?").run(code2);
    expect(await verifyBinancePayByOrderId(code2, "999999999999999999")).toEqual({ ok: false, status: "expired" });
  });

  it("POST /api/payments/binance-pay/verify verifies ownership proof and settles valid Market order", async () => {
    const code = "AXV-20261205-BNPROUT1";
    makeOrder(code, 20_000, { contact: "081234567890", email: "buyer@example.test" });
    const offer = buildBinancePayOffer(20_000, FX)!;
    await createBinancePayInvoice(code, 20_000, {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 20_000,
    });

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      { transactionId: "TXAPIROUTE001", orderId: "777777777777777771", amount: offer.amount_text },
    ]))));

    // Wrong contact rejected (404 anti-oracle)
    const deniedRes = await verifyRoute(new NextRequest("http://localhost/api/payments/binance-pay/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, binance_order_id: "777777777777777771", contact: "089999999999" }),
    }));
    expect(deniedRes.status).toBe(404);

    // Matching contact succeeds!
    const okRes = await verifyRoute(new NextRequest("http://localhost/api/payments/binance-pay/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, binance_order_id: "777777777777777771", contact: "081234567890" }),
    }));
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body).toMatchObject({ ok: true, status: "paid" });
    expect(await reconcileBinancePayOrder(code)).toBe("already_paid");
  });

  it("routes through VPS proxy /bnp/sapi/v1/pay/transactions when SEKALIPAY_PROXY_URL is configured and fails closed on partial or non-root proxy config", async () => {
    process.env.SEKALIPAY_PROXY_URL = "https://wr-proxy.example.test";
    process.env.SEKALIPAY_PROXY_TOKEN = "proxy-secret-token";

    let capturedUrl = "";
    let capturedHeaders: Headers | null = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = new Headers(init?.headers);
      return Response.json(bpPayload([]));
    }));

    const list = await fetchBinancePayTransactions({ limit: 10 });
    expect(list).toEqual([]);
    expect(capturedUrl).toMatch(/^https:\/\/wr-proxy\.example\.test\/bnp\/sapi\/v1\/pay\/transactions\?.*signature=[0-9a-f]{64}$/);
    expect(capturedHeaders!.get("X-Proxy-Token")).toBe("proxy-secret-token");
    expect(capturedHeaders!.get("X-MBX-APIKEY")).toBe("test-api-key");

    // Non-root proxy URL fails closed!
    process.env.SEKALIPAY_PROXY_URL = "https://wr-proxy.example.test/wr/order";
    await expect(fetchBinancePayTransactions()).rejects.toThrow("binance_pay_proxy_config_error");

    // Partial proxy config (URL without token) MUST fail closed!
    process.env.SEKALIPAY_PROXY_URL = "https://wr-proxy.example.test";
    delete process.env.SEKALIPAY_PROXY_TOKEN;
    await expect(fetchBinancePayTransactions()).rejects.toThrow("binance_pay_proxy_config_error");
  });
});

describe("Wallet Top-Up parity: Binance Pay + ALL 4 USDT NOWPayments networks", () => {
  it("lists Binance Pay and all 4 USDT networks with accurate below_min status, and credits Shopping Balance atomically via Binance Pay trigger", async () => {
    process.env.NOWPAYMENTS_ENABLED = "true";
    process.env.NOWPAYMENTS_API_KEY = "np-key";
    process.env.NOWPAYMENTS_IPN_SECRET = "np-secret";
    process.env.NOWPAYMENTS_OUTCOME_CURRENCY = "usdtbsc";

    seedSnapshot([
      { ticker: "usdtbsc", min_usd_text: "0.06" },
      { ticker: "usdtmatic", min_usd_text: "0.50" },
      { ticker: "usdttrc20", min_usd_text: "10.00" },
      { ticker: "usdtton", min_usd_text: "1.00" },
    ]);

    fixture.sql.exec(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at)
      VALUES('buyer_topup','topup@example.test','Topup User','topupref',datetime('now'),datetime('now'));
      INSERT INTO wallet_accounts(id,buyer_id) VALUES('wa_topup','buyer_topup');`);

    const db = createDatabaseAccess(fixture.db);
    const opts50k = await listWalletTopupOptions(db, 50_000); // ~$3.13
    expect(opts50k.binance_pay).toBe(true);
    expect(opts50k.binance_pay_offer?.amount_text).toBe("3.19"); // ceil(50000*100/16000)=313 + 6 = 319
    expect(opts50k.crypto_options.map((c) => c.ticker)).toEqual(["usdtbsc", "usdtmatic", "usdttrc20", "usdtton"]);
    expect(opts50k.crypto_options.find((c) => c.ticker === "usdtbsc")?.available).toBe(true);
    expect(opts50k.crypto_options.find((c) => c.ticker === "usdtmatic")?.available).toBe(true);
    expect(opts50k.crypto_options.find((c) => c.ticker === "usdtton")?.available).toBe(true);
    expect(opts50k.crypto_options.find((c) => c.ticker === "usdttrc20")?.available).toBe(false); // min $10 * 1.15 > $3.13

    // Create Web Wallet Top-Up via Binance Pay
    const bill = await getOrCreateWebWalletTopup(db, "buyer_topup", 50_000, "binance_pay", "aabbccddeeff0011");
    expect(bill).toMatchObject({
      amount: 50_000,
      method: "crypto",
      provider: "binance_pay",
      tx_status: "pending",
      recipient_id: "465516220",
      qr_image_url: "/payments/binance-pay-qr.png",
    });
    expect(bill.pay_amount_text).toMatch(/^3\.\d{4}$/);

    // Verify via Order ID -> wallet_settle_topup trigger MUST credit exactly Rp50.000!
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      { transactionId: "TXWALLET00001", orderId: "888888888888888881", amount: bill.pay_amount_text! },
    ]))));

    const verified = await verifyWebWalletTopupBinanceOrderId(db, "buyer_topup", bill.code, "888888888888888881");
    expect(verified.result).toEqual({ ok: true, status: "paid", amount: bill.pay_amount_text! });
    expect(verified.bill?.payment_status).toBe("paid");

    const wallet = await readBuyerWallet(db, "buyer_topup");
    expect(wallet).toMatchObject({
      shopping: 50_000,
      affiliate: 0,
      history: [{ reference: bill.code, amount: 50_000 }],
    });

    // Also test creating a Web Wallet Top-Up on USDT Polygon (nowpayments:usdtmatic) + cancelling it cleanly!
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/min-amount")) {
        return Response.json({ currency_from: "usdtmatic", currency_to: "usdtbsc", min_amount: "0.5", fiat_equivalent: "0.5" });
      }
      if (u.includes("/estimate")) {
        return Response.json({ currency_from: "usd", amount_from: "3.19", currency_to: "usdtmatic", estimated_amount: "3.19" });
      }
      if (u.endsWith("/payment") && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.pay_currency).toBe("usdtmatic");
        return Response.json({
          payment_id: "np_matic_1",
          payment_status: "waiting",
          pay_address: "0xPolygonAddr1234",
          price_amount: String(body.price_amount),
          price_currency: "usd",
          pay_amount: String(body.price_amount),
          pay_currency: "usdtmatic",
          network: "matic",
          order_id: body.order_id,
          is_fixed_rate: false,
          is_fee_paid_by_user: false,
          created_at: new Date().toISOString(),
          expiration_estimate_date: new Date(Date.now() + 3600_000).toISOString(),
        });
      }
      return Response.json({});
    }));

    const maticBill = await getOrCreateWebWalletTopup(db, "buyer_topup", 50_000, "nowpayments:usdtmatic", "1122334455667799");
    expect(maticBill).toMatchObject({
      amount: 50_000,
      provider: "nowpayments",
      pay_currency: "usdtmatic",
      network_label: "Polygon",
      pay_address: "0xPolygonAddr1234",
    });
    expect(await cancelWebWalletTopup(db, "buyer_topup", maticBill.code)).toBe(true);
  });
});

describe("Binance Pay hardening regressions (mid-settlement recovery, manual_review anti-replay, expiry cron, late Order ID, cancel guard)", () => {
  it("recovers cleanly from mid-settlement crash without falsely returning already_paid while unpaid (Blocker #1)", async () => {
    const code = "AXV-20261205-BNPCRASH";
    makeOrder(code, 20_000);
    const offer = buildBinancePayOffer(20_000, FX)!;
    const inv = await createBinancePayInvoice(code, 20_000, {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 20_000,
    });

    // Simulate crash right after attaching (provider_payment_id, provider_signature) while still pending/unpaid!
    fixture.sql.prepare(
      `UPDATE payment_transactions SET provider_payment_id='TXCRASH0001', provider_signature='777777777777777771',
       last_checked_at=datetime('now','-30 seconds') WHERE order_code=?`,
    ).run(code);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      { transactionId: "TXCRASH0001", orderId: "777777777777777771", amount: inv.payAmountText },
    ]))));

    const res = await verifyBinancePayByOrderId(code, "777777777777777771");
    expect(res).toEqual({ ok: true, status: "paid", amount: inv.payAmountText });
    expect(fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(code)).toEqual({
      status: "lunas",
      payment_status: "paid",
    });
  });

  it("binds transfer IDs on late manual_review (blocking replay onto another order) and prevents false late_manual_review poisoning (Blocker #2 & Major #4)", async () => {
    const codeLate = "AXV-20261205-BNPLT001";
    const codeOrder2 = "AXV-20261205-BNPLT002";
    const codePoison = "AXV-20261205-BNPPOS03";
    makeOrder(codeLate, 16_000);
    fixture.sql.exec(`INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
      VALUES('${codeOrder2}','Buyer 2','081234567892','b2@example.test','[{"product_id":101,"name":"Test Prod","price":16000,"qty":1}]',16000,'binance_pay','pending',datetime('now','+15 minutes')),
            ('${codePoison}','Buyer 3','081234567893','b3@example.test','[{"product_id":101,"name":"Test Prod","price":16000,"qty":1}]',16000,'binance_pay','pending',datetime('now','+15 minutes'))`);

    const offer = buildBinancePayOffer(16_000, FX)!;
    const expectedUsd = {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 16_000,
    };
    const invLate = await createBinancePayInvoice(codeLate, 16_000, expectedUsd);
    await createBinancePayInvoice(codeOrder2, 16_000, expectedUsd);
    await createBinancePayInvoice(codePoison, 16_000, expectedUsd);

    // Order 1 already expired (kadaluarsa/expired) within 24h; buyer submits valid transfer made before/after expiry.
    fixture.sql.prepare("UPDATE orders SET status='kadaluarsa', payment_status='expired', expires_at=datetime('now','-2 minutes') WHERE code=?").run(codeLate);
    fixture.sql.prepare("UPDATE payment_transactions SET status='expired', expires_at=datetime('now','-2 minutes') WHERE order_code=?").run(codeLate);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json(bpPayload([
      { transactionId: "TXLATEBOUND01", orderId: "666666666666666661", amount: invLate.payAmountText },
    ]))));

    // Major #4: Late Order ID submission within 24h binds transfer and records manual_review instead of dropping as expired!
    const lateRes = await verifyBinancePayByOrderId(codeLate, "666666666666666661");
    expect(lateRes).toEqual({ ok: false, status: "manual_review" });
    const bound = fixture.sql.prepare("SELECT provider_payment_id, provider_signature, last_error FROM payment_transactions WHERE order_code=?").get(codeLate) as Record<string, unknown>;
    expect(bound).toEqual({
      provider_payment_id: "TXLATEBOUND01",
      provider_signature: "666666666666666661",
      last_error: "binance_pay_late_manual_review",
    });

    // Major #4 view: buildBinancePayPaymentView MUST report "manual_review" (NOT "expired") even after deadline!
    const viewLate = await buildBinancePayPaymentView(codeLate);
    expect(viewLate?.state).toBe("manual_review");

    // Blocker #2a: Replaying the SAME Order ID onto Order 2 MUST fail with already_used!
    const replay = await verifyBinancePayByOrderId(codeOrder2, "666666666666666661");
    expect(replay).toEqual({ ok: false, status: "already_used" });

    // Blocker #2b: Expired unpaid Order 3 sharing the same amount MUST NOT be poisoned into late_manual_review by TXLATEBOUND01!
    fixture.sql.prepare("UPDATE payment_transactions SET pay_amount_text=?, expires_at=datetime('now','-1 minute') WHERE order_code=?").run(invLate.payAmountText, codePoison);
    const poisonRes = await verifyBinancePayByOrderId(codePoison, "666666666666666661");
    expect(poisonRes).toEqual({ ok: false, status: "already_used" });
    const poisonRow = fixture.sql.prepare("SELECT last_error, provider_payment_id FROM payment_transactions WHERE order_code=?").get(codePoison) as Record<string, unknown>;
    expect(poisonRow).toEqual({ last_error: null, provider_payment_id: null });
  });

  it("expires unpaid Binance Pay orders in cron/lite/jobs/expiry.ts while blocking atomic buyer_cancel when transfer is attached (Blocker #3 & Major #5)", async () => {
    const codeExp = "AXV-20261205-BNPEXP01";
    const codeGuard = "AXV-20261205-BNPGRD02";
    makeOrder(codeExp, 20_000, { expiresModifier: "-2 minutes" });
    fixture.sql.exec(`INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,expires_at)
      VALUES('${codeGuard}','Buyer G','081234567895','g@example.test','[{"product_id":101,"name":"Test Prod","price":20000,"qty":1}]',20000,'binance_pay','pending',datetime('now','+15 minutes'))`);

    const offer = buildBinancePayOffer(20_000, FX)!;
    const expectedUsd = {
      cents: offer.usd.cents,
      priceText: offer.amount_text,
      surchargeCents: String(offer.surcharge_cents),
      totalCents: String(offer.total_cents),
      rateText: offer.usd.rate_text,
      rateNum: offer.usd.rate_num,
      rateDen: offer.usd.rate_den,
      effectiveAt: offer.usd.effective_at,
      idrSubtotal: 20_000,
    };
    await createBinancePayInvoice(codeExp, 20_000, expectedUsd);
    await createBinancePayInvoice(codeGuard, 20_000, expectedUsd);
    fixture.sql.prepare("UPDATE payment_transactions SET expires_at=datetime('now','-2 minutes') WHERE order_code=?").run(codeExp);
    fixture.sql.prepare("UPDATE orders SET expires_at=datetime('now','-2 minutes') WHERE code=?").run(codeExp);

    const { run: runExpiryJob } = await import("@/lib/cron/lite/jobs/expiry");
    const expirySummary = await runExpiryJob({
      job: "expiry",
      db: createDatabaseAccess(fixture.db),
      deadline: Date.now() + 10_000,
      result: {},
      failedCore: [],
    });
    expect(Number(expirySummary.expired_payments)).toBeGreaterThanOrEqual(1);
    expect(fixture.sql.prepare("SELECT status, payment_status FROM orders WHERE code=?").get(codeExp)).toEqual({
      status: "kadaluarsa",
      payment_status: "expired",
    });

    // Major #5: Atomic SQL buyer_cancel guard rejects cancellation once provider_payment_id is attached!
    fixture.sql.prepare("UPDATE payment_transactions SET provider_payment_id='TXGUARD01' WHERE order_code=?").run(codeGuard);
    const { transitionPendingOrder } = await import("@/lib/db");
    await expect(
      transitionPendingOrder(codeGuard, "dibatalkan", "buyer_cancel", [{ product_id: 101, qty: 1 }]),
    ).rejects.toThrow(/Status pesanan sudah berubah/);
    expect(fixture.sql.prepare("SELECT status FROM orders WHERE code=?").get(codeGuard)).toEqual({ status: "pending" });
  });
});
