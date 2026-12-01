import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireAdmin: vi.fn(async () => ({ email: "admin@axvara.test", role: "admin" })),
}));

vi.mock("@/lib/pedia/proxy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pedia/proxy")>();
  return {
    ...actual,
    callPediaProxy: vi.fn(),
  };
});

import { POST as gamesQuotePost } from "@/app/api/games/quote/route";
import { POST as gamesOrdersPost } from "@/app/api/games/orders/route";
import { POST as gamesNicknamePost } from "@/app/api/games/nickname/route";
import { GET as adminGamesProductsGet } from "@/app/api/admin/games/products/route";
import { gamesAdminSyncStatus, listGamesProducts } from "@/lib/games/admin";
import { gamesApprovalTag, preflightGamesSource } from "@/lib/telegram/games-checkout";
import { gamesSkContractDigest } from "@/lib/games/registry";
import { applyPediaDiff } from "@/lib/pedia/sync";
import { POST as pediaCancelPost } from "@/app/api/pedia/orders/[code]/cancel/route";
import { retryPendingPediaEmails } from "@/lib/pedia/notify-retry";
import { executePediaRefill } from "@/lib/pedia/refill-action";
import { callPediaProxy } from "@/lib/pedia/proxy";
import { GET as adminPediaOrdersGet } from "@/app/api/admin/pedia/orders/route";
import { GET as adminPediaOverviewGet } from "@/app/api/admin/pedia/overview/route";

const CONTRACT_JSON = JSON.stringify({
  version: 1,
  fields: [{ key: "note", label: "User ID", required: true, input: "text", min: 1, max: 50 }],
  requires_zone_id: false,
  validation_available: true,
  open_denom: false,
  supported: true,
  reason: null,
});

function jsonReq(url: string, body: unknown, method = "POST") {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  clearRateLimitBucketsForTest();
});

