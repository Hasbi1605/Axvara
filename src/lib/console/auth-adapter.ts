import type { BuyerNotifPrefs, BuyerSessionPublic } from "@/lib/buyer-account/store";
import type { BuyerPayoutBank } from "@/lib/wallet/payout-banks";

export type AccountUser = {
  id: string;
  email: string;
  name: string;
  whatsapp: string;
  referralCode: string;
  referredByCode?: string | null;
  hasGoogle: boolean;
  hasPassword: boolean;
  hasPin: boolean;
  totpEnabled: boolean;
  accountStatus?: "active" | "suspended";
  suspendedUntil?: string | null;
  statusReason?: string | null;
  imageUrl?: string;
  payoutBank?: BuyerPayoutBank | null;
  createdAt?: string;
  notifPrefs: BuyerNotifPrefs;
};

export type AuthResult =
  | { kind: "unavailable" }
  | { kind: "error"; reason?: string; message?: string }
  | { kind: "authenticated"; user?: AccountUser };

export type PinResetOtpResult =
  | { kind: "ok"; challengeToken: string; expiresInSeconds: number; cooldownSeconds: number }
  | { kind: "error"; reason?: string; message?: string; retryAfterSeconds?: number }
  | { kind: "unavailable" };

export type AccountSession = BuyerSessionPublic;

export type AuthAdapter = {
  updatePin: (newPin: string, currentPin?: string) => Promise<AuthResult>;
  requestPinResetOtp?: () => Promise<PinResetOtpResult>;
  resetPin: (
    newPin: string,
    confirmEmail: string,
    otp?: string,
    challengeToken?: string,
  ) => Promise<AuthResult>;
  claimOrder: (code: string, accessCode?: string) => Promise<
    | { kind: "ok"; code: string; alreadyClaimed?: boolean; autoRefundedAmount?: number }
    | { kind: "error"; status: number; message: string }
  >;
  deleteAccount: (confirmEmail: string, pin?: string) => Promise<
    | { kind: "ok" }
    | { kind: "error"; status: number; reason?: string; message: string }
  >;
  loadSession: () => Promise<
    | { kind: "authenticated"; user: AccountUser; currentSessionId: string }
    | { kind: "unauthenticated" }
    | { kind: "unavailable" }
  >;
  loadSessions: () => Promise<
    { kind: "unavailable" } | { kind: "sessions"; sessions: AccountSession[] }
  >;
  revokeSession: (id: string) => Promise<AccountSession[]>;
  revokeOtherSessions: () => Promise<AccountSession[]>;
  updateProfile: (patch: {
    name?: string;
    whatsapp?: string;
    notifPrefs?: Partial<BuyerNotifPrefs>;
    payoutBank?: { bankCode: string; accountNumber: string; accountName: string };
  }) => Promise<
    | { kind: "ok"; user: AccountUser }
    | { kind: "error"; message?: string; errorCode?: string }
    | { kind: "unavailable" }
  >;
};

async function jsonPost(
  url: string,
  body?: unknown,
  method: "POST" | "PATCH" | "DELETE" = "POST",
) {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { res, data };
}

