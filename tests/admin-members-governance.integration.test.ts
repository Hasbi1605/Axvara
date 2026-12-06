import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { BUYER_BRIDGE_COOKIE, signBuyerBridgeToken, verifyBuyerBridgeCookie } from "@/lib/buyer-account/session-bridge";
import { walletActivityLabel } from "@/lib/i18n/wallet";
import { authorizeWalletLink, consumeWalletLink, issueWalletLinkRequest } from "@/lib/wallet/link";
import { readLinkedTelegramBuyerWallet } from "@/lib/telegram/wallet-checkout";

const clerkMock = vi.hoisted(() => ({
  userId: "user_gov_1" as string | null,
  sessionId: "sess_gov_1" as string | null,
  user: {
    id: "user_gov_1",
    firstName: "Raka",
    lastName: "Wijaya",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "raka@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
  bannedUsers: [] as string[],
  unbannedUsers: [] as string[],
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
  auth: vi.fn(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId, sessionClaims: null })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: {
      getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)),
      banUser: vi.fn(async (id: string) => {
        clerkMock.bannedUsers.push(id);
      }),
      unbanUser: vi.fn(async (id: string) => {
        clerkMock.unbannedUsers.push(id);
      }),
    },
    sessions: {
      getSessionList: vi.fn(async () => ({
        data: clerkMock.sessionId ? [{ id: clerkMock.sessionId }] : [],
      })),
      revokeSession: vi.fn(async (id: string) => {
        clerkMock.revokedSessions.push(id);
      }),
    },
  })),
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];

function setupEnvAndDb() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_governance_secret";
  process.env.ADMIN_JWT_SECRET = "gov-test-jwt-secret";
  process.env.TELEGRAM_WALLET_LINK_SECRET = "gov-tg-secret";
  process.env.TELEGRAM_BOT_ENABLED = "false";
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_gov_1";
  clerkMock.sessionId = "sess_gov_1";
  clerkMock.bannedUsers = [];
  clerkMock.unbannedUsers = [];
  clerkMock.revokedSessions = [];

  const fx = createD1Fixture();
  openFixtures.push(fx);
  dbState.d1 = fx.db;
  dbState.isAdmin = true;
  const db = createDatabaseAccess(fx.db);
  return { fx, db };
}

