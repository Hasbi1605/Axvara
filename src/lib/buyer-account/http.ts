import { NextRequest, NextResponse } from "next/server";
import { auth, clerkClient, currentUser } from "@clerk/nextjs/server";
import { isSecureForRequest } from "@/lib/auth";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import { localeFromCookieHeader, type Locale } from "@/lib/i18n/locale";
import { admitLogin, LOGIN_WINDOW_MS, resetLogin } from "@/lib/login-guard";
import { checkRateLimit, type RateLimitScope } from "@/lib/rateLimit";
import { securitySubject } from "@/lib/security-events";
import {
  BUYER_REFERRAL_COOKIE,
  extractRequestHostname,
  isAllowedSubdomainAccountPath,
  isBuyerAccountEnabled,
  isBuyerSubdomainHost,
  isClerkConfigured,
  isTrustedBuyerOriginHost,
  parseCookieValue,
  sanitizeReferralCode,
} from "./config";
import {
  clearBuyerBridgeCookies,
  hasAnyBuyerBridgeCookie,
  verifyBuyerBridgeCookie,
} from "./session-bridge";
import {
  BuyerProfileStore,
  getBuyerProfileStore,
  parseNotifPrefs,
  resolveEffectiveBuyerStatus,
  type BuyerNotifPrefs,
  type BuyerUserRecord,
} from "./store";
import { buildBuyerPayoutBankView, type BuyerPayoutBank } from "@/lib/wallet/payout-banks";

export type BuyerPublicUser = {
  id: string;
  email: string;
  name: string;
  whatsapp: string;
  referralCode: string;
  referredByCode: string | null;
  hasGoogle: boolean;
  hasPassword: boolean;
  hasPin: boolean;
  totpEnabled: boolean;
  accountStatus: "active" | "suspended";
  suspendedUntil: string | null;
  statusReason: string | null;
  imageUrl?: string;
  payoutBank: BuyerPayoutBank | null;
  notifPrefs: BuyerNotifPrefs;
  createdAt: string;
};

export type ClerkAccountFlags = {
  hasGoogle: boolean;
  hasPassword: boolean;
  totpEnabled: boolean;
  imageUrl?: string;
};

export function buyerRequestLocale(req: NextRequest | Request): Locale {
  return localeFromCookieHeader(req.headers.get("cookie"));
}

export function pickBuyerCopy(locale: Locale, id: string, en: string): string {
  return locale === "en" ? en : id;
}

function requestHostOnly(req: NextRequest | Request | undefined): string {
  if (!req) return "";
  const headerHost = req.headers.get("host");
  if (headerHost) return extractRequestHostname(headerHost);
  if ("nextUrl" in req && req.nextUrl?.hostname) {
    return extractRequestHostname(req.nextUrl.hostname);
  }
  try {
    return extractRequestHostname(new URL(req.url).hostname);
  } catch {
    return "";
  }
}

export function publicUserView(
  user: BuyerUserRecord,
  flags: ClerkAccountFlags = { hasGoogle: false, hasPassword: false, totpEnabled: false },
): BuyerPublicUser {
  const email = user.email.endsWith(".invalid") ? "" : user.email;
  const eff = resolveEffectiveBuyerStatus(user);
  const suspended = eff === "suspended";
  return {
    id: user.id,
    email,
    name: user.name,
    whatsapp: user.whatsapp,
    referralCode: user.referral_code,
    referredByCode: user.referred_by_code,
    hasGoogle: flags.hasGoogle,
    hasPassword: flags.hasPassword,
    hasPin: Boolean(user.pin_hash),
    totpEnabled: flags.totpEnabled,
    accountStatus: suspended ? "suspended" : "active",
    suspendedUntil: suspended ? user.suspended_until : null,
    statusReason: suspended ? user.status_reason : null,
    ...(flags.imageUrl ? { imageUrl: flags.imageUrl } : {}),
    payoutBank: buildBuyerPayoutBankView(user),
    notifPrefs: parseNotifPrefs(user.notif_prefs_json),
    createdAt: user.created_at,
  };
}

