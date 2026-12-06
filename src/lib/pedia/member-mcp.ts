import {
  resolveEffectiveBuyerStatus,
  type BuyerAccountStatus,
} from "@/lib/buyer-account/store";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import {
  admitLogin,
  LOGIN_ATTEMPTS,
  LOGIN_WINDOW_MS,
  resetLogin,
} from "@/lib/login-guard";
import { executePediaOrderCancel, isPediaOrderOwnedByBuyer } from "@/lib/pedia/cancel-action";
import { queryMemberPediaMonitor } from "@/lib/pedia/member-monitor";
import { executePediaRefill } from "@/lib/pedia/refill-action";
import { computeAccountOrderPediaMeta } from "@/lib/pedia/refill-policy";
import { whiteLabel } from "@/lib/pedia/terms";
import {
  createMemberPediaTicket,
  listMemberPediaTickets,
  PEDIA_TICKET_CATEGORIES,
  type PediaTicketCategory,
} from "@/lib/pedia/tickets";
import { clientIp, rateLimit } from "@/lib/rateLimit";
import { securitySubject } from "@/lib/security-events";
import { readBuyerWallet } from "@/lib/wallet/link";

export const BUYER_MCP_TOKEN_PREFIX = "axv_mcp_";
export const MAX_BUYER_MCP_TOKENS = 5;

export type BuyerMcpTokenItem = {
  id: number;
  name: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
};

export type MemberMcpToolDef = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function memberMcpClientHash(ip: string): Promise<string> {
  let canonical = ip.trim().split(",")[0]?.trim().toLowerCase() || "";
  if (canonical.includes(":")) {
    try {
      canonical = new URL(`http://[${canonical}]/`).hostname.replace(/^\[|\]$/g, "");
    } catch {
      canonical = "unknown";
    }
  }
  return securitySubject("member_mcp_auth", canonical || "unknown");
}

function cleanTokenName(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

export async function makeBuyerMcpToken(): Promise<{
  raw: string;
  prefix: string;
  hash: string;
}> {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const raw = `${BUYER_MCP_TOKEN_PREFIX}${hex}`;
  return { raw, prefix: raw.slice(0, 14), hash: await sha256Hex(raw) };
}

export async function listBuyerMcpTokens(
  db: DatabaseAccess,
  buyerUserId: string,
): Promise<BuyerMcpTokenItem[]> {
  if (!db.d1) return [];
  const rows = await db
    .queryAll(
      `SELECT id, name, token_prefix, last_used_at, created_at
         FROM buyer_mcp_tokens
        WHERE buyer_user_id = ? AND revoked_at IS NULL
        ORDER BY id DESC`,
      buyerUserId,
    )
    .catch(() => []);
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    tokenPrefix: String(r.token_prefix),
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    createdAt: String(r.created_at),
  }));
}

export async function createBuyerMcpToken(
  db: DatabaseAccess,
  buyerUserId: string,
  rawName: string,
): Promise<
  | { ok: true; token: BuyerMcpTokenItem; rawToken: string }
  | { ok: false; status: 400 | 409 | 500; error: string }
> {
  const name = cleanTokenName(rawName);
  if (name.length < 2) {
    return { ok: false, status: 400, error: "Nama token minimal 2 karakter." };
  }
  const activeCountRow = await db
    .queryFirst(
      `SELECT COUNT(*) AS n
         FROM buyer_mcp_tokens
        WHERE buyer_user_id = ? AND revoked_at IS NULL`,
      buyerUserId,
    )
    .catch(() => null);
  if (Number(activeCountRow?.n ?? 0) >= MAX_BUYER_MCP_TOKENS) {
    return {
      ok: false,
      status: 409,
      error: `Maksimal ${MAX_BUYER_MCP_TOKENS} token MCP aktif per akun. Cabut token lama terlebih dahulu.`,
    };
  }
  const made = await makeBuyerMcpToken();
  const inserted = await db
    .execRun(
      `INSERT INTO buyer_mcp_tokens (buyer_user_id, name, token_prefix, token_hash)
       VALUES (?, ?, ?, ?)`,
      buyerUserId,
      name,
      made.prefix,
      made.hash,
    )
    .catch(() => null);
  if (Number((inserted as { changes?: number })?.changes ?? 0) !== 1) {
    return { ok: false, status: 500, error: "Gagal membuat token MCP member." };
  }
  const saved = await db
    .queryFirst(
      `SELECT id, name, token_prefix, last_used_at, created_at
         FROM buyer_mcp_tokens
        WHERE token_hash = ?
        LIMIT 1`,
      made.hash,
    )
    .catch(() => null);
  return {
    ok: true,
    rawToken: made.raw,
    token: {
      id: Number(saved?.id ?? inserted?.lastInsertRowid ?? 0),
      name: String(saved?.name ?? name),
      tokenPrefix: String(saved?.token_prefix ?? made.prefix),
      lastUsedAt: null,
      createdAt: String(saved?.created_at ?? new Date().toISOString()),
    },
  };
}

