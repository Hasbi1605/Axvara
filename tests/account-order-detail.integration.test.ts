import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { encryptSecret } from "@/lib/fulfillment/crypto";
import { GET, POST } from "@/lib/buyer-account/routes/orders-detail";

const clerkMock = vi.hoisted(() => ({
  userId: "user_detail_1" as string | null,
  sessionId: "sess_detail_1" as string | null,
  user: {
    id: "user_detail_1",
    firstName: "Hasbi",
    lastName: "Ashiddiqi",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "hasbi@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: true,
    imageUrl: "https://img.clerk.com/hasbi.png",
  } as Record<string, unknown> | null,
}));

const dbState = vi.hoisted(() => ({
  d1: undefined as unknown,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({
    env: { DB: dbState.d1 },
    ctx: { waitUntil: vi.fn() },
  }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId, sessionClaims: null })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: {
      getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)),
    },
    sessions: {
      getSessionList: vi.fn(async () => ({ data: [] })),
    },
  })),
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];
const TEST_ENC_KEY_B64 = Buffer.alloc(32, 7).toString("base64");

async function setupFixture() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.PEDIA_ENABLED = "true";
  process.env.PEDIA_ORDERS_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_account_order_detail";
  process.env.ADMIN_JWT_SECRET = "account-order-detail-jwt";
  process.env.FULFILLMENT_ENCRYPTION_KEY = TEST_ENC_KEY_B64;
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_detail_1";
  clerkMock.sessionId = "sess_detail_1";

  const fx = createD1Fixture();
  openFixtures.push(fx);
  dbState.d1 = fx.db;
  const db = createDatabaseAccess(fx.db);
  const store = getBuyerProfileStore(db);
  await store.ensureUserFromClerk({
    clerkUserId: "user_detail_1",
    email: "hasbi@example.com",
    name: "Hasbi Ashiddiqi",
  });
  await store.ensureUserFromClerk({
    clerkUserId: "user_detail_other",
    email: "other@example.com",
    name: "Other User",
  });

  fx.sql.exec(`
    INSERT INTO products(id, name, slug, price, stock, fulfillment_mode)
      VALUES(1, 'Canva Pro', 'canva-pro', 15000, 5, 'unique');
    INSERT INTO games_meta(slug, display_name, publisher)
      VALUES('mobile-legends', 'Mobile Legends', 'Moonton');
    INSERT INTO games_products(id, buyer_sku_code, game_brand, game_slug, product_name, cost, sell_price, enabled)
      VALUES(1, 'ML86', 'MOBILE LEGENDS', 'mobile-legends', '86 Diamonds', 18000, 22000, 1);
    INSERT INTO pedia_products(id, slug, platform, metric, target_kind, name, packages_json, step, is_active)
      VALUES(1, 'ig-followers', 'instagram', 'followers', 'profile', 'Instagram Followers', '[100,1000]', 100, 1);
    INSERT INTO pedia_tiers(id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, refill_days, package_prices_json, is_active)
      VALUES(1, 1, 'standar', 'indosmm', 86, 'G2', 45, 1500, 30, '{"1000":25000}', 1);
    INSERT INTO pedia_supplier_services(supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, api_refill, api_cancel, present)
      VALUES('indosmm', 86, 'IndoSMM IG Followers HQ', 'Instagram', 'Default', 12000, 10, 10000, 1, 1, 1);
  `);

  return { fx, db };
}

function getReq(code: string) {
  return new NextRequest(`https://axvara.tech/api/account/orders/detail?code=${encodeURIComponent(code)}`, {
    method: "GET",
  });
}

function postReq(body: unknown) {
  return new NextRequest("https://axvara.tech/api/account/orders/detail", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://axvara.tech",
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIG_ENV)) delete process.env[key];
  }
  Object.assign(process.env, ORIG_ENV);
  while (openFixtures.length) {
    openFixtures.pop()?.close();
  }
});

