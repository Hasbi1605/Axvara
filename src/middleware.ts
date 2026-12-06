import { NextResponse, type NextFetchEvent, type NextMiddleware, type NextRequest } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { isSecureForRequest } from "@/lib/auth";
import { LOCALE_COOKIE, preferenceCookie } from "@/lib/i18n/locale";
import {
  APEX_HOST,
  buildCanonicalBuyerUrl,
  buildReferralCookie,
  extractRequestHostname,
  getClerkFrontendApiOrigin,
  getClerkPublishableKey,
  getGamesHost,
  getPediaHost,
  isAllowedSubdomainAccountPath,
  isBuyerAccountEnabled,
  isClerkConfigured,
  isTrustedBuyerOriginHost,
  isTrustedForceRedirectUrl,
  safeBuyerRedirectPath,
  sanitizeReferralCode,
} from "@/lib/buyer-account/config";
import {
  appendBuyerBridgeCookies,
  BUYER_BRIDGE_COOKIE,
} from "@/lib/buyer-account/session-bridge";

let cachedClerkMiddleware: NextMiddleware | null = null;

function buildPublicUrl(req: NextRequest, pathname: string, search = ""): URL {
  return buildCanonicalBuyerUrl(req, pathname, search);
}

async function maybeRedirectApexToSubdomainWithBridge(
  req: NextRequest,
  event: NextFetchEvent | undefined,
  targetUrl: URL,
): Promise<NextResponse> {
  const host = extractRequestHostname(req.headers.get("host") || req.nextUrl.hostname);
  const cookieHeader = req.headers.get("cookie") || "";
  if (
    host === APEX_HOST &&
    isBuyerAccountEnabled() &&
    isClerkConfigured() &&
    cookieHeader.includes("__session") &&
    !cookieHeader.includes(`${BUYER_BRIDGE_COOKIE}=`)
  ) {
    let bridgedUserId: string | null = null;
    let bridgedEmail = "";
    const syntheticEvent =
      event ?? ({ waitUntil: () => {} } as unknown as NextFetchEvent);
    const probeMw = clerkMiddleware(
      async (authObj) => {
        const a = await authObj();
        bridgedUserId = a.userId;
        const claims = (a as { sessionClaims?: Record<string, unknown> | null }).sessionClaims;
        if (typeof claims?.email === "string") bridgedEmail = claims.email;
        return NextResponse.next();
      },
      () => ({
        publishableKey: getClerkPublishableKey(),
        signInUrl: "/masuk",
        signUpUrl: "/daftar",
      }),
    );
    try {
      await probeMw(req, syntheticEvent);
    } catch {
      // Ignore Clerk middleware probe failures when bridge fallback is not yet ready.
    }
    if (bridgedUserId) {
      const res = NextResponse.redirect(targetUrl, 307);
      res.headers.set("Cache-Control", "private, no-store");
      await appendBuyerBridgeCookies(res, {
        uid: bridgedUserId,
        email: bridgedEmail,
        host: APEX_HOST,
        isSecure: true,
      });
      return res;
    }
  }
  return NextResponse.redirect(targetUrl, 308);
}

function guardMutatingOrigin(request: NextRequest, allowTrustedSubdomainOrigin = false): NextResponse | null {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return null;
  const origin = request.headers.get("origin");
  const h = request.headers.get("host");
  const fetchSite = request.headers.get("sec-fetch-site");
  if (process.env.NODE_ENV === "production" && !origin && !fetchSite) {
    return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  }
  let trustedCrossSubdomain = false;
  if (origin && h) {
    try {
      const parsedOrigin = new URL(origin);
      const sameHost = parsedOrigin.host.toLowerCase() === h.toLowerCase();
      const trustedPair =
        allowTrustedSubdomainOrigin &&
        !sameHost &&
        parsedOrigin.port === "" &&
        isTrustedBuyerOriginHost(extractRequestHostname(parsedOrigin.host)) &&
        isTrustedBuyerOriginHost(extractRequestHostname(h));
      if (!sameHost && !trustedPair) {
        return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
      }
      if (process.env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:") {
        return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
      }
      trustedCrossSubdomain = trustedPair;
    } catch {
      return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
    }
  }
  const allowedSites = trustedCrossSubdomain ? ["same-origin", "same-site", "none"] : ["same-origin", "none"];
  if (fetchSite && !allowedSites.includes(fetchSite)) {
    return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
  }
  return null;
}

