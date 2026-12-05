import { NextResponse, type NextFetchEvent, type NextMiddleware, type NextRequest } from "next/server";
import { clerkMiddleware } from "@clerk/nextjs/server";
import { isSecureForRequest } from "@/lib/auth";
import { LOCALE_COOKIE, preferenceCookie } from "@/lib/i18n/locale";
import {
  buildReferralCookie,
  getClerkFrontendApiOrigin,
  getClerkPublishableKey,
  isBuyerAccountEnabled,
  isClerkConfigured,
  safeBuyerRedirectPath,
  sanitizeReferralCode,
} from "@/lib/buyer-account/config";

const PEDIA_HOST = (process.env.PEDIA_HOST || "pedia.axvara.tech").toLowerCase();
const GAMES_HOST = (process.env.GAMES_HOST || "games.axvara.tech").toLowerCase();

let cachedClerkMiddleware: NextMiddleware | null = null;

function buildPublicUrl(req: NextRequest, pathname: string, search = ""): URL {
  const rawHost =
    req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim() ||
    req.nextUrl.host;
  const hostOnly = rawHost.toLowerCase().split(":")[0];
  const isLoopback = hostOnly === "localhost" || hostOnly === "127.0.0.1" || hostOnly === "[::1]";
  const fwdProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto =
    fwdProto === "https" || fwdProto === "http"
      ? `${fwdProto}:`
      : !isLoopback && process.env.NODE_ENV === "production"
        ? "https:"
        : req.nextUrl.protocol || "http:";
  const url = new URL(`${proto}//${rawHost}`);
  url.pathname = pathname;
  url.search = search;
  return url;
}