export function jsonNoStore(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export function guardBuyerAccountApi(
  req: NextRequest,
  scope: RateLimitScope,
  options?: { allowEmptyBody?: boolean },
): NextResponse | null {
  if (!isBuyerAccountEnabled()) {
    return jsonNoStore({ error: "not_found" }, 404);
  }
  const locale = buyerRequestLocale(req);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
    const contentLength = req.headers.get("content-length");
    const isEmptyAllowed =
      options?.allowEmptyBody === true &&
      !contentType &&
      (!contentLength || contentLength === "0");
    if (!isEmptyAllowed && !contentType.startsWith("application/json")) {
      return jsonNoStore({ error: "invalid_format" }, 415);
    }
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    const fetchSite = req.headers.get("sec-fetch-site");
    if (process.env.NODE_ENV === "production" && !origin && !fetchSite) {
      return jsonNoStore({ error: "cross_site_blocked" }, 403);
    }
    let trustedCrossSubdomainOrigin = false;
    if (origin && host) {
      try {
        const parsedOrigin = new URL(origin);
        const originHostOnly = extractRequestHostname(parsedOrigin.host);
        const reqHostOnly = extractRequestHostname(host);
        const sameHost = parsedOrigin.host.toLowerCase() === host.toLowerCase();
        const trustedPair =
          !sameHost &&
          parsedOrigin.port === "" &&
          isTrustedBuyerOriginHost(originHostOnly) &&
          isTrustedBuyerOriginHost(reqHostOnly);
        if (!sameHost && !trustedPair) {
          return jsonNoStore({ error: "cross_origin_blocked" }, 403);
        }
        if (process.env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:") {
          return jsonNoStore({ error: "cross_origin_blocked" }, 403);
        }
        trustedCrossSubdomainOrigin = trustedPair;
      } catch {
        return jsonNoStore({ error: "invalid_origin" }, 403);
      }
    }
    const allowedFetchSites = trustedCrossSubdomainOrigin
      ? ["same-origin", "same-site", "none"]
      : ["same-origin", "none"];
    if (fetchSite && !allowedFetchSites.includes(fetchSite)) {
      return jsonNoStore({ error: "cross_site_blocked" }, 403);
    }
  }
  if (!checkRateLimit(req, scope)) {
    return NextResponse.json(
      {
        error: pickBuyerCopy(
          locale,
          "Terlalu banyak permintaan. Coba lagi sebentar.",
          "Too many requests. Please try again shortly.",
        ),
      },
      {
        status: 429,
        headers: { "Retry-After": "60", "Cache-Control": "private, no-store" },
      },
    );
  }
  return null;
}

export async function admitBuyerAuthAttempt(
  db: DatabaseAccess,
  domain: string,
  subject: string,
  maxAttempts?: number,
  locale: Locale = "id",
): Promise<NextResponse | null> {
  if (!db.d1) return null;
  try {
    const hash = await securitySubject(`buyer-${domain}`, subject);
    const admission = await admitLogin(db, hash, Date.now(), maxAttempts);
    if (!admission.allowed) {
      return NextResponse.json(
        {
          ok: false,
          reason: admission.unavailable ? "service_unavailable" : "rate_limited",
          retryAfterSeconds: admission.retryAfter,
          error: admission.unavailable
            ? pickBuyerCopy(
                locale,
                "Layanan akun sedang tidak siap. Coba lagi sebentar.",
                "Account service is temporarily unavailable. Please try again shortly.",
              )
            : pickBuyerCopy(
                locale,
                "Terlalu banyak percobaan. Tunggu hingga 15 menit.",
                "Too many attempts. Please wait up to 15 minutes.",
              ),
        },
        {
          status: admission.unavailable ? 503 : 429,
          headers: {
            "Retry-After": String(admission.retryAfter),
            "Cache-Control": "private, no-store",
          },
        },
      );
    }
    return null;
  } catch {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Layanan akun sedang tidak siap. Coba lagi sebentar.",
          "Account service is temporarily unavailable. Please try again shortly.",
        ),
      },
      503,
    );
  }
}

