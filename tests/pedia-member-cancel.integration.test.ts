import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { interpretSupplierCancelResponse } from "@/lib/pedia/cancel-action";
import { getWalletSnapshot } from "@/lib/wallet";

const clerkMock = vi.hoisted(() => ({
  userId: "user_pedia_1" as string | null,
  sessionId: "sess_pedia_1" as string | null,
  user: {
    id: "user_pedia_1",
    firstName: "Dina",
    lastName: "Kusuma",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "dina@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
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

function setupDb() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.PEDIA_ENABLED = "true";
  process.env.PEDIA_ORDERS_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_pedia_member_cancel";
  process.env.ADMIN_JWT_SECRET = "pedia-member-cancel-jwt";
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_pedia_1";
  clerkMock.sessionId = "sess_pedia_1";

  const fx = createD1Fixture();
  openFixtures.push(fx);
  dbState.d1 = fx.db;
  dbState.isAdmin = true;
  const db = createDatabaseAccess(fx.db);

  fx.sql.exec(`
    INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,packages_json,step,is_active)
      VALUES(1,'ig-followers','instagram','followers','profile','Instagram Followers','[100,1000]',100,1);
    INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,is_active)
      VALUES(1,1,'standar','indosmm',86,'G2',45,1500,30,'{"100":5000,"1000":25000}',1);
    INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present)
      VALUES('indosmm',86,'IG Followers Cancelable','Instagram','Default',12000,10,10000,1,1,1);
  `);
  return { fx, db };
}

function jsonReq(url: string, method: string, body?: unknown, headers?: Record<string, string>) {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

afterEach(() => {
  for (const fx of openFixtures.splice(0)) fx.close();
  dbState.d1 = undefined;
  process.env = { ...ORIG_ENV };
  vi.restoreAllMocks();
});

describe("Pedia member cancel, refill & guest claim auto-refund", () => {
  it("interprets IndoSMM array, scalar, error, and ambiguous cancel responses", () => {
    expect(interpretSupplierCancelResponse([{ order: 9001, cancel: 1 }], "9001")).toBe("accepted");
    expect(
      interpretSupplierCancelResponse([{ order: 9001, cancel: { error: "Already in progress" } }], "9001"),
    ).toBe("rejected");
    expect(interpretSupplierCancelResponse({ error: "Cannot cancel order" }, "9001")).toBe("rejected");
    expect(interpretSupplierCancelResponse(1, "9001")).toBe("accepted");
    expect(interpretSupplierCancelResponse({ unexpected: true }, "9001")).toBe("ambiguous");
  });

  it("member 1-click cancels queued paid order pre-submit and auto-refunds Shopping Balance", async () => {
    const { fx, db } = setupDb();
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_pedia_1",
      email: "dina@example.com",
      name: "Dina Kusuma",
    });

    const code = "AXP-20261206-QCAN0001";
    fx.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_user_id)
        VALUES('${code}','Dina','6281234567890','dina@example.com','[]',25000,'qris','lunas','paid',datetime('now'),'web','pedia','user_pedia_1');
      INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status)
        VALUES('${code}',1,1,'{}','https://instagram.com/dina','https://instagram.com/dina',1000,25,25000,0,'indosmm',86,12000,'queued');
    `);

    const { POST: pediaAction } = await import("@/lib/buyer-account/routes/orders-pedia-action");
    const res = await pediaAction(
      jsonReq("https://axvara.tech/api/account/orders/pedia-action", "POST", {
        code,
        action: "cancel",
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; mode: string; refundedAmount: number };
    expect(body).toMatchObject({ ok: true, mode: "queued_refunded", refundedAmount: 25_000 });

    const itemRow = fx.sql
      .prepare("SELECT status, cancel_status FROM pedia_order_items WHERE order_code=?")
      .get(code) as { status: string; cancel_status: string };
    expect(itemRow).toEqual({ status: "canceled", cancel_status: "completed" });

    const snap = await getWalletSnapshot(db, { kind: "buyer", id: "user_pedia_1" });
    expect(snap.shopping).toBe(25_000);
  });

  it("member 1-click cancels submitted api_cancel=1 order, cron terminal syncs & auto-refunds, guest blocked on lunas", async () => {
    const { fx, db } = setupDb();
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_pedia_1",
      email: "dina@example.com",
      name: "Dina Kusuma",
    });

    const code = "AXP-20261206-SCAN0002";
    fx.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_user_id)
        VALUES('${code}','Dina','6281234567890','dina@example.com','[]',18000,'wallet','lunas','paid',datetime('now'),'web','pedia','user_pedia_1');
      INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status,supplier_order_id,submit_attempts)
        VALUES('${code}',1,1,'{}','https://instagram.com/dina2','https://instagram.com/dina2',1000,18,18000,0,'indosmm',86,12000,'submitted','9001',1);
    `);

    const proxyMod = await import("@/lib/pedia/proxy");
    const proxySpy = vi
      .spyOn(proxyMod, "callPediaProxy")
      .mockResolvedValue({ ok: true, status: 200, data: [{ order: 9001, cancel: 1 }] });

    const { GET: getPublicOrder } = await import("@/app/api/pedia/orders/[code]/route");
    const getRes = await getPublicOrder(
      new NextRequest(`https://axvara.tech/api/pedia/orders/${code}`),
      { params: Promise.resolve({ code }) },
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      order: { owner_authenticated: boolean; cancel_eligible: boolean; cancel_mode: string };
    };
    expect(getJson.order.owner_authenticated).toBe(true);
    expect(getJson.order.cancel_eligible).toBe(true);
    expect(getJson.order.cancel_mode).toBe("supplier");
    expect(JSON.stringify(getJson)).not.toContain("indosmm");
    expect(JSON.stringify(getJson)).not.toContain("9001");

    const { POST: postCancel } = await import("@/app/api/pedia/orders/[code]/cancel/route");
    const memberCancelRes = await postCancel(
      jsonReq(`https://axvara.tech/api/pedia/orders/${code}/cancel`, "POST", {}),
      { params: Promise.resolve({ code }) },
    );
    expect(memberCancelRes.status).toBe(200);
    const cancelJson = (await memberCancelRes.json()) as { mode: string; status: string; message: string };
    expect(cancelJson).toMatchObject({ mode: "supplier", status: "cancel_submitted" });
    expect(cancelJson.message.toLowerCase()).not.toContain("indosmm");
    expect(cancelJson.message).not.toContain("9001");
    expect(proxySpy).toHaveBeenCalledWith("indosmm", "cancel", { orders: "9001" }, 20_000, `${code}:cancel`);

    // Cron poll receives Canceled from supplier -> completes cancel_status and auto-refunds wallet
    const { processPediaPaidOrders } = await import("@/lib/pedia/dispatch");
    await processPediaPaidOrders(
      async () => ({ ok: true, status: 200, data: { status: "Canceled", remains: 1000 } }) as never,
      db,
    );
    const itemAfter = fx.sql
      .prepare("SELECT status, cancel_status FROM pedia_order_items WHERE order_code=?")
      .get(code) as { status: string; cancel_status: string };
    expect(itemAfter).toEqual({ status: "canceled", cancel_status: "completed" });
    const snap = await getWalletSnapshot(db, { kind: "buyer", id: "user_pedia_1" });
    expect(snap.shopping).toBe(18_000);

    // Guest non-login caller on a lunas order is rejected with 409
    clerkMock.userId = null;
    const guestCode = "AXP-20261206-GST00003";
    fx.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_access_version)
        VALUES('${guestCode}','Tamu','6281234567890','tamu@example.com','[]',5000,'qris','lunas','paid',datetime('now'),'web','pedia',0);
      INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status)
        VALUES('${guestCode}',1,1,'{}','https://instagram.com/tamu','https://instagram.com/tamu',100,50,5000,0,'indosmm',86,12000,'queued');
    `);
    const guestCancelRes = await postCancel(
      jsonReq(`https://axvara.tech/api/pedia/orders/${guestCode}/cancel`, "POST", {
        contact: "tamu@example.com",
      }),
      { params: Promise.resolve({ code: guestCode }) },
    );
    expect(guestCancelRes.status).toBe(409);
  });

  it("claiming a failed/canceled guest order auto-credits Shopping Balance", async () => {
    const { fx, db } = setupDb();
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_pedia_1",
      email: "dina@example.com",
      name: "Dina Kusuma",
    });

    const guestFailedCode = "AXP-20261206-CLAIMR04";
    fx.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_access_version)
        VALUES('${guestFailedCode}','Dina Tamu','6281234567890','dina@example.com','[]',12500,'qris','lunas','paid',datetime('now'),'web','pedia',0);
      INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status,supplier_order_id,submit_attempts)
        VALUES('${guestFailedCode}',1,1,'{}','https://instagram.com/claim','https://instagram.com/claim',500,25,12500,0,'indosmm',86,12000,'canceled','9005',1);
      INSERT INTO pedia_followups(order_code,reason,state) VALUES('${guestFailedCode}','supplier_canceled','open');
    `);

    const { POST: postClaim } = await import("@/lib/buyer-account/routes/orders-claim");
    const claimRes = await postClaim(
      jsonReq("https://axvara.tech/api/account/orders/claim", "POST", {
        code: guestFailedCode,
      }),
    );
    expect(claimRes.status).toBe(200);
    const claimJson = (await claimRes.json()) as { ok: boolean; code: string; autoRefundedAmount?: number };
    expect(claimJson).toEqual({ ok: true, code: guestFailedCode, autoRefundedAmount: 12_500 });

    const snap = await getWalletSnapshot(db, { kind: "buyer", id: "user_pedia_1" });
    expect(snap.shopping).toBe(12_500);

    const followup = fx.sql
      .prepare("SELECT state FROM pedia_followups WHERE order_code=?")
      .get(guestFailedCode) as { state: string };
    expect(followup.state).toBe("handled");
  });

  it("admin cancel_resolve completed finalizes ambiguous cancel and auto-refunds", async () => {
    const { fx, db } = setupDb();
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_pedia_1",
      email: "dina@example.com",
      name: "Dina Kusuma",
    });

    const code = "AXP-20261206-ADMCN005";
    fx.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,paid_at,sales_channel,order_kind,buyer_user_id)
        VALUES('${code}','Dina','6281234567890','dina@example.com','[]',9000,'wallet','lunas','paid',datetime('now'),'web','pedia','user_pedia_1');
      INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status,supplier_order_id,submit_attempts,cancel_status)
        VALUES('${code}',1,1,'{}','https://instagram.com/adm','https://instagram.com/adm',500,18,9000,0,'indosmm',86,12000,'in_progress','9009',1,'needs_check');
    `);

    const { POST: adminOrderPost } = await import("@/app/api/admin/pedia/orders/[code]/route");
    const resolveRes = await adminOrderPost(
      jsonReq(`https://axvara.tech/api/admin/pedia/orders/${code}`, "POST", {
        action: "cancel_resolve",
        cancel_outcome: "completed",
        confirm: true,
      }),
      { params: Promise.resolve({ code }) },
    );
    expect(resolveRes.status).toBe(200);
    const snap = await getWalletSnapshot(db, { kind: "buyer", id: "user_pedia_1" });
    expect(snap.shopping).toBe(9_000);
  });
});
