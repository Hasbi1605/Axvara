import { queryFirst, execRun } from "@/lib/db";
import { createDatabaseAccess } from "@/lib/db-access";
import { LOGIN_ATTEMPTS, LOGIN_WINDOW_MS, admitLogin, resetLogin } from "@/lib/login-guard";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { securitySubject } from "@/lib/security-events";

export const AGENT_SCOPES = ["context:read", "articles:read", "articles:write", "articles:submit", "articles:schedule", "articles:publish", "media:write", "audit:read"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

async function sha256(value: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash)).map((v) => v.toString(16).padStart(2, "0")).join("");
}

async function agentClientHash(ip: string): Promise<string> {
  let canonical = ip.trim().split(",")[0]?.trim().toLowerCase() || "";
  if (canonical.includes(":")) {
    try { canonical = new URL(`http://[${canonical}]/`).hostname.replace(/^\[|\]$/g, ""); } catch { canonical = "unknown"; }
  }
  return securitySubject("agent_auth", canonical || "unknown");
}

export async function makeAgentToken() {
  const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
  const raw = `axv_${Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  return { raw, prefix: raw.slice(0, 12), hash: await sha256(raw) };
}
export async function requireAgent(req: Request, scope?: AgentScope) {
  const ip = clientIp(req);
  if (!rateLimit(`agent:auth:${ip}`, 60)) {
    return { error: "Terlalu banyak permintaan, coba lagi sebentar.", status: 429 as const };
  }
  const db = createDatabaseAccess();
  const now = Date.now();
  const window = Math.floor(now / LOGIN_WINDOW_MS);
  const clientHash = db.d1 ? await agentClientHash(ip) : "";
  let hadFailures = false;
  if (db.d1 && clientHash) {
    const locked = await db.queryFirst(
      "SELECT attempts FROM security_auth_attempts WHERE client_hash=? AND window_id=?",
      clientHash,
      window,
    ).catch(() => null);
    const attempts = Number(locked?.attempts ?? 0);
    hadFailures = attempts > 0;
    if (attempts >= LOGIN_ATTEMPTS) {
      return { error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti.", status: 429 as const };
    }
  }

  const recordFailedAuth = async () => {
    if (!db.d1 || !clientHash) return false;
    const admission = await admitLogin(db, clientHash, now, LOGIN_ATTEMPTS);
    return !admission.allowed && !admission.unavailable;
  };

  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) {
    if (await recordFailedAuth()) {
      return { error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti.", status: 429 as const };
    }
    return { error: "Bearer token diperlukan", status: 401 as const };
  }
  const rawToken = auth.slice(7).trim();
  if (!rawToken) {
    if (await recordFailedAuth()) {
      return { error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti.", status: 429 as const };
    }
    return { error: "Bearer token diperlukan", status: 401 as const };
  }
  const tokenHash = await sha256(rawToken);
  const row = await queryFirst("SELECT * FROM agent_tokens WHERE token_hash=? AND is_active=1", tokenHash);
  if (!row || (row.expires_at && new Date(String(row.expires_at)).getTime() <= now)) {
    if (await recordFailedAuth()) {
      return { error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti.", status: 429 as const };
    }
    return { error: "Token tidak aktif atau kedaluwarsa", status: 401 as const };
  }
  if (hadFailures && db.d1 && clientHash) {
    await resetLogin(db, clientHash, window).catch(() => undefined);
  }
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(String(row.scopes ?? "[]"));
    if (!Array.isArray(parsed)) throw new Error("invalid_scopes");
    scopes = parsed.filter((s): s is string => typeof s === "string");
  } catch { return { error: "Scope token tidak valid", status: 403 as const }; }
  if (scope && !scopes.includes(scope)) return { error: `Scope ${scope} diperlukan`, status: 403 as const };
  if (!scope && !scopes.some((s) => (AGENT_SCOPES as readonly string[]).includes(s))) {
    return { error: "Scope token tidak valid", status: 403 as const };
  }
  await execRun("UPDATE agent_tokens SET last_used_at=? WHERE id=?", new Date().toISOString(), row.id);
  return { token: { id: Number(row.id), name: String(row.name), scopes } };
}
export async function audit(articleId: number | null, actorName: string, action: string, metadata: unknown) {
  await execRun("INSERT INTO article_audit_log (article_id,actor_type,actor_name,action,metadata,created_at) VALUES (?,?,?,?,?,?)", articleId, "agent", actorName, action, JSON.stringify(metadata), new Date().toISOString());
}