export async function revokeBuyerMcpToken(
  db: DatabaseAccess,
  buyerUserId: string,
  tokenId: number,
): Promise<boolean> {
  if (!Number.isSafeInteger(tokenId) || tokenId <= 0) return false;
  const res = await db
    .execRun(
      `UPDATE buyer_mcp_tokens
          SET revoked_at = datetime('now')
        WHERE id = ? AND buyer_user_id = ? AND revoked_at IS NULL`,
      tokenId,
      buyerUserId,
    )
    .catch(() => null);
  return Number((res as { changes?: number })?.changes ?? 0) === 1;
}

export async function authenticateBuyerMcpRequest(req: Request): Promise<
  | {
      ok: true;
      db: DatabaseAccess;
      buyerId: string;
      tokenId: number;
      tokenName: string;
    }
  | { ok: false; status: 401 | 403 | 429 | 503; error: string }
> {
  const ip = clientIp(req);
  if (!rateLimit(`member_mcp:auth:${ip}`, 90)) {
    return { ok: false, status: 429, error: "Terlalu banyak permintaan, coba lagi sebentar." };
  }
  const db = createDatabaseAccess();
  if (!db.d1) {
    return { ok: false, status: 503, error: "Layanan MCP member sementara tidak tersedia." };
  }
  const now = Date.now();
  const window = Math.floor(now / LOGIN_WINDOW_MS);
  const clientHash = await memberMcpClientHash(ip);
  let hadFailures = false;
  if (clientHash) {
    const locked = await db
      .queryFirst(
        "SELECT attempts FROM security_auth_attempts WHERE client_hash=? AND window_id=?",
        clientHash,
        window,
      )
      .catch(() => null);
    const attempts = Number(locked?.attempts ?? 0);
    hadFailures = attempts > 0;
    if (attempts >= LOGIN_ATTEMPTS) {
      return { ok: false, status: 429, error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti." };
    }
  }

  const recordFailedAuth = async () => {
    if (!clientHash) return false;
    const admission = await admitLogin(db, clientHash, now, LOGIN_ATTEMPTS);
    return !admission.allowed && !admission.unavailable;
  };

  const authHeader = req.headers.get("authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    if (await recordFailedAuth()) {
      return { ok: false, status: 429, error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti." };
    }
    return { ok: false, status: 401, error: "Token member diperlukan." };
  }
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken.startsWith(BUYER_MCP_TOKEN_PREFIX) || rawToken.length < 32) {
    if (await recordFailedAuth()) {
      return { ok: false, status: 429, error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti." };
    }
    return { ok: false, status: 401, error: "Token MCP member tidak valid." };
  }

  const hash = await sha256Hex(rawToken);
  const row = await db
    .queryFirst(
      `SELECT t.id AS token_id, t.buyer_user_id, t.name AS token_name,
              b.account_status, b.suspended_until, b.deleted_at
         FROM buyer_mcp_tokens t
         JOIN buyer_users b ON b.id = t.buyer_user_id
        WHERE t.token_hash = ? AND t.revoked_at IS NULL
        LIMIT 1`,
      hash,
    )
    .catch(() => null);

  if (!row || row.deleted_at != null) {
    if (await recordFailedAuth()) {
      return { ok: false, status: 429, error: "Terlalu banyak percobaan autentikasi gagal, coba lagi nanti." };
    }
    return { ok: false, status: 401, error: "Token MCP member tidak aktif atau tidak ditemukan." };
  }

  if (hadFailures && clientHash) {
    await resetLogin(db, clientHash, window).catch(() => undefined);
  }

  const effective = resolveEffectiveBuyerStatus({
    deleted_at: null,
    account_status: (row.account_status ? String(row.account_status) : "active") as BuyerAccountStatus,
    suspended_until: row.suspended_until == null ? null : String(row.suspended_until),
  });
  if (effective !== "active") {
    return {
      ok: false,
      status: 403,
      error: "Akun member sedang ditangguhkan atau dinonaktifkan. Akses MCP ditolak.",
    };
  }

  await db
    .execRun(`UPDATE buyer_mcp_tokens SET last_used_at = datetime('now') WHERE id = ?`, row.token_id)
    .catch(() => undefined);

  return {
    ok: true,
    db,
    buyerId: String(row.buyer_user_id),
    tokenId: Number(row.token_id),
    tokenName: String(row.token_name),
  };
}

export const MEMBER_MCP_TOOLS: MemberMcpToolDef[] = [
  {
    name: "pedia_service_monitor",
    description:
      "Search active AXVARA Pedia services with live pricing per 1,000 and 7-day health monitoring metrics (member-only).",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", maxLength: 32, description: "Platform slug such as instagram, tiktok, youtube, telegram" },
        query: { type: "string", maxLength: 80, description: "Search keyword for service name, metric, or platform" },
        only_healthy: { type: "boolean", description: "Return only healthy or stable monitored services" },
        limit: { type: "integer", minimum: 1, maximum: 40 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pedia_ai_recommendations",
    description:
      "Get AI-ranked healthy Pedia service recommendations and newly added 30-day services for signed-in members.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", maxLength: 32 },
        tab: { type: "string", enum: ["recommended", "recent"] },
        limit: { type: "integer", minimum: 1, maximum: 30 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pedia_list_my_orders",
    description:
      "List the authenticated member's Pedia orders with live progress, refill/cancel eligibility, and wallet refund amount.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["all", "pending", "lunas", "failed"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pedia_refill_order",
    description:
      "Trigger 1-click automatic refill for an eligible Pedia order owned by the authenticated member.",
    inputSchema: {
      type: "object",
      properties: {
        order_code: { type: "string", pattern: "^AXP-\\d{8}-[A-Z0-9]{8}$" },
      },
      required: ["order_code"],
      additionalProperties: false,
    },
  },
  {
    name: "pedia_cancel_order",
    description:
      "Cancel an eligible owned Pedia order (queued or supported active service) and auto-refund to Shopping Balance when canceled.",
    inputSchema: {
      type: "object",
      properties: {
        order_code: { type: "string", pattern: "^AXP-\\d{8}-[A-Z0-9]{8}$" },
      },
      required: ["order_code"],
      additionalProperties: false,
    },
  },
  {
    name: "pedia_create_ticket",
    description:
      "Open an automated support ticket for refill, cancellation, speed up, or general Pedia assistance.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["refill", "cancel", "speed_up", "other"] },
        order_code: { type: "string", pattern: "^AXP-\\d{8}-[A-Z0-9]{8}$" },
        subject: { type: "string", minLength: 4, maxLength: 140 },
        message: { type: "string", minLength: 8, maxLength: 1500 },
      },
      required: ["category", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "pedia_list_tickets",
    description: "List the authenticated member's Pedia support tickets and admin replies.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "member_wallet_summary",
    description:
      "Read the authenticated member's AXVARA Shopping Balance, Affiliate Balance, and recent ledger entries with notes.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 30 },
      },
      additionalProperties: false,
    },
  },
];

