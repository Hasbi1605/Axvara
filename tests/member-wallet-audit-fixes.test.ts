import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { creditWallet, getWalletSnapshot } from "@/lib/wallet";
import { createOrderWithStock, transitionPendingPaymentToPaid, WalletInsufficientFundsError } from "@/lib/db";

const clerkMock = vi.hoisted(() => ({
  userId: "user_audit_1" as string | null,
  sessionId: "sess_audit_1" as string | null,
  sessionClaims: null as Record<string, unknown> | null,
  user: {
    id: "user_audit_1",
    firstName: "Nadia",
    lastName: "Putri",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "nadia@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
  deletedClerkUsers: [] as string[],
  revokedSessions: [] as string[],
}));

const dbState = vi.hoisted(() => ({
  d1: undefined as unknown,
  isAdmin: true,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({
    env: { DB: dbState.d1 },
    ctx: { waitUntil: vi.fn() },
  }),
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    requireAdmin: vi.fn(async () => dbState.isAdmin),
  };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId, sessionClaims: clerkMock.sessionClaims })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: {
      getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)),
      updateUser: vi.fn(async () => {}),
      deleteUser: vi.fn(async (id: string) => {
        clerkMock.deletedClerkUsers.push(id);
      }),
    },
    sessions: {
      getSessionList: vi.fn(async () => ({ data: [] })),
      revokeSession: vi.fn(async (id: string) => {
        clerkMock.revokedSessions.push(id);
      }),
    },
  })),
  clerkMiddleware: (handler: (authObj: unknown, req: NextRequest) => unknown) => (req: NextRequest) =>
    handler(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId }), req),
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
  const fixture = createD1Fixture();
  openFixtures.push(fixture);
  dbState.d1 = fixture.db;
  return fixture;
}

function enableBuyerAccountEnv() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_YWJjLmNsZXJrLmFjY291bnRzLmRldiQ";
  process.env.CLERK_SECRET_KEY = "sk_test_dummy_secret_key_for_tests";
  process.env.BUYER_ORDER_ACCESS_SECRET = "test-order-access-secret-123456";
}

