import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { makeAgentToken } from "@/lib/agent-auth";
import { readBuyerWallet } from "@/lib/wallet/link";
import worker from "../mcp-worker/src/index";

const clerkMock = vi.hoisted(() => ({
  userId: "user_mcp_1" as string | null,
  sessionId: "sess_mcp_1" as string | null,
  user: {
    id: "user_mcp_1",
    firstName: "Raka",
    lastName: "Pratama",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "raka@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
}));

const dbState = vi.hoisted(() => ({
  d1: undefined as unknown,
  isAdmin: true,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({
    env: { DB: dbState.d1 },
    ctx: { waitUntil: vi.fn() },
  }),
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    requireAdmin: vi.fn(async () =>
      dbState.isAdmin ? { email: "admin@axvara.tech", role: "admin" } : null,
    ),
  };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId, sessionClaims: null })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: { getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)) },
    sessions: { getSessionList: vi.fn(async () => ({ data: [] })) },
  })),
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];

async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function setupDb() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.PEDIA_ENABLED = "true";
  process.env.PEDIA_ORDERS_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_mcp_secret";
  process.env.ADMIN_JWT_SECRET = "mcp-jwt-secret";
  process.env.WARUNG_REBAHAN_PROXY_URL = "https://proxy.axvara.test";
  process.env.WARUNG_REBAHAN_PROXY_TOKEN = "proxy-secret-token";
  process.env.TELEGRAM_BOT_ENABLED = "false";
  delete process.env.TELEGRAM_ADMIN_CHAT_ID;
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_mcp_1";
  clerkMock.sessionId = "sess_mcp_1";

  const fx = createD1Fixture();
  openFixtures.push(fx);
  dbState.d1 = fx.db;
  dbState.isAdmin = true;
  const db = createDatabaseAccess(fx.db);
  return { fx, db };
}

