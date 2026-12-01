// src/lib/telegram/group-promo/classify.ts — Peta respons proxy userbot
// (`POST /tgu/forward`, op group_forward) -> aksi tick. Murni, tanpa D1/jaringan.

import type { GroupPromoVariant } from "./config";

/** Ditolak karena grup melarang pratinjau/media/link: pindah ke varian teks (ID/EN). */
export const SWITCH_TO_TEXT_RPCS = new Set([
  "CHAT_SEND_WEBPAGE_FORBIDDEN",
  "CHAT_SEND_MEDIA_FORBIDDEN",
  "CHAT_SEND_PHOTOS_FORBIDDEN",
  "CHAT_SEND_INLINE_FORBIDDEN",
]);

/** Akun tidak bisa/boleh menulis di grup ini: nonaktifkan grup. */
export const DISABLE_GROUP_RPCS = new Set([
  "CHAT_WRITE_FORBIDDEN",
  "USER_BANNED_IN_CHANNEL",
  "CHANNEL_PRIVATE",
  "CHAT_ADMIN_REQUIRED",
  "USER_NOT_PARTICIPANT",
  "CHANNEL_INVALID",
  "CHAT_RESTRICTED",
  "CHAT_GUEST_SEND_FORBIDDEN",
  "CHAT_SEND_PLAIN_FORBIDDEN",
  // Grup berbayar (Stars per pesan) dan forum dengan topik umum tertutup (produksi 29 Nov 2026).
  "ALLOW_PAYMENT_REQUIRED",
  "TOPIC_CLOSED",
]);

export const GROUP_SOFT_FAIL_DISABLE_AT = 3;
/** `FLOOD` generik dengan tunggu <= ini = slow mode/tunda per grup, bukan jeda global. */
export const GROUP_FLOOD_SHORT_WAIT_SEC = 300;
export const GROUP_RETRY_503_SEC = 300;
export const GROUP_RETRY_PROXY_SEC = 900;

export type ForwardAction =
  | { kind: "sent"; messageId: string }
  | { kind: "switch_to_text"; rpc: string }
  | { kind: "slowmode"; retryAfter: number }
  | { kind: "flood_wait"; retryAfter: number }
  | { kind: "peer_flood" }
  | { kind: "disable_group"; reason: string }
  | { kind: "stars_balance_low"; rpc: string }
  | { kind: "soft_fail"; rpc: string }
  | { kind: "rate_limited"; retryAfter: number }
  | { kind: "group_paused"; retryAfter: number }
  | { kind: "forbidden_chat" }
  | { kind: "retry_later"; seconds: number; reason: string }
  | { kind: "failed"; reason: string }
  | { kind: "unknown"; reason: string };

export function textVariantFor(variant: GroupPromoVariant): GroupPromoVariant {
  return variant === "forward" ? "text" : variant === "en" ? "en_text" : variant;
}

const sanitizeRpc = (value: unknown): string =>
  typeof value === "string" ? value.toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 64) : "";

function retryAfterOf(body: Record<string, unknown> | null, fallback: number): number {
  const n = Number(body?.retryAfter);
  return Number.isFinite(n) && n > 0 ? Math.min(7 * 86_400, Math.ceil(n)) : fallback;
}

/**
 * Terjemahkan hasil fetch ke aksi. `status` = HTTP status proxy; `body` = JSON (atau null
 * bila tak terbaca). 502/timeout/tak terbaca = `unknown` (tidak pernah dicoba ulang otomatis).
 */
export function classifyGroupForwardResponse(
  status: number,
  body: unknown,
  variant: GroupPromoVariant,
): ForwardAction {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const errorCode = typeof data?.error === "string" ? data.error : "";
  if (status === 200) {
    const raw = data?.messageId;
    const id = typeof raw === "number" && Number.isInteger(raw) && raw > 0
      ? String(raw)
      : typeof raw === "string" && /^\d+$/.test(raw) ? raw : "";
    return id ? { kind: "sent", messageId: id } : { kind: "unknown", reason: "missing_message_id" };
  }
  if (status === 409) {
    const rpc = sanitizeRpc(data?.rpc);
    if (SWITCH_TO_TEXT_RPCS.has(rpc) && (variant === "forward" || variant === "en")) return { kind: "switch_to_text", rpc };
    if (rpc.startsWith("SLOWMODE_WAIT")) return { kind: "slowmode", retryAfter: retryAfterOf(data, 60) };
    // Userbot lama meneruskan nama generik gramjs "FLOOD" (slow mode grup ATAU flood wait akun):
    // tunggu singkat = coba lagi grup itu saja; tunggu panjang = jeda global.
    if (rpc === "FLOOD") {
      const wait = retryAfterOf(data, 60);
      return wait <= GROUP_FLOOD_SHORT_WAIT_SEC ? { kind: "slowmode", retryAfter: wait } : { kind: "flood_wait", retryAfter: wait };
    }
    if (rpc.startsWith("FLOOD_WAIT")) return { kind: "flood_wait", retryAfter: retryAfterOf(data, 60) };
    if (rpc === "PEER_FLOOD") return { kind: "peer_flood" };
    if (/BALANCE|STARS/.test(rpc)) return { kind: "stars_balance_low", rpc };
    if (DISABLE_GROUP_RPCS.has(rpc)) return { kind: "disable_group", reason: rpc };
    return { kind: "soft_fail", rpc: rpc || "telegram_rejected" };
  }
  if (status === 429) {
    const retryAfter = retryAfterOf(data, 60);
    return errorCode === "group_paused" ? { kind: "group_paused", retryAfter } : { kind: "rate_limited", retryAfter };
  }
  if (status === 403) return { kind: "forbidden_chat" };
  if (status === 503) return { kind: "retry_later", seconds: GROUP_RETRY_503_SEC, reason: "userbot_not_ready" };
  // Proxy/token/rute salah: pasti tidak ada yang diposting, coba lagi nanti.
  if (status === 401 || status === 404) return { kind: "retry_later", seconds: GROUP_RETRY_PROXY_SEC, reason: `proxy_${status}` };
  if (status === 400) return { kind: "failed", reason: "invalid_request" };
  return { kind: "unknown", reason: status === 502 ? "outcome_unknown" : `proxy_${status}` };
}

export type CheckAction =
  | { kind: "exists" }
  | { kind: "deleted" }
  | { kind: "error" };

export function classifyGroupCheckResponse(status: number, body: unknown): CheckAction {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (status !== 200 || !data || data.ok === false || typeof data.exists !== "boolean") return { kind: "error" };
  return data.exists ? { kind: "exists" } : { kind: "deleted" };
}
