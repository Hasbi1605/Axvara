"use client";

import { useCallback, useEffect, useState } from "react";
import { SITE } from "@/lib/site";

export type MemberNavUser = {
  id: string;
  name: string;
  email: string;
  whatsapp: string;
  initials: string;
  imageUrl: string | null;
  avatarUrl: string | null;
  hasPin: boolean;
};

export type MemberNavSession =
  | { status: "guest"; user: null; shopping: 0; affiliate: 0; hasPin: false }
  | { status: "loading"; user: null; shopping: 0; affiliate: 0; hasPin: false }
  | { status: "member"; user: MemberNavUser; shopping: number; affiliate: number; hasPin: boolean };

const GUEST_STATE: MemberNavSession = {
  status: "guest",
  user: null,
  shopping: 0,
  affiliate: 0,
  hasPin: false,
};

const LOADING_STATE: MemberNavSession = {
  status: "loading",
  user: null,
  shopping: 0,
  affiliate: 0,
  hasPin: false,
};

const CACHE_TTL_MS = 20_000;
const REFRESH_EVENT = "axvara:member-session-refresh";

type CachedEntry = {
  at: number;
  data: MemberNavSession;
};

type FetchResult = {
  session: MemberNavSession;
  retryable: boolean;
};

let cache: CachedEntry | null = null;
let inflight: Promise<FetchResult> | null = null;

export function clearMemberNavSessionCache() {
  cache = null;
  inflight = null;
}

export function notifyMemberNavSessionChanged() {
  clearMemberNavSessionCache();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(REFRESH_EVENT));
  }
}

export function isCrossSubdomainHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = (window.location.hostname || "").toLowerCase();
  if (!host || host === "axvara.tech" || host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
    return false;
  }
  return host.endsWith(".axvara.tech") || host.endsWith(".pages.dev");
}

function isUnsupportedAccountHost(): boolean {
  if (typeof window === "undefined") return false;
  const host = (window.location.hostname || "").toLowerCase();
  if (!host) return false;
  return host.endsWith(".pages.dev") || host === "www.axvara.tech";
}

export function buildBuyerPortalHref(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return isCrossSubdomainHost() ? `${SITE.webUrl}${normalized}` : normalized;
}

export function hasBuyerSessionHint(): boolean {
  if (typeof document === "undefined") return false;
  try {
    if (/(?:^|;\s*)axv_buyer_hint=1(?:;|$)/.test(document.cookie)) return true;
    if (/(?:^|;\s*)__client_uat=[1-9]\d*/.test(document.cookie)) return true;
    if (/(?:^|;\s*)__session(?:_[A-Za-z0-9_-]+)?=[^;\s]+/.test(document.cookie)) return true;
    if (sessionStorage.getItem("axv_auth_handoff")) return true;
    return Boolean(sessionStorage.getItem("axvara-console-profile"));
  } catch {
    return false;
  }
}