export async function resetBuyerAuthAttempt(
  db: DatabaseAccess,
  domain: string,
  subject: string,
  now = Date.now(),
): Promise<void> {
  if (!db.d1) return;
  try {
    const hash = await securitySubject(`buyer-${domain}`, subject);
    await resetLogin(db, hash, Math.floor(now / LOGIN_WINDOW_MS));
  } catch {
    // Best-effort cleanup after successful verification.
  }
}

function unauthorizedClearingStaleBridge(req: NextRequest): NextResponse {
  const res = jsonNoStore({ error: "unauthorized" }, 401);
  if (hasAnyBuyerBridgeCookie(req.headers.get("cookie"))) {
    clearBuyerBridgeCookies(res, {
      host: req.headers.get("host") || req.nextUrl.hostname,
      isSecure: isSecureForRequest(req),
    });
  }
  return res;
}

function formatWibUntil(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
    const d = new Date(normalized);
    if (Number.isNaN(d.getTime())) return null;
    return `${new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d)} WIB`;
  } catch {
    return null;
  }
}

function blockedStatusResponse(
  status: "deactivated" | "banned",
  user: BuyerUserRecord,
  locale: Locale,
  req: NextRequest,
): NextResponse {
  const reasonSuffix = user.status_reason ? ` (${user.status_reason})` : "";
  const message =
    status === "banned"
      ? pickBuyerCopy(
          locale,
          `Akun member ini diblokir permanen${reasonSuffix}. Hubungi admin bila memerlukan tinjauan.`,
          `This account has been permanently banned${reasonSuffix}. Contact support for assistance.`,
        )
      : pickBuyerCopy(
          locale,
          `Akun member ini dinonaktifkan${reasonSuffix}. Hubungi admin untuk mengaktifkan kembali.`,
          `This account is currently deactivated${reasonSuffix}. Contact support to reactivate it.`,
        );
  const res = jsonNoStore(
    {
      error: status === "banned" ? "account_banned" : "account_deactivated",
      reason: user.status_reason ?? null,
      message,
    },
    403,
  );
  if (hasAnyBuyerBridgeCookie(req.headers.get("cookie"))) {
    clearBuyerBridgeCookies(res, {
      host: req.headers.get("host") || req.nextUrl.hostname,
      isSecure: isSecureForRequest(req),
    });
  }
  return res;
}

function suspendedMutationResponse(user: BuyerUserRecord, locale: Locale): NextResponse {
  const untilWib = formatWibUntil(user.suspended_until);
  const reasonSuffix = user.status_reason ? ` (${user.status_reason})` : "";
  const untilSuffix = untilWib ? (locale === "en" ? ` until ${untilWib}` : ` hingga ${untilWib}`) : "";
  return jsonNoStore(
    {
      error: "account_suspended",
      reason: user.status_reason ?? null,
      suspendedUntil: user.suspended_until ?? null,
      message: pickBuyerCopy(
        locale,
        `Akun sedang disuspend sementara${untilSuffix}${reasonSuffix}. Fitur transaksi dan perubahan akun dinonaktifkan sementara.`,
        `Your account is temporarily suspended${untilSuffix}${reasonSuffix}. Transactions and account changes are temporarily disabled.`,
      ),
    },
    403,
  );
}

async function resolveSubdomainBridgeBuyer(
  req: NextRequest,
  hostOnly: string,
  locale: Locale,
): Promise<
  | {
      ok: true;
      db: DatabaseAccess;
      store: BuyerProfileStore;
      user: BuyerUserRecord;
      userId: string;
      sessionId: string;
      sessionClaims: null;
      clearRefCookie: false;
      clerkFlags: ClerkAccountFlags;
      authSource: "bridge";
      effectiveStatus: "active" | "suspended";
    }
  | { ok: false; response: NextResponse }
