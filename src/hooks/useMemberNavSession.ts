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

const CACHE_TTL_MS = 20_000;
const REFRESH_EVENT = "axvara:member-session-refresh";

type CachedEntry = {
  at: number;
  data: MemberNavSession;
};

let cache: CachedEntry | null = null;
let inflight: Promise<MemberNavSession> | null = null;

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

async function fetchMemberSession(force = false): Promise<MemberNavSession> {
  const now = Date.now();
  if (!force && cache && now - cache.at < CACHE_TTL_MS) {
    return cache.data;
  }
  if (!force && inflight) {
    return inflight;
  }
  const job = (async (): Promise<MemberNavSession> => {
    try {
      const [sRes, wRes] = await Promise.all([
        fetch("/api/account/session", { cache: "no-store", credentials: "same-origin" }),
        fetch("/api/account/wallet", { cache: "no-store", credentials: "same-origin" }),
      ]);
      if (!sRes.ok || !wRes.ok) {
        if (sRes.status === 401 || wRes.status === 401) {
          try {
            sessionStorage.removeItem("axvara-console-profile");
          } catch {
            // ignore storage errors
          }
        }
        cache = { at: Date.now(), data: GUEST_STATE };
        return GUEST_STATE;
      }
      const [sJson, wJson] = await Promise.all([
        sRes.json().catch(() => null) as Promise<{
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
        } | null>,
        wRes.json().catch(() => null) as Promise<{
          shopping?: number;
          affiliate?: number;
        } | null>,
      ]);
      if (!sJson?.user || typeof wJson?.shopping !== "number") {
        cache = { at: Date.now(), data: GUEST_STATE };
        return GUEST_STATE;
      }
      const name = String(sJson.user.name ?? "").trim();
      const email = String(sJson.user.email ?? "").trim();
      const rawImage = sJson.user.imageUrl ?? sJson.user.avatarUrl ?? null;
      const resolvedImage = typeof rawImage === "string" && rawImage.trim() ? rawImage.trim() : null;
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
        shopping: wJson.shopping,
        affiliate: typeof wJson.affiliate === "number" ? wJson.affiliate : 0,
        hasPin: Boolean(sJson.user.hasPin),
      };
      cache = { at: Date.now(), data: member };
      return member;
    } catch {
      return GUEST_STATE;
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
    (force = false) => {
      if (!enabled || isUnsupportedAccountHost() || !hasBuyerSessionHint()) {
        setState(GUEST_STATE);
        return;
      }
      if (!cache) {
        setState({ status: "loading", user: null, shopping: 0, affiliate: 0, hasPin: false });
      }
      let active = true;
      void fetchMemberSession(force).then((next) => {
        if (active) setState(next);
      });
      return () => {
        active = false;
      };
    },
    [enabled],
  );

  useEffect(() => {
    const cleanup = load(false);
    if (!enabled || isUnsupportedAccountHost()) return cleanup;
    const onRefresh = () => {
      void load(true);
    };
    const onFocus = () => {
      if (hasBuyerSessionHint()) void load(true);
    };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener("focus", onFocus);
    return () => {
      cleanup?.();
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, load]);

  const refresh = useCallback(() => {
    void load(true);
  }, [load]);

  return { ...state, refresh };
}