function makeInitials(name: string, email: string): string {
  const source = (name || email || "A").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function isUnauthorizedStatus(status: number): boolean {
  return status === 401 || status === 403;
}

function clearStoredProfileHint() {
  try {
    sessionStorage.removeItem("axvara-console-profile");
    sessionStorage.removeItem("axv_auth_handoff");
  } catch {
    // ignore storage errors
  }
}

async function fetchMemberSession(force = false): Promise<FetchResult> {
  const now = Date.now();
  if (!force && cache && now - cache.at < CACHE_TTL_MS) {
    return { session: cache.data, retryable: false };
  }
  if (!force && inflight) {
    return inflight;
  }
  const job = (async (): Promise<FetchResult> => {
    const priorMember = cache?.data.status === "member" ? cache.data : null;
    try {
      const [sRes, wRes] = await Promise.all([
        fetch("/api/account/session", { cache: "no-store", credentials: "same-origin" }),
        fetch("/api/account/wallet", { cache: "no-store", credentials: "same-origin" }),
      ]);

      if (isUnauthorizedStatus(sRes.status) || isUnauthorizedStatus(wRes.status)) {
        clearStoredProfileHint();
        cache = { at: Date.now(), data: GUEST_STATE };
        return { session: GUEST_STATE, retryable: false };
      }

      if (!sRes.ok) {
        // Transient server/network issue: do NOT poison the cache with GUEST_STATE for 20s.
        return {
          session: priorMember ?? GUEST_STATE,
          retryable: !priorMember,
        };
      }

      const sJson = (await sRes.json().catch(() => null)) as {
        user?: {
          id?: string;
          name?: string;
          email?: string;
          whatsapp?: string;
          initials?: string;
          imageUrl?: string | null;
          avatarUrl?: string | null;
          hasPin?: boolean;
        };
      } | null;

      if (!sJson?.user) {
        return {
          session: priorMember ?? GUEST_STATE,
          retryable: !priorMember,
        };
      }

      const wJson = wRes.ok
        ? ((await wRes.json().catch(() => null)) as {
            shopping?: number;
            affiliate?: number;
          } | null)
        : null;

      const name = String(sJson.user.name ?? "").trim();
      const email = String(sJson.user.email ?? "").trim();
      const rawImage = sJson.user.imageUrl ?? sJson.user.avatarUrl ?? null;
      const resolvedImage = typeof rawImage === "string" && rawImage.trim() ? rawImage.trim() : null;
      const walletValid = typeof wJson?.shopping === "number";

      const member: MemberNavSession = {
        status: "member",
        user: {
          id: String(sJson.user.id ?? ""),
          name: name || email.split("@")[0] || "Member",
          email,
          whatsapp: String(sJson.user.whatsapp ?? "").trim(),
          initials: String(sJson.user.initials ?? "").trim() || makeInitials(name, email),
          imageUrl: resolvedImage,
          avatarUrl: resolvedImage,
          hasPin: Boolean(sJson.user.hasPin),
        },
        shopping: walletValid ? Number(wJson?.shopping ?? 0) : (priorMember?.shopping ?? 0),
        affiliate:
          walletValid && typeof wJson?.affiliate === "number"
            ? wJson.affiliate
            : (priorMember?.affiliate ?? 0),
        hasPin: Boolean(sJson.user.hasPin),
      };

      if (walletValid) {
        cache = { at: Date.now(), data: member };
        return { session: member, retryable: false };
      }

      // Session verified even though /wallet failed transiently: keep member UI active and let next navigation re-sync wallet.
      cache = { at: Date.now() - (CACHE_TTL_MS - 3_000), data: member };
      return { session: member, retryable: false };
    } catch {
      return {
        session: priorMember ?? GUEST_STATE,
        retryable: !priorMember,
      };
    } finally {
      inflight = null;
    }
  })();
  inflight = job;
  return job;
}

export function formatHeaderBalance(amount: number, locale: "id" | "en" = "id"): string {
  const safe = Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 0;
  return `Rp${safe.toLocaleString(locale === "en" ? "en-US" : "id-ID")}`;
}

export function useMemberNavSession(enabled: boolean): MemberNavSession & { refresh: () => void } {
  const [state, setState] = useState<MemberNavSession>(GUEST_STATE);

  const load = useCallback(
    (force = false, allowRetry = true) => {
      if (!enabled || isUnsupportedAccountHost() || !hasBuyerSessionHint()) {
        setState(GUEST_STATE);
        return;
      }
      if (!cache) {
        setState(LOADING_STATE);
      } else if (!force && Date.now() - cache.at < CACHE_TTL_MS) {
        setState(cache.data);
      }
      let active = true;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      void fetchMemberSession(force).then((result) => {
        if (!active) return;
        setState(result.session);
        if (allowRetry && result.retryable && hasBuyerSessionHint()) {
          retryTimer = setTimeout(() => {
            if (!active || !hasBuyerSessionHint()) return;
            void fetchMemberSession(true).then((retried) => {
              if (active) setState(retried.session);
            });
          }, 1200);
        }
      });
      return () => {
        active = false;
        if (retryTimer) clearTimeout(retryTimer);
      };
    },
    [enabled],
  );

  useEffect(() => {
    const cleanup = load(false);
    if (!enabled || isUnsupportedAccountHost()) return cleanup;
    let extraCleanup: (() => void) | undefined;
    const onRefresh = () => {
      extraCleanup?.();
      extraCleanup = load(true, true);
    };
    const onWake = () => {
      if (document.visibilityState && document.visibilityState !== "visible") return;
      if (hasBuyerSessionHint()) {
        extraCleanup?.();
        extraCleanup = load(true, false);
      }
    };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      cleanup?.();
      extraCleanup?.();
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("pageshow", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [enabled, load]);

  const refresh = useCallback(() => {
    void load(true);
  }, [load]);

  return { ...state, refresh };
}
