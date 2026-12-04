import { NextRequest, NextResponse } from "next/server";
import { auth, clerkClient, currentUser } from "@clerk/nextjs/server";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import { admitLogin } from "@/lib/login-guard";
import { checkRateLimit, type RateLimitScope } from "@/lib/rateLimit";
import { securitySubject } from "@/lib/security-events";
import {
  BUYER_REFERRAL_COOKIE,
  isBuyerAccountEnabled,
  isClerkConfigured,
  parseCookieValue,
  sanitizeReferralCode,
} from "./config";
import {
  BuyerProfileStore,
  getBuyerProfileStore,
  parseNotifPrefs,
  type BuyerNotifPrefs,
  type BuyerUserRecord,
} from "./store";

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
  imageUrl?: string;
  notifPrefs: BuyerNotifPrefs;
};

export type ClerkAccountFlags = {
  hasGoogle: boolean;
  hasPassword: boolean;
  totpEnabled: boolean;
  imageUrl?: string;
};

export function publicUserView(
  user: BuyerUserRecord,
  flags: ClerkAccountFlags = { hasGoogle: false, hasPassword: false, totpEnabled: false },
): BuyerPublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    whatsapp: user.whatsapp,
    referralCode: user.referral_code,
    referredByCode: user.referred_by_code,
    hasGoogle: flags.hasGoogle,
    hasPassword: flags.hasPassword,
    hasPin: Boolean(user.pin_hash),
    totpEnabled: flags.totpEnabled,
    ...(flags.imageUrl ? { imageUrl: flags.imageUrl } : {}),
    notifPrefs: parseNotifPrefs(user.notif_prefs_json),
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
): NextResponse | null {
  if (!isBuyerAccountEnabled()) {
    return jsonNoStore({ error: "not_found" }, 404);
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    if (origin && host) {
      try {
        if (new URL(origin).host !== host) {
          return jsonNoStore({ error: "cross_origin_blocked" }, 403);
        }
      } catch {
        return jsonNoStore({ error: "invalid_origin" }, 403);
      }
    }
    const fetchSite = req.headers.get("sec-fetch-site");
    if (fetchSite && !["same-origin", "none"].includes(fetchSite)) {
      return jsonNoStore({ error: "cross_site_blocked" }, 403);
    }
  }
  if (!checkRateLimit(req, scope)) {
    return NextResponse.json(
      { error: "Terlalu banyak permintaan. Coba lagi sebentar." },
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
): Promise<NextResponse | null> {
  if (!db.d1) return null;
  try {
    const hash = await securitySubject(`buyer-${domain}`, subject);
    const admission = await admitLogin(db, hash);
    if (!admission.allowed) {
      return NextResponse.json(
        {
          error: admission.unavailable
            ? "Layanan akun sedang tidak siap. Coba lagi sebentar."
            : "Terlalu banyak percobaan. Tunggu hingga 15 menit.",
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
    return jsonNoStore({ error: "Layanan akun sedang tidak siap. Coba lagi sebentar." }, 503);
  }
}

export async function requireClerkBuyer(req: NextRequest): Promise<
  | {
      ok: true;
      db: DatabaseAccess;
      store: BuyerProfileStore;
      user: BuyerUserRecord;
      sessionId: string;
      clearRefCookie: boolean;
      clerkFlags: ClerkAccountFlags;
    }
  | { ok: false; response: NextResponse }
> {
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
  try {
    const a = await auth();
    userId = a.userId;
    sessionId = a.sessionId;
  } catch {
    return { ok: false, response: jsonNoStore({ error: "unauthorized" }, 401) };
  }

  if (!userId) {
    return { ok: false, response: jsonNoStore({ error: "unauthorized" }, 401) };
  }

  const db = createDatabaseAccess();
  let store: BuyerProfileStore;
  try {
    store = getBuyerProfileStore(db);
  } catch {
    return {
      ok: false,
      response: jsonNoStore({ error: "Layanan akun sedang tidak tersedia." }, 503),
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
    return { ok: false, response: jsonNoStore({ error: "unauthorized" }, 401) };
  }

  const primaryEmail =
    clerkUser.emailAddresses?.find((e) => e.id === clerkUser.primaryEmailAddressId)?.emailAddress ??
    clerkUser.emailAddresses?.[0]?.emailAddress ??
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

  return {
    ok: true,
    db,
    store,
    user,
    sessionId: sessionId ?? "",
    clearRefCookie: Boolean(refCookie),
    clerkFlags,
  };
}