export const accountAdapter: AuthAdapter = {
  updatePin: async (newPin, currentPin) => {
    try {
      const { res, data } = await jsonPost("/api/account/pin", {
        newPin,
        ...(currentPin ? { currentPin } : {}),
      });
      if (
        res.status === 503 ||
        res.status === 404 ||
        (res.status === 401 && data?.error === "unauthorized")
      ) {
        return { kind: "unavailable" };
      }
      if (!res.ok) {
        return {
          kind: "error",
          reason:
            typeof data?.reason === "string"
              ? data.reason
              : res.status === 429
                ? "locked"
                : "invalid",
        };
      }
      return { kind: "authenticated" };
    } catch {
      return { kind: "unavailable" };
    }
  },

  requestPinResetOtp: async () => {
    try {
      const { res, data } = await jsonPost("/api/account/pin/reset", { action: "request_otp" });
      if (res.status === 503 || res.status === 404 || (res.status === 401 && data?.error === "unauthorized")) {
        return { kind: "unavailable" };
      }
      if (!res.ok || typeof data?.challengeToken !== "string") {
        return {
          kind: "error",
          reason: typeof data?.reason === "string" ? data.reason : res.status === 429 ? "cooldown" : undefined,
          message: typeof data?.error === "string" ? data.error : undefined,
          retryAfterSeconds:
            typeof data?.cooldownSeconds === "number"
              ? data.cooldownSeconds
              : typeof data?.retryAfterSeconds === "number"
                ? data.retryAfterSeconds
                : undefined,
        };
      }
      return {
        kind: "ok",
        challengeToken: data.challengeToken,
        expiresInSeconds: typeof data.expiresInSeconds === "number" ? data.expiresInSeconds : 600,
        cooldownSeconds: typeof data.cooldownSeconds === "number" ? data.cooldownSeconds : 60,
      };
    } catch {
      return { kind: "unavailable" };
    }
  },

  resetPin: async (newPin, confirmEmail, otp, challengeToken) => {
    try {
      const { res, data } = await jsonPost("/api/account/pin/reset", {
        newPin,
        confirmEmail,
        ...(otp ? { otp } : {}),
        ...(challengeToken ? { challengeToken } : {}),
      });
      if (res.status === 503 || res.status === 404 || (res.status === 401 && data?.error === "unauthorized")) {
        return { kind: "unavailable" };
      }
      if (!res.ok) {
        return {
          kind: "error",
          reason: typeof data?.reason === "string" ? data.reason : res.status === 429 ? "locked" : undefined,
          message: typeof data?.error === "string" ? data.error : undefined,
        };
      }
      return { kind: "authenticated" };
    } catch {
      return { kind: "unavailable" };
    }
  },

  claimOrder: async (code, accessCode) => {
    try {
      const { res, data } = await jsonPost("/api/account/orders/claim", {
        code,
        ...(accessCode ? { accessCode } : {}),
      });
      if (!res.ok) {
        return {
          kind: "error",
          status: res.status,
          message: typeof data?.error === "string" ? data.error : "Gagal menautkan pesanan.",
        };
      }
      return {
        kind: "ok",
        code: typeof data?.code === "string" ? data.code : code,
        alreadyClaimed: Boolean(data?.alreadyClaimed),
        ...(typeof data?.autoRefundedAmount === "number" && data.autoRefundedAmount > 0
          ? { autoRefundedAmount: data.autoRefundedAmount }
          : {}),
      };
    } catch {
      return { kind: "error", status: 503, message: "Layanan tidak tersedia saat ini." };
    }
  },

  deleteAccount: async (confirmEmail, pin) => {
    try {
      const { res, data } = await jsonPost("/api/account/delete", {
        confirmEmail,
        ...(pin ? { pin } : {}),
      });
      if (!res.ok) {
        return {
          kind: "error",
          status: res.status,
          reason: typeof data?.reason === "string" ? data.reason : undefined,
          message: typeof data?.error === "string" ? data.error : "Gagal menghapus akun.",
        };
      }
      return { kind: "ok" };
    } catch {
      return { kind: "error", status: 503, message: "Layanan tidak tersedia saat ini." };
    }
  },

  loadSession: async () => {
    try {
      const res = await fetch("/api/account/session", { credentials: "same-origin" });
      if (res.status === 401) return { kind: "unauthenticated" };
      if (!res.ok) return { kind: "unavailable" };
      const data = (await res.json().catch(() => null)) as {
        user?: AccountUser;
        currentSessionId?: string;
      } | null;
      if (!data?.user) return { kind: "unauthenticated" };
      return {
        kind: "authenticated",
        user: data.user,
        currentSessionId: data.currentSessionId ?? "",
      };
    } catch {
      return { kind: "unavailable" };
    }
  },

  loadSessions: async () => {
    try {
      const res = await fetch("/api/account/sessions", { credentials: "same-origin" });
      if (!res.ok) return { kind: "unavailable" };
      const data = (await res.json().catch(() => null)) as { sessions?: AccountSession[] } | null;
      if (!Array.isArray(data?.sessions)) return { kind: "unavailable" };
      return { kind: "sessions", sessions: data.sessions };
    } catch {
      return { kind: "unavailable" };
    }
  },

  revokeSession: async (id) => {
    const { res, data } = await jsonPost("/api/account/sessions", { sessionId: id }, "DELETE");
    if (!res.ok || !Array.isArray(data?.sessions)) throw new Error("revoke_failed");
    return data.sessions as AccountSession[];
  },

  revokeOtherSessions: async () => {
    const { res, data } = await jsonPost("/api/account/sessions", { revokeOthers: true }, "DELETE");
    if (!res.ok || !Array.isArray(data?.sessions)) throw new Error("revoke_failed");
    return data.sessions as AccountSession[];
  },

  updateProfile: async (patch) => {
    try {
      const { res, data } = await jsonPost("/api/account/profile", patch, "PATCH");
      if (res.status === 503 || res.status === 404 || res.status === 401) {
        return { kind: "unavailable" };
      }
      if (!res.ok || !data?.user) {
        return {
          kind: "error",
          message: typeof data?.error === "string" ? data.error : undefined,
          errorCode: typeof data?.error_code === "string" ? data.error_code : undefined,
        };
      }
      return { kind: "ok", user: data.user as AccountUser };
    } catch {
      return { kind: "unavailable" };
    }
  },
};