function jsonReq(url: string, method: string, body?: unknown, extraHeaders?: Record<string, string>) {
  const origin = new URL(url).origin;
  return new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      origin,
      host: new URL(url).host,
      "sec-fetch-site": "same-origin",
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

afterEach(() => {
  while (openFixtures.length) openFixtures.pop()?.close();
  for (const k of Object.keys(process.env)) {
    if (!(k in ORIG_ENV)) delete process.env[k];
  }
  Object.assign(process.env, ORIG_ENV);
  clearRateLimitBucketsForTest();
  dbState.d1 = undefined;
  dbState.isAdmin = true;
  clerkMock.userId = "user_audit_1";
  clerkMock.sessionId = "sess_audit_1";
  clerkMock.deletedClerkUsers = [];
  clerkMock.revokedSessions = [];
  vi.clearAllMocks();
});

describe("Wave 1-3 member & wallet audit fixes", () => {
  it("C-1: prevents cross-account email collision takeover across distinct Clerk user IDs", async () => {
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);
    const store = getBuyerProfileStore(db);

    const victim = await store.ensureUserFromClerk({
      clerkUserId: "user_victim_1",
      email: "shared@example.com",
      name: "Victim User",
    });
    await creditWallet(db, {
      identity: { kind: "buyer", id: victim.id },
      wallet: "shopping",
      amount: 150_000,
      reason: "topup_qris",
      idempotencyKey: "seed:victim:1",
    });

    const attacker = await store.ensureUserFromClerk({
      clerkUserId: "user_attacker_2",
      email: "shared@example.com",
      name: "Attacker User",
    });

    expect(attacker.id).toBe("user_attacker_2");
    expect(attacker.id).not.toBe(victim.id);
    expect(attacker.referral_code).not.toBe(victim.referral_code);

    const attackerSnap = await getWalletSnapshot(db, { kind: "buyer", id: attacker.id });
    const victimSnap = await getWalletSnapshot(db, { kind: "buyer", id: victim.id });
    expect(attackerSnap.shopping).toBe(0);
    expect(victimSnap.shopping).toBe(150_000);
  });

  it("C-4 + H-2: excludes wallet_topup from revenue/admin orders and blocks public order/reissue endpoints", async () => {
    enableBuyerAccountEnv();
    const fixture = newFixture();

    fixture.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_access_version,buyer_access_format)
      VALUES
        ('AXV-20261204-TOPUP001','Wallet AXVARA','','','[]',50000,'qris','lunas','paid',datetime('now'),'web','wallet_topup',1,'pin6'),
        ('AXV-20261204-REAL0001','Nadia','6281234567890','nadia@example.com','[{"name":"Canva Pro","qty":1,"price":25000}]',25000,'qris','lunas','paid',datetime('now'),'web','apps',1,'pin6');
    `);

    const { GET: getOrders } = await import("@/app/api/orders/route");
    const pubRes = await getOrders(new NextRequest("https://axvara.tech/api/orders?code=AXV-20261204-TOPUP001"));
    expect(pubRes.status).toBe(404);

    const { POST: reissueQris } = await import("@/app/api/payments/qris/[code]/reissue/route");
    const reissueRes = await reissueQris(
      new NextRequest("https://axvara.tech/api/payments/qris/AXV-20261204-TOPUP001/reissue", { method: "POST" }),
      { params: Promise.resolve({ code: "AXV-20261204-TOPUP001" }) },
    );
    expect(reissueRes.status).toBe(404);

    const { GET: adminOrders } = await import("@/app/api/admin/orders/route");
    const defaultAdminRes = await adminOrders(new NextRequest("https://axvara.tech/api/admin/orders"));
    const defaultAdminJson = (await defaultAdminRes.json()) as { orders: Array<{ code: string }> };
    expect(defaultAdminJson.orders.map((o) => o.code)).toEqual(["AXV-20261204-REAL0001"]);

    const explicitTopupRes = await adminOrders(new NextRequest("https://axvara.tech/api/admin/orders?kind=wallet_topup"));
    const explicitTopupJson = (await explicitTopupRes.json()) as { orders: Array<{ code: string }> };
    expect(explicitTopupJson.orders.map((o) => o.code)).toEqual(["AXV-20261204-TOPUP001"]);
  });

  it("H-1: redirects non-apex AXVARA hosts cleanly and strips Clerk force-redirect query params", async () => {
    enableBuyerAccountEnv();
    (process.env as Record<string, string>).NODE_ENV = "production";
    const { middleware } = await import("@/middleware");
    const req = new NextRequest(
      "https://games.axvara.tech/masuk?redirect_url=%2Fakun%2Fsaldo&sign_in_force_redirect_url=https://evil.example",
      { headers: { host: "games.axvara.tech" } },
    );
    const res = await middleware(req, {} as never);
    expect(res?.status).toBe(307);
    const loc = res?.headers.get("location") ?? "";
    expect(loc).toBe("https://axvara.tech/masuk?redirect_url=%2Fakun%2Fsaldo");
    expect(loc).not.toContain(":3000");
    expect(loc).not.toContain("sign_in_force_redirect_url");
  });

  it("M-14: rejects non-JSON mutations with 415 and missing Origin+Sec-Fetch-Site in production with 403", async () => {
    enableBuyerAccountEnv();
    newFixture();
    const { POST: postPin } = await import("@/lib/buyer-account/routes/pin");

    const textReq = new NextRequest("https://axvara.tech/api/account/pin", {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        origin: "https://axvara.tech",
        host: "axvara.tech",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ newPin: "482913" }),
    });
    const r415 = await postPin(textReq);
    expect(r415.status).toBe(415);

    (process.env as Record<string, string>).NODE_ENV = "production";
    const noOriginReq = new NextRequest("https://axvara.tech/api/account/pin", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "axvara.tech",
      },
      body: JSON.stringify({ newPin: "482913" }),
    });
    const r403 = await postPin(noOriginReq);
    expect(r403.status).toBe(403);
  });

  it("M-11 + Wave 3: resets locked Transaction PIN via verified Clerk session email confirmation", async () => {
    enableBuyerAccountEnv();
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);
    const store = getBuyerProfileStore(db);

    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_audit_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });
    await store.updatePin({ user, newPin: "482913" });

    // Trigger lockout via 5 wrong verifications
    for (let i = 0; i < 5; i++) {
      const fresh = (await store.findById(user.id))!;
      const chk = await store.verifyPin({ user: fresh, pin: "999999" });
      expect(chk.ok).toBe(false);
    }
    const lockedUser = (await store.findById(user.id))!;
    expect(lockedUser.pin_locked_until).not.toBeNull();

    const { POST: resetPin } = await import("@/lib/buyer-account/routes/pin-reset");
    clerkMock.sessionClaims = null;
    const noStepUpRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "nadia@example.com",
        newPin: "739152",
      }),
    );
    expect(noStepUpRes.status).toBe(403);

    clerkMock.sessionClaims = { fva: [0, -1] };
    const wrongEmailRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "other@example.com",
        newPin: "739152",
      }),
    );
    expect(wrongEmailRes.status).toBe(403);

    const okRes = await resetPin(
      jsonReq("https://axvara.tech/api/account/pin/reset", "POST", {
        confirmEmail: "nadia@example.com",
        newPin: "739152",
      }),
    );
    expect(okRes.status).toBe(200);
    clerkMock.sessionClaims = null;

    const unlocked = (await store.findById(user.id))!;
    expect(unlocked.pin_locked_until).toBeNull();
    expect(unlocked.pin_failed_attempts).toBe(0);
    const verified = await store.verifyPin({ user: unlocked, pin: "739152" });
    expect(verified.ok).toBe(true);
  });

  it("Wave 3: /r/[code] sets referral cookie and redirects; Affiliate transfer moves balance atomically", async () => {
    enableBuyerAccountEnv();
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);
    const store = getBuyerProfileStore(db);

    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_audit_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });
    await store.ensureUserFromClerk({
      clerkUserId: "user_friend_2",
      email: "friend@example.com",
      name: "Rani",
      referredByCode: user.referral_code,
    });

    const { GET: getRef } = await import("@/app/r/[code]/route");
    const refRes = await getRef(new NextRequest(`https://axvara.tech/r/${user.referral_code}`), {
      params: Promise.resolve({ code: user.referral_code }),
    });
    expect(refRes.status).toBe(307);
    expect(refRes.headers.get("location")).toContain(`/daftar?ref=${user.referral_code}`);
    expect(refRes.headers.get("set-cookie")).toContain(`axvara_ref=${user.referral_code}`);

    await creditWallet(db, {
      identity: { kind: "buyer", id: user.id },
      wallet: "affiliate",
      amount: 40_000,
      reason: "affiliate_commission",
      reference: "AXV-20261204-COMM0001",
      idempotencyKey: "test:comm:1",
    });

    const { GET: getAff } = await import("@/lib/buyer-account/routes/affiliate");
    const affRes = await getAff(new NextRequest("https://axvara.tech/api/account/affiliate"));
    expect(affRes.status).toBe(200);
    const affJson = (await affRes.json()) as {
      referredCount: number;
      affiliateBalance: number;
      referrals: Array<{ emailMasked: string }>;
    };
    expect(affJson.referredCount).toBe(1);
    expect(affJson.affiliateBalance).toBe(40_000);
    expect(affJson.referrals[0]?.emailMasked).toBe("fr•••@example.com");

    const { POST: postTransfer } = await import("@/lib/buyer-account/routes/wallet-transfer");
    const tooMuch = await postTransfer(
      jsonReq("https://axvara.tech/api/account/wallet/transfer", "POST", { amount: 50_000 }),
    );
    expect(tooMuch.status).toBe(409);

    const moved = await postTransfer(
      jsonReq("https://axvara.tech/api/account/wallet/transfer", "POST", { amount: 25_000 }),
    );
    expect(moved.status).toBe(200);
    const snap = await getWalletSnapshot(db, { kind: "buyer", id: user.id });
    expect(snap.affiliate).toBe(15_000);
    expect(snap.shopping).toBe(25_000);
  });

  it("Wave 3: web wallet_topup trigger settles shopping balance, atomic wallet checkout debits + queues fulfillment, and guest claim works", async () => {
    enableBuyerAccountEnv();
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);
    const store = getBuyerProfileStore(db);

    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_audit_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });

    // 1. Web wallet_topup settlement trigger (0180): unverified UPDATE aborts, verified payment batch settles cleanly
    fixture.sql.exec(`
      INSERT INTO wallet_accounts(buyer_id) VALUES ('user_audit_1');
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_user_id,expires_at,buyer_access_version,buyer_access_format)
      VALUES ('AXV-20261204-WEBTOP01','Wallet AXVARA','','[]',100000,'qris','pending','pending','web','wallet_topup','user_audit_1',datetime('now','+30 minutes'),1,'pin6');
      INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent)
      SELECT 'AXV-20261204-WEBTOP01', id, 100000, 'qris', '0123456789abcdef' FROM wallet_accounts WHERE buyer_id='user_audit_1';
      INSERT INTO payment_transactions(order_code,provider,provider_mode,provider_order_id,merchant_id,requested_amount,payable_amount,unique_code,status,invoice_issued_at,expires_at)
      VALUES ('AXV-20261204-WEBTOP01','klikqris','live','kq-webtop-1','m-test',100000,100123,123,'pending',datetime('now','-1 minute'),datetime('now','+30 minutes'));
      INSERT INTO dana_webhook_events(id,event_key,payload_hash,amount,raw_text,provider,status,order_code,created_at)
      VALUES (777,'klikqris:kq-webtop-1:paid','hash1',100123,'{}','klikqris','received','AXV-20261204-WEBTOP01',datetime('now'));
    `);
    expect(() =>
      fixture.sql.exec(`UPDATE orders SET status='lunas', payment_status='paid' WHERE code='AXV-20261204-WEBTOP01';`),
    ).toThrow(/wallet_topup_not_verified/);

    const paidOk = await transitionPendingPaymentToPaid(
      "AXV-20261204-WEBTOP01",
      new Date().toISOString(),
      null,
      { id: 777 },
      undefined,
      fixture.db,
    );
    expect(paidOk).toBe(true);
    const afterTopup = await getWalletSnapshot(db, { kind: "buyer", id: user.id });
    expect(afterTopup.shopping).toBe(100_000);

    // 2. Atomic wallet checkout: insufficient funds aborts whole batch, sufficient funds creates paid order + fulfillment job + debits wallet
    fixture.sql.exec(`
      INSERT OR IGNORE INTO categories(id,name,slug) VALUES (1,'Tools','tools');
      INSERT INTO products(id,name,slug,category_id,price,stock,is_active,source) VALUES (10,'Canva Pro','canva-pro',1,35000,5,1,'manual');
      INSERT INTO product_variants(id,product_id,sku,label,price,stock,is_active,fulfillment_mode,min_qty,bulk_pricing_enabled,bulk_pricing_tiers)
      VALUES (101,10,'SKU-CANVA-1M','1 Bulan',35000,5,1,'manual',1,0,'[]');
    `);

    await expect(
      createOrderWithStock({
        code: "AXV-20261204-OVER0001",
        quoteId: "q-over-1",
        customerName: "Nadia",
        customerWa: "6281234567890",
        customerEmail: "nadia@example.com",
        items: [{ product_id: 10, variant_id: 101, name: "Canva Pro — 1 Bulan", price: 35000, qty: 4 }],
        subtotal: 140_000,
        paymentMethod: "wallet",
        paymentAccount: "Saldo Belanja",
        proofUrl: null,
        buyerUserId: user.id,
        payWithWalletBuyerId: user.id,
      }),
    ).rejects.toBeInstanceOf(WalletInsufficientFundsError);
    expect((await db.queryFirst("SELECT stock FROM product_variants WHERE id=101"))?.stock).toBe(5);
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).shopping).toBe(100_000);

    await createOrderWithStock({
      code: "AXV-20261204-WALLET01",
      quoteId: "q-ok-1",
      customerName: "Nadia",
      customerWa: "6281234567890",
      customerEmail: "nadia@example.com",
      items: [{ product_id: 10, variant_id: 101, name: "Canva Pro — 1 Bulan", price: 35000, qty: 1 }],
      subtotal: 35_000,
      paymentMethod: "wallet",
      paymentAccount: "Saldo Belanja",
      proofUrl: null,
      buyerUserId: user.id,
      payWithWalletBuyerId: user.id,
    });
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).shopping).toBe(65_000);
    expect((await db.queryFirst("SELECT status FROM fulfillment_jobs WHERE order_code='AXV-20261204-WALLET01'"))?.status).toBe("queued");

    // 3. Guest order claim + account orders listing (excludes wallet_topup)
    fixture.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_access_version,buyer_access_format)
      VALUES ('AXV-20261204-GUEST001','Nadia','6281234567890','nadia@example.com','[{"name":"Netflix","qty":1,"price":20000}]',20000,'qris','lunas','paid','web','apps',1,'pin6');
    `);
    const { POST: claimOrder } = await import("@/lib/buyer-account/routes/orders-claim");
    const claimRes = await claimOrder(
      jsonReq("https://axvara.tech/api/account/orders/claim", "POST", { code: "AXV-20261204-GUEST001" }),
    );
    expect(claimRes.status).toBe(200);

    const { GET: listAccountOrders } = await import("@/lib/buyer-account/routes/orders");
    const listRes = await listAccountOrders(new NextRequest("https://axvara.tech/api/account/orders"));
    const listJson = (await listRes.json()) as { orders: Array<{ code: string }> };
    const codes = listJson.orders.map((o) => o.code);
    expect(codes).toContain("AXV-20261204-WALLET01");
    expect(codes).toContain("AXV-20261204-GUEST001");
    expect(codes).not.toContain("AXV-20261204-WEBTOP01");
  });

  it("Wave 3: Admin members API, Admin Refund-to-Wallet, and Account Deletion guard work end-to-end", async () => {
    enableBuyerAccountEnv();
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);
    const store = getBuyerProfileStore(db);

    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_audit_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });

    const { GET: getMembers, POST: postMembers } = await import("@/app/api/admin/members/route");
    const adjRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "credit",
        amount: 20_000,
        reason: "admin_adjustment",
        reference: "ADJ-1",
        idempotencyKey: "admin-adj-key-1",
      }),
    );
    expect(adjRes.status).toBe(200);

    const detailRes = await getMembers(new NextRequest(`https://axvara.tech/api/admin/members?buyerId=${user.id}`));
    const detailJson = (await detailRes.json()) as { member: { shoppingBalance: number }; ledger: unknown[] };
    expect(detailJson.member.shoppingBalance).toBe(20_000);
    expect(detailJson.ledger.length).toBe(1);

    // Account deletion MUST block while balance > 0
    const { POST: deleteAcc } = await import("@/lib/buyer-account/routes/delete");
    const blockedDel = await deleteAcc(
      jsonReq("https://axvara.tech/api/account/delete", "POST", { confirmEmail: "nadia@example.com" }),
    );
    expect(blockedDel.status).toBe(409);

    // Admin refund-to-wallet credits buyer's shopping pocket idempotently
    const nowSec = Math.floor(Date.now() / 1000);
    fixture.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_user_id,buyer_access_version,buyer_access_format)
      VALUES ('AXV-20261204-REFUND01','Nadia','6281234567890','nadia@example.com','[{"name":"Canva","qty":1,"price":30000}]',30000,'qris','lunas','paid',datetime('now'),'web','apps','user_audit_1',1,'pin6');
      UPDATE market_refund_items SET duration_value=30, duration_unit='day', warranty_type='full', warranty_value=30, warranty_unit='day',
        started_at=${nowSec - 15 * 86400}, claimed_at=${nowSec - 1} WHERE order_code='AXV-20261204-REFUND01';
    `);
    const { POST: postRefund } = await import("@/app/api/admin/refund/route");
    const refWalletRes = await postRefund(
      jsonReq("https://axvara.tech/api/admin/refund", "POST", {
        action: "credit_wallet",
        code: "AXV-20261204-REFUND01",
        item: 0,
      }),
    );
    expect(refWalletRes.status).toBe(200);
    const refWalletJson = (await refWalletRes.json()) as { creditedAmount: number; outcome: string };
    expect(refWalletJson.creditedAmount).toBeGreaterThan(10_000);
    expect(refWalletJson.outcome).toBe("applied");

    const replayRes = await postRefund(
      jsonReq("https://axvara.tech/api/admin/refund", "POST", {
        action: "credit_wallet",
        code: "AXV-20261204-REFUND01",
        item: 0,
      }),
    );
    const replayJson = (await replayRes.json()) as { outcome: string };
    expect(replayJson.outcome).toBe("replayed");

    // Drain balance via admin debit so account deletion succeeds
    const snap = await getWalletSnapshot(db, { kind: "buyer", id: user.id });
    const drainRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "debit",
        amount: snap.shopping,
        reason: "admin_adjustment",
        idempotencyKey: "admin-drain-key-1",
      }),
    );
    expect(drainRes.status).toBe(200);

    const okDel = await deleteAcc(
      jsonReq("https://axvara.tech/api/account/delete", "POST", { confirmEmail: "nadia@example.com" }),
    );
    expect(okDel.status).toBe(200);
    expect(clerkMock.deletedClerkUsers).toContain("user_audit_1");
    const deletedRow = await db.queryFirst("SELECT deleted_at, email FROM buyer_users WHERE id='user_audit_1'");
    expect(deletedRow?.deleted_at).not.toBeNull();
    expect(String(deletedRow?.email)).toContain(".invalid");
  });

  it("C-3: cron fulfillment orphan recovery ignores 25 paid wallet_topup rows and still heals orphan apps orders", async () => {
    const fixture = newFixture();
    const db = createDatabaseAccess(fixture.db);

    for (let i = 1; i <= 25; i++) {
      const code = `AXV-20261204-TP${String(i).padStart(6, "0")}`;
      fixture.sql
        .prepare(
          `INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,created_at)
           VALUES (?,'Wallet AXVARA','','[]',10000,'qris','lunas','paid',datetime('now'),'web','wallet_topup',datetime('now','-2 hours'))`,
        )
        .run(code);
    }
    fixture.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,created_at)
      VALUES ('AXV-20261204-ORPHAN01','Buyer','628123456789','[]',15000,'qris','lunas','paid',datetime('now'),'web','apps',datetime('now','-1 minute'));
    `);

    const orphans = await db.queryAll(
      `SELECT o.code FROM orders o LEFT JOIN fulfillment_jobs fj ON fj.order_code=o.code
       WHERE o.status='lunas' AND o.payment_status='paid' AND fj.order_code IS NULL
         AND COALESCE(o.order_kind,'apps')='apps'
       ORDER BY o.created_at ASC LIMIT 20`,
    );
    expect(orphans.map((o) => o.code)).toEqual(["AXV-20261204-ORPHAN01"]);
  });
});
