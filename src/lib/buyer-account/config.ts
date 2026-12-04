export const BUYER_REFERRAL_COOKIE = "axvara_ref";

export const LOCKOUT_MS = 15 * 60_000;
export const MAX_PIN_FAILURES = 5;

export function isBuyerAccountEnabled(): boolean {
  if (process.env.NODE_ENV === "production") {
    return process.env.BUYER_ACCOUNT_ENABLED === "true";
  }
  return process.env.BUYER_ACCOUNT_ENABLED !== "false";
}

export function getClerkPublishableKey(): string | undefined {
  const runtimeEnv = process.env as Record<string, string | undefined>;
  const dynamic =
    runtimeEnv["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"]?.trim() ||
    runtimeEnv["CLERK_PUBLISHABLE_KEY"]?.trim();
  return dynamic || process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim() || undefined;
}

export function getClerkSecretKey(): string | undefined {
  const runtimeEnv = process.env as Record<string, string | undefined>;
  return runtimeEnv["CLERK_SECRET_KEY"]?.trim() || process.env.CLERK_SECRET_KEY?.trim() || undefined;
}

export function isClerkConfigured(): boolean {
  return Boolean(getClerkPublishableKey() && getClerkSecretKey());
}

/** Decode Clerk publishable key (`pk_test_...` / `pk_live_...`) into its Frontend API origin for strict CSP. */
export function getClerkFrontendApiOrigin(
  publishableKey = getClerkPublishableKey(),
): string | null {
  const key = publishableKey?.trim();
  if (!key) return null;
  const match = key.match(/^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/);
  if (!match) return null;
  try {
    const b64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const decoded = atob(padded).replace(/\$+$/, "").trim().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(decoded) || !decoded.includes(".")) return null;
    return `https://${decoded}`;
  } catch {
    return null;
  }
}

const SAFE_BUYER_REDIRECT_PREFIXES = [
  "/akun",
  "/checkout",
  "/produk",
  "/lacak-pesanan",
  "/games",
  "/pedia",
] as const;

export function safeBuyerRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/akun";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return "/akun";
  }
  try {
    const parsed = new URL(trimmed, "https://axvara.internal");
    if (parsed.origin !== "https://axvara.internal") return "/akun";
    const pathname = parsed.pathname;
    const allowed =
      pathname === "/" ||
      SAFE_BUYER_REDIRECT_PREFIXES.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      );
    if (!allowed) {
      return "/akun";
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "/akun";
  }
}

export function sanitizeReferralCode(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
  return cleaned.length >= 2 ? cleaned : null;
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function buildHttpOnlyCookie(
  name: string,
  value: string,
  maxAgeSec: number,
  isSecure: boolean,
): string {
  const secure = isSecure || process.env.NODE_ENV === "production";
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildReferralCookie(code: string, isSecure: boolean): string {
  return buildHttpOnlyCookie(BUYER_REFERRAL_COOKIE, code, 24 * 60 * 60, isSecure);
}

export function expireCookie(name: string, isSecure: boolean): string {
  return buildHttpOnlyCookie(name, "", 0, isSecure);
}
