import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import {
  getClerkFrontendApiOrigin,
  getClerkPublishableKey,
  getClerkSecretKey,
  isClerkConfigured,
  safeBuyerRedirectPath,
  sanitizeReferralCode,
} from "@/lib/buyer-account/config";
import {
  BuyerProfileStore,
  clearDevBuyerStoreForTest,
  getBuyerProfileStore,
} from "@/lib/buyer-account/store";

const clerkMock = vi.hoisted(() => ({
  userId: "user_clerk_test_01" as string | null,
  sessionId: "sess_active_01" as string | null,
  user: {
    id: "user_clerk_test_01",
    firstName: "Ayu",
    lastName: "Pratama",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "ayu@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: true,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
  sessions: [
    {
      id: "sess_active_01",
      userId: "user_clerk_test_01",
      lastActiveAt: Date.now(),
      latestActivity: {
        browserName: "Chrome",
        deviceType: "Desktop",
        city: "Jakarta",
        country: "ID",
      },
    },
    {
      id: "sess_other_02",
      userId: "user_clerk_test_01",
      lastActiveAt: Date.now() - 3600_000,
      latestActivity: {
        browserName: "Safari",
        deviceType: "Mobile",
        city: "Bandung",
        country: "ID",
      },
    },
  ],
  revokedIds: [] as string[],
  profileUpdates: [] as unknown[],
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
  auth: vi.fn(async () => ({
    userId: clerkMock.userId,
    sessionId: clerkMock.sessionId,
  })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: {
      getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)),
      updateUser: vi.fn(async (_id: string, patch: unknown) => {
        clerkMock.profileUpdates.push(patch);
      }),
    },
    sessions: {
      getSessionList: vi.fn(async ({ userId }: { userId: string }) => ({
        data: clerkMock.sessions.filter((s) => s.userId === userId && !clerkMock.revokedIds.includes(s.id)),
      })),
      revokeSession: vi.fn(async (id: string) => {
        clerkMock.revokedIds.push(id);
      }),
    },
  })),
  clerkMiddleware:
    (handler: (auth: () => Promise<{ userId: string | null }>, req: NextRequest) => unknown) =>
    async (req: NextRequest) =>
      handler(async () => ({ userId: clerkMock.userId }), req),
}));

let fx: ReturnType<typeof createD1Fixture> | null = null;

function setupD1() {
  fx = createD1Fixture();
  dbState.d1 = fx.db;
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_ZnVua3kta2l0dGVuLTQ0MDEuY2xlcmsuYWNjb3VudHMuZGV2JA");
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture_key");
  return fx;
}

afterEach(() => {
  fx?.close();
  fx = null;
  dbState.d1 = undefined;
  clearRateLimitBucketsForTest();
  clearDevBuyerStoreForTest();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clerkMock.userId = "user_clerk_test_01";
  clerkMock.sessionId = "sess_active_01";
  clerkMock.revokedIds = [];
  clerkMock.profileUpdates = [];
});

