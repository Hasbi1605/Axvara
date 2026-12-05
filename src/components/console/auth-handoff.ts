export const AUTH_HANDOFF_KEY = "axv_auth_handoff";

export type AuthHandoffKind = "google" | "signup" | "signin";

const VALID_KINDS = new Set<AuthHandoffKind>(["google", "signup", "signin"]);

/** Record a short-lived post-auth handoff marker so the dashboard can show a smooth arrival curtain. */
export function markAuthHandoff(kind: AuthHandoffKind): void {
  try {
    sessionStorage.setItem(AUTH_HANDOFF_KEY, JSON.stringify({ kind, ts: Date.now() }));
  } catch {
    /* sessionStorage unavailable */
  }
}

/** Read recent auth handoff kind without clearing it yet; expires automatically after `maxAgeMs`. */
export function consumeRecentAuthHandoff(maxAgeMs = 15_000): AuthHandoffKind | null {
  try {
    const raw = sessionStorage.getItem(AUTH_HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { kind?: unknown; ts?: unknown } | null;
    const kind = parsed?.kind;
    const ts = parsed?.ts;
    if (
      typeof kind !== "string" ||
      !VALID_KINDS.has(kind as AuthHandoffKind) ||
      typeof ts !== "number" ||
      !Number.isFinite(ts)
    ) {
      sessionStorage.removeItem(AUTH_HANDOFF_KEY);
      return null;
    }
    if (Date.now() - ts > maxAgeMs) {
      sessionStorage.removeItem(AUTH_HANDOFF_KEY);
      return null;
    }
    return kind as AuthHandoffKind;
  } catch {
    return null;
  }
}

/** Remove the auth handoff marker once dashboard hydration settles. */
export function clearAuthHandoff(): void {
  try {
    sessionStorage.removeItem(AUTH_HANDOFF_KEY);
  } catch {
    /* sessionStorage unavailable */
  }
}