function jsonReq(url: string, method: string, body?: unknown, headers?: Record<string, string>) {
  return new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

afterEach(() => {
  for (const fx of openFixtures.splice(0)) fx.close();
  dbState.d1 = undefined;
  process.env = { ...ORIG_ENV };
  vi.restoreAllMocks();
});

describe("Admin member governance & wallet adjustment", () => {
  it("supports credit, debit, set exact balance, ledger notes, and CSV export", async () => {
    const { db } = setupEnvAndDb();
    const store = getBuyerProfileStore(db);
    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_gov_1",
      email: "raka@example.com",
      name: "Raka Wijaya",
    });

    const { GET: getMembers, POST: postMembers } = await import("@/app/api/admin/members/route");

    // Credit bonus with free-text note
    const creditRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "credit",
        amount: 50_000,
        reason: "bonus",
        note: "Bonus kompensasi keterlambatan",
        idempotencyKey: "gov-credit-1",
      }),
    );
    expect(creditRes.status).toBe(200);
    expect(await creditRes.json()).toMatchObject({ ok: true, delta: 50_000, balanceAfter: 50_000 });

    // Debit with penalty_deduction reason
    const debitRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "debit",
        amount: 15_000,
        reason: "penalty_deduction",
        note: "Koreksi selisih order",
        idempotencyKey: "gov-debit-1",
      }),
    );
    expect(debitRes.status).toBe(200);
    expect(await debitRes.json()).toMatchObject({ ok: true, delta: -15_000, balanceAfter: 35_000 });

    // Set exact balance (downward + noop)
    const setRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "set",
        amount: 42_000,
        reason: "admin_adjustment",
        note: "Rekonsiliasi saldo akhir",
        idempotencyKey: "gov-set-1",
      }),
    );
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toMatchObject({ ok: true, outcome: "applied", delta: 7_000, balanceAfter: 42_000 });

    const noopRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "set",
        amount: 42_000,
        reason: "admin_adjustment",
        idempotencyKey: "gov-set-noop",
      }),
    );
    expect(noopRes.status).toBe(200);
    expect(await noopRes.json()).toMatchObject({ ok: true, outcome: "noop", delta: 0, balanceAfter: 42_000 });

    const detailRes = await getMembers(
      new NextRequest(`https://axvara.tech/api/admin/members?buyerId=${user.id}`),
    );
    const detail = (await detailRes.json()) as {
      member: { shoppingBalance: number };
      ledger: Array<{ reason: string; note: string | null; amount: number }>;
    };
    expect(detail.member.shoppingBalance).toBe(42_000);
    expect(detail.ledger[0]).toMatchObject({ note: "Rekonsiliasi saldo akhir", amount: 7_000 });
    expect(detail.ledger[1]).toMatchObject({ reason: "penalty_deduction", note: "Koreksi selisih order" });
    expect(detail.ledger[2]).toMatchObject({ reason: "bonus", note: "Bonus kompensasi keterlambatan" });
    expect(walletActivityLabel("bonus", "id")).toBe("Bonus Saldo");
    expect(walletActivityLabel("penalty_deduction", "id")).toBe("Pemotongan Admin");

    const csvRes = await getMembers(
      new NextRequest("https://axvara.tech/api/admin/members?export=csv&sort=balance_desc"),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("raka@example.com");
    expect(csvText).toContain("42000");
  });

  it("enforces suspended read-only mode, banned/deactivated lockouts, and session_epoch bridge revocation", async () => {
    const { fx, db } = setupEnvAndDb();
    const store = getBuyerProfileStore(db);
    const user = await store.ensureUserFromClerk({
      clerkUserId: "user_gov_1",
      email: "raka@example.com",
      name: "Raka Wijaya",
    });

    const { POST: postMembers, GET: getMembers } = await import("@/app/api/admin/members/route");
    const { GET: getSession } = await import("@/lib/buyer-account/routes/session");
    const { PATCH: patchProfile } = await import("@/lib/buyer-account/routes/profile");
    const { GET: getWallet } = await import("@/lib/buyer-account/routes/wallet");
    const { POST: postTopup } = await import("@/lib/buyer-account/routes/wallet-topup");
    const { POST: postPediaAction } = await import("@/lib/buyer-account/routes/orders-pedia-action");

    await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "adjust_wallet",
        buyerId: user.id,
        walletKind: "shopping",
        direction: "credit",
        amount: 60_000,
        reason: "admin_adjustment",
        idempotencyKey: "gov-seed-bal",
      }),
    );

    // Link Telegram account while active
    fx.sql
      .prepare("INSERT INTO telegram_users(user_id, chat_id, username) VALUES ('99887766','99887766','raka_tg')")
      .run();
    const tgPrincipal = { kind: "telegram" as const, id: "99887766", chatId: "99887766" };
    const reqToken = await issueWalletLinkRequest(db, tgPrincipal);
    const confirmToken = await authorizeWalletLink(db, reqToken, user.id);
    await consumeWalletLink(db, tgPrincipal, confirmToken);
    expect(await readLinkedTelegramBuyerWallet("99887766")).toMatchObject({
      buyerId: user.id,
      shopping: 60_000,
    });

    // Issue subdomain bridge cookie tied to session_epoch = 1
    const bridgeVal = await signBuyerBridgeToken({ uid: user.id, email: user.email, epoch: 1 });
    expect(bridgeVal).toBeTruthy();
    const verifiedBefore = await verifyBuyerBridgeCookie(
      new NextRequest("https://pedia.axvara.tech/api/account/session", {
        headers: { host: "pedia.axvara.tech", cookie: `${BUYER_BRIDGE_COOKIE}=${bridgeVal}` },
      }),
    );
    expect(verifiedBefore?.uid).toBe(user.id);

    // 1) Suspend member for 24 hours
    const suspRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "set_status",
        buyerId: user.id,
        status: "suspended",
        durationHours: 24,
        reason: "Verifikasi transaksi mencurigakan",
      }),
    );
    expect(suspRes.status).toBe(200);

    // Suspended: GET /api/account/session & GET /api/account/wallet allowed (read-only), POST/PATCH blocked (403)
    const sessSusp = await getSession(new NextRequest("https://axvara.tech/api/account/session"));
    expect(sessSusp.status).toBe(200);
    const sessJson = (await sessSusp.json()) as {
      authenticated: boolean;
      user: { accountStatus: string; statusReason: string };
    };
    expect(sessJson.authenticated).toBe(true);
    expect(sessJson.user.accountStatus).toBe("suspended");
    expect(sessJson.user.statusReason).toContain("Verifikasi");

    const walletSusp = await getWallet(new NextRequest("https://axvara.tech/api/account/wallet"));
    expect(walletSusp.status).toBe(200);

    const patchSusp = await patchProfile(
      jsonReq("https://axvara.tech/api/account/profile", "PATCH", { name: "Raka Edited" }),
    );
    expect(patchSusp.status).toBe(403);
    expect((await patchSusp.json()).error).toBe("account_suspended");

    const topupSusp = await postTopup(
      jsonReq("https://axvara.tech/api/account/wallet/topup", "POST", { amount: 10_000 }),
    );
    expect(topupSusp.status).toBe(403);

    const pediaActSusp = await postPediaAction(
      jsonReq("https://axvara.tech/api/account/orders/pedia-action", "POST", {
        code: "AXP-20261206-TEST0001",
        action: "cancel",
      }),
    );
    expect(pediaActSusp.status).toBe(403);
    expect((await pediaActSusp.json()).error).toBe("account_suspended");

    // Telegram linked wallet read returns null while suspended
    expect(await readLinkedTelegramBuyerWallet("99887766")).toBeNull();

    // Expired suspension auto-recovers as active
    fx.sql
      .prepare("UPDATE buyer_users SET suspended_until=datetime('now', '-1 hour') WHERE id=?")
      .run(user.id);
    const patchRecovered = await patchProfile(
      jsonReq("https://axvara.tech/api/account/profile", "PATCH", { name: "Raka Aktif" }),
    );
    expect(patchRecovered.status).toBe(200);

    // 2) Revoke sessions bumps session_epoch and invalidates previous bridge cookie
    const revRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "revoke_sessions",
        buyerId: user.id,
      }),
    );
    expect(revRes.status).toBe(200);
    expect(clerkMock.revokedSessions).toContain("sess_gov_1");

    const bridgeStaleRes = await getSession(
      new NextRequest("https://pedia.axvara.tech/api/account/session", {
        headers: { host: "pedia.axvara.tech", cookie: `${BUYER_BRIDGE_COOKIE}=${bridgeVal}` },
      }),
    );
    expect(bridgeStaleRes.status).toBe(401);

    // 3) Ban member permanently -> blocks session GET (403), topup POST (403), & Telegram linked access & Clerk banUser
    const banRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "set_status",
        buyerId: user.id,
        status: "banned",
        reason: "Penyalahgunaan berulang",
      }),
    );
    expect(banRes.status).toBe(200);
    expect(clerkMock.bannedUsers).toContain(user.id);

    const sessBanned = await getSession(new NextRequest("https://axvara.tech/api/account/session"));
    expect(sessBanned.status).toBe(403);
    expect((await sessBanned.json()).error).toBe("account_banned");

    const tgWalletBanned = await readLinkedTelegramBuyerWallet("99887766");
    expect(tgWalletBanned).toBeNull();

    const topupBanned = await postTopup(
      jsonReq("https://axvara.tech/api/account/wallet/topup", "POST", { amount: 20_000 }),
    );
    expect(topupBanned.status).toBe(403);
    expect((await topupBanned.json()).error).toBe("account_banned");

    // Unban restores active status and calls unbanUser
    const restoreRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "set_status",
        buyerId: user.id,
        status: "active",
      }),
    );
    expect(restoreRes.status).toBe(200);
    expect(clerkMock.unbannedUsers).toContain(user.id);

    // Unlock PIN & update_member profile/adminNotes
    fx.sql
      .prepare(
        "UPDATE buyer_users SET pin_failed_attempts=5, pin_locked_until=datetime('now', '+15 minutes') WHERE id=?",
      )
      .run(user.id);
    const unlockRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "unlock_pin",
        buyerId: user.id,
      }),
    );
    expect(unlockRes.status).toBe(200);

    const updRes = await postMembers(
      jsonReq("https://axvara.tech/api/admin/members", "POST", {
        action: "update_member",
        buyerId: user.id,
        whatsapp: "081234567899",
        adminNotes: "VIP verified member",
      }),
    );
    expect(updRes.status).toBe(200);

    const afterRes = await getMembers(
      new NextRequest(`https://axvara.tech/api/admin/members?buyerId=${user.id}`),
    );
    const afterJson = (await afterRes.json()) as {
      member: { pinFailedAttempts: number; pinLockedUntil: string | null; whatsapp: string; adminNotes: string };
    };
    expect(afterJson.member.pinFailedAttempts).toBe(0);
    expect(afterJson.member.pinLockedUntil).toBeNull();
    expect(afterJson.member.whatsapp).toBe("6281234567899");
    expect(afterJson.member.adminNotes).toBe("VIP verified member");
  });
});
