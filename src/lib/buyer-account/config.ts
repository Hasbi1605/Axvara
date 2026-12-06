export const BUYER_REFERRAL_COOKIE = "axvara_ref";
export const APEX_HOST = "axvara.tech";

export const LOCKOUT_MS = 15 * 60_000;
export const MAX_PIN_FAILURES = 5;

export function getGamesHost(): string {
  return (process.env.GAMES_HOST || "games.axvara.tech").trim().toLowerCase();
}

export function getPediaHost(): string {
  return (process.env.PEDIA_HOST || "pedia.axvara.tech").trim().toLowerCase();
}

export function extractRequestHostname(rawHost: string | null | undefined): string {
  if (!rawHost) return "";
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    return close >= 0 ? trimmed.slice(0, close + 1) : "";
  }
  return trimmed.split(":")[0] || "";
}

export function isLoopbackHost(hostOnly: string): boolean {
  return (
    hostOnly === "localhost" ||
    hostOnly === "127.0.0.1" ||
    hostOnly === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostOnly)
  );
}

export function isBuyerSubdomainHost(hostOnly: string): boolean {
  return (
    Boolean(hostOnly) &&
    hostOnly !== APEX_HOST &&
    (hostOnly === getGamesHost() || hostOnly === getPediaHost())
  );
}

export function isTrustedBuyerOriginHost(hostOnly: string): boolean {
  return (
    hostOnly === APEX_HOST ||
    hostOnly === getGamesHost() ||
    hostOnly === getPediaHost()
  );
}

const SUBDOMAIN_COMMON_ACCOUNT_PATHS = new Set([
  "/api/account/session",
  "/api/account/logout",
  "/api/account/wallet",
  "/api/account/profile",
  "/api/account/orders",
]);

export function isAllowedSubdomainAccountPath(pathname: string, hostOnly: string): boolean {
  if (!isBuyerSubdomainHost(hostOnly)) return false;
  if (SUBDOMAIN_COMMON_ACCOUNT_PATHS.has(pathname)) return true;
  if (hostOnly === getGamesHost() && pathname === "/api/account/games/pay-wallet") return true;
  if (
    hostOnly === getPediaHost() &&
    (pathname === "/api/account/pedia/pay-wallet" ||
      pathname === "/api/account/orders/pedia-action" ||
      pathname === "/api/account/pedia-monitor" ||
      pathname === "/api/account/pedia-tickets" ||
      pathname === "/api/account/mcp-tokens")
  ) {
    return true;
  }
  return false;
}

/**
 * Construct a redirect URL strictly from an allowlisted Host or canonical apex,
 * never trusting client-controlled X-Forwarded-Host headers.
 */
export function buildCanonicalBuyerUrl(
  req: {
    headers: Headers;
    nextUrl?: { host: string; protocol: string };
    url: string;
  },
  pathname: string,
  search = "",
  options?: { forceApexInProd?: boolean },
): URL {
  const fallbackParsed = new URL(req.url);
  const candidateHost = (req.headers.get("host")?.trim() || req.nextUrl?.host || fallbackParsed.host).toLowerCase();
  const hostOnly = extractRequestHostname(candidateHost);
  const nextHost = (req.nextUrl?.host || fallbackParsed.host).toLowerCase();
  let origin = `https://${APEX_HOST}`;
  if (
    !options?.forceApexInProd &&
    isLoopbackHost(hostOnly) &&
    candidateHost === nextHost &&
    /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d{1,5})?$/.test(candidateHost)
  ) {
    const proto = req.nextUrl?.protocol === "https:" || fallbackParsed.protocol === "https:" ? "https:" : "http:";
    origin = `${proto}//${candidateHost}`;
  } else if (!options?.forceApexInProd && isTrustedBuyerOriginHost(hostOnly)) {
    origin = `https://${hostOnly}`;
  }

  const target = new URL(origin);
  target.pathname = pathname;
  target.search = search;
  return target;
}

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

const DISALLOWED_BUYER_REDIRECT_PATHS = ["/admin", "/api", "/mcp", "/masuk", "/daftar"] as const;

function isAllowedBuyerPathname(pathname: string): boolean {
  if (DISALLOWED_BUYER_REDIRECT_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return false;
  }
  return (
    pathname === "/" ||
    SAFE_BUYER_REDIRECT_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  );
}

/** Validate trusted Clerk OAuth force-redirect query values on `/masuk/sso-callback` & `/daftar/sso-callback`. */
export function isTrustedForceRedirectUrl(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const ext = new URL(trimmed);
      const extHost = extractRequestHostname(ext.host);
      const allowedHost =
        (isTrustedBuyerOriginHost(extHost) && ext.port === "" && ext.protocol === "https:") ||
        (process.env.NODE_ENV !== "production" && isLoopbackHost(extHost));
      if (!allowedHost) return false;
      return isAllowedBuyerPathname(ext.pathname);
    } catch {
      return false;
    }
  }
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  try {
    const parsed = new URL(trimmed, "https://axvara.internal");
    if (parsed.origin !== "https://axvara.internal") return false;
    return isAllowedBuyerPathname(parsed.pathname);
  } catch {
    return false;
  }
}

export function safeBuyerRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/akun";
  let trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return "/akun";
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const ext = new URL(trimmed);
      const extHost = extractRequestHostname(ext.host);
      if (ext.port !== "" || !isTrustedBuyerOriginHost(extHost)) {
        return "/akun";
      }
      if (
        DISALLOWED_BUYER_REDIRECT_PATHS.some(
          (p) => ext.pathname === p || ext.pathname.startsWith(`${p}/`),
        )
      ) {
        return "/akun";
      }
      if (extHost === getGamesHost()) {
        const sub =
          ext.pathname === "/" || ext.pathname === "/games"
            ? "/games"
            : ext.pathname.startsWith("/games/")
              ? ext.pathname
              : `/games${ext.pathname}`;
        trimmed = `${sub}${ext.search}`;
      } else if (extHost === getPediaHost()) {
        const sub =
          ext.pathname === "/" || ext.pathname === "/pedia"
            ? "/pedia"
            : ext.pathname.startsWith("/pedia/")
              ? ext.pathname
              : `/pedia${ext.pathname}`;
        trimmed = `${sub}${ext.search}`;
      } else {
        trimmed = `${ext.pathname}${ext.search}`;
      }
    } catch {
      return "/akun";
    }
  }

  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/akun";
  }
  try {
    const parsed = new URL(trimmed, "https://axvara.internal");
    if (parsed.origin !== "https://axvara.internal") return "/akun";
    if (!isAllowedBuyerPathname(parsed.pathname)) {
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