> {
  if (!isAllowedSubdomainAccountPath(req.nextUrl.pathname, hostOnly)) {
    return { ok: false, response: jsonNoStore({ error: "not_found" }, 404) };
  }
  const bridge = await verifyBuyerBridgeCookie(req);
  if (!bridge) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  const db = createDatabaseAccess();
  let store: BuyerProfileStore;
  try {
    store = getBuyerProfileStore(db);
  } catch {
    return {
      ok: false,
      response: jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Layanan akun sedang tidak tersedia.",
            "Account service is temporarily unavailable.",
          ),
        },
        503,
      ),
    };
  }
  let existing = await store.findById(bridge.uid);
  if (!existing && isClerkConfigured()) {
    try {
      const client = await clerkClient();
      const clerkUser = await client.users.getUser(bridge.uid);
      if (clerkUser && clerkUser.id === bridge.uid) {
        const verifiedEmails = (clerkUser.emailAddresses ?? []).filter(
          (e) => e.verification?.status === "verified",
        );
        const primaryEmail =
          verifiedEmails.find((e) => e.id === clerkUser.primaryEmailAddressId)?.emailAddress ??
          verifiedEmails[0]?.emailAddress ??
          "";
        const displayName =
          [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() || undefined;
        existing = await store.ensureUserFromClerk({
          clerkUserId: bridge.uid,
          email: primaryEmail,
          name: displayName,
        });
      }
    } catch {
      existing = null;
    }
  }
  if (!existing || existing.id !== bridge.uid) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  if (bridge.ep !== undefined && bridge.ep !== existing.session_epoch) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  const eff = resolveEffectiveBuyerStatus(existing);
  if (eff === "deleted") {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  if (eff === "deactivated" || eff === "banned") {
    return { ok: false, response: blockedStatusResponse(eff, existing, locale, req) };
  }
  return {
    ok: true,
    db,
    store,
    user: existing,
    userId: existing.id,
    sessionId: "",
    sessionClaims: null,
    clearRefCookie: false,
    clerkFlags: {
      hasGoogle: false,
      hasPassword: false,
      totpEnabled: false,
      ...(bridge.imageUrl ? { imageUrl: bridge.imageUrl } : {}),
    },
    authSource: "bridge",
    effectiveStatus: eff,
  };
}

export async function requireClerkBuyer(req: NextRequest): Promise<
  | {
      ok: true;
      db: DatabaseAccess;
      store: BuyerProfileStore;
      user: BuyerUserRecord;
      sessionId: string;
      sessionClaims: Record<string, unknown> | null;
      clearRefCookie: boolean;
      clerkFlags: ClerkAccountFlags;
      authSource: "clerk" | "bridge";
      effectiveStatus: "active" | "suspended";
    }
  | { ok: false; response: NextResponse }
> {
  const locale = buyerRequestLocale(req);
  const hostOnly = requestHostOnly(req);
  if (isBuyerSubdomainHost(hostOnly)) {
    return resolveSubdomainBridgeBuyer(req, hostOnly, locale);
  }

  if (!isClerkConfigured()) {
    return {
      ok: false,
      response: jsonNoStore(
        { error: process.env.NODE_ENV === "production" ? "service_unavailable" : "unauthorized" },
        process.env.NODE_ENV === "production" ? 503 : 401,
      ),
    };
  }

  let userId: string | null = null;
  let sessionId: string | null = null;
  let sessionClaims: Record<string, unknown> | null = null;
  try {
    const a = await auth();
    userId = a.userId;
    sessionId = a.sessionId;
    sessionClaims =
      (a as { sessionClaims?: Record<string, unknown> | null }).sessionClaims ?? null;
  } catch {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }

  if (!userId) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }

  const db = createDatabaseAccess();
  let store: BuyerProfileStore;
  try {
    store = getBuyerProfileStore(db);
  } catch {
    return {
      ok: false,
      response: jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Layanan akun sedang tidak tersedia.",
            "Account service is temporarily unavailable.",
          ),
        },
        503,
      ),
    };
  }

  let clerkUser = await currentUser().catch(() => null);
  if (!clerkUser) {
    try {
      const client = await clerkClient();
      clerkUser = await client.users.getUser(userId);
    } catch {
      clerkUser = null;
    }
  }
  if (!clerkUser) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }

  const verifiedEmails = (clerkUser.emailAddresses ?? []).filter(
    (e) => e.verification?.status === "verified",
  );
  const primaryEmail =
    verifiedEmails.find((e) => e.id === clerkUser.primaryEmailAddressId)?.emailAddress ??
    verifiedEmails[0]?.emailAddress ??
    "";
  const displayName =
    [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() || undefined;
  const hasGoogle = Boolean(
    clerkUser.externalAccounts?.some(
      (acc) => acc.provider === "google" || acc.provider === "oauth_google",
    ),
  );
  const clerkFlags: ClerkAccountFlags = {
    hasGoogle,
    hasPassword: Boolean(clerkUser.passwordEnabled),
    totpEnabled: Boolean(clerkUser.twoFactorEnabled || clerkUser.totpEnabled),
    imageUrl: clerkUser.hasImage ? clerkUser.imageUrl : undefined,
  };

  const refCookie = sanitizeReferralCode(
    parseCookieValue(req.headers.get("cookie"), BUYER_REFERRAL_COOKIE),
  );

  const user = await store.ensureUserFromClerk({
    clerkUserId: userId,
    email: primaryEmail,
    name: displayName,
    referredByCode: refCookie,
  });
  if (user.id !== userId) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  const eff = resolveEffectiveBuyerStatus(user);
  if (eff === "deleted") {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  if (eff === "deactivated" || eff === "banned") {
    return { ok: false, response: blockedStatusResponse(eff, user, locale, req) };
  }

  return {
    ok: true,
    db,
    store,
    user,
    sessionId: sessionId ?? "",
    sessionClaims,
    clearRefCookie: Boolean(refCookie),
    clerkFlags,
    authSource: "clerk",
    effectiveStatus: eff,
  };
}

/** Lightweight JWT-only auth check: zero Clerk Backend API calls when the buyer row already exists in D1. */
export async function requireClerkBuyerId(req: NextRequest): Promise<
  | {
      ok: true;
      db: DatabaseAccess;
      store: BuyerProfileStore;
      user: BuyerUserRecord;
      userId: string;
      sessionId: string;
      sessionClaims: Record<string, unknown> | null;
      authSource: "clerk" | "bridge";
      effectiveStatus: "active" | "suspended";
    }
  | { ok: false; response: NextResponse }
> {
  const locale = buyerRequestLocale(req);
  const hostOnly = requestHostOnly(req);
  if (isBuyerSubdomainHost(hostOnly)) {
    const bridged = await resolveSubdomainBridgeBuyer(req, hostOnly, locale);
    if (!bridged.ok) return bridged;
    return {
      ok: true,
      db: bridged.db,
      store: bridged.store,
      user: bridged.user,
      userId: bridged.userId,
      sessionId: "",
      sessionClaims: null,
      authSource: "bridge",
      effectiveStatus: bridged.effectiveStatus,
    };
  }

  if (!isClerkConfigured()) {
    return {
      ok: false,
      response: jsonNoStore(
        { error: process.env.NODE_ENV === "production" ? "service_unavailable" : "unauthorized" },
        process.env.NODE_ENV === "production" ? 503 : 401,
      ),
    };
  }
  let userId: string | null = null;
  let sessionId: string | null = null;
  let sessionClaims: Record<string, unknown> | null = null;
  try {
    const a = await auth();
    userId = a.userId;
    sessionId = a.sessionId;
    sessionClaims =
      (a as { sessionClaims?: Record<string, unknown> | null }).sessionClaims ?? null;
  } catch {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  if (!userId) {
    return { ok: false, response: unauthorizedClearingStaleBridge(req) };
  }
  const db = createDatabaseAccess();
  let store: BuyerProfileStore;
  try {
    store = getBuyerProfileStore(db);
  } catch {
    return {
      ok: false,
      response: jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Layanan akun sedang tidak tersedia.",
            "Account service is temporarily unavailable.",
          ),
        },
        503,
      ),
    };
  }
  const existing = await store.findById(userId);
  if (existing) {
    if (existing.id !== userId) {
      return { ok: false, response: unauthorizedClearingStaleBridge(req) };
    }
    const eff = resolveEffectiveBuyerStatus(existing);
    if (eff === "deleted") {
      return { ok: false, response: unauthorizedClearingStaleBridge(req) };
    }
    if (eff === "deactivated" || eff === "banned") {
      return { ok: false, response: blockedStatusResponse(eff, existing, locale, req) };
    }
    return {
      ok: true,
      db,
      store,
      user: existing,
      userId,
      sessionId: sessionId ?? "",
      sessionClaims,
      authSource: "clerk",
      effectiveStatus: eff,
    };
  }
  const provisioned = await requireClerkBuyer(req);
  if (!provisioned.ok) return provisioned;
  return {
    ok: true,
    db: provisioned.db,
    store: provisioned.store,
    user: provisioned.user,
    userId: provisioned.user.id,
    sessionId: provisioned.sessionId,
    sessionClaims: provisioned.sessionClaims,
    authSource: provisioned.authSource,
    effectiveStatus: provisioned.effectiveStatus,
  };
}

