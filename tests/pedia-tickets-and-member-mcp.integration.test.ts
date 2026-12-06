import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import { materializeIndoSmmAutoCatalog } from "@/lib/pedia/indosmm-auto-catalog";
import { reconcilePediaAutoTierHealth } from "@/lib/pedia/service-stats";
import { createPediaQuoteToken } from "@/lib/pedia/quote";
import { makeAgentToken } from "@/lib/agent-auth";
import { creditWallet } from "@/lib/wallet";
import { readBuyerWallet } from "@/lib/wallet/link";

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

describe("Pedia hybrid automated tickets, IndoSMM VPS bridge & member web monitor", () => {
  it("handles hybrid ticket forwarding (proxy success + fallback_admin), strict ownership/status guards, and white-labeled admin reply", async () => {
    const { db } = setupDb();
    await seedBuyerAndCatalog(db);

    let proxyTicketMode: "ok" | "fail" = "ok";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://proxy.axvara.test/indosmm/refill") {
          // Force fallback to ticket_create in this test case so admin queue & retry are exercised
          return Response.json({ error: "refill_api_cooldown" });
        }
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

  it("gates /api/account/pedia-monitor to members, logs service updates white-label, bridges live specs, auto-executes refill tickets while rejecting cancel tickets, retires axv_mcp_, and enforces Rp2.000 auto floor in wallet checkout", async () => {
    const { db } = setupDb();
    await seedBuyerAndCatalog(db);
    await db.execRun("UPDATE pedia_supplier_services SET present=1");

    const { GET: accountGet, POST: accountPost } = await import(
      "@/app/api/account/[...slug]/route"
    );
    const { POST: mcpPost } = await import("@/app/(shop)/mcp/route");
    const callAccount = (method: "GET" | "POST", slug: string[], body?: unknown, query = "") =>
      (method === "GET" ? accountGet : accountPost)(
        new NextRequest(`https://axvara.tech/api/account/${slug.join("/")}${query}`, {
          method,
          ...(body !== undefined
            ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
            : {}),
        }),
        { params: Promise.resolve({ slug }) },
      );

    // 1. Old axv_mcp_ endpoints & member MCP bearer tokens are completely retired (404 / 401)
    expect((await callAccount("GET", ["mcp-tokens"])).status).toBe(404);
    expect(
      (
        await mcpPost(
          new NextRequest("https://axvara.tech/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer axv_mcp_000000000000000000000000000000000000",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          }),
        )
      ).status,
    ).toBe(401);

    const edTok = await makeAgentToken();
    await db.execRun(
      `INSERT INTO agent_tokens (name, token_prefix, token_hash, scopes, is_active, created_at)
       VALUES ('EditorialBot', ?, ?, '["context:read"]', 1, datetime('now'))`,
      edTok.prefix,
      edTok.hash,
    );
    const edInit = await mcpPost(
      new NextRequest("https://axvara.tech/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${edTok.raw}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
    );
    expect(edInit.status).toBe(200);
    const edTools = ((await edInit.json()).result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(edTools).toContain("get_store_context");
    expect(edTools).not.toContain("pedia_list_my_orders");

    // 2. Non-login guests receive 401 on member-only monitor & tickets endpoints
    clerkMock.userId = null;
    expect((await callAccount("GET", ["pedia-monitor"])).status).toBe(401);
    expect((await callAccount("GET", ["pedia-monitor"], undefined, "?describeTierId=1")).status).toBe(401);
    expect((await callAccount("GET", ["pedia-tickets"])).status).toBe(401);
    clerkMock.userId = "user_mcp_1";

    // 3. Auto-catalog sync + health reconciliation populate white-label pedia_service_updates
    await db.execRun(
      `INSERT INTO pedia_supplier_services
         (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, api_refill, api_cancel, present, first_seen_at)
       VALUES
         ('indosmm', 202, 'TikTok Views HQ &amp; Indonesia Fast [IndoSMM]', 'TikTok Views', 'Default', 3000, 100, 50000, 0, 1, 1, datetime('now'))`,
    );
    await materializeIndoSmmAutoCatalog(db, { serviceIds: [202] });
    await db.execRun(
      `UPDATE pedia_supplier_services SET rate_idr_per_1k = 2000 WHERE supplier='indosmm' AND service_id=202`,
    );
    await materializeIndoSmmAutoCatalog(db, { serviceIds: [202] });
    await db.execRun(
      `INSERT INTO pedia_service_stats (supplier, service_id, orders_7d, success_rate, cancel_rate, refill_rate, ai_score, updated_at)
       VALUES ('indosmm', 202, 20, 45, 55, 0, 30, datetime('now'))`,
    );
    await reconcilePediaAutoTierHealth(db);

    const updateRows = await db.queryAll("SELECT change_type, service_name FROM pedia_service_updates ORDER BY id ASC");
    const changeTypes = updateRows.map((r) => String(r.change_type));
    expect(changeTypes).toContain("service_added");
    expect(changeTypes).toContain("price_down");
    expect(changeTypes).toContain("service_disabled");
    expect(JSON.stringify(updateRows).toLowerCase()).not.toContain("indosmm");
    expect(JSON.stringify(updateRows)).not.toContain("&amp;");

    // 4. Member monitor returns liveTelemetry + serviceUpdates + pausedServices + bridged white-label specs
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://proxy.axvara.test/indosmm/service_description") {
          return Response.json({
            ok: true,
            service: 101,
            quality: "High Quality",
            startTime: "0-15 Minutes",
            speed: "50K/Day",
            refillText: "Refill 30 Hari via IndoSMM",
            linkExample: "https://www.instagram.com/axvara/",
            description: "Format link: https://www.instagram.com/axvara/ · Diproses oleh indosmm.id",
          });
        }
        if (url === "https://proxy.axvara.test/indosmm/refill") {
          return Response.json({ refill: "rf_auto_1" });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    const monRes = await callAccount("GET", ["pedia-monitor"]);
    expect(monRes.status).toBe(200);
    const monJson = await monRes.json();
    expect(monJson.ok).toBe(true);
    expect(monJson.liveTelemetry).toMatchObject({ completed24h: 1, activeQueue: 2 });
    expect(monJson.serviceUpdates.length).toBeGreaterThanOrEqual(3);
    expect(monJson.pausedServices.length).toBeGreaterThanOrEqual(1);
    const rawMonitorText = JSON.stringify(monJson).toLowerCase();
    expect(rawMonitorText).not.toContain("indosmm");
    expect(rawMonitorText).not.toContain("77001");

    const tierId101Row = await db.queryFirst(
      "SELECT id FROM pedia_tiers WHERE supplier='indosmm' AND supplier_service_id=101",
    );
    const specRes = await callAccount(
      "GET",
      ["pedia-monitor"],
      undefined,
      `?describeTierId=${Number(tierId101Row?.id)}`,
    );
    expect(specRes.status).toBe(200);
    const specJson = await specRes.json();
    expect(specJson.spec).toMatchObject({
      tierId: Number(tierId101Row?.id),
      source: "bridge",
      startTime: "0-15 Minutes",
      speed: "50K/Day",
    });
    expect(JSON.stringify(specJson).toLowerCase()).not.toContain("indosmm");

    // 5. Creating a refill ticket automatically invokes API refill; cancel category is retired (400) and does not cancel order
    const autoRefillTicket = await callAccount("POST", ["pedia-tickets"], {
      category: "refill",
      orderCode: "AXP-20261206-COMP0001",
      message: "Tolong proses refill otomatis untuk order selesai ini.",
    });
    expect(autoRefillTicket.status).toBe(201);
    const refillTicketJson = await autoRefillTicket.json();
    expect(refillTicketJson.ticket.status).toBe("dijawab");
    expect(refillTicketJson.ticket.adminReply).toBeTruthy();

    const rejectedCancelTicket = await callAccount("POST", ["pedia-tickets"], {
      category: "cancel",
      orderCode: "AXP-20261206-QUEU0002",
      message: "Salah link target, mohon batalkan pesanan yang masih antri.",
    });
    expect(rejectedCancelTicket.status).toBe(400);
    const cancelRejectJson = await rejectedCancelTicket.json();
    expect(cancelRejectJson.reason).toBe("invalid_category");
    const walletAfter = await readBuyerWallet(db, "user_mcp_1");
    expect(walletAfter.shopping).toBe(0);
    const queuedItemAfter = await db.queryFirst(
      "SELECT status FROM pedia_order_items WHERE order_code=?",
      "AXP-20261206-QUEU0002",
    );
    expect(queuedItemAfter?.status).toBe("queued");

    // Seed wallet balance for step 6 wallet checkout test (independent of retired cancel ticket)
    await creditWallet(db, {
      identity: { kind: "buyer", id: "user_mcp_1" },
      wallet: "shopping",
      amount: 20_000,
      reason: "admin_adjustment",
      reference: "seed:step6",
      idempotencyKey: "seed:step6:user_mcp_1",
    });

    // 6. Recover service 202 (logs service_reenabled) and verify wallet checkout uses pediaEffectiveMinOrderRp(tier) = Rp2.000!
    await db.execRun(
      `UPDATE pedia_service_stats SET success_rate=98, cancel_rate=2, ai_score=90 WHERE supplier='indosmm' AND service_id=202`,
    );
    await reconcilePediaAutoTierHealth(db);
    const reenabledRows = await db.queryAll(
      "SELECT change_type FROM pedia_service_updates WHERE change_type='service_reenabled'",
    );
    expect(reenabledRows.length).toBeGreaterThanOrEqual(1);

    process.env.BUYER_ORDER_ACCESS_SECRET = "order-access-test-secret-for-vitest-only";
    const lowQtyTierRow = await db.queryFirst(
      "SELECT id, product_id FROM pedia_tiers WHERE supplier='indosmm' AND supplier_service_id=202 AND is_active=1",
    );
    expect(lowQtyTierRow?.id).toBeTruthy();
    const { token: qTok } = await createPediaQuoteToken({
      product_id: Number(lowQtyTierRow!.product_id),
      tier_id: Number(lowQtyTierRow!.id),
      supplier: "indosmm",
      supplier_service_id: 202,
      supplier_rate_snapshot: 2000,
      quantity: 100,
      unit_price: 20,
      total: 2000,
      target_raw: "https://www.tiktok.com/@axvara/video/12345",
      target_normalized: "https://www.tiktok.com/@axvara/video/12345",
      credit_code_hash: null,
      credit_used: 0,
    });
    const payWalletRes = await callAccount("POST", ["pedia", "pay-wallet"], {
      quote_token: qTok,
      customer_wa: "6281234567890",
      customer_email: "raka@example.com",
    });
    // Should NOT reject with price_changed between Rp2.000 quote & wallet checkout; creates paid order with Rp2.000!
    expect(payWalletRes.status).toBe(201);
    const payJson = await payWalletRes.json();
    expect(payJson.subtotal).toBe(2000);
    expect(
      (await db.queryFirst("SELECT payment_status FROM orders WHERE code=?", payJson.code))?.payment_status,
    ).toBe("paid");
  });
});