async function seedBuyerAndCatalog(db: ReturnType<typeof createDatabaseAccess>) {
  const store = getBuyerProfileStore(db);
  await store.ensureUserFromClerk({
    clerkUserId: "user_mcp_1",
    email: "raka@example.com",
    name: "Raka Pratama",
  });
  await store.ensureUserFromClerk({
    clerkUserId: "user_other_9",
    email: "other@example.com",
    name: "Other Member",
  });

  await db.execRun(
    `INSERT INTO pedia_supplier_services
       (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, api_refill, api_cancel, present, first_seen_at)
     VALUES
       ('indosmm', 101, 'Instagram Followers Indonesia HQ [R30]', 'Instagram Followers', 'Default', 20000, 100, 10000, 1, 1, 1, datetime('now', '-2 days'))`,
  );
  await db.execRun(
    `INSERT INTO pedia_service_stats
       (supplier, service_id, orders_7d, success_rate, cancel_rate, refill_rate, ai_score, avg_time, updated_at)
     VALUES
       ('indosmm', 101, 250, 99.2, 0.8, 100, 92, '12 menit', datetime('now'))`,
  );
  const pRes = await db.execRun(
    `INSERT INTO pedia_products
       (slug, name, platform, metric, target_kind, tagline, description_md, checklist_json, packages_json, step, is_active, managed)
     VALUES
       ('followers-instagram', 'Followers Instagram', 'instagram', 'followers', 'profile', 'Cepat & stabil', 'Deskripsi aman', '[]', '[100,500,1000]', 100, 1, 'auto')`,
  );
  const productId = Number(pRes.lastInsertRowid);
  const tRes = await db.execRun(
    `INSERT INTO pedia_tiers
       (product_id, tier, public_name, label_note, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, refill_days, package_prices_json, is_active, managed, is_recommended, region)
     VALUES
       (?, 'standar', 'Followers IG Indonesia R30', 'Real HQ', 'indosmm', 101, 'G2', 45, 1500, 30, '{"100":4500,"500":14500,"1000":29000}', 1, 'auto', 1, 'indonesia')`,
    productId,
  );
  const tierId = Number(tRes.lastInsertRowid);

  // Completed order with refill API enabled owned by user_mcp_1
  await db.execRun(
    `INSERT INTO orders
       (code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, order_kind, buyer_user_id, paid_at)
     VALUES
       ('AXP-20261206-COMP0001', 'Raka', '628123456789', 'raka@example.com', '[]', 14500, 'qris', 'lunas', 'paid', 'pedia', 'user_mcp_1', datetime('now', '-2 hours'))`,
  );
  await db.execRun(
    `INSERT INTO pedia_order_items
       (order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, supplier_order_id, status, start_count, remains, completed_at)
     VALUES
       ('AXP-20261206-COMP0001', ?, ?, '{"refill_days":30,"refill_anchor":"completed"}', 'https://instagram.com/raka', 'https://instagram.com/raka', 500, 29, 14500, 'indosmm', 101, 20000, '77001', 'completed', 100, 0, datetime('now', '-1 hour'))`,
    productId,
    tierId,
  );

  // Queued paid order (pre-submit) owned by user_mcp_1 for 1-click cancel + auto-refund
  await db.execRun(
    `INSERT INTO orders
       (code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, order_kind, buyer_user_id, paid_at)
     VALUES
       ('AXP-20261206-QUEU0002', 'Raka', '628123456789', 'raka@example.com', '[]', 29000, 'wallet', 'lunas', 'paid', 'pedia', 'user_mcp_1', datetime('now', '-10 minutes'))`,
  );
  await db.execRun(
    `INSERT INTO pedia_order_items
       (order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
     VALUES
       ('AXP-20261206-QUEU0002', ?, ?, '{}', 'https://instagram.com/raka2', 'https://instagram.com/raka2', 1000, 29, 29000, 'indosmm', 101, 20000, 'queued')`,
    productId,
    tierId,
  );

  // Order owned by ANOTHER member
  await db.execRun(
    `INSERT INTO orders
       (code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, order_kind, buyer_user_id, paid_at)
     VALUES
       ('AXP-20261206-OTHR0003', 'Other', '628999999999', 'other@example.com', '[]', 14500, 'qris', 'lunas', 'paid', 'pedia', 'user_other_9', datetime('now', '-1 hour'))`,
  );
  await db.execRun(
    `INSERT INTO pedia_order_items
       (order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, supplier_order_id, status)
     VALUES
       ('AXP-20261206-OTHR0003', ?, ?, '{}', 'https://instagram.com/other', 'https://instagram.com/other', 500, 29, 14500, 'indosmm', 101, 20000, '77009', 'submitted')`,
    productId,
    tierId,
  );

  return { productId, tierId };
}