function getBuyerClerkMiddleware(): NextMiddleware {
  if (!cachedClerkMiddleware) {
    cachedClerkMiddleware = clerkMiddleware(
      async (auth, request) => {
        const p = request.nextUrl.pathname;
        if (
          p.startsWith("/api/") &&
          ["POST", "PUT", "PATCH", "DELETE"].includes(request.method)
        ) {
          const origin = request.headers.get("origin");
          const h = request.headers.get("host");
          const fetchSite = request.headers.get("sec-fetch-site");
          if (process.env.NODE_ENV === "production" && !origin && !fetchSite) {
            return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
          }
          if (origin && h) {
            try {
              const parsedOrigin = new URL(origin);
              if (parsedOrigin.host !== h || (process.env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:")) {
                return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
              }
            } catch {
              return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
            }
          }
          if (fetchSite && !["same-origin", "none"].includes(fetchSite)) {
            return NextResponse.json({ error: "Cross-site request blocked" }, { status: 403 });
          }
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

export async function middleware(req: NextRequest, event?: NextFetchEvent) {
  return securityHeaders(await routeRequest(req, event), req);
}

async function routeRequest(req: NextRequest, event?: NextFetchEvent) {
  const host = (req.headers.get("host") || req.nextUrl.hostname || "").toLowerCase().split(":")[0] || "";
  const path = req.nextUrl.pathname;
  if (process.env.NODE_ENV === "production" && (path === "/admin" || path.startsWith("/admin/")) && host !== "axvara.tech") {
    const url = new URL("https://axvara.tech/admin");
    url.search = req.nextUrl.search;
    return NextResponse.redirect(url, 307);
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
      host !== "axvara.tech" &&
      (host === GAMES_HOST || host === PEDIA_HOST || host.endsWith(".axvara.tech") || host.endsWith(".pages.dev"));
    if (process.env.NODE_ENV === "production" && isNonApexAxvaraHost) {
      if (isAccountApi) {
        return NextResponse.json({ error: "not_found" }, { status: 404 });
      }
      const apexUrl = new URL(`https://axvara.tech${path}`);
      apexUrl.search = req.nextUrl.search;
      apexUrl.searchParams.delete("sign_in_force_redirect_url");
      apexUrl.searchParams.delete("sign_up_force_redirect_url");
      const res = NextResponse.redirect(apexUrl, 307);
      res.headers.set("Cache-Control", "no-store");
      return res;
    }
    if (isReferralRedirect) {
      return NextResponse.next();
    }
    // Strip untrusted Clerk force-redirect query parameters on /masuk and /daftar.
    if (
      isAccountAuthPage &&
      req.method === "GET" &&
      (req.nextUrl.searchParams.has("sign_in_force_redirect_url") ||
        req.nextUrl.searchParams.has("sign_up_force_redirect_url"))
    ) {
      const clean = buildPublicUrl(req, path, req.nextUrl.search);
      clean.searchParams.delete("sign_in_force_redirect_url");
      clean.searchParams.delete("sign_up_force_redirect_url");
      const res = NextResponse.redirect(clean, 307);
      res.headers.set("Cache-Control", "no-store");
      return res;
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
      return mwRes;
    }
    return NextResponse.next();
  }

  const gamesPath = path === "/games" || path.startsWith("/games/");
  if (host !== GAMES_HOST && gamesPath && host !== "localhost" && !host.startsWith("127.")) {
    const url = req.nextUrl.clone();
    url.protocol = "https:";
    url.host = GAMES_HOST;
    url.pathname = path.replace(/^\/games(?=\/|$)/, "").replace(/\/$/, "") || "/";
    return NextResponse.redirect(url, 308);
  }
  const gamesShared = ["/api", "/_next", "/brand", "/icons", "/og", "/r2", "/mcp", "/admin"]
    .some(prefix => path === prefix || path.startsWith(`${prefix}/`));
  const gamesAsset = /\.[a-z0-9]+$/i.test(path) && path !== "/sitemap.xml" && path !== "/robots.txt";
  if (host === GAMES_HOST && !isAsset && !gamesShared && !gamesAsset && !gamesPath) {
    const url = req.nextUrl.clone();
    url.pathname = path === "/" ? "/games" : `/games${path}`;
    return NextResponse.rewrite(url);
  }

  // PEDIA (2026-10-07, PEDIA-PRD §9.2): pedia.axvara.tech → rewrite /pedia/*.
  // axvara.tech/pedia/* → 308 ke subdomain (satu URL kanonis).
  if (host === PEDIA_HOST && process.env.PEDIA_ENABLED === "true" && !isAsset && !path.startsWith("/pedia")) {
    const url = req.nextUrl.clone();
    url.pathname = path === "/" ? "/pedia" : `/pedia${path}`;
    return NextResponse.rewrite(url);
  }
  if (host !== PEDIA_HOST && (path === "/pedia" || path.startsWith("/pedia/"))) {
    // Dev lokal (127.0.0.1/localhost): buka langsung tanpa redirect.
    if (host.startsWith("127.") || host === "localhost") {
      return NextResponse.next();
    }
    const url = req.nextUrl.clone();
    url.protocol = "https:";
    url.host = PEDIA_HOST;
    // `/pedia/p/x` → `/p/x` (dulu menghasilkan `//p/x`).
    url.pathname = path.replace(/^\/pedia(?=\/|$)/, "").replace(/\/$/, "") || "/";
    return NextResponse.redirect(url, 308);
  }

  // API requests are excluded from the page rewrite above.
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && path.startsWith("/api/")) {
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    if (origin && host) {
      try {
        if (new URL(origin).host !== host) return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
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
  // 2026-11-12: katalog Games SK memakai gambar produk supplier yang lolos
  // allowlist server. Izinkan HANYA path produk tersebut di CSP publik;
  // host/path lain tetap diblokir dan CSP admin tidak diubah.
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
      ? `default-src 'self'; script-src 'self' 'unsafe-inline'${devScriptEval} https://static.cloudflareinsights.com${clerkHostToken} https://challenges.cloudflare.com https://*.protect.clerk.com; style-src 'self' 'unsafe-inline'; img-src 'self' https://images.unsplash.com https://picsum.photos https://img.clerk.com data: blob:; font-src 'self' data:; connect-src 'self' https://cloudflareinsights.com${clerkHostToken} https://*.protect.clerk.com https://clerk-telemetry.com; worker-src 'self' blob:; frame-src https://www.youtube-nocookie.com https://challenges.cloudflare.com https://*.protect.clerk.com${clerkHostToken}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'${clerkHostToken}`
      : `default-src 'self'; script-src 'self' 'unsafe-inline'${devScriptEval} https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' https://images.unsplash.com https://picsum.photos data: blob:; font-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; ${YOUTUBE_FRAME} frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;

  if (!res.headers.has("Content-Security-Policy")) res.headers.set("Content-Security-Policy", csp);
  if (isBuyerClerkRoute && clerkOrigin) {
    res.headers.append("Link", `<${clerkOrigin}>; rel=preconnect; crossorigin`);
  }
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  res.headers.set("X-DNS-Prefetch-Control", "off");

  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.svg|favicon.ico).*)"],
};