function getBuyerClerkMiddleware(): NextMiddleware {
  if (!cachedClerkMiddleware) {
    cachedClerkMiddleware = clerkMiddleware(
      async (auth, request) => {
        const p = request.nextUrl.pathname;
        if (p.startsWith("/api/")) {
          const blocked = guardMutatingOrigin(request, true);
          if (blocked) return blocked;
        }

        if (p === "/akun" || p.startsWith("/akun/")) {
          const { userId } = await auth();
          if (!userId) {
            const loginUrl = buildPublicUrl(request, "/masuk");
            loginUrl.searchParams.set(
              "redirect_url",
              safeBuyerRedirectPath(`${p}${request.nextUrl.search}`),
            );
            const res = NextResponse.redirect(loginUrl, 307);
            res.headers.set("Cache-Control", "no-store");
            return res;
          }
        }

        const res = NextResponse.next();
        if (p === "/daftar" || p.startsWith("/daftar/")) {
          const ref = sanitizeReferralCode(request.nextUrl.searchParams.get("ref"));
          if (ref) {
            res.headers.set("Set-Cookie", buildReferralCookie(ref, isSecureForRequest(request)));
          }
        }
        return res;
      },
      () => ({
        publishableKey: getClerkPublishableKey(),
        signInUrl: "/masuk",
        signUpUrl: "/daftar",
      }),
    );
  }
  return cachedClerkMiddleware;
}

function setMiddlewareRequestHeader(res: Response, key: string, value: string): void {
  const normalizedKey = key.trim().toLowerCase();
  const existing = res.headers.get("x-middleware-override-headers");
  const keys = new Set(
    existing
      ? existing
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      : [],
  );
  keys.add(normalizedKey);
  res.headers.set("x-middleware-override-headers", Array.from(keys).join(","));
  res.headers.set(`x-middleware-request-${normalizedKey}`, value);
}

export async function middleware(req: NextRequest, event?: NextFetchEvent) {
  return securityHeaders(await routeRequest(req, event), req);
}

