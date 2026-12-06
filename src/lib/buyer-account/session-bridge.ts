import { constantTimeEqual } from "@/lib/security";
import {
  APEX_HOST,
  extractRequestHostname,
  getClerkSecretKey,
  parseCookieValue,
} from "./config";

export const BUYER_BRIDGE_COOKIE = "axv_buyer_s1";
export const BUYER_HINT_COOKIE = "axv_buyer_hint";
export const BUYER_BRIDGE_MAX_AGE_SEC = 7 * 24 * 60 * 60;

const BRIDGE_DOMAIN_PREFIX = "axvara:buyer-session-bridge:v1:";

export type BuyerBridgePayload = {
  v: 1;
  uid: string;
  email: string;
  iat: number;
  exp: number;
  ep?: number;
  imageUrl?: string;
};

function getBridgeSecret(): string | null {
  const runtimeEnv = process.env as Record<string, string | undefined>;
  const secret =
    runtimeEnv["BUYER_SESSION_BRIDGE_SECRET"]?.trim() ||
    getClerkSecretKey() ||
    runtimeEnv["ADMIN_JWT_SECRET"]?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV !== "production") {
    return "axvara-dev-only-buyer-session-bridge-secret";
  }
  return null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(segment: string): Uint8Array | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const b64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    if (bytesToBase64Url(out) !== segment) return null;
    return out;
  } catch {
    return null;
  }
}

async function hmacBase64Url(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return bytesToBase64Url(new Uint8Array(sig));
}

export function bridgeCookieDomain(rawHost: string | null | undefined): string | null {
  const hostOnly = extractRequestHostname(rawHost);
  if (!hostOnly) return null;
  if (hostOnly === APEX_HOST || hostOnly.endsWith(`.${APEX_HOST}`)) {
    return `.${APEX_HOST}`;
  }
  return null;
}

function serializeBridgeCookie(params: {
  name: string;
  value: string;
  maxAgeSec: number;
  httpOnly: boolean;
  isSecure: boolean;
  domain: string | null;
}): string {
  const secure =
    params.isSecure ||
    process.env.NODE_ENV === "production" ||
    params.domain === `.${APEX_HOST}`;
  const parts = [
    `${params.name}=${params.value ? encodeURIComponent(params.value) : ""}`,
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${params.maxAgeSec}`,
  ];
  if (params.domain) parts.push(`Domain=${params.domain}`);
  if (params.httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export async function signBuyerBridgeToken(params: {
  uid: string;
  email: string;
  imageUrl?: string;
  epoch?: number;
  nowMs?: number;
}): Promise<string | null> {
  const secret = getBridgeSecret();
  if (!secret || !params.uid) return null;
  const iat = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const exp = iat + BUYER_BRIDGE_MAX_AGE_SEC;
  const ep =
    typeof params.epoch === "number" && Number.isSafeInteger(params.epoch) && params.epoch >= 1
      ? params.epoch
      : undefined;
  const payload: BuyerBridgePayload = {
    v: 1,
    uid: params.uid,
    email: params.email.trim().toLowerCase(),
    iat,
    exp,
    ...(ep !== undefined ? { ep } : {}),
    ...(params.imageUrl && params.imageUrl.length <= 300 ? { imageUrl: params.imageUrl } : {}),
  };
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigB64 = await hmacBase64Url(secret, `${BRIDGE_DOMAIN_PREFIX}${payloadB64}`);
  return `${payloadB64}.${sigB64}`;
}

export async function verifyBuyerBridgeCookie(
  req: { headers: Headers },
  nowMs = Date.now(),
): Promise<BuyerBridgePayload | null> {
  const raw = parseCookieValue(req.headers.get("cookie"), BUYER_BRIDGE_COOKIE);
  if (!raw) return null;
  const secret = getBridgeSecret();
  if (!secret) return null;

  const dot = raw.indexOf(".");
  if (dot <= 0 || raw.indexOf(".", dot + 1) !== -1) return null;
  const payloadB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);
  if (!sigB64 || !/^[A-Za-z0-9_-]{43}$/.test(sigB64)) return null;

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) return null;

  const expectedSig = await hmacBase64Url(secret, `${BRIDGE_DOMAIN_PREFIX}${payloadB64}`);
  if (!constantTimeEqual(sigB64, expectedSig)) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<BuyerBridgePayload>;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      parsed?.v !== 1 ||
      typeof parsed.uid !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(parsed.uid) ||
      typeof parsed.email !== "string" ||
      parsed.email.length > 254 ||
      typeof parsed.iat !== "number" ||
      !Number.isSafeInteger(parsed.iat) ||
      typeof parsed.exp !== "number" ||
      !Number.isSafeInteger(parsed.exp) ||
      parsed.exp <= nowSec ||
      parsed.exp > parsed.iat + BUYER_BRIDGE_MAX_AGE_SEC + 60
    ) {
      return null;
    }
    return {
      v: 1,
      uid: parsed.uid,
      email: parsed.email,
      iat: parsed.iat,
      exp: parsed.exp,
      ...(typeof parsed.ep === "number" && Number.isSafeInteger(parsed.ep) && parsed.ep >= 1
        ? { ep: parsed.ep }
        : {}),
      ...(typeof parsed.imageUrl === "string" && parsed.imageUrl.length <= 300
        ? { imageUrl: parsed.imageUrl }
        : {}),
    };
  } catch {
    return null;
  }
}

export async function appendBuyerBridgeCookies(
  res: { headers: Headers },
  params: {
    uid: string;
    email: string;
    imageUrl?: string;
    epoch?: number;
    host: string | null;
    isSecure: boolean;
    nowMs?: number;
  },
): Promise<boolean> {
  const token = await signBuyerBridgeToken({
    uid: params.uid,
    email: params.email,
    imageUrl: params.imageUrl,
    epoch: params.epoch,
    nowMs: params.nowMs,
  });
  if (!token) return false;
  const domain = bridgeCookieDomain(params.host);
  res.headers.append(
    "Set-Cookie",
    serializeBridgeCookie({
      name: BUYER_BRIDGE_COOKIE,
      value: token,
      maxAgeSec: BUYER_BRIDGE_MAX_AGE_SEC,
      httpOnly: true,
      isSecure: params.isSecure,
      domain,
    }),
  );
  res.headers.append(
    "Set-Cookie",
    serializeBridgeCookie({
      name: BUYER_HINT_COOKIE,
      value: "1",
      maxAgeSec: BUYER_BRIDGE_MAX_AGE_SEC,
      httpOnly: false,
      isSecure: params.isSecure,
      domain,
    }),
  );
  return true;
}

export function clearBuyerBridgeCookies(
  res: { headers: Headers },
  params: { host: string | null; isSecure: boolean },
): void {
  const domain = bridgeCookieDomain(params.host);
  res.headers.append(
    "Set-Cookie",
    serializeBridgeCookie({
      name: BUYER_BRIDGE_COOKIE,
      value: "",
      maxAgeSec: 0,
      httpOnly: true,
      isSecure: params.isSecure,
      domain,
    }),
  );
  res.headers.append(
    "Set-Cookie",
    serializeBridgeCookie({
      name: BUYER_HINT_COOKIE,
      value: "",
      maxAgeSec: 0,
      httpOnly: false,
      isSecure: params.isSecure,
      domain,
    }),
  );
}

export function hasAnyBuyerBridgeCookie(cookieHeader: string | null): boolean {
  return Boolean(
    parseCookieValue(cookieHeader, BUYER_BRIDGE_COOKIE) ||
      parseCookieValue(cookieHeader, BUYER_HINT_COOKIE),
  );
}
