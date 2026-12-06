// src/lib/pedia/proxy.ts — Client Pages → VPS proxy `/indosmm/*` (PEDIA-PRD §9.1/9.4).
//
// Pages TIDAK PERNAH menyimpan API key supplier (D7). Semua panggilan
// memakai env EXISTING `WARUNG_REBAHAN_PROXY_URL` + `_TOKEN` (host & token
// proxy sama dengan WR/SK). Timeout dispatch 20 dtk (§9.4).

import { fetchWithTimeout } from "@/lib/fetch-timeout";

export const PEDIA_PROXY_TIMEOUT_MS = 20_000;
export const PEDIA_PROVIDERS = ["indosmm"] as const;
export type PediaProvider = typeof PEDIA_PROVIDERS[number];
export type PediaAction = "services" | "add" | "status" | "refill" | "refill_status" | "cancel" | "balance" | "ticket_create" | "service_description";
export function isPediaProvider(value: unknown): value is PediaProvider {
  return value === "indosmm";
}

function proxyBase(): string {
  return (process.env.WARUNG_REBAHAN_PROXY_URL || "").replace(/\/+$/, "");
}

function proxyToken(): string {
  return process.env.WARUNG_REBAHAN_PROXY_URL ? process.env.WARUNG_REBAHAN_PROXY_TOKEN || "" : "";
}

export function isPediaProxyConfigured(): boolean {
  return Boolean(proxyBase() && proxyToken());
}

export type PediaProxyResult<T> =
  | { ok: true; data: T; status: number; duplicate?: boolean }
  | { ok: false; kind: "timeout" | "http" | "unreadable" | "not_configured" | "api_error" | "invalid_provider" | "invalid_action"; status?: number; body?: unknown; supplierMessage?: string };

/** The optional fifth argument preserves existing injected callers' argument order. */
export type ProxyCaller = <T = unknown>(action: string, body?: Record<string, unknown>, timeoutMs?: number, idempotencyKey?: string, provider?: PediaProvider) => Promise<PediaProxyResult<T>>;

export const callPediaProvider: ProxyCaller = (action, body, timeoutMs, idempotencyKey, provider = "indosmm") =>
  callPediaProxy(provider, action as PediaAction, body, timeoutMs, idempotencyKey);

/** POST {proxy}/indosmm/:action. Body diteruskan; key disuntik di VPS.
 * `idempotencyKey` (order_code) dikirim sebagai header Idempotency-Key —
 * VPS mendedupe 24 jam (PD-31). */
export async function callPediaProxy<T = unknown>(
  provider: PediaProvider,
  action: PediaAction,
  body: Record<string, unknown> = {},
  timeoutMs = PEDIA_PROXY_TIMEOUT_MS,
  idempotencyKey?: string,
): Promise<PediaProxyResult<T>> {
  if (!isPediaProvider(provider)) return { ok: false, kind: "invalid_provider" };
  if (!["services", "add", "status", "refill", "refill_status", "cancel", "balance", "ticket_create", "service_description"].includes(action)) return { ok: false, kind: "invalid_action" };
  if (!isPediaProxyConfigured()) return { ok: false, kind: "not_configured" };
  const headers: Record<string, string> = {
    "content-type": "application/json", "x-proxy-token": proxyToken(),
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let res: Response;
  try {
    res = await fetchWithTimeout(`${proxyBase()}/indosmm/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }, timeoutMs);
  } catch {
    return { ok: false, kind: "timeout" };
  }
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    return { ok: false, kind: "unreadable", status: res.status, body: text.slice(0, 200) };
  }
  const ok2xx = res.status >= 200 && res.status < 300;
  const errMsg = json !== null && typeof json === "object" ? (json as Record<string, unknown>).error : undefined;
  if (!ok2xx || json === null || typeof json !== "object" || "error" in json) {
    // api_error HANYA untuk 2xx + {error:"..."}: penolakan bisnis supplier
    // (saldo kurang / quantity invalid) yang pasti belum membuat order. Non-2xx
    // (409/502/503/504) ambigu → "http", tidak pernah boleh diulang otomatis.
    if (ok2xx && typeof errMsg === "string" && errMsg) {
      return { ok: false, kind: "api_error", status: res.status, body: json, supplierMessage: errMsg.slice(0, 200) };
    }
    return {
      ok: false, kind: "http", status: res.status, body: json ?? text.slice(0, 200),
      ...(typeof errMsg === "string" && errMsg ? { supplierMessage: errMsg.slice(0, 200) } : {}),
    };
  }
  const duplicate = (json as Record<string, unknown>)?.duplicate === true;
  return { ok: true, data: json as T, status: res.status, duplicate };
}