async function routeRequest(req: NextRequest, event?: NextFetchEvent) {
  const gamesHost = getGamesHost();
  const pediaHost = getPediaHost();
  const host = extractRequestHostname(req.headers.get("host") || req.nextUrl.hostname);
  const path = req.nextUrl.pathname;

  if (process.env.NODE_ENV === "production" && (path === "/admin" || path.startsWith("/admin/")) && host !== APEX_HOST) {
    const url = new URL(`https://${APEX_HOST}${path}`);
    url.search = req.nextUrl.search;
    return NextResponse.redirect(url, 307);
  }

  // Fail-closed 404 for privileged/control endpoints on non-apex AXVARA subdomains (www, games, pedia).
  const isNonApexAxvaraSubdomain =
    Boolean(host) &&
    host !== APEX_HOST &&
    (host === gamesHost || host === pediaHost || host === "www.axvara.tech" || host.endsWith(`.${APEX_HOST}`));
  const isApexOnlyControlPath =
    path === "/api/admin" ||
    path.startsWith("/api/admin/") ||
    path === "/api/auth" ||
    path.startsWith("/api/auth/") ||
    path === "/api/agent" ||
    path.startsWith("/api/agent/") ||
    path === "/mcp" ||
    path.startsWith("/mcp/");
  if (isNonApexAxvaraSubdomain && isApexOnlyControlPath) {
    return NextResponse.json(
      { error: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const isAsset = path.startsWith("/api/") || path.startsWith("/_next/")
    || path.startsWith("/brand/") || path.startsWith("/icons/")
    || path.startsWith("/og/") || path === "/favicon.svg" || path === "/favicon.ico"
    || /\.(svg|png|jpg|jpeg|webp|ico|css|js|woff2?)$/.test(path);

  // Paid plan: Free-tier D1 daily-quota probe removed from middleware hot path.
  // Keep /maintenance outside Pedia/Games subdomain rewrites.
  if (path === "/maintenance") return NextResponse.next();

  // Buyer Console & Clerk auth fail-closed gate (before subdomain rewrites).
  const isAccountApi = path === "/api/account" || path.startsWith("/api/account/");
  const isAccountAuthPage =
    path === "/masuk" ||
    path.startsWith("/masuk/") ||
    path === "/daftar" ||
    path.startsWith("/daftar/");
  const isAccountConsolePage = path === "/akun" || path.startsWith("/akun/");
  const isReferralRedirect = path.startsWith("/r/");
  if (isAccountApi || isAccountAuthPage || isAccountConsolePage || isReferralRedirect) {
    if (!isBuyerAccountEnabled()) {
      return isAccountApi
        ? NextResponse.json({ error: "not_found" }, { status: 404 })
        : new NextResponse("Not Found", { status: 404 });
    }
    const isNonApexAxvaraHost =
      Boolean(host) &&
      host !== APEX_HOST &&
      (host === gamesHost || host === pediaHost || host.endsWith(`.${APEX_HOST}`) || host.endsWith(".pages.dev"));
    if (isNonApexAxvaraHost) {
      if (isAccountApi) {
        if (isAllowedSubdomainAccountPath(path, host)) {
          const blocked = guardMutatingOrigin(req, true);
          if (blocked) return blocked;
          return NextResponse.next();
        }
        return NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      if (process.env.NODE_ENV === "production" || host.endsWith(`.${APEX_HOST}`)) {
        const apexUrl = new URL(`https://${APEX_HOST}${path}`);
        apexUrl.search = req.nextUrl.search;
        const isSsoCallback =
          path === "/masuk/sso-callback" || path === "/daftar/sso-callback";
        for (const param of [
          "sign_in_force_redirect_url",
          "sign_up_force_redirect_url",
        ]) {
          const val = apexUrl.searchParams.get(param);
          if (val !== null && (!isSsoCallback || !isTrustedForceRedirectUrl(val))) {
            apexUrl.searchParams.delete(param);
          }
        }
        const res = NextResponse.redirect(apexUrl, 307);
        res.headers.set("Cache-Control", "no-store");
        return res;
      }
    }
    if (isReferralRedirect) {
      return NextResponse.next();
    }
    // Strip untrusted Clerk force-redirect query parameters on /masuk and /daftar,
    // while allowing verified same-ecosystem redirect targets on OAuth SSO callbacks.
    const isSsoCallback =
      path === "/masuk/sso-callback" || path === "/daftar/sso-callback";
    if (isAccountAuthPage && req.method === "GET") {
      const stripSignIn =
        req.nextUrl.searchParams.has("sign_in_force_redirect_url") &&
        (!isSsoCallback ||
          !isTrustedForceRedirectUrl(
            req.nextUrl.searchParams.get("sign_in_force_redirect_url"),
          ));
      const stripSignUp =
        req.nextUrl.searchParams.has("sign_up_force_redirect_url") &&
        (!isSsoCallback ||
          !isTrustedForceRedirectUrl(
            req.nextUrl.searchParams.get("sign_up_force_redirect_url"),
          ));
      if (stripSignIn || stripSignUp) {
        const clean = buildPublicUrl(req, path, req.nextUrl.search);
        if (stripSignIn) clean.searchParams.delete("sign_in_force_redirect_url");
        if (stripSignUp) clean.searchParams.delete("sign_up_force_redirect_url");
        const res = NextResponse.redirect(clean, 307);
        res.headers.set("Cache-Control", "no-store");
        return res;
      }
    }
    // A fresh browser starts in the bot's language, including the login redirect.
    // An explicit web preference wins. The hint is never part of account approval.
    if ((process.env.NODE_ENV !== "production" || isClerkConfigured()) && req.method === "GET" && path === "/akun/telegram" && req.nextUrl.searchParams.has("lang")) {
      const clean = buildPublicUrl(req, path, req.nextUrl.search);
      const hint = clean.searchParams.get("lang");
      clean.searchParams.delete("lang");
      const res = NextResponse.redirect(clean, 307);
      res.headers.set("Cache-Control", "no-store");
      const saved = req.cookies.get(LOCALE_COOKIE)?.value;
      if ((hint === "id" || hint === "en") && saved !== "id" && saved !== "en") {
        res.headers.append("Set-Cookie", preferenceCookie(LOCALE_COOKIE, hint, isSecureForRequest(req)));
      }
      return res;
    }
    if (!isClerkConfigured()) {
      if (process.env.NODE_ENV === "production") {
        return isAccountApi
          ? NextResponse.json({ error: "service_unavailable" }, { status: 503 })
          : new NextResponse("Service Unavailable", { status: 503 });
      }
      if (isAccountApi) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      }
      if (isAccountConsolePage) {
        const loginUrl = buildPublicUrl(req, "/masuk");
        loginUrl.searchParams.set(
          "redirect_url",
          safeBuyerRedirectPath(`${path}${req.nextUrl.search}`),
        );
        const res = NextResponse.redirect(loginUrl, 307);
        res.headers.set("Cache-Control", "no-store");
        return res;
      }
      return NextResponse.next();
    }
    const syntheticEvent =
      event ?? ({ waitUntil: () => {} } as unknown as NextFetchEvent);
    const mwRes = await getBuyerClerkMiddleware()(req, syntheticEvent);
      if (mwRes) {
        const rewrite = mwRes.headers.get("x-middleware-rewrite");
        if (rewrite && !mwRes.headers.has("location")) {
          try {
            const target = new URL(rewrite, req.url);
            if (target.pathname === path && target.search === req.nextUrl.search) {
              mwRes.headers.delete("x-middleware-rewrite");
              mwRes.headers.set("x-middleware-next", "1");
            }
          } catch {
            /* keep original header */
          }
        }
        if (!mwRes.headers.has("location") && mwRes.status < 300) {
          setMiddlewareRequestHeader(mwRes, "x-axv-pathname", path);
        }
        return mwRes;
      }
      const nextRes = NextResponse.next();
      setMiddlewareRequestHeader(nextRes, "x-axv-pathname", path);
      return nextRes;
  }

  const gamesPath = path === "/games" || path.startsWith("/games/");
  if (host !== gamesHost && gamesPath && host !== "localhost" && !host.startsWith("127.") && host !== "[::1]") {
    const url = req.nextUrl.clone();
    url.protocol = "https:";
    url.host = gamesHost;
    url.pathname = path.replace(/^\/games(?=\/|$)/, "").replace(/\/$/, "") || "/";
    return maybeRedirectApexToSubdomainWithBridge(req, event, url);
  }
  const gamesShared = ["/api", "/_next", "/brand", "/icons", "/og", "/r2", "/mcp", "/admin"]
    .some(prefix => path === prefix || path.startsWith(`${prefix}/`));
  const gamesAsset = /\.[a-z0-9]+$/i.test(path) && path !== "/sitemap.xml" && path !== "/robots.txt";
  if (host === gamesHost && !isAsset && !gamesShared && !gamesAsset && !gamesPath) {
    const url = req.nextUrl.clone();
    url.pathname = path === "/" ? "/games" : `/games${path}`;
    return NextResponse.rewrite(url);
  }

  // PEDIA (2026-10-07, PEDIA-PRD §9.2): pedia.axvara.tech → rewrite /pedia/*.
  // axvara.tech/pedia/* → 308 ke subdomain (satu URL kanonis).
  if (host === pediaHost && process.env.PEDIA_ENABLED === "true" && !isAsset && !path.startsWith("/pedia")) {
    const url = req.nextUrl.clone();
    url.pathname = path === "/" ? "/pedia" : `/pedia${path}`;
    return NextResponse.rewrite(url);
  }
  if (host !== pediaHost && (path === "/pedia" || path.startsWith("/pedia/"))) {
    // Dev lokal (127.0.0.1/localhost): buka langsung tanpa redirect.
    if (host.startsWith("127.") || host === "localhost" || host === "[::1]") {
      return NextResponse.next();
    }
    const url = req.nextUrl.clone();
    url.protocol = "https:";
    url.host = pediaHost;
    // `/pedia/p/x` → `/p/x` (dulu menghasilkan `//p/x`).
    url.pathname = path.replace(/^\/pedia(?=\/|$)/, "").replace(/\/$/, "") || "/";
    return maybeRedirectApexToSubdomainWithBridge(req, event, url);
  }

  // API requests are excluded from the page rewrite above.
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && path.startsWith("/api/")) {
    const origin = req.headers.get("origin");
    const hostHeader = req.headers.get("host");
    if (origin && hostHeader) {
      try {
        if (new URL(origin).host.toLowerCase() !== hostHeader.toLowerCase()) {
          return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
      }
    }
  }
  return NextResponse.next();
}

function securityHeaders(res: Response, req: NextRequest) {
  // Production stays strict. Next.js dev needs eval for webpack/React Refresh;
  // without this exception the client never hydrates on localhost.
  const devScriptEval = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  // F-04 fix: CSRF Origin validation for mutating requests
  // F-11 fix: removed blob: from admin img-src
  // 2026-10-03: frame-src youtube-nocookie untuk embed tutorial di /artikel
  // (player dirender server-only via <iframe>, bukan HTML mentah Markdown).
  const YOUTUBE_FRAME = "frame-src https://www.youtube-nocookie.com;";
  const pathname = req.nextUrl.pathname;
  const isAdmin = pathname.startsWith("/admin") || pathname.startsWith("/api/admin");
  const isBuyerClerkRoute =
    pathname === "/masuk" ||
    pathname.startsWith("/masuk/") ||
    pathname === "/daftar" ||
    pathname.startsWith("/daftar/") ||
    pathname === "/akun" ||
    pathname.startsWith("/akun/");
  const clerkOrigin = isBuyerClerkRoute ? getClerkFrontendApiOrigin() : null;
  const clerkHostToken = clerkOrigin ? ` ${clerkOrigin}` : "";
  const csp = isAdmin
    ? `default-src 'self'; script-src 'self' 'unsafe-inline'${devScriptEval}; style-src 'self' 'unsafe-inline'; img-src 'self' https://images.unsplash.com data:; font-src 'self' data:; connect-src 'self'; ${YOUTUBE_FRAME} frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
    : isBuyerClerkRoute
      ? `default-src 'self'; script-src 'self' 'unsafe-inline'${devScriptEval} https://static.cloudflareinsights.com${clerkHostToken} https://challenges.cloudflare.com https://*.protect.clerk.com; style-src 'self' 'unsafe-inline'; img-src 'self' https://images.unsplash.com https://picsum.photos https://img.clerk.com https://lh3.googleusercontent.com data: blob:; font-src 'self' data:; connect-src 'self' https://cloudflareinsights.com${clerkHostToken} https://*.protect.clerk.com https://clerk-telemetry.com; worker-src 'self' blob:; frame-src https://www.youtube-nocookie.com https://challenges.cloudflare.com https://*.protect.clerk.com${clerkHostToken}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'${clerkHostToken}`
      : `default-src 'self'; script-src 'self' 'unsafe-inline'${devScriptEval} https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' https://images.unsplash.com https://picsum.photos https://img.clerk.com https://lh3.googleusercontent.com data: blob:; font-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; ${YOUTUBE_FRAME} frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;

  if (!res.headers.has("Content-Security-Policy")) res.headers.set("Content-Security-Policy", csp);
  if (isBuyerClerkRoute && clerkOrigin) {
    res.headers.append("Link", `<${clerkOrigin}>; rel=preconnect; crossorigin`);
  }
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set(
    "Referrer-Policy",
    pathname === "/akun/telegram" || pathname.startsWith("/akun/telegram/")
      ? "no-referrer"
      : "strict-origin-when-cross-origin",
  );
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  res.headers.set("X-DNS-Prefetch-Control", "off");

  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.svg|favicon.ico).*)"],
};