describe("buyer Clerk config, redirects & scoped middleware security", () => {
  it("sanitizes redirect_url against open redirects and decodes Clerk FAPI origin", () => {
    expect(safeBuyerRedirectPath("/akun/pesanan?tab=1")).toBe("/akun/pesanan?tab=1");
    expect(safeBuyerRedirectPath("https://evil.example/akun")).toBe("/akun");
    expect(safeBuyerRedirectPath("//evil.example")).toBe("/akun");
    expect(safeBuyerRedirectPath("/\\evil.example")).toBe("/akun");
    expect(safeBuyerRedirectPath("/admin/orders")).toBe("/akun");
    expect(safeBuyerRedirectPath("/masuk")).toBe("/akun");

    expect(sanitizeReferralCode(" terry-26 ")).toBe("TERRY-26");
    expect(sanitizeReferralCode("a")).toBeNull();
    expect(sanitizeReferralCode("<script>")).toBe("SCRIPT");

    expect(
      getClerkFrontendApiOrigin("pk_test_ZnVua3kta2l0dGVuLTQ0MDEuY2xlcmsuYWNjb3VudHMuZGV2JA"),
    ).toBe("https://funky-kitten-4401.clerk.accounts.dev");
    expect(getClerkFrontendApiOrigin("invalid_key")).toBeNull();

    const livePk = `pk_live_${btoa("clerk.axvara.tech$")}`;
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", livePk);
    vi.stubEnv("CLERK_SECRET_KEY", "sk_live_fixture_secret");
    expect(getClerkPublishableKey()).toBe(livePk);
    expect(getClerkSecretKey()).toBe("sk_live_fixture_secret");
    expect(isClerkConfigured()).toBe(true);
    expect(getClerkFrontendApiOrigin()).toBe("https://clerk.axvara.tech");

    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("CLERK_PUBLISHABLE_KEY", livePk);
    expect(getClerkPublishableKey()).toBe(livePk);
  });

  it("fails closed in production when BUYER_ACCOUNT_ENABLED is unset, redirects unauthenticated /akun, captures ?ref=, and isolates Clerk CSP", async () => {
    const { middleware } = await import("@/middleware");

    // 1. Storefront CSP untouched even with Clerk keys present
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_ZnVua3kta2l0dGVuLTQ0MDEuY2xlcmsuYWNjb3VudHMuZGV2JA");
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture");
    const homeRes = await middleware(new NextRequest("https://axvara.tech/"));
    const homeCsp = homeRes.headers.get("Content-Security-Policy") || "";
    expect(homeCsp).not.toContain("clerk.accounts.dev");
    expect(homeCsp).not.toContain("protect.clerk.com");

    // 2. Production fail-closed when BUYER_ACCOUNT_ENABLED !== "true"
    vi.stubEnv("NODE_ENV", "production");
    expect((await middleware(new NextRequest("https://axvara.tech/masuk"))).status).toBe(404);
    expect((await middleware(new NextRequest("https://axvara.tech/akun"))).status).toBe(404);
    expect((await middleware(new NextRequest("https://axvara.tech/api/account/session"))).status).toBe(404);

    // 3. Enabled in production without Clerk keys -> 503 fail-closed
    vi.stubEnv("BUYER_ACCOUNT_ENABLED", "true");
    vi.stubEnv("CLERK_SECRET_KEY", "");
    expect((await middleware(new NextRequest("https://axvara.tech/akun"))).status).toBe(503);

    // 4. Enabled with Clerk configured: unauthenticated /akun -> 307 to /masuk?redirect_url=...
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fixture");
    clerkMock.userId = null;
    const gateRes = await middleware(new NextRequest("https://axvara.tech/akun/saldo?tab=mutasi"));
    expect(gateRes.status).toBe(307);
    expect(gateRes.headers.get("location")).toBe(
      "https://axvara.tech/masuk?redirect_url=%2Fakun%2Fsaldo%3Ftab%3Dmutasi",
    );

    // 5. /daftar?ref=TERRY26 captures referral cookie and applies Clerk CSP ONLY on buyer routes
    const invitation = `/akun/telegram?request=${"a".repeat(48)}`;
    const local = (path: string) => new NextRequest(`http://localhost:3000${path}`);
    const firstVisit = await middleware(local(`${invitation}&lang=en`));
    expect(firstVisit.status).toBe(307);
    expect(firstVisit.headers.get("location")).toBe(`http://localhost:3000${invitation}`);
    expect(firstVisit.headers.get("set-cookie")).toContain("axv_locale=en;");
    const priorChoice = new NextRequest(`http://localhost:3000${invitation}&lang=en`, {headers:{cookie:"axv_locale=id"}});
    expect((await middleware(priorChoice)).headers.get("set-cookie")).toBeNull();
    expect((await middleware(local(`${invitation}&lang=xx`))).headers.get("set-cookie")).toBeNull();
    const login = new URL((await middleware(local(invitation))).headers.get("location")!);
    expect([login.origin, login.pathname, login.searchParams.get("redirect_url")]).toEqual([
      "http://localhost:3000", "/masuk", invitation,
    ]);
    expect((await middleware(local(`/daftar${login.search}`))).status).toBe(200);
    clerkMock.userId = "fixture-buyer";
    const tgRes = await middleware(local(invitation));
    expect(tgRes.headers.get("x-middleware-next")).toBe("1");
    expect(tgRes.headers.get("x-middleware-request-x-axv-pathname")).toBe("/akun/telegram");
    expect(tgRes.headers.get("x-middleware-override-headers")).toContain("x-axv-pathname");
    expect(tgRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    const saldoRes = await middleware(local("/akun/saldo"));
    expect(saldoRes.headers.get("x-middleware-request-x-axv-pathname")).toBe("/akun/saldo");
    expect(saldoRes.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    const daftarRes = await middleware(new NextRequest("https://axvara.tech/daftar?ref=terry26"));
    expect(daftarRes.status).toBe(200);
    expect(daftarRes.headers.get("x-middleware-rewrite")).toBeNull();
    expect(daftarRes.headers.get("set-cookie")).toContain("axvara_ref=TERRY26");
    expect(daftarRes.headers.get("set-cookie")).toContain("HttpOnly");
    const daftarCsp = daftarRes.headers.get("Content-Security-Policy") || "";
    expect(daftarCsp).toContain("https://funky-kitten-4401.clerk.accounts.dev");
    expect(daftarCsp).toContain("https://*.protect.clerk.com");
    expect(daftarCsp).not.toContain("https://*.protect.clerk.com:*");
    expect(daftarCsp).toContain("https://img.clerk.com");
    expect(daftarRes.headers.get("Link")).toContain(
      "<https://funky-kitten-4401.clerk.accounts.dev>; rel=preconnect; crossorigin",
    );
    expect(homeRes.headers.get("Link")).toBeNull();
  });
});

describe("buyer Clerk API routes & D1 profile + transaction PIN store", () => {
  it("ties the wallet invitation to the authenticated buyer, not body IDs, and never links on preview", async () => {
    const f = setupD1();
    const { POST } = await import("@/lib/buyer-account/routes/telegram");
    const { GET } = await import("@/lib/buyer-account/routes/wallet");
    const { issueWalletLinkRequest, consumeWalletLink } = await import("@/lib/wallet/link");
    const tg = { kind:"telegram",id:"12345",chatId:"12345" } as const;
    f.sql.exec("INSERT INTO telegram_users(user_id,chat_id) VALUES ('12345','12345')");
    const request = await issueWalletLinkRequest({d1:f.db}, tg);
    const approve = (action: string, origin = "http://localhost") => POST(new NextRequest("http://localhost/api/account/telegram", {
      method:"POST", headers:{origin,host:"localhost","content-type":"application/json"},
      body:JSON.stringify({action,request,buyerId:"different",telegram_user_id:"7654"}),
    }));
    const get = () => GET(new NextRequest("http://localhost/api/account/wallet?buyer_id=different"));
    vi.stubEnv("BUYER_ACCOUNT_ENABLED","false");
    expect((await approve("approve")).status).toBe(404);
    vi.stubEnv("BUYER_ACCOUNT_ENABLED","true");
    expect((await approve("approve","https://other.example")).status).toBe(403);
    clerkMock.userId=null;
    expect((await approve("approve")).status).toBe(401);
    expect((await get()).status).toBe(401);
    clerkMock.userId="user_clerk_test_01";
    expect((await (await approve("preview")).json()).telegram.id).toBe(tg.id);
    expect((await (await get()).json()).linked).toBe(false);
    const res=await approve("approve");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const { command } = await res.json();
    expect(command).toMatch(/^\/start wallet_[0-9a-f]{48}$/);
    expect((await (await get()).json()).linked).toBe(false);
    await consumeWalletLink({d1:f.db},tg,command.slice("/start wallet_".length));
    expect(await (await get()).json()).toEqual({shopping:0,affiliate:0,linked:true,history:[]});
    expect(f.sql.prepare("SELECT buyer_id,telegram_user_id FROM wallet_accounts").all()).toEqual([{buyer_id:clerkMock.userId,telegram_user_id:tg.id}]);
    expect((await approve("approve")).status).toBe(409);
  });
  it("provisions D1 buyer profile from Clerk session, applies axvara_ref cookie once, and blocks unauthenticated calls", async () => {
    const f = setupD1();
    const { GET } = await import("@/lib/buyer-account/routes/session");

    clerkMock.userId = null;
    const unauth = await GET(new NextRequest("https://axvara.tech/api/account/session"));
    expect(unauth.status).toBe(401);

    await getBuyerProfileStore(createDatabaseAccess(f.db)).ensureUserFromClerk({
      clerkUserId: "user_referrer_terry",
      email: "terry@example.com",
      name: "Terry",
    });
    f.sql.prepare("UPDATE buyer_users SET referral_code='TERRY26' WHERE id=?").run("user_referrer_terry");

    clerkMock.userId = "user_clerk_test_01";
    const req = new NextRequest("https://axvara.tech/api/account/session", {
      headers: { cookie: "axvara_ref=TERRY26" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("axvara_ref=;");
    const body = await res.json();
    expect(body.user.id).toBe("user_clerk_test_01");
    expect(body.user.email).toBe("ayu@example.com");
    expect(body.user.referredByCode).toBe("TERRY26");
    expect(body.user.hasGoogle).toBe(true);
    expect(body.user.hasPin).toBe(false);

    const row = f.sql.prepare("SELECT * FROM buyer_users WHERE id=?").get("user_clerk_test_01") as Record<string, unknown>;
    expect(row.email).toBe("ayu@example.com");
    expect(row.referred_by_code).toBe("TERRY26");
  });

  it("enforces Origin/Sec-Fetch-Site CSRF and 8KB cap on profile updates and persists changes to D1", async () => {
    const f = setupD1();
    const { PATCH } = await import("@/lib/buyer-account/routes/profile");

    // Cross-origin blocked
    const crossOrigin = await PATCH(
      new NextRequest("https://axvara.tech/api/account/profile", {
        method: "PATCH",
        headers: {
          host: "axvara.tech",
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Hacker" }),
      }),
    );
    expect(crossOrigin.status).toBe(403);

    // Same-site sibling subdomain blocked
    const siblingSite = await PATCH(
      new NextRequest("https://axvara.tech/api/account/profile", {
        method: "PATCH",
        headers: {
          host: "axvara.tech",
          "sec-fetch-site": "same-site",
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Sibling" }),
      }),
    );
    expect(siblingSite.status).toBe(403);

    // Oversized body > 8KB rejected
    const oversized = await PATCH(
      new NextRequest("https://axvara.tech/api/account/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "A".repeat(9_000) }),
      }),
    );
    expect(oversized.status).toBe(413);

    // Valid profile update persists
    const okRes = await PATCH(
      new NextRequest("https://axvara.tech/api/account/profile", {
        method: "PATCH",
        headers: {
          host: "axvara.tech",
          origin: "https://axvara.tech",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Ayu Kusuma",
          whatsapp: "628111222333",
          notifPrefs: { affiliate: false },
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.user.name).toBe("Ayu Kusuma");
    expect(body.user.whatsapp).toBe("628111222333");
    expect(body.user.notifPrefs).toEqual({ orders: true, topup: true, affiliate: false });

    const row = f.sql.prepare("SELECT name, whatsapp FROM buyer_users WHERE id=?").get("user_clerk_test_01") as Record<string, unknown>;
    expect(row.name).toBe("Ayu Kusuma");
    expect(row.whatsapp).toBe("628111222333");
  });

  it("hashes Transaction PIN with PBKDF2, enforces currentPin, locks out after 5 wrong guesses, and resets after expiry", async () => {
    const f = setupD1();
    const { POST } = await import("@/lib/buyer-account/routes/pin");

    // Weak PIN rejected
    const weak = await POST(
      new NextRequest("https://axvara.tech/api/account/pin", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
        body: JSON.stringify({ newPin: "123456" }),
      }),
    );
    expect(weak.status).toBe(400);
    expect((await weak.json()).reason).toBe("weak_pin");

    // Set initial PIN cleanly
    const first = await POST(
      new NextRequest("https://axvara.tech/api/account/pin", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.10" },
        body: JSON.stringify({ newPin: "246810" }),
      }),
    );
    expect(first.status).toBe(200);
    const saved = f.sql.prepare("SELECT pin_hash FROM buyer_users WHERE id=?").get("user_clerk_test_01") as Record<string, string>;
    expect(saved.pin_hash).toMatch(/^pbkdf2\$100000\$/);
    expect(saved.pin_hash).not.toContain("246810");

    // Second update without currentPin rejected
    const missingCur = await POST(
      new NextRequest("https://axvara.tech/api/account/pin", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.11" },
        body: JSON.stringify({ newPin: "908172" }),
      }),
    );
    expect(missingCur.status).toBe(400);
    expect((await missingCur.json()).reason).toBe("current_pin_required");

    // Store-level test: 5 failed attempts -> locked -> 16m later failure counter resets on next failure rather than stuck
    const store: BuyerProfileStore = getBuyerProfileStore(createDatabaseAccess(f.db));
    const userRow = (await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" }));
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) {
      const r = await store.updatePin({
        user: (await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" })),
        currentPin: "000000",
        newPin: "908172",
        nowMs: t0 + i * 1000,
      });
      expect(r).toEqual({ ok: false, reason: "invalid_current_pin" });
    }
    const lockAttempt = await store.updatePin({
      user: await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" }),
      currentPin: "000000",
      newPin: "908172",
      nowMs: t0 + 5000,
    });
    expect(lockAttempt).toEqual({ ok: false, reason: "locked" });

    // During lockout still returns locked
    expect(
      await store.updatePin({
        user: await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" }),
        currentPin: userRow ? "246810" : "246810",
        newPin: "908172",
        nowMs: t0 + 60_000,
      }),
    ).toEqual({ ok: false, reason: "locked" });

    // After 16 min expired lockout, 1 bad guess resets counter to 1 (invalid_current_pin, NOT instant re-lock)
    const afterExpiry = await store.updatePin({
      user: await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" }),
      currentPin: "000000",
      newPin: "908172",
      nowMs: t0 + 16 * 60_000,
    });
    expect(afterExpiry).toEqual({ ok: false, reason: "invalid_current_pin" });

    // Valid update succeeds
    const validUpdate = await store.updatePin({
      user: await store.ensureUserFromClerk({ clerkUserId: "user_clerk_test_01", email: "ayu@example.com" }),
      currentPin: "246810",
      newPin: "908172",
      nowMs: t0 + 16 * 60_000 + 1000,
    });
    expect(validUpdate).toEqual({ ok: true });
  });

  it("lists Clerk active sessions and only revokes owned non-current sessions", async () => {
    setupD1();
    const { GET, DELETE } = await import("@/lib/buyer-account/routes/sessions");

    const listRes = await GET(new NextRequest("https://axvara.tech/api/account/sessions"));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.sessions).toHaveLength(2);
    expect(listBody.sessions[0].current).toBe(true);

    // Attempt to revoke self or foreign session ID -> ignored safely
    await DELETE(
      new NextRequest("https://axvara.tech/api/account/sessions", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "sess_foreign_999" }),
      }),
    );
    expect(clerkMock.revokedIds).toEqual([]);

    // Revoke owned other session
    const delRes = await DELETE(
      new NextRequest("https://axvara.tech/api/account/sessions", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "sess_other_02" }),
      }),
    );
    expect(delRes.status).toBe(200);
    expect(clerkMock.revokedIds).toEqual(["sess_other_02"]);
    expect((await delRes.json()).sessions).toHaveLength(1);
  });

  it("dispatches /api/account/[...slug] to known routes and returns 404/405 for unknown paths or methods", async () => {
    setupD1();
    const { GET, POST } = await import("@/app/api/account/[...slug]/route");

    const ok = await GET(new NextRequest("https://axvara.tech/api/account/session"), {
      params: Promise.resolve({ slug: ["session"] }),
    });
    expect(ok.status).toBe(200);

    const notFound = await GET(new NextRequest("https://axvara.tech/api/account/does-not-exist"), {
      params: Promise.resolve({ slug: ["does-not-exist"] }),
    });
    expect(notFound.status).toBe(404);

    const wrongMethod = await POST(new NextRequest("https://axvara.tech/api/account/session", { method: "POST" }), {
      params: Promise.resolve({ slug: ["session"] }),
    });
    expect(wrongMethod.status).toBe(405);
  });
});