async function verifyOwnedPediaOrder(
  db: DatabaseAccess,
  orderCode: string,
  buyerId: string,
): Promise<string | null> {
  const clean = String(orderCode || "").trim().toUpperCase();
  if (!/^AXP-\d{8}-[A-Z0-9]{8}$/.test(clean)) return null;
  const row = await db
    .queryFirst(
      `SELECT o.code, o.buyer_user_id, o.sales_channel, o.telegram_user_id
         FROM orders o
        WHERE o.code = ? AND COALESCE(o.order_kind, 'apps') = 'pedia'
        LIMIT 1`,
      clean,
    )
    .catch(() => null);
  if (!row || !(await isPediaOrderOwnedByBuyer(db, row, buyerId))) return null;
  return clean;
}

export async function executeMemberMcpTool(
  db: DatabaseAccess,
  buyerId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; data: unknown }> {
  if (!db.d1) {
    return { ok: false, data: { error: "database_unavailable" } };
  }

  switch (toolName) {
    case "pedia_service_monitor": {
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 20) || 20)), 40);
      const onlyHealthy = args.only_healthy === true;
      const res = await queryMemberPediaMonitor(db, {
        platform: typeof args.platform === "string" ? args.platform : "",
        q: typeof args.query === "string" ? args.query : "",
        recLimit: 40,
        recentLimit: 10,
      });
      const filtered = onlyHealthy
        ? res.recommended.filter((item) => item.health === "sehat" || item.health === "cukup")
        : res.recommended;
      return {
        ok: true,
        data: {
          ok: true,
          summary: res.summary,
          platforms: res.platforms.slice(0, 20),
          services: filtered.slice(0, limit),
        },
      };
    }

    case "pedia_ai_recommendations": {
      const tab = args.tab === "recent" ? "recent" : "recommended";
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 15) || 15)), 30);
      const res = await queryMemberPediaMonitor(db, {
        platform: typeof args.platform === "string" ? args.platform : "",
        recLimit: 30,
        recentLimit: 30,
      });
      const items = tab === "recent" ? res.recentServices : res.recommended;
      return {
        ok: true,
        data: {
          ok: true,
          tab,
          summary: res.summary,
          items: items.slice(0, limit),
        },
      };
    }

    case "pedia_list_my_orders": {
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 20) || 20)), 50);
      const statusFilter = typeof args.status === "string" ? args.status : "all";
      const walletLink = await db
        .queryFirst(
          `SELECT wa.telegram_user_id
             FROM wallet_accounts wa
             JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
            WHERE wa.buyer_id = ? AND wa.telegram_user_id IS NOT NULL`,
          buyerId,
        )
        .catch(() => null);
      const linkedTgId = walletLink?.telegram_user_id ? String(walletLink.telegram_user_id) : null;
      const ownerWhere = linkedTgId
        ? `(o.buyer_user_id=? OR (o.sales_channel='telegram' AND o.telegram_user_id=?))`
        : `o.buyer_user_id=?`;
      const params: unknown[] = linkedTgId ? [buyerId, linkedTgId] : [buyerId];
      const conds = [ownerWhere, "COALESCE(o.order_kind,'apps')='pedia'"];
      if (statusFilter === "pending") conds.push("o.status='pending'");
      else if (statusFilter === "lunas") conds.push("o.status='lunas'");
      else if (statusFilter === "failed") conds.push("o.status IN ('kadaluarsa','dibatalkan')");

      const rows = await db
        .queryAll(
          `SELECT o.code, o.subtotal, o.status, o.payment_status, o.created_at, o.paid_at,
                  COALESCE(pp.name, 'Pesanan Pedia') AS product_name,
                  pi.target_normalized, pi.quantity AS pedia_qty, pi.status AS pedia_item_status,
                  pi.start_count, pi.remains AS pedia_remains, pi.supplier_order_id AS pedia_sid,
                  pi.refill_status AS pedia_refill_status, pi.refill_last_at AS pedia_refill_last_at,
                  pi.completed_at AS pedia_completed_at, pi.created_at AS pedia_created_at,
                  pi.snapshot_json AS pedia_snapshot_json, pi.cancel_status AS pedia_cancel_status,
                  pt.refill_days AS pedia_refill_days,
                  COALESCE(ps.api_refill, 0) AS pedia_api_refill,
                  COALESCE(ps.api_cancel, 0) AS pedia_api_cancel,
                  COALESCE((SELECT SUM(wl.amount) FROM wallet_ledger wl WHERE wl.reason='refund' AND wl.reference=o.code AND wl.amount>0), 0) AS wallet_refunded
             FROM orders o
             LEFT JOIN pedia_order_items pi ON pi.order_code = o.code
             LEFT JOIN pedia_products pp ON pp.id = pi.product_id
             LEFT JOIN pedia_tiers pt ON pt.id = pi.tier_id
             LEFT JOIN pedia_supplier_services ps ON ps.supplier = pi.supplier AND ps.service_id = pi.supplier_service_id
            WHERE ${conds.join(" AND ")}
            ORDER BY o.created_at DESC, o.code DESC
            LIMIT ?`,
          ...params,
          limit,
        )
        .catch(() => []);

      return {
        ok: true,
        data: {
          ok: true,
          orders: rows.map((row) => {
            const pedia = computeAccountOrderPediaMeta(row);
            return {
              code: String(row.code),
              productName: whiteLabel(String(row.product_name ?? "Pesanan Pedia")),
              target: String(row.target_normalized ?? ""),
              quantity: Number(row.pedia_qty ?? 0),
              subtotal: Number(row.subtotal ?? 0),
              status: String(row.status ?? "pending"),
              paymentStatus: String(row.payment_status ?? "unpaid"),
              startCount: row.start_count != null ? Number(row.start_count) : null,
              refundedAmount: Math.max(0, Number(row.wallet_refunded ?? 0)),
              createdAt: String(row.created_at ?? ""),
              paidAt: row.paid_at ? String(row.paid_at) : null,
              trackingUrl: `/pedia/pesanan/${encodeURIComponent(String(row.code))}`,
              ...(pedia ? { pedia } : {}),
            };
          }),
        },
      };
    }

    case "pedia_refill_order": {
      const code = await verifyOwnedPediaOrder(db, String(args.order_code ?? ""), buyerId);
      if (!code) {
        return { ok: false, data: { error: "Pesanan Pedia tidak ditemukan di akun Anda." } };
      }
      const res = await executePediaRefill(db, code, "id");
      if (!res.ok) {
        return { ok: false, data: { error: res.error, reason: res.reason ?? "refill_rejected" } };
      }
      return { ok: true, data: { ok: true, orderCode: code, mode: res.mode, message: res.message } };
    }

    case "pedia_cancel_order": {
      const code = await verifyOwnedPediaOrder(db, String(args.order_code ?? ""), buyerId);
      if (!code) {
        return { ok: false, data: { error: "Pesanan Pedia tidak ditemukan di akun Anda." } };
      }
      const res = await executePediaOrderCancel(db, code, "id", { actor: "member" });
      if (!res.ok) {
        return { ok: false, data: { error: res.error, reason: res.reason } };
      }
      return {
        ok: true,
        data: {
          ok: true,
          orderCode: code,
          mode: res.mode,
          status: res.status,
          refundedAmount: res.refundedAmount,
          message: res.message,
        },
      };
    }

    case "pedia_create_ticket": {
      const rawCat = String(args.category ?? "");
      if (!(PEDIA_TICKET_CATEGORIES as readonly string[]).includes(rawCat)) {
        return { ok: false, data: { error: "Kategori tiket tidak valid." } };
      }
      const res = await createMemberPediaTicket(db, {
        buyerUserId: buyerId,
        category: rawCat as PediaTicketCategory,
        orderCode: typeof args.order_code === "string" ? args.order_code : null,
        subject: typeof args.subject === "string" ? args.subject : null,
        message: typeof args.message === "string" ? args.message : "",
        locale: "id",
      });
      if (!res.ok) {
        return { ok: false, data: { error: res.error, reason: res.reason } };
      }
      return { ok: true, data: { ok: true, ticket: res.ticket, message: res.message } };
    }

    case "pedia_list_tickets": {
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 20) || 20)), 50);
      const tickets = await listMemberPediaTickets(db, buyerId, limit);
      return { ok: true, data: { ok: true, tickets } };
    }

    case "member_wallet_summary": {
      const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 10) || 10)), 30);
      try {
        const wallet = await readBuyerWallet(db, buyerId, { limit });
        return { ok: true, data: { ok: true, ...wallet } };
      } catch {
        return { ok: false, data: { error: "wallet_unavailable" } };
      }
    }

    default:
      return { ok: false, data: { error: "Tool tidak ditemukan" } };
  }
}