afterEach(() => {
  for (const fx of openFixtures.splice(0)) fx.close();
  dbState.d1 = undefined;
  process.env = { ...ORIG_ENV };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Pedia hybrid automated tickets & member-only Custom MCP", () => {
  it("handles hybrid ticket forwarding (proxy success + fallback_admin), strict ownership/status guards, and white-labeled admin reply", async () => {
    const { db } = setupDb();
    await seedBuyerAndCatalog(db);

    let proxyTicketMode: "ok" | "fail" = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://proxy.axvara.test/indosmm/ticket_create") {
          const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect(payload.order_id).toBe("77001");
          expect(payload.parent_id).toBe(1);
          expect(payload.subcategory_id).toBe(payload.category === "speed_up" ? 6 : 2);
          if (proxyTicketMode === "ok") {
            return Response.json({ ok: true, accepted: true, ticket_id: "901" });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const { dispatchAccount } = await (async () => {
      const mod = await import("@/app/api/account/[...slug]/route");
      return {
        dispatchAccount: (method: "GET" | "POST" | "DELETE", slug: string[], body?: unknown, query = "") =>
          mod[method](
            new NextRequest(`https://axvara.tech/api/account/${slug.join("/")}${query}`, {
              method,
              ...(body !== undefined
                ? {
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                  }
                : {}),
            }),
            { params: Promise.resolve({ slug }) },
          ),
      };
    })();

    // 1. Proxy forwarding success
    const created1 = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "speed_up",
      orderCode: "AXP-20261206-COMP0001",
      message: "Mohon bantu percepat pesanan saya ya.",
    });
    expect(created1.status).toBe(201);
    const json1 = await created1.json();
    expect(json1.ok).toBe(true);
    expect(json1.ticket).toMatchObject({
      orderCode: "AXP-20261206-COMP0001",
      category: "speed_up",
      status: "diproses",
    });
    const rawJson1 = JSON.stringify(json1).toLowerCase();
    expect(rawJson1).not.toContain("indosmm");
    expect(rawJson1).not.toContain("77001");
    expect(rawJson1).not.toContain("forward_status");
    expect(rawJson1).not.toContain("supplier_ticket_ref");

    const dbRow1 = await db.queryFirst(
      "SELECT status, forward_status, supplier_ticket_ref FROM pedia_tickets WHERE ticket_code=?",
      json1.ticket.ticketCode,
    );
    expect(dbRow1).toEqual({
      status: "forwarded",
      forward_status: "forwarded",
      supplier_ticket_ref: "901",
    });

    // 2. Proxy outage/404 falls back seamlessly to admin queue without losing member ticket
    proxyTicketMode = "fail";
    const created2 = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "refill",
      orderCode: "AXP-20261206-COMP0001",
      message: "Jumlah turun sebagian, mohon bantu refill.",
    });
    expect(created2.status).toBe(201);
    const json2 = await created2.json();
    const tkt2Code = json2.ticket.ticketCode as string;
    expect(
      await db.queryFirst(
        "SELECT status, forward_status FROM pedia_tickets WHERE ticket_code=?",
        tkt2Code,
      ),
    ).toEqual({ status: "waiting_admin", forward_status: "fallback_admin" });

    // 3. Reject order owned by another member
    const foreignRes = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "refill",
      orderCode: "AXP-20261206-OTHR0003",
      message: "Coba akses order milik orang lain.",
    });
    expect(foreignRes.status).toBe(404);

    // 4. Reject duplicate open ticket on same (order, category)
    const dupeRes = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "refill",
      orderCode: "AXP-20261206-COMP0001",
      message: "Duplikat tiket refill untuk order yang sama.",
    });
    expect(dupeRes.status).toBe(409);

    // 5. Admin sees open tickets in /api/admin/pedia/orders and overview counts
    const { GET: adminOrdersGet } = await import("@/app/api/admin/pedia/orders/route");
    const { GET: adminOverviewGet } = await import("@/app/api/admin/pedia/overview/route");
    const { POST: adminOrderAct } = await import("@/app/api/admin/pedia/orders/[code]/route");

    const ordersRes = await (
      await adminOrdersGet(new NextRequest("https://axvara.tech/api/admin/pedia/orders"))
    ).json();
    expect(ordersRes.tickets.some((t: Record<string, unknown>) => t.ticket_code === tkt2Code)).toBe(true);

    // Admin retries forwarding once proxy recovers
    proxyTicketMode = "ok";
    const retryRes = await adminOrderAct(
      new NextRequest(`https://axvara.tech/api/admin/pedia/orders/${tkt2Code}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "ticket_retry_forward" }),
      }),
      { params: Promise.resolve({ code: tkt2Code }) },
    );
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ ok: true, supplier_ticket_ref: "901" });

    // Admin replies with a mention of IndoSMM -> whiteLabel redacts it in member GET!
    const replyRes = await adminOrderAct(
      new NextRequest(`https://axvara.tech/api/admin/pedia/orders/${tkt2Code}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "ticket_reply",
          reply: "Sudah kami koordinasikan ke tim IndoSMM untuk segera diproses.",
          close: false,
        }),
      }),
      { params: Promise.resolve({ code: tkt2Code }) },
    );
    expect(replyRes.status).toBe(200);

    const listRes = await (await dispatchAccount("GET", ["pedia-tickets"])).json();
    const tk2Member = listRes.tickets.find((t: Record<string, unknown>) => t.ticketCode === tkt2Code);
    expect(tk2Member.status).toBe("dijawab");
    expect(String(tk2Member.adminReply).toLowerCase()).not.toContain("indosmm");

    // Admin closes ticket
    const closeRes = await adminOrderAct(
      new NextRequest(`https://axvara.tech/api/admin/pedia/orders/${tkt2Code}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "ticket_close" }),
      }),
      { params: Promise.resolve({ code: tkt2Code }) },
    );
    expect(closeRes.status).toBe(200);
    const listClosedRes = await (await dispatchAccount("GET", ["pedia-tickets"])).json();
    const tk2Closed = listClosedRes.tickets.find((t: Record<string, unknown>) => t.ticketCode === tkt2Code);
    expect(tk2Closed.status).toBe("ditutup");

    // Overview count omits closed/answered ticket and counts only open ticket 1
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/indosmm/balance")) return Response.json({ balance: 100000, currency: "IDR" });
        if (url.endsWith("/indosmm/services")) return Response.json([{ service: 101 }]);
        throw new Error(`Unexpected: ${url}`);
      }),
    );
    const ov = await (
      await adminOverviewGet(new NextRequest("https://axvara.tech/api/admin/pedia/overview"))
    ).json();
    expect(Number(ov.counts.tickets_open)).toBe(1);

    // Enforce max 5 concurrent active tickets (1 open already exists -> add 4 -> 6th hits 429)
    for (let i = 0; i < 4; i += 1) {
      const r = await dispatchAccount("POST", ["pedia-tickets"], {
        category: "other",
        message: `Pertanyaan umum ke-${i + 1} tentang pesanan saya.`,
      });
      expect(r.status).toBe(201);
    }
    const sixthTicket = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "other",
      message: "Tiket aktif keenam seharusnya ditolak anti-spam.",
    });
    expect(sixthTicket.status).toBe(429);

    // Suspended/banned/guest guards
    await db.execRun("UPDATE buyer_users SET account_status='suspended' WHERE id='user_mcp_1'");
    const suspPost = await dispatchAccount("POST", ["pedia-tickets"], {
      category: "other",
      message: "Member suspended tidak boleh kirim tiket.",
    });
    expect(suspPost.status).toBe(403);
    expect((await dispatchAccount("GET", ["pedia-tickets"])).status).toBe(200);

    clerkMock.userId = null;
    expect((await dispatchAccount("GET", ["pedia-tickets"])).status).toBe(401);
  });

  it("enforces member-only Custom MCP auth, executes all 8 member tools, isolates from admin tools, and proxies via mcp-worker", async () => {
    const { db } = setupDb();
    await seedBuyerAndCatalog(db);

    const { GET: accountGet, POST: accountPost, DELETE: accountDelete } = await import(
      "@/app/api/account/[...slug]/route"
    );
    const { POST: mcpPost } = await import("@/app/(shop)/mcp/route");
    const { POST: agentArticlesPost } = await import("@/app/api/agent/articles/route");

    const callTokens = (method: "GET" | "POST" | "DELETE", body?: unknown, query = "") => {
      const req = new NextRequest(`https://axvara.tech/api/account/mcp-tokens${query}`, {
        method,
        ...(body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      });
      if (method === "GET") return accountGet(req, { params: Promise.resolve({ slug: ["mcp-tokens"] }) });
      if (method === "POST") return accountPost(req, { params: Promise.resolve({ slug: ["mcp-tokens"] }) });
      return accountDelete(req, { params: Promise.resolve({ slug: ["mcp-tokens"] }) });
    };

    const callMcp = (rpcBody: unknown, authHeader?: string) =>
      mcpPost(
        new NextRequest("https://axvara.tech/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(authHeader ? { authorization: authHeader } : {}),
          },
          body: JSON.stringify(rpcBody),
        }),
      );

    // 1. Mint member MCP token via authenticated Console API
    const createTokRes = await callTokens("POST", { action: "create", name: "Claude Desktop" });
    expect(createTokRes.status).toBe(201);
    const createdTokJson = await createTokRes.json();
    const rawMemberToken = String(createdTokJson.rawToken);
    expect(rawMemberToken.startsWith("axv_mcp_")).toBe(true);

    // 1b. Enforce max 5 active MCP tokens per account
    const extraTokenIds: number[] = [];
    for (let i = 2; i <= 5; i += 1) {
      const extra = await callTokens("POST", { action: "create", name: `Client ${i}` });
      expect(extra.status).toBe(201);
      extraTokenIds.push(Number((await extra.json()).token.id));
    }
    const sixthToken = await callTokens("POST", { action: "create", name: "Client 6" });
    expect(sixthToken.status).toBe(409);
    for (const id of extraTokenIds) {
      expect((await callTokens("DELETE", undefined, `?id=${id}`)).status).toBe(200);
    }

    // Raw token is NEVER stored; SHA-256 hash is stored
    const storedHashRow = await db.queryFirst(
      "SELECT token_hash, token_prefix FROM buyer_mcp_tokens WHERE id=?",
      createdTokJson.token.id,
    );
    expect(storedHashRow?.token_hash).toBe(await sha256Hex(rawMemberToken));
    expect(storedHashRow?.token_hash).not.toContain(rawMemberToken);

    // Non-login cannot access /mcp or /api/account/mcp-tokens
    expect((await callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect(
      (await callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "Bearer axv_mcp_invalid000000000000000000000000"))
        .status,
    ).toBe(401);
    clerkMock.userId = null;
    expect((await callTokens("GET")).status).toBe(401);
    clerkMock.userId = "user_mcp_1";

    // 2. Active member initializes and lists ONLY 8 member tools (no editorial/admin tools)
    const initRes = await callMcp(
      { jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: "2025-06-18" } },
      `Bearer ${rawMemberToken}`,
    );
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toMatchObject({
      result: { serverInfo: { name: "axvara-member-pedia" } },
    });

    const listRes = await callMcp(
      { jsonrpc: "2.0", id: "lst", method: "tools/list" },
      `Bearer ${rawMemberToken}`,
    );
    const listJson = await listRes.json();
    const toolNames = (listJson.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(toolNames).toEqual([
      "pedia_service_monitor",
      "pedia_ai_recommendations",
      "pedia_list_my_orders",
      "pedia_refill_order",
      "pedia_cancel_order",
      "pedia_create_ticket",
      "pedia_list_tickets",
      "member_wallet_summary",
    ]);

    // 3. Isolation check: member token cannot call editorial tool or /api/agent/*,
    // and editorial agent token cannot see or call member Pedia tools!
    const callEditorialAsMember = await callMcp(
      { jsonrpc: "2.0", id: "ed", method: "tools/call", params: { name: "create_article_draft", arguments: {} } },
      `Bearer ${rawMemberToken}`,
    );
    expect((await callEditorialAsMember.json()).result.isError).toBe(true);

    const directAgentAttempt = await agentArticlesPost(
      new NextRequest("https://axvara.tech/api/agent/articles", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${rawMemberToken}` },
        body: JSON.stringify({}),
      }),
    );
    expect(directAgentAttempt.status).toBe(401);

    const editorialToken = await makeAgentToken();
    await db.execRun(
      `INSERT INTO agent_tokens (name, token_prefix, token_hash, scopes, is_active, created_at)
       VALUES ('Bot Konten', ?, ?, '["context:read"]', 1, datetime('now'))`,
      editorialToken.prefix,
      editorialToken.hash,
    );
    const edToolsJson = await (
      await callMcp({ jsonrpc: "2.0", id: "edlist", method: "tools/list" }, `Bearer ${editorialToken.raw}`)
    ).json();
    expect((edToolsJson.result.tools as Array<{ name: string }>).map((t) => t.name)).not.toContain(
      "pedia_list_my_orders",
    );

    // 4. Execute all 8 Member MCP Tools end-to-end
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://axvara.test/mcp") {
          return mcpPost(
            new NextRequest(url, {
              method: init?.method ?? "POST",
              headers: init?.headers,
              body: init?.body,
            }),
          );
        }
        if (url === "https://proxy.axvara.test/indosmm/refill") {
          return Response.json({ refill: "rf_888" });
        }
        if (url === "https://proxy.axvara.test/indosmm/ticket_create") {
          return Response.json({ ok: true, accepted: true, ticket_id: "902" });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await callMcp(
        { jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } },
        `Bearer ${rawMemberToken}`,
      );
      const body = await res.json();
      return {
        isError: Boolean(body.result?.isError),
        payload: JSON.parse(String(body.result?.content?.[0]?.text ?? "{}")) as Record<string, unknown>,
      };
    };

    const monitorRes = await callTool("pedia_service_monitor", { platform: "instagram", only_healthy: true });
    expect(monitorRes.isError).toBe(false);
    expect((monitorRes.payload.services as Array<Record<string, unknown>>)).toHaveLength(1);
    expect(JSON.stringify(monitorRes.payload).toLowerCase()).not.toContain("indosmm");

    const aiRes = await callTool("pedia_ai_recommendations", { tab: "recent" });
    expect(aiRes.isError).toBe(false);
    expect((aiRes.payload.items as Array<Record<string, unknown>>)).toHaveLength(1);

    const myOrdersRes = await callTool("pedia_list_my_orders", {});
    expect(myOrdersRes.isError).toBe(false);
    const orderCodes = (myOrdersRes.payload.orders as Array<{ code: string }>).map((o) => o.code);
    expect(orderCodes).toEqual(["AXP-20261206-QUEU0002", "AXP-20261206-COMP0001"]);
    expect(orderCodes).not.toContain("AXP-20261206-OTHR0003");
    expect(JSON.stringify(myOrdersRes.payload)).not.toContain("77001");

    const refillRes = await callTool("pedia_refill_order", { order_code: "AXP-20261206-COMP0001" });
    expect(refillRes.isError).toBe(false);
    expect(refillRes.payload).toMatchObject({ ok: true, mode: "api" });

    // Cancel queued pre-submit order -> auto-refunds Rp29.000 to Shopping Balance!
    const cancelRes = await callTool("pedia_cancel_order", { order_code: "AXP-20261206-QUEU0002" });
    expect(cancelRes.isError).toBe(false);
    expect(cancelRes.payload).toMatchObject({
      ok: true,
      mode: "queued_refunded",
      status: "canceled",
      refundedAmount: 29000,
    });

    const createTicketRes = await callTool("pedia_create_ticket", {
      category: "speed_up",
      order_code: "AXP-20261206-COMP0001",
      message: "Dicek via MCP mohon bantu percepat.",
    });
    expect(createTicketRes.isError).toBe(false);
    expect(createTicketRes.payload.ok).toBe(true);

    const listTicketsRes = await callTool("pedia_list_tickets", {});
    expect(listTicketsRes.isError).toBe(false);
    expect((listTicketsRes.payload.tickets as Array<Record<string, unknown>>)).toHaveLength(1);

    const walletRes = await callTool("member_wallet_summary", {});
    expect(walletRes.isError).toBe(false);
    expect(walletRes.payload).toMatchObject({ shopping: 29000, affiliate: 0 });
    const walletSnapshot = await readBuyerWallet(db, "user_mcp_1");
    expect(walletSnapshot.shopping).toBe(29000);

    // 5. Verify mcp-worker forwards Bearer axv_mcp_... cleanly
    const workerRes = await worker.fetch(
      new Request("https://mcp.axvara.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawMemberToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "wrk",
          method: "tools/call",
          params: { name: "member_wallet_summary", arguments: {} },
        }),
      }),
      { AXVARA_API_ORIGIN: "https://axvara.test" },
    );
    expect(workerRes.status).toBe(200);
    const workerBody = await workerRes.json();
    expect(JSON.parse(workerBody.result.content[0].text)).toMatchObject({ shopping: 29000 });

    // 6. Suspended/banned member immediately loses MCP access even with valid token
    await db.execRun("UPDATE buyer_users SET account_status='suspended' WHERE id='user_mcp_1'");
    expect(
      (await callMcp({ jsonrpc: "2.0", id: "susp", method: "tools/list" }, `Bearer ${rawMemberToken}`)).status,
    ).toBe(403);
    await db.execRun("UPDATE buyer_users SET account_status='banned' WHERE id='user_mcp_1'");
    expect(
      (await callMcp({ jsonrpc: "2.0", id: "ban", method: "tools/list" }, `Bearer ${rawMemberToken}`)).status,
    ).toBe(403);
    await db.execRun("UPDATE buyer_users SET account_status='active' WHERE id='user_mcp_1'");

    // 7. Revoking token permanently blocks further MCP calls
    const revokeRes = await callTokens("DELETE", undefined, `?id=${createdTokJson.token.id}`);
    expect(revokeRes.status).toBe(200);
    expect(
      (await callMcp({ jsonrpc: "2.0", id: "rev", method: "tools/list" }, `Bearer ${rawMemberToken}`)).status,
    ).toBe(401);
  });
});
