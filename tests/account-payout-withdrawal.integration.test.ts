import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { deriveOrderAccessCode } from "@/lib/order-access";
import { creditWallet, getWalletSnapshot } from "@/lib/wallet";

const clerkMock = vi.hoisted(() => ({
  userId: "user_payout_1" as string | null,
  sessionId: "sess_payout_1" as string | null,
  user: {
    id: "user_payout_1",
    firstName: "Nadia",
    lastName: "Putri",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "nadia@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: true,
    imageUrl: "https://img.clerk.com/nadia.png",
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
      updateUser: vi.fn(async () => undefined),
    },
  })),
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];

function setupEnvAndDb() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_payout_secret";
  process.env.BUYER_ORDER_ACCESS_SECRET = "payout-order-access-secret-v1";
  process.env.ADMIN_JWT_SECRET = "payout-admin-jwt-secret";
  process.env.TELEGRAM_BOT_ENABLED = "false";
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_payout_1";
  clerkMock.sessionId = "sess_payout_1";
  dbState.isAdmin = true;
  const fixture = createD1Fixture();
  openFixtures.push(fixture);
  dbState.d1 = fixture.db;
  return fixture;
}

function buyerReq(url: string, method = "GET", body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: {
      host: "axvara.tech",
      origin: "https://axvara.tech",
      "sec-fetch-site": "same-origin",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function adminReq(url: string, method = "GET", body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: {
      host: "axvara.tech",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

afterEach(() => {
  while (openFixtures.length) openFixtures.pop()?.close();
  dbState.d1 = undefined;
  process.env = { ...ORIG_ENV };
});

describe("WhatsApp enforcement, permanent payout bank, affiliate withdrawals, admin processing, and order PIN derivation", () => {
  it("blocks clearing WhatsApp, locks payout bank permanently on first save, and lets admin update or reset it", async () => {
    setupEnvAndDb();
    const { PATCH: patchProfile } = await import("@/lib/buyer-account/routes/profile");
    const { GET: adminGet, POST: adminPost } = await import("@/app/api/admin/members/route");

    // First save WA -> normalized 628...
    const setWaRes = await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", { whatsapp: "081234567890" }),
    );
    expect(setWaRes.status).toBe(200);
    expect((await setWaRes.json()).user.whatsapp).toBe("6281234567890");

    // Attempt to clear WA back to empty string -> 400
    const clearWaRes = await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", { whatsapp: "" }),
    );
    expect(clearWaRes.status).toBe(400);
    expect((await clearWaRes.json()).error_code).toBe("invalid_whatsapp");

    // Save payout bank -> succeeds and locks permanently
    const saveBankRes = await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", {
        payoutBank: { bankCode: "BCA", accountNumber: "1234567890", accountName: "Nadia Putri" },
      }),
    );
    expect(saveBankRes.status).toBe(200);
    const savedBody = await saveBankRes.json();
    expect(savedBody.user.payoutBank).toMatchObject({
      bankCode: "BCA",
      bankLabel: "Bank BCA",
      accountNumber: "1234567890",
      accountName: "Nadia Putri",
    });
    expect(typeof savedBody.user.payoutBank.lockedAt).toBe("string");

    // Second member edit attempt -> 409 payout_bank_locked
    const relockRes = await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", {
        payoutBank: { bankCode: "BRI", accountNumber: "9876543210", accountName: "Other Name" },
      }),
    );
    expect(relockRes.status).toBe(409);
    expect((await relockRes.json()).error_code).toBe("payout_bank_locked");

    // Admin can update payout bank
    const adminUpdRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "update_payout_bank",
        buyerId: "user_payout_1",
        bankCode: "MANDIRI",
        accountNumber: "112233445566",
        accountName: "Nadia Putri Verified",
      }),
    );
    expect(adminUpdRes.status).toBe(200);

    const detailRes = await adminGet(adminReq("https://axvara.tech/api/admin/members?buyerId=user_payout_1"));
    expect((await detailRes.json()).member.payoutBank).toMatchObject({
      bankCode: "MANDIRI",
      accountNumber: "112233445566",
      accountName: "Nadia Putri Verified",
    });

    // Admin can reset/unlock payout bank so member can enter a new one
    const resetRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "reset_payout_bank",
        buyerId: "user_payout_1",
      }),
    );
    expect(resetRes.status).toBe(200);

    const resaveRes = await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", {
        payoutBank: { bankCode: "SEABANK", accountNumber: "901234567890", accountName: "Nadia Putri" },
      }),
    );
    expect(resaveRes.status).toBe(200);
    expect((await resaveRes.json()).user.payoutBank.bankCode).toBe("SEABANK");
  });

  it("enforces full atomic affiliate withdrawal lifecycle: PIN, min amount, single active guard, replay, admin paid, and atomic single-refund on reject", async () => {
    setupEnvAndDb();
    const db = createDatabaseAccess();
    const store = getBuyerProfileStore(db);
    const { PATCH: patchProfile } = await import("@/lib/buyer-account/routes/profile");
    const { GET: getWithdraw, POST: postWithdraw } = await import("@/lib/buyer-account/routes/wallet-withdraw");
    const { GET: adminGet, POST: adminPost } = await import("@/app/api/admin/members/route");

    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_payout_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });

    // Credit Rp200.000 to Affiliate balance
    await creditWallet(db, {
      identity: { kind: "buyer", id: user.id },
      wallet: "affiliate",
      amount: 200_000,
      reason: "affiliate_commission",
      reference: "AXV-20261206-COMM0001",
      idempotencyKey: "test:comm:1",
    });

    // Reject without WA
    const noWaRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 50_000,
        idempotencyKey: "wd_test_nowa_001",
      }),
    );
    expect(noWaRes.status).toBe(400);
    expect((await noWaRes.json()).error_code).toBe("whatsapp_required");

    // Set WA, still no payout bank -> 400 payout_bank_required
    await patchProfile(buyerReq("https://axvara.tech/api/account/profile", "PATCH", { whatsapp: "081234567890" }));
    const noBankRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 50_000,
        idempotencyKey: "wd_test_nobank_001",
      }),
    );
    expect(noBankRes.status).toBe(400);
    expect((await noBankRes.json()).error_code).toBe("payout_bank_required");

    // Save payout bank and set 6-digit Transaction PIN
    await patchProfile(
      buyerReq("https://axvara.tech/api/account/profile", "PATCH", {
        payoutBank: { bankCode: "BCA", accountNumber: "1234567890", accountName: "Nadia Putri" },
      }),
    );
    const refreshedUser = (await store.findById(user.id))!;
    const pinSetup = await store.updatePin({ user: refreshedUser, newPin: "248619" });
    expect(pinSetup.ok).toBe(true);

    // Reject below minimum (< Rp50.000)
    const lowAmtRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 25_000,
        pin: "248619",
        idempotencyKey: "wd_test_low_001",
      }),
    );
    expect(lowAmtRes.status).toBe(400);

    // Reject wrong PIN
    const badPinRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 60_000,
        pin: "999999",
        idempotencyKey: "wd_test_badpin_001",
      }),
    );
    expect(badPinRes.status).toBe(401);

    // Reject insufficient funds
    const overRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 250_000,
        pin: "248619",
        idempotencyKey: "wd_test_over_001",
      }),
    );
    expect(overRes.status).toBe(409);
    expect((await overRes.json()).error_code).toBe("insufficient_funds");

    // Valid withdrawal of Rp80.000 succeeds atomically
    const createRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 80_000,
        pin: "248619",
        idempotencyKey: "wd_test_ok_0001",
      }),
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    const firstCode = createdBody.withdrawal.code as string;
    expect(firstCode).toMatch(/^WD-\d{8}-[A-Z0-9]{8}$/);
    expect(createdBody.withdrawal.status).toBe("pending");
    expect(createdBody.wallet.affiliate).toBe(120_000);

    // Idempotent replay with same key while pending returns 200 replayed:true without double debit
    const replayRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 80_000,
        pin: "248619",
        idempotencyKey: "wd_test_ok_0001",
      }),
    );
    expect(replayRes.status).toBe(200);
    const replayBody = await replayRes.json();
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.withdrawal.code).toBe(firstCode);
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).affiliate).toBe(120_000);

    // Concurrent second withdrawal with new key blocked while first is pending
    const secondPendingRes = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 50_000,
        pin: "248619",
        idempotencyKey: "wd_test_second_0002",
      }),
    );
    expect(secondPendingRes.status).toBe(409);
    expect((await secondPendingRes.json()).error_code).toBe("pending_withdrawal_exists");

    // Admin lists withdrawals queue & sees pendingCount=1
    const adminQueueRes = await adminGet(adminReq("https://axvara.tech/api/admin/members?view=withdrawals"));
    expect(adminQueueRes.status).toBe(200);
    const adminQueue = await adminQueueRes.json();
    expect(adminQueue.pendingCount).toBe(1);
    expect(adminQueue.withdrawals[0].code).toBe(firstCode);

    // Admin marks processing -> paid
    const procRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "process_withdrawal",
        code: firstCode,
        decision: "mark_processing",
        adminNote: "Dicek finance",
      }),
    );
    expect(procRes.status).toBe(200);
    expect((await procRes.json()).withdrawal.status).toBe("processing");

    const paidRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "process_withdrawal",
        code: firstCode,
        decision: "mark_paid",
        adminNote: "Transfer BCA ref #991",
      }),
    );
    expect(paidRes.status).toBe(200);
    expect((await paidRes.json()).withdrawal.status).toBe("paid");

    // Second withdrawal now allowed (Rp70.000 -> remaining affiliate balance Rp50.000)
    const create2Res = await postWithdraw(
      buyerReq("https://axvara.tech/api/account/wallet/withdraw", "POST", {
        amount: 70_000,
        pin: "248619",
        idempotencyKey: "wd_test_ok_0002",
      }),
    );
    expect(create2Res.status).toBe(201);
    const secondCode = (await create2Res.json()).withdrawal.code as string;
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).affiliate).toBe(50_000);

    // Admin rejects second withdrawal -> atomically refunds Rp70.000 back to Rp120.000
    const rejectRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "process_withdrawal",
        code: secondCode,
        decision: "reject",
        adminNote: "Nama rekening tidak cocok",
      }),
    );
    expect(rejectRes.status).toBe(200);
    const rejectBody = await rejectRes.json();
    expect(rejectBody.refunded).toBe(true);
    expect(rejectBody.withdrawal.status).toBe("rejected");
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).affiliate).toBe(120_000);

    // Repeat reject is idempotently rejected with 409 — zero double-refund!
    const rejectAgainRes = await adminPost(
      adminReq("https://axvara.tech/api/admin/members", "POST", {
        action: "process_withdrawal",
        code: secondCode,
        decision: "reject",
      }),
    );
    expect(rejectAgainRes.status).toBe(409);
    expect((await getWalletSnapshot(db, { kind: "buyer", id: user.id })).affiliate).toBe(120_000);

    // Buyer GET /api/account/wallet/withdraw returns full history
    const listRes = await getWithdraw(buyerReq("https://axvara.tech/api/account/wallet/withdraw"));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.withdrawals).toHaveLength(2);
    expect(listBody.hasActiveWithdrawal).toBe(false);
    expect(listBody.affiliateBalance).toBe(120_000);
  });

  it("derives order accessPin ONLY for owned paid Market pin6 orders and returns null for pending/cancelled/games/pedia/v0", async () => {
    const f = setupEnvAndDb();
    const db = createDatabaseAccess();
    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_payout_1",
      email: "nadia@example.com",
      name: "Nadia Putri",
    });

    const insertOrder = f.sql.prepare(
      `INSERT INTO orders (code, order_kind, items, subtotal, payment_method, status, payment_status,
                           fulfillment_status, sales_channel, buyer_user_id, customer_name, customer_wa, customer_email,
                           buyer_access_version, buyer_access_format, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'web', ?, 'Nadia Putri', '6281234567890', 'nadia@example.com', ?, ?, datetime('now'))`,
    );

    const paidCode = "AXV-20261206-PIN00001";
    const pendingCode = "AXV-20261206-PIN00002";
    const cancelledCode = "AXV-20261206-PIN00003";
    const legacyCode = "AXV-20261206-PIN00004";
    const gamesCode = "AXG-20261206-PIN00005";
    const pediaCode = "AXP-20261206-PIN00006";
    const otherUserCode = "AXV-20261206-PIN00007";

    insertOrder.run(paidCode, "apps", '[{"name":"Spotify","qty":1,"price":20000}]', 20000, "wallet", "lunas", "paid", "delivered", "user_payout_1", 1, "pin6");
    insertOrder.run(pendingCode, "apps", '[{"name":"Canva","qty":1,"price":15000}]', 15000, "qris", "pending", "unpaid", "not_required", "user_payout_1", 1, "pin6");
    insertOrder.run(cancelledCode, "apps", '[{"name":"Netflix","qty":1,"price":35000}]', 35000, "qris", "dibatalkan", "unpaid", "not_required", "user_payout_1", 1, "pin6");
    insertOrder.run(legacyCode, "apps", '[{"name":"Old","qty":1,"price":10000}]', 10000, "qris", "lunas", "paid", "delivered", "user_payout_1", 0, "code26");
    insertOrder.run(gamesCode, "games", '[]', 50000, "wallet", "lunas", "paid", "delivered", "user_payout_1", 1, "pin6");
    insertOrder.run(pediaCode, "pedia", '[]', 12000, "wallet", "lunas", "paid", "delivered", "user_payout_1", 1, "pin6");
    insertOrder.run(otherUserCode, "apps", '[{"name":"Secret","qty":1,"price":20000}]', 20000, "wallet", "lunas", "paid", "delivered", "user_other_999", 1, "pin6");

    const expectedPin = await deriveOrderAccessCode({
      code: paidCode,
      buyer_access_version: 1,
      buyer_access_format: "pin6",
    });
    expect(expectedPin).toMatch(/^[0-9A-Z]{6}$/);

    const { GET: getOrders } = await import("@/lib/buyer-account/routes/orders");
    const { GET: getOrderDetail } = await import("@/lib/buyer-account/routes/orders-detail");

    const listRes = await getOrders(buyerReq("https://axvara.tech/api/account/orders?limit=25"));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    const byCode = new Map<string, Record<string, unknown>>(
      listBody.orders.map((o: Record<string, unknown>) => [String(o.code), o]),
    );

    expect(byCode.get(paidCode)?.accessPin).toBe(expectedPin);
    expect(byCode.get(pendingCode)?.accessPin).toBeNull();
    expect(byCode.get(cancelledCode)?.accessPin).toBeNull();
    expect(byCode.get(legacyCode)?.accessPin).toBeNull();
    expect(byCode.get(gamesCode)?.accessPin).toBeNull();
    expect(byCode.get(pediaCode)?.accessPin).toBeNull();
    expect(byCode.has(otherUserCode)).toBe(false);

    // Detail endpoint matches same rule & blocks IDOR
    const detailPaid = await getOrderDetail(buyerReq(`https://axvara.tech/api/account/orders/detail?code=${paidCode}`));
    expect(detailPaid.status).toBe(200);
    expect((await detailPaid.json()).order.accessPin).toBe(expectedPin);

    const detailPending = await getOrderDetail(buyerReq(`https://axvara.tech/api/account/orders/detail?code=${pendingCode}`));
    expect(detailPending.status).toBe(200);
    expect((await detailPending.json()).order.accessPin).toBeNull();

    const detailOther = await getOrderDetail(buyerReq(`https://axvara.tech/api/account/orders/detail?code=${otherUserCode}`));
    expect(detailOther.status).toBe(404);
  });
});