describe("Authenticated /api/account/orders/detail (Market, Games, Pedia & IDOR boundaries)", () => {
  it("decrypts Market credentials directly for authenticated owner without PIN and blocks other users / wallet_topup", async () => {
    const { fx } = await setupFixture();
    const encrypted = await encryptSecret("Email: buyer.canva@axvara.mail\nPassword: SecretCanva#2026\nLink: https://canva.com/invite/demo");

    fx.sql.exec(`
      INSERT INTO orders(code, order_kind, buyer_user_id, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, fulfillment_status, paid_at)
        VALUES('AXV-20261206-CRED0001', 'apps', 'user_detail_1', 'Hasbi', '6281234567890', 'hasbi@example.com',
               '[{"product_id":1,"name":"Canva Pro — 1 Bulan","qty":1,"price":15000}]',
               15000, 'qris', 'lunas', 'paid', 'delivered', datetime('now'));
      INSERT INTO orders(code, order_kind, buyer_user_id, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, fulfillment_status)
        VALUES('AXV-20261206-TOPUP001', 'wallet_topup', 'user_detail_1', 'Hasbi', '6281234567890', 'hasbi@example.com',
               '[]', 50000, 'qris', 'pending', 'pending', 'not_required');
    `);
    fx.sql
      .prepare(
        `INSERT INTO fulfillment_items(order_code, item_index, product_id, qty, fulfillment_mode, recipient_channel, status, delivered_ciphertext, delivered_iv)
         VALUES(?, 0, 1, 1, 'unique', 'web', 'delivered', ?, ?)`,
      )
      .run("AXV-20261206-CRED0001", encrypted.ciphertext, encrypted.iv);

    // Owner gets decrypted credentials with private, no-store header and zero PIN leakage
    const res = await GET(getReq("AXV-20261206-CRED0001"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const data = (await res.json()) as {
      ok: boolean;
      order: {
        code: string;
        credentials?: Array<{ details: string; label?: string }>;
        delivery?: { credentialsReady: boolean };
      };
    };
    expect(data.ok).toBe(true);
    expect(data.order.delivery?.credentialsReady).toBe(true);
    expect(data.order.credentials).toHaveLength(1);
    expect(data.order.credentials?.[0].details).toContain("buyer.canva@axvara.mail");
    expect(data.order.credentials?.[0].details).toContain("SecretCanva#2026");
    expect(JSON.stringify(data)).not.toContain("buyer_access_pin");

    // wallet_topup is isolated and rejected with 404
    const topupRes = await GET(getReq("AXV-20261206-TOPUP001"));
    expect(topupRes.status).toBe(404);

    // Different signed-in buyer cannot read another buyer's order (IDOR guard)
    clerkMock.userId = "user_detail_other";
    const otherRes = await GET(getReq("AXV-20261206-CRED0001"));
    expect(otherRes.status).toBe(404);

    // Unauthenticated guest is rejected with 401
    clerkMock.userId = null;
    const guestRes = await GET(getReq("AXV-20261206-CRED0001"));
    expect(guestRes.status).toBe(401);
  });

  it("returns Games SN & Pedia white-label progress including orders placed via linked Telegram", async () => {
    const { fx } = await setupFixture();
    fx.sql.exec(`
      INSERT INTO telegram_users(user_id, chat_id, username, first_name) VALUES('99887766', '99887766', 'hasbitg', 'Hasbi');
      INSERT INTO wallet_accounts(buyer_id, telegram_user_id) VALUES('user_detail_1', '99887766');

      INSERT INTO orders(code, order_kind, buyer_user_id, sales_channel, telegram_user_id, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status, fulfillment_status, paid_at)
        VALUES('AXG-20261206-GAME0001', 'games', NULL, 'telegram', '99887766', 'Hasbi', '', '[]', 22000, 'wallet', 'lunas', 'paid', 'delivered', datetime('now'));
      INSERT INTO games_order_items(order_code, product_id, buyer_sku_code, customer_no, customer_nickname, quantity, unit_price, total, cost_snapshot, max_price, status, sn, supplier)
        VALUES('AXG-20261206-GAME0001', 1, 'ML86', '12345678(9012)', 'AxvaraHero', 1, 22000, 22000, 18000, 22000, 'success', 'SN-MLBB-889900', 'sekalipay');

      INSERT INTO orders(code, order_kind, buyer_user_id, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status, fulfillment_status, paid_at)
        VALUES('AXP-20261206-PEDIA001', 'pedia', 'user_detail_1', 'Hasbi', '6281234567890', '[]', 25000, 'wallet', 'lunas', 'paid', 'queued', datetime('now'));
      INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status, start_count, remains)
        VALUES('AXP-20261206-PEDIA001', 1, 1, '{"service_name":"IndoSMM IG Followers HQ"}', 'https://instagram.com/axvara_demo', 'https://instagram.com/axvara_demo', 1000, 25, 25000, 'indosmm', 86, 12000, 'in_progress', 500, 250);
    `);

    const gameRes = await GET(getReq("AXG-20261206-GAME0001"));
    expect(gameRes.status).toBe(200);
    const gameBody = (await gameRes.json()) as {
      order: {
        games?: { gameName: string; customerNo: string; customerNickname: string; sn: string; gamesStatus: string };
      };
    };
    expect(gameBody.order.games?.gameName).toBe("Mobile Legends");
    expect(gameBody.order.games?.customerNo).toBe("12345678(9012)");
    expect(gameBody.order.games?.customerNickname).toBe("AxvaraHero");
    expect(gameBody.order.games?.sn).toBe("SN-MLBB-889900");
    expect(gameBody.order.games?.gamesStatus).toBe("success");

    const pediaRes = await GET(getReq("AXP-20261206-PEDIA001"));
    expect(pediaRes.status).toBe(200);
    const pediaBody = (await pediaRes.json()) as {
      order: {
        pedia?: { target: string; done: number; percent: number; startCount: number; serviceName: string };
      };
    };
    expect(pediaBody.order.pedia?.target).toBe("https://instagram.com/axvara_demo");
    expect(pediaBody.order.pedia?.done).toBe(750);
    expect(pediaBody.order.pedia?.percent).toBe(75);
    expect(pediaBody.order.pedia?.startCount).toBe(500);
    expect(pediaBody.order.pedia?.serviceName.toLowerCase()).not.toContain("indosmm");
  });

  it("exposes pending QRIS details, cancels Market/Games pending orders safely, and keeps suspended accounts read-only", async () => {
    const { fx } = await setupFixture();
    fx.sql.exec(`
      INSERT INTO orders(code, order_kind, buyer_user_id, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status, fulfillment_status, expires_at)
        VALUES('AXV-20261206-PEND0001', 'apps', 'user_detail_1', 'Hasbi', '6281234567890',
               '[{"product_id":1,"name":"Canva Pro","qty":2,"price":15000}]',
               30000, 'qris', 'pending', 'pending', 'not_required', datetime('now', '+15 minutes'));
      INSERT INTO payment_transactions(order_code, provider, provider_mode, provider_order_id, merchant_id, requested_amount, payable_amount, unique_code, qris_url, expires_at, status)
        VALUES('AXV-20261206-PEND0001', 'gopay', 'gopay_qris', 'gp_ord_1', 'merchant_1', 30000, 30123, 123, 'https://axvara.tech/qris/demo.png', datetime('now', '+15 minutes'), 'pending');

      INSERT INTO orders(code, order_kind, buyer_user_id, customer_name, customer_wa, items, subtotal, payment_method, status, payment_status, fulfillment_status, expires_at)
        VALUES('AXG-20261206-PEND0002', 'games', 'user_detail_1', 'Hasbi', '6281234567890',
               '[]', 22000, 'qris', 'pending', 'pending', 'not_required', datetime('now', '+15 minutes'));
      INSERT INTO games_order_items(order_code, product_id, buyer_sku_code, customer_no, quantity, unit_price, total, cost_snapshot, max_price, status, supplier)
        VALUES('AXG-20261206-PEND0002', 1, 'ML86', '12345(67)', 1, 22000, 22000, 18000, 22000, 'awaiting_payment', 'sekalipay');
    `);

    const pendingRes = await GET(getReq("AXV-20261206-PEND0001"));
    expect(pendingRes.status).toBe(200);
    const pendingBody = (await pendingRes.json()) as {
      order: { canCancelPending: boolean; qris: { payableAmount: number; imageUrl: string } | null };
    };
    expect(pendingBody.order.canCancelPending).toBe(true);
    expect(pendingBody.order.qris?.payableAmount).toBe(30123);
    expect(pendingBody.order.qris?.imageUrl).toBe("https://axvara.tech/qris/demo.png");

    // Suspended buyer can read own order detail (read-only) but cannot mutate
    fx.sql.exec(`UPDATE buyer_users SET account_status='suspended' WHERE id='user_detail_1'`);
    const readSuspended = await GET(getReq("AXV-20261206-PEND0001"));
    expect(readSuspended.status).toBe(200);
    const cancelSuspended = await POST(postReq({ action: "cancel_pending", code: "AXV-20261206-PEND0001" }));
    expect(cancelSuspended.status).toBe(403);

    // Restore active -> cancel Market pending order restores stock (5 -> 7)
    fx.sql.exec(`UPDATE buyer_users SET account_status='active' WHERE id='user_detail_1'`);
    const cancelMarket = await POST(postReq({ action: "cancel_pending", code: "AXV-20261206-PEND0001" }));
    expect(cancelMarket.status).toBe(200);
    const marketRow = fx.sql.prepare("SELECT status FROM orders WHERE code=?").get("AXV-20261206-PEND0001") as { status: string };
    const prodStock = fx.sql.prepare("SELECT stock FROM products WHERE id=1").get() as { stock: number };
    expect(marketRow.status).toBe("dibatalkan");
    expect(prodStock.stock).toBe(7);

    // Cancel Games pending order marks games_order_items expired without touching Market stock (stays 7)
    const cancelGames = await POST(postReq({ action: "cancel_pending", code: "AXG-20261206-PEND0002" }));
    expect(cancelGames.status).toBe(200);
    const gamesItem = fx.sql.prepare("SELECT status FROM games_order_items WHERE order_code=?").get("AXG-20261206-PEND0002") as { status: string };
    const prodStockAfter = fx.sql.prepare("SELECT stock FROM products WHERE id=1").get() as { stock: number };
    expect(gamesItem.status).toBe("expired");
    expect(prodStockAfter.stock).toBe(7);
  });
});