describe("Wave P1 Cluster 3 — Games & Pedia regressions", () => {
  it("[H-06] games_meta.hidden = 1 blocks web quote, web order, nickname check, and Telegram preflight", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("ADMIN_JWT_SECRET", "wave-p1-games-secret");
    vi.stubEnv("GAMES_SK_ENABLED", "true");
    vi.stubEnv("SEKALIPAY_ENABLED", "true");
    vi.stubEnv("SEKALIPAY_API_KEY", "fixture-sk");
    vi.stubEnv("SEKALIPAY_SANDBOX", "");
    vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MAINTENANCE", "false");
    try {
      fx.sql.prepare(`
        INSERT INTO games_meta(slug, display_name, hidden) VALUES('secret-game', 'Secret Game', 0)
      `).run();
      fx.sql.prepare(`
        INSERT INTO games_products(id, buyer_sku_code, game_brand, product_name, cost, sell_price, seller_active, enabled,
          supplier, supplier_active, sk_variant_id, sk_product_id, sk_product_name, game_slug, stock, min_order, required_fields_json)
        VALUES(501, 'sk:501', 'Secret Game', '100 Gems', 10000, 12000, 1, 1,
          'sekalipay', 1, 501, 50, 'Secret Game', 'secret-game', -1, 1, ?)
      `).run(CONTRACT_JSON);

      // First obtain a valid quote while visible.
      const okQuote = await gamesQuotePost(jsonReq("https://axvara.test/api/games/quote", {
        slug: "secret-game",
        buyer_sku_code: "sk:501",
        fields: { note: "123456" },
      }));
      expect(okQuote.status).toBe(200);
      const { quote_token } = await okQuote.json() as { quote_token: string };

      // Now admin hides the game.
      fx.sql.exec("UPDATE games_meta SET hidden=1 WHERE slug='secret-game'");

      // 1. Web quote rejects hidden game with 409 sku_unavailable.
      const hiddenQuote = await gamesQuotePost(jsonReq("https://axvara.test/api/games/quote", {
        slug: "secret-game",
        buyer_sku_code: "sk:501",
        fields: { note: "123456" },
      }));
      expect(hiddenQuote.status).toBe(409);
      expect((await hiddenQuote.json()).error).toBe("sku_unavailable");

      // 2. Web order using the previously signed quote rejects with 409 quote_stale.
      const hiddenOrder = await gamesOrdersPost(jsonReq("https://axvara.test/api/games/orders", {
        quote_token,
        payment_method: "qris",
        whatsapp: "081234567890",
        email: "h06@example.test",
      }));
      expect(hiddenOrder.status).toBe(409);
      expect((await hiddenOrder.json()).error).toBe("quote_stale");

      // 3. Nickname check rejects hidden game with 409 not_sellable.
      const hiddenNick = await gamesNicknamePost(jsonReq("https://axvara.test/api/games/nickname", {
        slug: "secret-game",
        buyer_sku_code: "sk:501",
        fields: { note: "123456" },
      }));
      expect(hiddenNick.status).toBe(409);
      expect((await hiddenNick.json()).error).toBe("not_sellable");

      // 4. Telegram preflight rejects hidden game as unavailable.
      const digest = await gamesSkContractDigest(CONTRACT_JSON);
      const tag = await gamesApprovalTag({
        productId: 501,
        skVariantId: 501,
        price: 12000,
        cost: 10000,
        contractDigest: digest,
        display: "123456",
      });
      const tgPre = await preflightGamesSource(
        {
          kind: "games",
          productId: 501,
          sku: "sk:501",
          skVariantId: 501,
          slug: "secret-game",
          note: "123456",
          contractDigest: digest,
          costSnapshot: 10000,
        },
        12000,
        tag,
        createDatabaseAccess(fx.db),
      );
      expect(tgPre).toEqual({ ok: false, reason: "unavailable" });
    } finally {
      fx.close();
    }
  });

  it("[H-17] Games Admin sellable filter, sync StatCard count, and API item flag include Sekalipay stock = -1", async () => {
    const fx = createD1Fixture();
    try {
      fx.sql.prepare(`
        INSERT INTO games_products(id, buyer_sku_code, game_brand, product_name, cost, sell_price, seller_active, enabled,
          supplier, supplier_active, sk_variant_id, sk_product_id, sk_product_name, game_slug, unlimited_stock, stock, min_order, required_fields_json)
        VALUES
          (601, 'sk:601', 'Free Fire', '70 Diamonds', 9000, 10500, 1, 1, 'sekalipay', 1, 601, 60, 'Free Fire', 'free-fire', 0, -1, 1, ?),
          (602, 'sk:602', 'Free Fire', 'Out Of Stock', 9000, 10500, 1, 1, 'sekalipay', 1, 602, 60, 'Free Fire', 'free-fire', 0, 0, 1, ?)
      `).run(CONTRACT_JSON, CONTRACT_JSON);

      const db = createDatabaseAccess(fx.db);
      const filtered = await listGamesProducts(db, { sellable: true });
      expect(filtered.total).toBe(1);
      expect(filtered.items.map((r) => r.buyer_sku_code)).toEqual(["sk:601"]);

      const status = await gamesAdminSyncStatus(db);
      expect(status.counts.sellable).toBe(1);

      const res = await adminGamesProductsGet(new NextRequest("https://axvara.test/api/admin/games/products?sellable=1"));
      expect(res.status).toBe(200);
      const body = await res.json() as { items: Array<{ buyer_sku_code: string; sellable: boolean }>; sync: { counts: { sellable: number } } };
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ buyer_sku_code: "sk:601", sellable: true });
      expect(body.sync.counts.sellable).toBe(1);
    } finally {
      fx.close();
    }
  });

  it("[H-18] Pedia applyPediaDiff margin guard checks ALL packages (disables tier when large package loses margin even if smallest passes)", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "false");
    try {
      fx.sql.exec(`
        INSERT INTO pedia_supplier_services(supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, present)
          VALUES('indosmm', 777, 'IG Followers', 'Instagram', 'Default', 1000, 100, 50000, 1);
        INSERT INTO pedia_products(id, slug, platform, metric, target_kind, name, packages_json, step, is_active)
          VALUES(10, 'ig-followers', 'instagram', 'followers', 'profile', 'IG Followers', '[100, 10000]', 100, 1);
        INSERT INTO pedia_tiers(id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, rate_snapshot, package_prices_json, is_active)
          VALUES(10, 10, 'standar', 'indosmm', 777, 'G1', 20, 500, 1000, '{"100":2000,"10000":12000}', 1);
      `);
      // Spike rate from 1000 -> 1500 per 1k:
      // - 100 pkg: cost=150, stored price=2000 -> profit 1850 >= 500 (PASSES!)
      // - 10000 pkg: cost=15000, stored price=12000 -> profit -3000 < 500 (FAILS!)
      const db = createDatabaseAccess(fx.db);
      const diff = await applyPediaDiff(
        db,
        "indosmm",
        [{
          service_id: 777,
          name: "IG Followers",
          category: "Instagram",
          type: "Default",
          rate: 1500,
          min_qty: 100,
          max_qty: 50000,
          api_refill: 0,
          api_cancel: 0,
          api_dripfeed: 0,
        }],
        [],
        "IDR",
      );
      expect(diff.tiersAutoDisabled).toEqual([{ tierId: 10, reason: "margin" }]);
      const tier = fx.sql.prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE id=10").get() as Record<string, unknown>;
      expect(tier).toEqual({ is_active: 0, auto_disabled_reason: "margin" });
    } finally {
      fx.close();
    }
  });

  it("[H-19] Pedia web cancel immediately expires pedia_order_items even with >5 older expired checkouts ahead of it", async () => {
    const fx = createD1Fixture();
    try {
      fx.sql.exec(`
        INSERT INTO pedia_supplier_services(supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, present)
          VALUES('indosmm', 801, 'IG Likes', 'Instagram', 'Default', 1000, 100, 10000, 1);
        INSERT INTO pedia_products(id, slug, platform, metric, target_kind, name, packages_json, step, is_active)
          VALUES(20, 'ig-likes', 'instagram', 'likes', 'post', 'IG Likes', '[100]', 100, 1);
        INSERT INTO pedia_tiers(id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, rate_snapshot, package_prices_json, is_active)
          VALUES(20, 20, 'standar', 'indosmm', 801, 'G1', 20, 500, 1000, '{"100":2000}', 1);
      `);
      // Seed 6 older expired Pedia orders (exceeding LIMIT 5)
      for (let i = 1; i <= 6; i++) {
        const oldCode = `AXP-20261101-OLD0000${i}`;
        fx.sql.prepare(`
          INSERT INTO orders(code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, expires_at)
          VALUES(?, 'Old', '628111111100', 'old@example.test', '[]', 2000, 'qris', 'kadaluarsa', 'expired', 'web', 'pedia', datetime('now','-1 hour'))
        `).run(oldCode);
        fx.sql.prepare(`
          INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
          VALUES(?, 20, 20, '{}', 'https://instagram.com/p/old', 'https://instagram.com/p/old', 100, 2000, 2000, 'indosmm', 801, 1000, 'awaiting_payment')
        `).run(oldCode);
      }

      // Now seed the 7th pending web Pedia order and cancel it via POST /api/pedia/orders/[code]/cancel
      const code = "AXP-20261201-H1900001";
      fx.sql.prepare(`
        INSERT INTO orders(code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, expires_at, buyer_access_version)
        VALUES(?, 'Buyer H19', '628123456789', 'h19@example.test', '[]', 2000, 'qris', 'pending', 'pending', 'web', 'pedia', datetime('now','+15 minutes'), 0)
      `).run(code);
      fx.sql.prepare(`
        INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
        VALUES(?, 20, 20, '{}', 'https://instagram.com/p/target', 'https://instagram.com/p/target', 100, 2000, 2000, 'indosmm', 801, 1000, 'queued')
      `).run(code);

      const res = await pediaCancelPost(
        jsonReq(`https://axvara.test/api/pedia/orders/${code}/cancel`, { contact: "h19@example.test" }),
        { params: Promise.resolve({ code }) },
      );
      expect(res.status).toBe(200);
      expect(fx.sql.prepare("SELECT status FROM pedia_order_items WHERE order_code=?").get(code)).toEqual({ status: "expired" });
    } finally {
      fx.close();
    }
  });

  it("[H-20] Pedia email retry skips null-email Telegram orders so Web buyer emails are never starved", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("FORWARD_FROM_EMAIL", "noreply@axvara.tech");
    try {
      fx.sql.exec(`
        INSERT INTO pedia_supplier_services(supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, present)
          VALUES('indosmm', 802, 'IG Views', 'Instagram', 'Default', 500, 100, 10000, 1);
        INSERT INTO pedia_products(id, slug, platform, metric, target_kind, name, packages_json, step, is_active)
          VALUES(21, 'ig-views', 'instagram', 'views', 'post', 'IG Views', '[100]', 100, 1);
        INSERT INTO pedia_tiers(id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, rate_snapshot, package_prices_json, is_active)
          VALUES(21, 21, 'standar', 'indosmm', 802, 'G1', 20, 500, 500, '{"100":2000}', 1);
      `);
      // Seed 1 older Web order with a real email
      const webCode = "AXP-20261201-H20WEB01";
      fx.sql.prepare(`
        INSERT INTO orders(code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, paid_at)
        VALUES(?, 'Web Buyer', '628123456700', 'webbuyer@example.test', '[]', 2000, 'qris', 'lunas', 'paid', 'web', 'pedia', datetime('now','-10 minutes'))
      `).run(webCode);
      fx.sql.prepare(`
        INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
        VALUES(?, 21, 21, '{"product_name":"IG Views","tier_label":"Standard"}', 'https://instagram.com/p/w', 'https://instagram.com/p/w', 100, 2000, 2000, 'indosmm', 802, 500, 'queued')
      `).run(webCode);

      // Seed 7 NEWER Telegram orders with NULL customer_email (more than RETRY_LIMIT=6, sorting ahead by paid_at DESC!)
      for (let i = 1; i <= 7; i++) {
        const tgCode = `AXP-20261201-H20TG00${i}`;
        fx.sql.prepare(`
          INSERT INTO orders(code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, paid_at)
          VALUES(?, 'TG Buyer', '', NULL, '[]', 2000, 'qris', 'lunas', 'paid', 'telegram', 'pedia', datetime('now','-1 minute'))
        `).run(tgCode);
        fx.sql.prepare(`
          INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status)
          VALUES(?, 21, 21, '{"product_name":"IG Views","tier_label":"Standard"}', 'https://instagram.com/p/t', 'https://instagram.com/p/t', 100, 2000, 2000, 'indosmm', 802, 500, 'queued')
        `).run(tgCode);
      }

      const recipients: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: { body?: string }) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { to?: string[] | string };
        recipients.push(Array.isArray(parsed.to) ? parsed.to.join(",") : String(parsed.to ?? ""));
        return new Response(JSON.stringify({ id: "em-h20" }), { status: 200 });
      }));

      const retried = await retryPendingPediaEmails(createDatabaseAccess(fx.db), { paceMs: 0 });
      expect(retried).toBe(1);
      expect(recipients).toEqual(["webbuyer@example.test"]);
    } finally {
      fx.close();
    }
  });

  it("[H-21] executePediaRefill returns honest errors on supplier rejection/proxy failure, and admin queue surfaces older pending refills beyond LIMIT 100", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "false");
    try {
      fx.sql.exec(`
        INSERT INTO pedia_supplier_services(supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, api_refill, present)
          VALUES('indosmm', 803, 'IG Refill', 'Instagram', 'Default', 1000, 100, 10000, 1, 1);
        INSERT INTO pedia_products(id, slug, platform, metric, target_kind, name, packages_json, step, is_active)
          VALUES(22, 'ig-refill', 'instagram', 'followers', 'profile', 'IG Refill', '[100]', 100, 1);
        INSERT INTO pedia_tiers(id, product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, refill_days, rate_snapshot, package_prices_json, is_active)
          VALUES(22, 22, 'standar', 'indosmm', 803, 'G1', 20, 500, 30, 1000, '{"100":2000}', 1);
      `);
      const seedCompleted = (code: string, createdOffset: string, refillStatus: string | null = null) => {
        fx.sql.prepare(`
          INSERT INTO orders(code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, paid_at, created_at)
          VALUES(?, 'Buyer', '628123456701', 'h21@example.test', '[]', 2000, 'qris', 'lunas', 'paid', 'web', 'pedia', datetime('now', ?), datetime('now', ?))
        `).run(code, createdOffset, createdOffset);
        fx.sql.prepare(`
          INSERT INTO pedia_order_items(order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, supplier, supplier_service_id, supplier_rate_snapshot, status, supplier_order_id, completed_at, refill_status, created_at)
          VALUES(?, 22, 22, '{"refill_days":30,"refill_anchor":"completed"}', 'https://instagram.com/u', 'https://instagram.com/u', 100, 2000, 2000, 'indosmm', 803, 1000, 'completed', ?, datetime('now','-1 day'), ?, datetime('now', ?))
        `).run(code, `SUP-${code}`, refillStatus, createdOffset);
      };

      const db = createDatabaseAccess(fx.db);

      // Case A: Supplier rejects refill (api_error) -> ok: false, status 409, reason supplier_rejected
      const codeReject = "AXP-20261201-H21REJ01";
      seedCompleted(codeReject, "-2 days");
      vi.mocked(callPediaProxy).mockResolvedValueOnce({ ok: false, kind: "api_error", status: 400, message: "No drop detected" } as never);
      const resReject = await executePediaRefill(db, codeReject, "id");
      expect(resReject).toMatchObject({ ok: false, status: 409, reason: "supplier_rejected" });
      expect(fx.sql.prepare("SELECT refill_status FROM pedia_order_items WHERE order_code=?").get(codeReject)).toEqual({ refill_status: "supplier_rejected" });

      // Case B: Proxy network failure -> ok: false, status 502, reason needs_check
      const codeErr = "AXP-20261201-H21ERR01";
      seedCompleted(codeErr, "-2 days");
      vi.mocked(callPediaProxy).mockResolvedValueOnce({ ok: false, kind: "network_error", status: 502, message: "timeout" } as never);
      const resErr = await executePediaRefill(db, codeErr, "id");
      expect(resErr).toMatchObject({ ok: false, status: 502, reason: "needs_check" });
      expect(fx.sql.prepare("SELECT refill_status FROM pedia_order_items WHERE order_code=?").get(codeErr)).toEqual({ refill_status: "needs_check" });

      // Case C: Oldest completed order with pending manual_requested refill buried under 105 newer completed orders
      const codeOldRefill = "AXP-20261001-H21OLD01";
      seedCompleted(codeOldRefill, "-20 days", "manual_requested");
      for (let i = 1; i <= 105; i++) {
        seedCompleted(`AXP-20261201-H21N${String(i).padStart(4, "0")}`, "-1 hour", null);
      }

      const ordersRes = await adminPediaOrdersGet(new NextRequest("https://axvara.test/api/admin/pedia/orders?status=&supplier="));
      expect(ordersRes.status).toBe(200);
      const ordersJson = await ordersRes.json() as { rows: Array<{ order_code: string; refill_status: string | null }> };
      expect(ordersJson.rows).toHaveLength(100);
      const topCodes = ordersJson.rows.slice(0, 2).map((r) => r.order_code);
      expect(topCodes).toContain(codeOldRefill);
      expect(topCodes).toContain(codeErr);

      vi.mocked(callPediaProxy).mockResolvedValue({ ok: true, status: 200, data: { balance: "50000", currency: "IDR" } } as never);
      const overviewRes = await adminPediaOverviewGet(new NextRequest("https://axvara.test/api/admin/pedia/overview"));
      expect(overviewRes.status).toBe(200);
      const overviewJson = await overviewRes.json() as { counts: { needs_check: number; refill_pending: number } };
      expect(overviewJson.counts.refill_pending).toBe(2);
      expect(overviewJson.counts.needs_check).toBeGreaterThanOrEqual(2);
    } finally {
      fx.close();
    }
  });
});
