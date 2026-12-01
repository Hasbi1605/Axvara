import { afterEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture, stubFulfillmentKey } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { encryptSecret } from "@/lib/fulfillment/crypto";
import { processTunvnOrders } from "@/lib/tunvn/orders";
import { processStorebatOrders } from "@/lib/storebat/orders";
import { processMiraiOrders } from "@/lib/mirai/orders";
import { processPixelverifOrders } from "@/lib/pixelverif/orders";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Wave P1 Cluster 2 — TUNVN, StoreBat, Mirai & PixelVerif regressions", () => {
  it("[H-13] TUNVN settles sealed non-JSON receipt as invalid_receipt and stops 3-minute auto-recovery loop", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("TUNVN_ENABLED", "true");
    vi.stubEnv("TUNVN_SYNC_ENABLED", "true");
    vi.stubEnv("TUNVN_API_KEY", "tv-key");
    vi.stubEnv("TUNVN_API_BASE_URL", "https://tunvn.test");
    try {
      const code = "AXV-20991231-H1300001";
      fx.sql.exec(`
        INSERT INTO products(id,name,slug,price,stock,is_active,source,fulfillment_mode)
          VALUES(1,'Cursor Pro','cursor-pro',50000,-1,1,'manual','manual');
        INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active)
          VALUES(1,1,'TV-10','1 Bulan',50000,-1,'manual',1);
        INSERT INTO tunvn_products(supplier_product_id,name,price_usdt,stock,fx_idr_per_usdt)
          VALUES(10,'Cursor Pro',3.0,5,16000);
      `);
      const items = [{
        product_id: 1,
        variant_id: 1,
        name: "Cursor Pro",
        price: 50000,
        qty: 1,
        tunvn_eligibility: { version: 1, kind: "account", source_variant_id: 1, source_product_id: 10, source_unit_b: null, quantity: 1, cost_usdt: 3.0 },
      }];
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
        VALUES(?,'Buyer H13','628111111114','h13@example.test',?,50000,'qris','lunas','paid','web','queued',datetime('now'))
      `).run(code, JSON.stringify(items));
      fx.sql.prepare(`
        INSERT INTO fulfillment_items(order_code,item_index,product_id,variant_id,qty,fulfillment_mode,recipient_channel,status,attempt_count,next_attempt_at)
        VALUES(?,0,1,1,1,'manual','web','queued',0,datetime('now'))
      `).run(code);

      // Seal a non-JSON HTML 502 receipt in dispatch_unconfirmed state (as if persisted after proxy HTML error).
      const enc = await encryptSecret("<html><body>502 Bad Gateway</body></html>");
      const linkId = Number(fx.sql.prepare(`
        INSERT INTO tunvn_order_links(order_code,item_index,variant_id,product_id,kind,source_product_id,quantity,cost_usdt,status,attempt_count,request_sent_at,receipt_ciphertext,receipt_iv,receipt_http_status,last_error)
        VALUES(?,0,1,1,'account',10,1,3.0,'needs_admin',1,datetime('now'),?,?,502,'dispatch_unconfirmed')
      `).run(code, enc.ciphertext, enc.iv).lastInsertRowid);
      fx.sql.prepare("UPDATE fulfillment_items SET tunvn_link_id=? WHERE order_code=?").run(linkId, code);

      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);

      const db = createDatabaseAccess(fx.db);
      // 1st run picks up sealed dispatch_unconfirmed, catches invalid JSON, settles as invalid_receipt.
      const processed1 = await processTunvnOrders(db);
      expect(processed1).toBe(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      const after1 = fx.sql.prepare("SELECT status, last_error FROM tunvn_order_links WHERE id=?").get(linkId) as Record<string, unknown>;
      expect(after1).toEqual({ status: "needs_admin", last_error: "invalid_receipt" });

      // 2nd run must NOT re-claim invalid_receipt — zero infinite loop!
      const processed2 = await processTunvnOrders(db);
      expect(processed2).toBe(0);
    } finally {
      fx.close();
    }
  });

  it("[H-14] StoreBat, Mirai & PixelVerif orphan discovery survives non-object items and bypasses >8 ineligible orders", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("STOREBAT_ENABLED", "true");
    vi.stubEnv("STOREBAT_DISPATCH_ENABLED", "true");
    vi.stubEnv("STOREBAT_API_KEY", "sb-key");
    vi.stubEnv("STOREBAT_API_BASE_URL", "https://sb.test");
    vi.stubEnv("MIRAI_ENABLED", "true");
    vi.stubEnv("MIRAI_SYNC_ENABLED", "true");
    vi.stubEnv("MIRAI_DISPATCH_ENABLED", "true");
    vi.stubEnv("MIRAI_API_KEY", "mr-key");
    vi.stubEnv("MIRAI_API_BASE_URL", "https://mr.test");
    vi.stubEnv("PIXELVERIF_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_SYNC_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_DISPATCH_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_API_KEY", "pv-key");
    vi.stubEnv("PIXELVERIF_API_BASE_URL", "https://pv.test");
    try {
      fx.sql.exec(`
        INSERT INTO products(id,name,slug,price,stock,is_active,source,fulfillment_mode) VALUES
          (1,'SB Prod','sb-prod',20000,-1,1,'manual','manual'),
          (2,'MR Prod','mr-prod',20000,-1,1,'manual','manual'),
          (3,'PV Prod','pv-prod',20000,-1,1,'manual','manual');
        INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active) VALUES
          (1,1,'SB-5','Default',20000,-1,'manual',1),
          (2,2,'MR-PKG1','Pack 1',20000,-1,'manual',1),
          (3,3,'PV-NORMAL-3','Normal 3m',20000,-1,'manual',1);
        INSERT INTO mirai_packages(package_code,group_key,name,quota_tokens,duration_seconds,reseller_price_vnd,cost_usdt,fx_idr_per_usdt)
          VALUES('PKG1','g1','Pack 1',100,2592000,25000,1.0,16000);
        INSERT INTO pixelverif_services(service_key,flow_type,validity,credit_cost,available,pricing_version,synced_at)
          VALUES('normal_3','normal',3,1.0,1,1,datetime('now'));
      `);

      const insertOrder = (code: string, items: unknown) => {
        fx.sql.prepare(`
          INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
          VALUES(?,'Buyer','628111111115','b@example.test',?,20000,'qris','lunas','paid','web','queued',datetime('now'))
        `).run(code, JSON.stringify(items));
      };

      // Seed 1 corrupt scalar-string items order + 9 ineligible orders per supplier (exceeding LIMIT 8!)
      insertOrder("AXV-20991231-H14SCAL1", ["scalar-string", 123, null]);
      for (let i = 0; i < 9; i++) {
        // Ineligible because unique_units=true and mismatched source_variant_id
        insertOrder(`AXV-20991231-H14SB0${i}`, [{
          product_id: 1, variant_id: 1, qty: 1, unique_units: true,
          storebat_eligibility: { version: 1, kind: "product", product_id: 5, sku: "SB-5", family: "sb", source_variant_id: 1, quantity: 1, cost_usd: 1.0, fx_idr_per_usd: 16000 },
        }]);
        insertOrder(`AXV-20991231-H14MR0${i}`, [{
          product_id: 2, variant_id: 2, qty: 1, unique_units: true,
          mirai_eligibility: { version: 1, package_code: "PKG1", mirai_family: "mr", sku: "MR-PKG1", source_variant_id: 2, quantity: 1, cost_usdt: 1.0 },
        }]);
        insertOrder(`AXV-20991231-H14PV0${i}`, [{
          product_id: 3, variant_id: 3, qty: 1, unique_units: true, pixelverif_fingerprint: "fp-inelig",
          pixelverif_eligibility: { version: 1, flow_type: "normal", validity: 3, sku: "PV-NORMAL-3", source_variant_id: 3, quantity: 1, cost_usd: 1.0, fx_idr_per_usd: 16000 },
        }]);
      }

      // Now seed the 10th ELIGIBLE order for each of the 3 suppliers
      insertOrder("AXV-20991231-H14SBOK", [{
        product_id: 1, variant_id: 1, qty: 1,
        storebat_eligibility: { version: 1, kind: "product", product_id: 5, sku: "SB-5", family: "sb", source_variant_id: 1, quantity: 1, cost_usd: 1.0, fx_idr_per_usd: 16000 },
      }]);
      insertOrder("AXV-20991231-H14MROK", [{
        product_id: 2, variant_id: 2, qty: 1,
        mirai_eligibility: { version: 1, package_code: "PKG1", mirai_family: "mr", sku: "MR-PKG1", source_variant_id: 2, quantity: 1, cost_usdt: 1.0 },
      }]);
      insertOrder("AXV-20991231-H14PVOK", [{
        product_id: 3, variant_id: 3, qty: 1, pixelverif_fingerprint: "fp-ok",
        pixelverif_eligibility: { version: 1, flow_type: "normal", validity: 3, sku: "PV-NORMAL-3", source_variant_id: 3, quantity: 1, cost_usd: 1.0, fx_idr_per_usd: 16000 },
      }]);

      // Network calls fail cleanly so links are created without completing external orders
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, text: async () => "down", json: async () => ({ error: "down" }) })));

      const db = createDatabaseAccess(fx.db);
      await expect(processStorebatOrders(db)).resolves.toBeGreaterThanOrEqual(0);
      await expect(processMiraiOrders(db)).resolves.toBeGreaterThanOrEqual(0);
      await expect(processPixelverifOrders(db)).resolves.toBeGreaterThanOrEqual(0);

      expect(fx.sql.prepare("SELECT order_code FROM storebat_order_links WHERE order_code='AXV-20991231-H14SBOK'").get()).toBeTruthy();
      expect(fx.sql.prepare("SELECT order_code FROM mirai_order_links WHERE order_code='AXV-20991231-H14MROK'").get()).toBeTruthy();
      expect(fx.sql.prepare("SELECT order_code FROM pixelverif_order_links WHERE order_code='AXV-20991231-H14PVOK'").get()).toBeTruthy();
    } finally {
      fx.close();
    }
  });

  it("[H-15] PixelVerif ambiguous replay defers on /pricing or /credits 5xx/429 and skips insufficient_credits abort without purging credentials", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("PIXELVERIF_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_SYNC_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_DISPATCH_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_API_KEY", "pv-key");
    vi.stubEnv("PIXELVERIF_API_BASE_URL", "https://pv.test");
    try {
      const code = "AXV-20991231-H1500001";
      fx.sql.exec(`
        INSERT INTO products(id,name,slug,price,stock,is_active,pixelverif_family,source,fulfillment_mode)
          VALUES(1,'Google AI Pro','gap',30000,-1,1,'google_ai_pro_3m','manual','manual');
        INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active,pixelverif_flow_type,pixelverif_validity,pixelverif_cost_usd,pixelverif_fx_idr_per_usd,pixelverif_markup_percent)
          VALUES(1,1,'PV-NORMAL-3','Normal 3m',30000,-1,'manual',1,'normal',3,1.0,16000,35);
        INSERT INTO pixelverif_services(service_key,flow_type,validity,credit_cost,available,pricing_version,synced_at)
          VALUES('normal_3','normal',3,1.0,1,1,datetime('now'));
      `);
      const items = [{
        product_id: 1, variant_id: 1, qty: 1, pixelverif_fingerprint: "fp-h15",
        pixelverif_eligibility: { version: 1, flow_type: "normal", validity: 3, sku: "PV-NORMAL-3", source_variant_id: 1, quantity: 1, cost_usd: 1.0, fx_idr_per_usd: 16000 },
      }];
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
        VALUES(?,'Buyer H15','628111111116','h15@example.test',?,30000,'qris','lunas','paid','web','queued',datetime('now'))
      `).run(code, JSON.stringify(items));
      fx.sql.prepare(`
        INSERT INTO fulfillment_items(order_code,item_index,product_id,variant_id,qty,fulfillment_mode,recipient_channel,status,attempt_count,next_attempt_at)
        VALUES(?,0,1,1,1,'manual','web','queued',0,datetime('now'))
      `).run(code);
      const linkId = Number(fx.sql.prepare(`
        INSERT INTO pixelverif_order_links(order_code,item_index,variant_id,product_id,flow_type,validity,credit_cost,fx_idr_per_usd,idempotency_key,status,attempt_count,request_sent_at,next_attempt_at)
        VALUES(?,0,1,1,'normal',3,1.0,16000,'pv-idem-h15','processing',1,datetime('now','-2 minutes'),datetime('now','-1 minute'))
      `).run(code).lastInsertRowid);
      fx.sql.prepare("UPDATE fulfillment_items SET pixelverif_link_id=? WHERE order_code=?").run(linkId, code);
      const enc = await encryptSecret(JSON.stringify({ pv_email: "h15@gmail.com", pv_password: "secret", pv_totp_secret: "JBSWY3DPEHPK3PXP" }));
      fx.sql.prepare(`
        INSERT INTO pixelverif_buyer_inputs(order_code,item_index,input_ciphertext,input_iv,email_masked,fingerprint)
        VALUES(?,0,?,?,'h***@gmail.com','fp-h15')
      `).run(code, enc.ciphertext, enc.iv);

      const db = createDatabaseAccess(fx.db);

      // Subcase A: /api/pricing fails transiently (503) during ambiguous replay -> deferRetry, keep credentials!
      let pricingHit = false;
      vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.includes("/api/order-by-email")) {
          return new Response(JSON.stringify({ success: true, order: null }), { status: 200 });
        }
        if (u.endsWith("/api/pricing")) {
          pricingHit = true;
          return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
        }
        return new Response("not_found", { status: 404 });
      }));
      await processPixelverifOrders(db, { orderCode: code });
      expect(pricingHit).toBe(true);
      const afterPricingFail = fx.sql.prepare("SELECT status, next_attempt_at FROM pixelverif_order_links WHERE id=?").get(linkId) as Record<string, unknown>;
      expect(afterPricingFail.status).toBe("pending");
      expect(fx.sql.prepare("SELECT input_ciphertext, purged_at FROM pixelverif_buyer_inputs WHERE order_code=?").get(code)).toMatchObject({
        input_ciphertext: enc.ciphertext,
        purged_at: null,
      });

      // Subcase B: /api/credits shows 0.2 credits remaining (self-debit from Attempt 1!) -> must NOT fail insufficient_credits; replays idempotent POST /api/order!
      fx.sql.exec(`UPDATE pixelverif_order_links SET next_attempt_at=datetime('now','-1 minute') WHERE id=${linkId}`);
      let postCalled = false;
      vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { method?: string }) => {
        const u = String(url);
        if (u.includes("/api/order-by-email")) {
          return new Response(JSON.stringify({ success: true, order: null }), { status: 200 });
        }
        if (u.endsWith("/api/pricing")) {
          return new Response(JSON.stringify({
            success: true, version: 1, updated_at: 1700000000, allowed_validities: [3],
            pricing: { normal: { "3": 1.0 }, full: { "3": 1.5 } },
          }), { status: 200 });
        }
        if (u.endsWith("/api/credits")) {
          return new Response(JSON.stringify({ success: true, credits_remaining: 0.2 }), { status: 200 });
        }
        if (u.endsWith("/api/order") && init?.method === "POST") {
          postCalled = true;
          return new Response(JSON.stringify({
            success: true,
            order_id: "PV-REPLAY-15",
            flow_type: "normal",
            validity: 3,
          }), { status: 200 });
        }
        return new Response("not_found", { status: 404 });
      }));
      await processPixelverifOrders(db, { orderCode: code });
      expect(postCalled).toBe(true);
      expect(fx.sql.prepare("SELECT status, provider_order_id FROM pixelverif_order_links WHERE id=?").get(linkId)).toMatchObject({
        status: "processing",
        provider_order_id: "PV-REPLAY-15",
      });
    } finally {
      fx.close();
    }
  });

  it("[H-16] PixelVerif records blocked Gmail from GET /api/order response even after pixelverif_buyer_inputs was purged", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("PIXELVERIF_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_SYNC_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_DISPATCH_ENABLED", "true");
    vi.stubEnv("PIXELVERIF_API_KEY", "pv-key");
    vi.stubEnv("PIXELVERIF_API_BASE_URL", "https://pv.test");
    try {
      const code = "AXV-20991231-H1600001";
      fx.sql.exec(`
        INSERT INTO products(id,name,slug,price,stock,is_active,pixelverif_family,source,fulfillment_mode)
          VALUES(1,'Google AI Pro','gap',30000,-1,1,'google_ai_pro_3m','manual','manual');
        INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active)
          VALUES(1,1,'PV-FULL-3','Full 3m',30000,-1,'manual',1);
      `);
      const items = [{
        product_id: 1, variant_id: 1, qty: 1, pixelverif_fingerprint: "fp-h16",
        pixelverif_eligibility: { version: 1, flow_type: "full", validity: 3, sku: "PV-FULL-3", source_variant_id: 1, quantity: 1, cost_usd: 1.5, fx_idr_per_usd: 16000 },
      }];
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
        VALUES(?,'Buyer H16','628111111117','h16@example.test',?,30000,'qris','lunas','paid','web','queued',datetime('now'))
      `).run(code, JSON.stringify(items));
      fx.sql.prepare(`
        INSERT INTO fulfillment_items(order_code,item_index,product_id,variant_id,qty,fulfillment_mode,recipient_channel,status,attempt_count,next_attempt_at)
        VALUES(?,0,1,1,1,'manual','web','queued',0,datetime('now'))
      `).run(code);
      // Link has provider_order_id, NO row in pixelverif_buyer_inputs (simulating post-purge re-poll).
      const linkId = Number(fx.sql.prepare(`
        INSERT INTO pixelverif_order_links(order_code,item_index,variant_id,product_id,flow_type,validity,credit_cost,fx_idr_per_usd,idempotency_key,status,attempt_count,request_sent_at,provider_order_id,next_attempt_at)
        VALUES(?,0,1,1,'full',3,1.5,16000,'pv-idem-h16','processing',1,datetime('now','-1 hour'),'PV-ORD-H16',datetime('now','-1 minute'))
      `).run(code).lastInsertRowid);
      fx.sql.prepare("UPDATE fulfillment_items SET pixelverif_link_id=? WHERE order_code=?").run(linkId, code);
      expect(fx.sql.prepare("SELECT COUNT(*) n FROM pixelverif_buyer_inputs WHERE order_code=?").get(code)).toEqual({ n: 0 });

      vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
        if (String(url).includes("/api/order/PV-ORD-H16")) {
          const payload = {
            success: true,
            order: {
              order_id: "PV-ORD-H16",
              email: "Burned.Account@gmail.com",
              status: "failed",
              flow_type: "full",
              validity: 3,
              credit_cost: 1.5,
              error: { code: "ACTIVATION_ITEM_NOT_AVAILABLE", message: "Account already used trial" },
            },
          };
          return new Response(JSON.stringify(payload), { status: 200 });
        }
        return new Response("not_found", { status: 404 });
      }));

      const db = createDatabaseAccess(fx.db);
      await processPixelverifOrders(db, { orderCode: code });

      const blocked = fx.sql.prepare("SELECT email_hash, error_code, order_code FROM pixelverif_blocked_emails WHERE order_code=?").get(code) as Record<string, unknown> | undefined;
      expect(blocked).toBeTruthy();
      expect(blocked?.error_code).toBe("ACTIVATION_ITEM_NOT_AVAILABLE");
    } finally {
      fx.close();
    }
  });
});
