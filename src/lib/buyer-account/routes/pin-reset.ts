import type { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { constantTimeEqual } from "@/lib/security";
import { recordSecurityEvent, securitySubject } from "@/lib/security-events";
import {
  isForwardEmailConfigured,
  sendForwardEmail,
} from "@/lib/warung-rebahan/forward-sender";
import { getClerkSecretKey, MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";
import { isWeakPin } from "@/lib/buyer-account/store";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const OTP_EXPIRES_SEC = 600;
const OTP_COOLDOWN_SEC = 60;
const OTP_MAX_SEND_PER_WINDOW = 3;

const resetSchema = z.object({
  confirmEmail: z.string().trim().email().max(160),
  newPin: z.string().regex(/^\d{6}$/),
  otp: z.string().trim().max(16).optional(),
  challengeToken: z.string().trim().max(2048).optional(),
});

type PinResetChallengePayload = {
  v: 1;
  jti: string;
  uid: string;
  email: string;
  otpHash: string;
  exp: number;
};

const devConsumedNonces = new Set<string>();

function getPinResetSecret(): string | null {
  const runtimeEnv = process.env as Record<string, string | undefined>;
  const secret =
    getClerkSecretKey() ||
    runtimeEnv["ADMIN_JWT_SECRET"]?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV !== "production") {
    return "axvara-dev-only-buyer-pin-reset-secret";
  }
  return null;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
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

async function hmacBytes(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

function generateSixDigitOtp(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return String(buf[0] % 1_000_000).padStart(6, "0");
    }
  }
}

async function computeOtpHash(
  secret: string,
  jti: string,
  uid: string,
  email: string,
  otp: string,
): Promise<string> {
  return bytesToHex(
    await hmacBytes(secret, `axvara:buyer-pin-reset-otp:v1:${jti}:${uid}:${email}:${otp}`),
  );
}

async function issueChallengeToken(
  secret: string,
  payload: PinResetChallengePayload,
): Promise<string> {
  const payloadB64 = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigB64 = bytesToBase64Url(
    await hmacBytes(secret, `axvara:buyer-pin-reset-token:v1:${payloadB64}`),
  );
  return `${payloadB64}.${sigB64}`;
}

async function verifyChallengeToken(
  secret: string,
  rawToken: string,
  nowSec: number,
): Promise<PinResetChallengePayload | null> {
  const dot = rawToken.indexOf(".");
  if (dot <= 0 || rawToken.indexOf(".", dot + 1) !== -1) return null;
  const payloadB64 = rawToken.slice(0, dot);
  const sigB64 = rawToken.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(sigB64)) return null;

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) return null;

  const expectedSig = bytesToBase64Url(
    await hmacBytes(secret, `axvara:buyer-pin-reset-token:v1:${payloadB64}`),
  );
  if (!constantTimeEqual(sigB64, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(payloadBytes),
    ) as Partial<PinResetChallengePayload>;
    if (
      parsed?.v !== 1 ||
      typeof parsed.jti !== "string" ||
      !/^[a-f0-9]{32}$/.test(parsed.jti) ||
      typeof parsed.uid !== "string" ||
      !parsed.uid ||
      typeof parsed.email !== "string" ||
      !parsed.email ||
      typeof parsed.otpHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(parsed.otpHash) ||
      typeof parsed.exp !== "number" ||
      !Number.isSafeInteger(parsed.exp) ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return {
      v: 1,
      jti: parsed.jti,
      uid: parsed.uid,
      email: parsed.email,
      otpHash: parsed.otpHash,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function hasFreshClerkStepUp(
  sessionId: string,
  sessionClaims: Record<string, unknown> | null,
): boolean {
  if (!sessionId) return false;
  const fva = sessionClaims?.fva;
  if (Array.isArray(fva)) {
    return fva.some(
      (age) => typeof age === "number" && Number.isFinite(age) && age >= 0 && age <= 5,
    );
  }
  if (typeof fva === "number") {
    return Number.isFinite(fva) && fva >= 0 && fva <= 5;
  }
  return false;
}

async function verifyClerkSessionActive(userId: string, sessionId: string): Promise<"ok" | "invalid" | "unavailable"> {
  if (!sessionId) return "invalid";
  try {
    const client = await clerkClient();
    if (typeof client.sessions.getSession === "function") {
      const session = await client.sessions.getSession(sessionId);
      if (!session || session.userId !== userId || session.status !== "active") {
        return "invalid";
      }
    }
    return "ok";
  } catch {
    return "unavailable";
  }
}

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (auth.authSource !== "clerk" || !auth.sessionId) {
    return jsonNoStore(
      {
        ok: false,
        reason: "reauth_required",
        error: pickBuyerCopy(
          locale,
          "Masuk kembali di axvara.tech untuk mereset PIN Transaksi.",
          "Sign in directly on axvara.tech to reset your Transaction PIN.",
        ),
      },
      401,
    );
  }

  const secret = getPinResetSecret();
  if (!secret) {
    return jsonNoStore(
      {
        ok: false,
        reason: "service_unavailable",
        error: pickBuyerCopy(
          locale,
          "Layanan keamanan sedang tidak tersedia.",
          "Security service is temporarily unavailable.",
        ),
      },
      503,
    );
  }

  const accountEmail = auth.user.email.trim().toLowerCase();
  if (!accountEmail || accountEmail.endsWith(".invalid")) {
    return jsonNoStore(
      {
        ok: false,
        reason: "email_unverified",
        error: pickBuyerCopy(
          locale,
          "Akun Anda belum memiliki email terverifikasi.",
          "Your account does not have a verified email address.",
        ),
      },
      403,
    );
  }

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const rawBody =
    body.data && typeof body.data === "object" && !Array.isArray(body.data)
      ? (body.data as Record<string, unknown>)
      : null;

  if (rawBody?.action === "request_otp") {
    if (!isForwardEmailConfigured()) {
      return jsonNoStore(
        {
          ok: false,
          reason: "service_unavailable",
          error: pickBuyerCopy(
            locale,
            "Pengiriman kode verifikasi email sedang tidak tersedia.",
            "Verification email delivery is currently unavailable.",
          ),
        },
        503,
      );
    }

    const sessionState = await verifyClerkSessionActive(auth.userId, auth.sessionId);
    if (sessionState === "invalid") {
      return jsonNoStore({ ok: false, reason: "reauth_required" }, 401);
    }
    if (sessionState === "unavailable") {
      return jsonNoStore({ ok: false, reason: "service_unavailable" }, 503);
    }

    const limited = await admitBuyerAuthAttempt(
      auth.db,
      "pin-reset-otp",
      auth.userId,
      OTP_MAX_SEND_PER_WINDOW,
      locale,
    );
    if (limited) return limited;

    const otp = generateSixDigitOtp();
    const jti = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    const exp = Math.floor(Date.now() / 1000) + OTP_EXPIRES_SEC;
    const otpHash = await computeOtpHash(secret, jti, auth.user.id, accountEmail, otp);
    const challengeToken = await issueChallengeToken(secret, {
      v: 1,
      jti,
      uid: auth.user.id,
      email: accountEmail,
      otpHash,
      exp,
    });

    const subject =
      locale === "en"
        ? "AXVARA — Transaction PIN Reset Verification Code"
        : "AXVARA — Kode Verifikasi Reset PIN Transaksi";
    const text =
      locale === "en"
        ? `Your AXVARA Transaction PIN reset verification code is: ${otp}\n\nValid for 10 minutes. Never share this code with anyone.`
        : `Kode verifikasi untuk reset PIN Transaksi AXVARA Anda adalah: ${otp}\n\nBerlaku selama 10 menit. Jangan bagikan kode ini kepada siapa pun.`;
    const html =
      locale === "en"
        ? `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827"><p style="margin:0 0 12px;font-size:14px">Use the verification code below to reset your AXVARA Transaction PIN:</p><div style="font-size:28px;font-weight:700;letter-spacing:0.28em;padding:14px 18px;background:#f3f4f6;border-radius:10px;text-align:center">${otp}</div><p style="margin:14px 0 0;font-size:12px;color:#6b7280">Valid for 10 minutes. If you did not request this reset, ignore this email.</p></div>`
        : `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#111827"><p style="margin:0 0 12px;font-size:14px">Gunakan kode verifikasi berikut untuk mereset PIN Transaksi AXVARA Anda:</p><div style="font-size:28px;font-weight:700;letter-spacing:0.28em;padding:14px 18px;background:#f3f4f6;border-radius:10px;text-align:center">${otp}</div><p style="margin:14px 0 0;font-size:12px;color:#6b7280">Berlaku 10 menit. Abaikan email ini jika Anda tidak meminta reset PIN.</p></div>`;

    const sent = await sendForwardEmail({
      to: accountEmail,
      subject,
      html,
      text,
      timeoutMs: 12_000,
      idempotencyKey: `pin-reset-otp:${jti}`,
    });
    if (!sent.ok) {
      return jsonNoStore(
        {
          ok: false,
          reason: "service_unavailable",
          error: pickBuyerCopy(
            locale,
            "Gagal mengirim kode verifikasi ke email Anda. Coba lagi sebentar.",
            "Could not send verification code to your email. Please try again shortly.",
          ),
        },
        503,
      );
    }

    return jsonNoStore({
      ok: true,
      challengeToken,
      expiresInSeconds: OTP_EXPIRES_SEC,
      cooldownSeconds: OTP_COOLDOWN_SEC,
    });
  }

  const parsed = resetSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        ok: false,
        reason: "invalid_format",
        error: pickBuyerCopy(
          locale,
          "Data reset PIN tidak valid.",
          "Invalid PIN reset payload.",
        ),
      },
      400,
    );
  }

  if (parsed.data.confirmEmail.toLowerCase() !== accountEmail) {
    return jsonNoStore(
      {
        ok: false,
        reason: "email_mismatch",
        error: pickBuyerCopy(
          locale,
          "Email konfirmasi tidak cocok dengan email akun.",
          "Confirmation email does not match your account email.",
        ),
      },
      403,
    );
  }

  if (isWeakPin(parsed.data.newPin)) {
    return jsonNoStore(
      {
        ok: false,
        reason: "weak_pin",
        error: pickBuyerCopy(
          locale,
          "Gunakan kombinasi 6 angka yang tidak berurutan atau kembar.",
          "Choose a 6-digit PIN without repeated or sequential digits.",
        ),
      },
      400,
    );
  }

  const sessionState = await verifyClerkSessionActive(auth.userId, auth.sessionId);
  if (sessionState === "invalid") {
    return jsonNoStore({ ok: false, reason: "reauth_required" }, 401);
  }
  if (sessionState === "unavailable") {
    return jsonNoStore({ ok: false, reason: "service_unavailable" }, 503);
  }

  const hasOtpAttempt =
    parsed.data.otp !== undefined || parsed.data.challengeToken !== undefined;
  let stepUpVerified = false;
  let otpGuardId: string | null = null;

  if (hasOtpAttempt) {
    const verifyLimited = await admitBuyerAuthAttempt(
      auth.db,
      "pin-reset-verify",
      auth.userId,
      MAX_PIN_FAILURES,
      locale,
    );
    if (verifyLimited) return verifyLimited;

    const otpRaw = (parsed.data.otp ?? "").trim();
    const tokenRaw = (parsed.data.challengeToken ?? "").trim();
    const nowSec = Math.floor(Date.now() / 1000);
    if (!/^\d{6}$/.test(otpRaw) || !tokenRaw) {
      return jsonNoStore(
        {
          ok: false,
          reason: "otp_invalid",
          error: pickBuyerCopy(
            locale,
            "Kode verifikasi OTP tidak valid atau sudah kedaluwarsa.",
            "Verification code is invalid or expired.",
          ),
        },
        403,
      );
    }

    const challenge = await verifyChallengeToken(secret, tokenRaw, nowSec);
    if (!challenge || challenge.uid !== auth.user.id || challenge.email !== accountEmail) {
      return jsonNoStore(
        {
          ok: false,
          reason: "otp_invalid",
          error: pickBuyerCopy(
            locale,
            "Kode verifikasi OTP tidak valid atau sudah kedaluwarsa.",
            "Verification code is invalid or expired.",
          ),
        },
        403,
      );
    }

    const expectedOtpHash = await computeOtpHash(
      secret,
      challenge.jti,
      auth.user.id,
      accountEmail,
      otpRaw,
    );
    if (!constantTimeEqual(expectedOtpHash, challenge.otpHash)) {
      return jsonNoStore(
        {
          ok: false,
          reason: "otp_invalid",
          error: pickBuyerCopy(
            locale,
            "Kode verifikasi OTP tidak sesuai.",
            "Incorrect verification code.",
          ),
        },
        403,
      );
    }

    otpGuardId = `pinreset:${challenge.jti}`;
    if (auth.db.d1) {
      try {
        await auth.db.execRun(
          "INSERT INTO operation_guards(operation_id, valid) VALUES (?, 1)",
          otpGuardId,
        );
      } catch (err) {
        if (/UNIQUE|PRIMARY KEY/i.test(String(err))) {
          return jsonNoStore(
            {
              ok: false,
              reason: "otp_invalid",
              error: pickBuyerCopy(
                locale,
                "Kode verifikasi ini sudah pernah digunakan. Minta kode baru.",
                "This verification code has already been used. Request a new code.",
              ),
            },
            403,
          );
        }
        return jsonNoStore({ ok: false, reason: "service_unavailable" }, 503);
      }
    } else if (process.env.NODE_ENV === "production") {
      return jsonNoStore({ ok: false, reason: "service_unavailable" }, 503);
    } else {
      if (devConsumedNonces.has(otpGuardId)) {
        return jsonNoStore({ ok: false, reason: "otp_invalid" }, 403);
      }
      devConsumedNonces.add(otpGuardId);
    }

    stepUpVerified = true;
  } else if (hasFreshClerkStepUp(auth.sessionId, auth.sessionClaims)) {
    const fvaLimited = await admitBuyerAuthAttempt(
      auth.db,
      "pin-reset",
      auth.userId,
      MAX_PIN_FAILURES,
      locale,
    );
    if (fvaLimited) return fvaLimited;
    stepUpVerified = true;
  }

  if (!stepUpVerified) {
    return jsonNoStore(
      {
        ok: false,
        reason: "step_up_required",
        error: pickBuyerCopy(
          locale,
          "Verifikasi tambahan diperlukan. Kirim kode OTP ke email akun atau lakukan login ulang terbaru.",
          "Step-up verification required. Request an email OTP code or re-authenticate recently.",
        ),
      },
      403,
    );
  }

  const res = await auth.store.resetPin({
    userId: auth.userId,
    newPin: parsed.data.newPin,
  });
  if (!res.ok) {
    return jsonNoStore({ ok: false, reason: res.reason }, 400);
  }

  await Promise.all([
    resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId),
    resetBuyerAuthAttempt(auth.db, "pin-reset-verify", auth.userId),
    recordSecurityEvent(
      "buyer_access_rotated",
      await securitySubject("buyer-pin-reset", auth.userId),
      "/api/account/pin/reset",
      "POST",
      auth.db,
    ),
  ]);

  return jsonNoStore({ ok: true });
}
