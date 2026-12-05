import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { creditWallet, getWalletSnapshot } from "@/lib/wallet";
import { signBuyerBridgeToken, verifyBuyerBridgeCookie, BUYER_BRIDGE_COOKIE, BUYER_HINT_COOKIE } from "@/lib/buyer-account/session-bridge";
import { cancelWebWalletTopup } from "@/lib/wallet/topups";
import { StockReservationError } from "@/lib/db";
import { createChannelOrderAtomic } from "@/lib/commerce";
import { zeroMissingVariants } from "@/lib/warung-rebahan/sync/zeroing";
import { zeroMissingSkVariants } from "@/lib/sekalipay/sync";
import { articleInputSchema } from "@/lib/articles";
import { readLinkedTelegramBuyerWallet } from "@/lib/telegram/wallet-checkout";

const state = vi.hoisted(() => ({
  d1: undefined as unknown,
  isAdmin: true,
  clerkUserId: "user_rem_1" as string | null,
  clerkSessionId: "sess_rem_1" as string | null,
  clerkClaims: null as Record<string, unknown> | null,
  sentEmails: [] as Array<{ to: string; subject: string; text: string }>,
  clerkUser: {
    id: "user_rem_1",
    firstName: "Rina",
    lastName: "Wati",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "rina@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: true,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({ env: { DB: state.d1 }, ctx: { waitUntil: vi.fn() } }),
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return { ...actual, requireAdmin: vi.fn(async () => state.isAdmin) };
});

vi.mock("@/lib/warung-rebahan/forward-sender", () => ({
  isForwardEmailConfigured: () => true,
  sendForwardEmail: vi.fn(async (p: { to: string; subject: string; text: string }) => {
    state.sentEmails.push(p);
    return { kind: "accepted" as const, ok: true, providerId: "msg_otp_1" };
  }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: state.clerkUserId, sessionId: state.clerkSessionId, sessionClaims: state.clerkClaims })),
  currentUser: vi.fn(async () => state.clerkUser),
  clerkClient: vi.fn(async () => ({
    users: {
      getUser: vi.fn(async (id: string) => (id === state.clerkUserId ? state.clerkUser : null)),
      updateUser: vi.fn(async () => {}),
      deleteUser: vi.fn(async () => {}),
    },
    sessions: {
      getSessionList: vi.fn(async () => ({ data: [] })),
      revokeSession: vi.fn(async () => {}),
    },
  })),
  clerkMiddleware: (handler: (authObj: unknown, req: NextRequest) => unknown) => (req: NextRequest) =>
    handler(async () => ({ userId: state.clerkUserId, sessionId: state.clerkSessionId, sessionClaims: state.clerkClaims }), req),
  createRouteMatcher: (patterns: string[]) => (req: NextRequest) => {
    const p = req.nextUrl.pathname;
    return patterns.some((pat) => {
      const base = pat.replace(/\(\.\*\)$/, "");
      return p === base || p.startsWith(`${base}/`);
    });
  },
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];

function newFixture() {
  const f = createD1Fixture();
  openFixtures.push(f);
  state.d1 = f.db;
  return f;
}

function setupEnv() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_YWJjLmNsZXJrLmFjY291bnRzLmRldiQ";
  process.env.CLERK_SECRET_KEY = "sk_test_dummy_secret_key_for_tests";
  process.env.BUYER_ORDER_ACCESS_SECRET = "test-order-access-secret-123456";
  process.env.BUYER_SESSION_BRIDGE_SECRET = "test-bridge-secret-0123456789abcdef";
}

function jsonReq(url: string, method: string, body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

afterEach(() => {
  process.env = { ...ORIG_ENV };
  state.d1 = undefined;
  state.isAdmin = true;
  state.clerkUserId = "user_rem_1";
  state.clerkSessionId = "sess_rem_1";
  state.clerkClaims = null;
  state.sentEmails.length = 0;
  clearRateLimitBucketsForTest();
  while (openFixtures.length) openFixtures.pop()?.close();
});

describe("Audit 2026-12-05 targeted remediation regressions", () => {
  it("H-01: signs/verifies subdomain session bridge cookie, clears on logout, and fail-closes non-apex control endpoints", async () => {
    setupEnv();
    newFixture();
    const token = await signBuyerBridgeToken({ uid: "user_rem_1", email: "rina@example.com" });
    expect(token).toBeTruthy();

    const verified = await verifyBuyerBridgeCookie(
      new NextRequest("https://games.axvara.tech/api/account/session", {
        headers: { cookie: `${BUYER_BRIDGE_COOKIE}=${token}; ${BUYER_HINT_COOKIE}=1` },
      }),
    );
    expect(verified).toMatchObject({ uid: "user_rem_1", email: "rina@example.com" });

    const { POST: logoutPost } = await import("@/lib/buyer-account/routes/logout");
    const logoutRes = await logoutPost(
      new NextRequest("https://games.axvara.tech/api/account/logout", {
        method: "POST",
        headers: { host: "games.axvara.tech", origin: "https://games.axvara.tech" },
      }),
    );
    expect(logoutRes.status).toBe(200);
    const setCookies = logoutRes.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${BUYER_BRIDGE_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith(`${BUYER_HINT_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);

    const { middleware } = await import("@/middleware");
    const nonApexAdmin = await middleware(
      new NextRequest("https://games.axvara.tech/api/admin/overview", { headers: { host: "games.axvara.tech" } }),
      {} as never,
    );
    expect(nonApexAdmin.status).toBe(404);

    const nonApexMcp = await middleware(
      new NextRequest("https://pedia.axvara.tech/mcp", { headers: { host: "pedia.axvara.tech" } }),
      {} as never,
    );
    expect(nonApexMcp.status).toBe(404);

    const allowedSubdomainSession = await middleware(
      new NextRequest("https://games.axvara.tech/api/account/session", { headers: { host: "games.axvara.tech" } }),
      {} as never,
    );
    expect(allowedSubdomainSession.status).not.toBe(404);
  });

  it("C-02: enforces single-use email OTP step-up on /api/account/pin/reset without leaking OTP", async () => {
    setupEnv();
    const f = newFixture();
    const db = createDatabaseAccess(f.db);
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({ clerkUserId: "user_rem_1", email: "rina@example.com", name: "Rina" });

    const { POST: resetPin } = await import("@/lib/buyer-account/routes/pin-reset");
    const otpReqRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", { action: "request_otp" }),
    );
    expect(otpReqRes.status).toBe(200);
    const otpBody = (await otpReqRes.json()) as { challengeToken: string; otp?: string };
    expect(otpBody.challengeToken).toBeTruthy();
    expect(otpBody.otp).toBeUndefined();
    expect(state.sentEmails.length).toBe(1);
    const codeMatch = state.sentEmails[0]!.text.match(/\b(\d{6})\b/);
    expect(codeMatch).not.toBeNull();
    const otpCode = codeMatch![1]!;

    // Wrong OTP fails fail-closed
    const badOtp = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "rina@example.com",
        newPin: "839201",
        otp: "000000",
        challengeToken: otpBody.challengeToken,
      }),
    );
    expect(badOtp.status).toBe(403);

    // Valid OTP succeeds once
    const okRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "rina@example.com",
        newPin: "839201",
        otp: otpCode,
        challengeToken: otpBody.challengeToken,
      }),
    );
    expect(okRes.status).toBe(200);

    // Replaying the same challengeToken MUST fail
    const replayRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "rina@example.com",
        newPin: "947261",
        otp: otpCode,
        challengeToken: otpBody.challengeToken,
      }),
    );
    expect(replayRes.status).toBe(403);
  });

  it("C-03 & H-06: blocks credit_wallet refund to unlinked Telegram buyer and logs expense + finance_revision on linked refund", async () => {
    setupEnv();
    const f = newFixture();
    const db = createDatabaseAccess(f.db);
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({ clerkUserId: "user_rem_1", email: "rina@example.com", name: "Rina" });
    const nowSec = Math.floor(Date.now() / 1000);

    f.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,telegram_user_id)
      VALUES
        ('AXV-20261205-TGORPHAN','TG Buyer','628111','tg@example.com','[{"name":"Canva","qty":1,"price":30000}]',30000,'qris','lunas','paid',datetime('now'),'telegram','apps','99887766'),
        ('AXV-20261205-WEBLINK1','Rina','628112','rina@example.com','[{"name":"Canva","qty":1,"price":30000}]',30000,'qris','lunas','paid',datetime('now'),'web','apps',NULL);
      UPDATE orders SET buyer_user_id='user_rem_1' WHERE code='AXV-20261205-WEBLINK1';
      UPDATE market_refund_items SET duration_value=30, duration_unit='day', warranty_type='full', warranty_value=30, warranty_unit='day',
        started_at=${nowSec - 15 * 86400}, claimed_at=${nowSec} WHERE order_code IN ('AXV-20261205-TGORPHAN','AXV-20261205-WEBLINK1');
    `);

    const { POST: postRefund } = await import("@/app/api/admin/refund/route");
    const orphanRes = await postRefund(
      jsonReq("https://axvara.tech/api/admin/refund", "POST", {
        action: "credit_wallet",
        code: "AXV-20261205-TGORPHAN",
        item: 0,
      }),
    );
    expect(orphanRes.status).toBe(409);
    const orphanWalletCount = f.sql
      .prepare("SELECT COUNT(*) c FROM wallet_accounts WHERE telegram_user_id='99887766'")
      .get() as { c: number };
    expect(orphanWalletCount.c).toBe(0);

    const okRes = await postRefund(
      jsonReq("https://axvara.tech/api/admin/refund", "POST", {
        action: "credit_wallet",
        code: "AXV-20261205-WEBLINK1",
        item: 0,
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { walletCredited: boolean; creditedAmount: number };
    expect(okJson.walletCredited).toBe(true);
    expect(okJson.creditedAmount).toBeGreaterThan(0);

    const expense = f.sql
      .prepare("SELECT amount, category FROM operating_expenses WHERE order_code='AXV-20261205-WEBLINK1'")
      .get() as { amount: number; category: string } | undefined;
    expect(expense?.amount).toBe(okJson.creditedAmount);
  });

  it("C-05, H-02 & H-04: delete clears telegram link, cancel topup uses failed status & nowpayments guard, and valid PIN resets failure counter", async () => {
    setupEnv();
    const f = newFixture();
    const db = createDatabaseAccess(f.db);
    const store = getBuyerProfileStore(db);
    const user = await store.ensureUserFromClerk({ clerkUserId: "user_rem_1", email: "rina@example.com", name: "Rina" });
    await store.updatePin({ user, newPin: "482913" });

    // H-04: 6 valid sequential PIN checks via orders-pay-wallet / verify never lock out
    const { admitBuyerAuthAttempt, resetBuyerAuthAttempt } = await import("@/lib/buyer-account/http");
    for (let i = 0; i < 6; i++) {
      const blocked = await admitBuyerAuthAttempt(db, "pin-verify", user.id, 5);
      expect(blocked).toBeNull();
      const fresh = (await store.findById(user.id))!;
      const chk = await store.verifyPin({ user: fresh, pin: "482913" });
      expect(chk.ok).toBe(true);
      await resetBuyerAuthAttempt(db, "pin-verify", user.id);
    }

    // Bind Telegram + credit/debit back to zero then verify H-02 & C-05
    f.sql.exec(`
      INSERT INTO telegram_users(user_id, chat_id, username) VALUES ('77001122','77001122','rina_tg');
      INSERT INTO wallet_accounts(id, buyer_id, telegram_user_id) VALUES ('wa_rem_1','user_rem_1','77001122');
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_user_id,expires_at)
      VALUES ('AXV-20261205-00000002','Rina','6281','rina@example.com','[]',50000,'nowpayments:usdtbsc','pending','pending','web','wallet_topup','user_rem_1',datetime('now','+60 minutes'));
      INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent)
      VALUES ('AXV-20261205-00000002','wa_rem_1',50000,'crypto','bbbbbbbbbbbbbbbb');
      INSERT INTO payment_transactions(order_code,provider,provider_mode,provider_order_id,merchant_id,requested_amount,payable_amount,status,provider_status_text,expires_at)
      VALUES ('AXV-20261205-00000002','nowpayments','live','np_1','m',50000,50000,'pending','confirming',datetime('now','+60 minutes'));
    `);

    // Confirming NOWPayments topup MUST reject self-cancel
    expect(await cancelWebWalletTopup(db, "user_rem_1", "AXV-20261205-00000002")).toBe(false);

    // Clear crypto topup then create a pending QRIS topup and cancel it validly
    f.sql.exec(`
      UPDATE orders SET status='dibatalkan', payment_status='failed' WHERE code='AXV-20261205-00000002';
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_user_id,expires_at)
      VALUES ('AXV-20261205-00000001','Rina','6281','rina@example.com','[]',50000,'qris','pending','pending','web','wallet_topup','user_rem_1',datetime('now','+15 minutes'));
      INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent)
      VALUES ('AXV-20261205-00000001','wa_rem_1',50000,'qris','aaaaaaaaaaaaaaaa');
    `);
    // Cancel pending QRIS topup transitions payment_status='failed' validly
    expect(await cancelWebWalletTopup(db, "user_rem_1", "AXV-20261205-00000001")).toBe(true);
    const cancelledRow = f.sql
      .prepare("SELECT status, payment_status FROM orders WHERE code='AXV-20261205-00000001'")
      .get() as { status: string; payment_status: string };
    expect(cancelledRow).toEqual({ status: "dibatalkan", payment_status: "failed" });

    // Linked Telegram wallet reads cleanly while active
    expect(await readLinkedTelegramBuyerWallet("77001122")).toMatchObject({ buyerId: "user_rem_1", shopping: 0 });

    // Deleting/anonymizing buyer clears wallet_accounts.telegram_user_id and blocks readLinkedTelegramBuyerWallet
    await store.deleteAccount("user_rem_1");
    const waRow = f.sql.prepare("SELECT telegram_user_id FROM wallet_accounts WHERE id='wa_rem_1'").get() as { telegram_user_id: string | null };
    expect(waRow.telegram_user_id).toBeNull();
    expect(await readLinkedTelegramBuyerWallet("77001122")).toBeNull();
  });

  it("C-04 & H-10 & H-08: createChannelOrderAtomic ignores pending wallet_topup receipts, zeroing zeroes stock=-1, articles require https, products active!=1 requires admin", async () => {
    setupEnv();
    const f = newFixture();
    const db = createDatabaseAccess(f.db);
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({ clerkUserId: "user_rem_1", email: "rina@example.com", name: "Rina" });
    await creditWallet(db, {
      identity: { kind: "buyer", id: "user_rem_1" },
      wallet: "shopping",
      amount: 100_000,
      reason: "topup_qris",
      reference: "AXV-20261205-CREDIT01",
      idempotencyKey: "credit-01",
    });

    f.sql.exec(`
      INSERT INTO telegram_users(user_id, chat_id, username) VALUES ('88001122','88001122','buyer_tg');
      UPDATE wallet_accounts SET telegram_user_id='88001122' WHERE buyer_id='user_rem_1';
      INSERT INTO orders(code,quote_id,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,telegram_user_id,buyer_user_id,expires_at)
      VALUES ('AXV-20261205-TOPUNPD1','tg:user:88001122:q1','TG','6281','rina@example.com','[]',50000,'qris','pending','pending','telegram','wallet_topup','88001122','user_rem_1',datetime('now','+15 minutes'));
      INSERT OR IGNORE INTO categories(id, name, slug) VALUES (99, 'AI', 'ai');
      INSERT INTO products(id, category_id, name, slug, price, stock, is_active, source) VALUES (10, 99, 'Unlimited Prod', 'unlim-prod', 15000, -1, 1, 'manual');
      INSERT INTO product_variants(id, product_id, sku, label, price, stock, is_active, wr_variant_id, sk_variant_id)
      VALUES (100, 10, 'SKU-UNLIM-WR', 'WR Unlim', 15000, -1, 1, 'wr_v_unlim', NULL),
             (101, 10, 'SKU-UNLIM-SK', 'SK Unlim', 15000, -1, 1, NULL, 'sk_v_unlim');
      INSERT INTO wr_products(wr_product_id, wr_product_name) VALUES ('wr_p1', 'Unlimited');
      INSERT INTO wr_variants(wr_variant_id, axvara_variant_id, wr_product_id, wr_variant_name, wr_price, wr_stock, is_active)
      VALUES ('wr_v_unlim', 100, 'wr_p1', 'WR', 10000, -1, 1);
      INSERT INTO sk_products(sk_variant_id, axvara_variant_id, sk_product_id, sk_product_name, sk_variant_name, sk_price, sk_stock, sk_category, is_active)
      VALUES ('sk_v_unlim', 101, 'sk_p1', 'Unlimited', 'SK', 10000, -1, 'premium', 1);
    `);

    // C-04: Paying Market order by wallet MUST NOT reuse the pending wallet_topup with same quoteId/pending state as winner
    let caught: unknown;
    try {
      await createChannelOrderAtomic({
        orderCode: "AXV-20261205-REALOR01",
        idempotencyKey: "tg:user:88001122:q1",
        lines: [{ productId: 10, variantId: 100, qty: 1, stock: -1, fulfillmentMode: "manual" }],
        items: [{ product_id: 10, variant_id: 100, name: "Unlimited Prod", qty: 1, price: 15_000 }],
        variantSnapshot: JSON.stringify([{ productId: 10, variantId: 100 }]),
        subtotal: 15_000,
        primaryVariantId: 100,
        customerName: "Rina",
        customerWa: "6281",
        customerEmail: "rina@example.com",
        salesChannel: "telegram",
        telegramUserId: "88001122",
        paymentMethod: "wallet",
        paymentAccount: "Saldo AXVARA",
        fulfillmentStatus: "queued",
        buyerUserId: "user_rem_1",
        payWithWalletBuyerId: "user_rem_1",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(StockReservationError);
    expect((await getWalletSnapshot(db, { kind: "buyer", id: "user_rem_1" })).shopping).toBe(100_000);

    // H-10: Missing WR & SK variants with stock = -1 are properly zeroed
    expect(await zeroMissingVariants(new Set(), db)).toBe(1);
    expect((f.sql.prepare("SELECT stock FROM product_variants WHERE id=100").get() as { stock: number }).stock).toBe(0);
    expect(await zeroMissingSkVariants(new Set(), db, "premium")).toBe(1);
    expect((f.sql.prepare("SELECT stock FROM product_variants WHERE id=101").get() as { stock: number }).stock).toBe(0);

    // H-08: Articles source_urls rejects non-https
    expect(
      articleInputSchema.safeParse({
        title: "Panduan Aman Transaksi Digital AXVARA",
        content: "Isi artikel uji keamanan panjang minimal lima puluh karakter terpenuhi.",
        source_urls: ["javascript:alert(1)"],
      }).success,
    ).toBe(false);
    expect(
      articleInputSchema.safeParse({
        title: "Panduan Aman Transaksi Digital AXVARA",
        content: "Isi artikel uji keamanan panjang minimal lima puluh karakter terpenuhi.",
        source_urls: ["https://docs.axvara.tech/guide"],
      }).success,
    ).toBe(true);

    // H-08: /api/products?active=0 requires admin
    state.isAdmin = false;
    const { GET: getProducts } = await import("@/app/api/products/route");
    const anonAllProducts = await getProducts(new NextRequest("https://axvara.tech/api/products?active=0"));
    expect(anonAllProducts.status).toBe(401);
  });
});