/** Mutating buyer endpoints must reject suspended accounts with HTTP 403 account_suspended. */
export async function requireActiveClerkBuyer(req: NextRequest) {
  const authRes = await requireClerkBuyer(req);
  if (!authRes.ok) return authRes;
  if (authRes.effectiveStatus === "suspended") {
    return { ok: false as const, response: suspendedMutationResponse(authRes.user, buyerRequestLocale(req)) };
  }
  return authRes;
}

/** Lightweight mutating guard: allows only active buyers (rejects suspended with 403). */
export async function requireActiveClerkBuyerId(req: NextRequest) {
  const authRes = await requireClerkBuyerId(req);
  if (!authRes.ok) return authRes;
  if (authRes.effectiveStatus === "suspended") {
    return { ok: false as const, response: suspendedMutationResponse(authRes.user, buyerRequestLocale(req)) };
  }
  return authRes;
}

/** Best-effort optional buyer ID for guest-compatible checkouts. Never throws or blocks guests. */
export async function getOptionalClerkBuyerId(req?: NextRequest): Promise<string | null> {
  if (!isBuyerAccountEnabled()) return null;
  const hostOnly = requestHostOnly(req);
  if (req && isBuyerSubdomainHost(hostOnly)) {
    try {
      const bridge = await verifyBuyerBridgeCookie(req);
      if (!bridge) return null;
      const db = createDatabaseAccess();
      if (db.d1) {
        const row = await db.queryFirst(
          "SELECT id, account_status, suspended_until, deleted_at, session_epoch FROM buyer_users WHERE id=?",
          bridge.uid,
        );
        if (!row?.id) return null;
        if (bridge.ep !== undefined && Number(row.session_epoch ?? 1) !== bridge.ep) return null;
        const eff = resolveEffectiveBuyerStatus({
          deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
          account_status: (row.account_status ? String(row.account_status) : "active") as BuyerUserRecord["account_status"],
          suspended_until: row.suspended_until == null ? null : String(row.suspended_until),
        });
        return eff === "deleted" || eff === "deactivated" || eff === "banned" ? null : String(row.id);
      }
      return bridge.uid;
    } catch {
      return null;
    }
  }
  if (!isClerkConfigured()) return null;
  try {
    const { userId } = await auth();
    if (!userId) return null;
    const db = createDatabaseAccess();
    if (db.d1) {
      const row = await db.queryFirst(
        "SELECT id, account_status, suspended_until, deleted_at FROM buyer_users WHERE id=?",
        userId,
      );
      if (row) {
        const eff = resolveEffectiveBuyerStatus({
          deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
          account_status: (row.account_status ? String(row.account_status) : "active") as BuyerUserRecord["account_status"],
          suspended_until: row.suspended_until == null ? null : String(row.suspended_until),
        });
        if (eff === "deleted" || eff === "deactivated" || eff === "banned") return null;
      }
    }
    return userId;
  } catch {
    return null;
  }
}
