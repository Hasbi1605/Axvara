import { afterEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture, stubFulfillmentKey } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { encryptSecret } from "@/lib/fulfillment/crypto";
import {
  deliverWebCredentialViaEmail,
  handleWrOrderCompleted,
  processDueCredentialDeliveries,
} from "@/lib/warung-rebahan/deliver";
import { calculateSellPrice, syncJaspayCatalog, syncProducts } from "@/lib/warung-rebahan/sync";
import type { WrProduct } from "@/lib/warung-rebahan/client";
import { calculateSkSellPrice, syncSkProducts } from "@/lib/sekalipay/sync";
import { fetchSkBalance, SkApiError, SkNetworkError } from "@/lib/sekalipay/client";
import jaspayCatalog from "./fixtures/wr-jaspay-catalog-20261114.json";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function seedWrBase(fx: ReturnType<typeof createD1Fixture>) {
  fx.sql.exec(`
    INSERT INTO products(id,name,slug,price,stock,source,wr_product_id,wr_auto_managed)
      VALUES(1,'CapCut Pro','capcut-pro',7500,10,'warung_rebahan','prod-capcut',1);
    INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,wr_variant_id,wr_auto_managed)
      VALUES(1,1,'WR-V1','Pro 7 Hari',7500,10,'manual','var-1',1);
    INSERT INTO wr_products(wr_product_id,wr_product_name,axvara_product_id)
      VALUES('prod-capcut','CapCut Pro',1);
    INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock,axvara_variant_id,axvara_sell_price,wr_delivery_class,wr_delivery_source)
      VALUES('var-1','prod-capcut','Pro 7 Hari',5000,10,1,7500,'restock','api');
  `);
}

describe("Wave P1 Cluster 1 — WR & SK Fulfillment/Sync regressions", () => {
  it("[H-07] order.account_updated preserves resend marker across lease claim and emails replacement credentials", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("FORWARD_FROM_EMAIL", "noreply@axvara.tech");
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "false");
    try {
      seedWrBase(fx);
      const code = "AXV-20991231-H0700001";
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
        VALUES(?,?,?,?,?,7500,'qris','lunas','paid','web','queued',datetime('now'))
      `).run(code, "Buyer H07", "628111111111", "h07@example.test", JSON.stringify([{ product_id: 1, variant_id: 1, name: "CapCut Pro", price: 7500, qty: 1 }]));
      fx.sql.prepare(`
        INSERT INTO fulfillment_items(order_code,item_index,product_id,variant_id,qty,fulfillment_mode,recipient_channel,status,attempt_count,next_attempt_at)
        VALUES(?,0,1,1,1,'manual','web','queued',0,datetime('now'))
      `).run(code);
      fx.sql.prepare(`
        INSERT INTO wr_order_links(order_code,wr_order_id,wr_variant_id,wr_cost,status,delivery_channel)
        VALUES(?,'wr-h07-1','var-1',5000,'submitted','web')
      `).run(code);

      const sentBodies: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: { body?: string }) => {
        sentBodies.push(String(init?.body ?? ""));
        return { ok: true, json: async () => ({ id: `em-${sentBodies.length}` }) };
      }));

      const db = createDatabaseAccess(fx.db);
      // 1. Initial completion delivers first email.
      await handleWrOrderCompleted("wr-h07-1", { account_details: "Email: old@test.id · Pass: old123" }, db);
      expect(sentBodies).toHaveLength(1);
      expect(sentBodies[0]).toContain("old@test.id");

      // 2. Replacement account arrives via order.account_updated webhook.
      await handleWrOrderCompleted(
        "wr-h07-1",
        { account_details: "Email: new@test.id · Pass: new456" },
        db,
        { accountUpdated: true },
      );
      expect(sentBodies).toHaveLength(2);
      expect(sentBodies[1]).toContain("new@test.id");

      const link = fx.sql.prepare("SELECT delivery_status, delivery_last_error FROM wr_order_links WHERE wr_order_id='wr-h07-1'").get() as Record<string, unknown>;
      expect(link.delivery_status).toBe("delivered");
      expect(link.delivery_last_error).toBeNull();
    } finally {
      fx.close();
    }
  });

  it("[H-08] exhausted WR credential delivery (attempts >= 5) clears next_attempt_at and stops polling loop", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:TESTTOKEN");
    try {
      seedWrBase(fx);
      const code = "AXV-20991231-H0800001";
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,telegram_chat_id,telegram_user_id,fulfillment_status,paid_at)
        VALUES(?,?,?,?,?,7500,'qris','lunas','paid','telegram','999888','999888','queued',datetime('now'))
      `).run(code, "Buyer H08", "628111111112", "h08@example.test", JSON.stringify([{ product_id: 1, variant_id: 1, name: "CapCut Pro", price: 7500, qty: 1 }]));
      const enc = await encryptSecret("Email: h08@test.id · Pass: pw");
      fx.sql.prepare(`
        INSERT INTO wr_order_links(order_code,wr_order_id,wr_variant_id,wr_cost,status,wr_account_details,wr_account_iv,delivery_channel,delivery_status,delivery_attempt_count,delivery_next_attempt_at)
        VALUES(?,'wr-h08-1','var-1',5000,'completed',?,?,'telegram','failed',4,datetime('now','-5 minutes'))
      `).run(code, enc.ciphertext, enc.iv);

      let fetchCalls = 0;
      vi.stubGlobal("fetch", vi.fn(async () => {
        fetchCalls++;
        return { ok: false, status: 403, text: async () => "Forbidden: bot was blocked by the user", json: async () => ({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }) };
      }));

      const db = createDatabaseAccess(fx.db);
      // 5th attempt fails and exhausts max attempts.
      const r1 = await processDueCredentialDeliveries(db, 15, { paceMs: 0 });
      expect(r1.processed).toBe(1);
      expect(r1.delivered).toBe(0);
      expect(fetchCalls).toBeGreaterThanOrEqual(1);
      const callsAfter5 = fetchCalls;

      const after5 = fx.sql.prepare("SELECT delivery_status, delivery_attempt_count, delivery_next_attempt_at FROM wr_order_links WHERE wr_order_id='wr-h08-1'").get() as Record<string, unknown>;
      expect(after5.delivery_status).toBe("failed");
      expect(Number(after5.delivery_attempt_count)).toBe(5);
      expect(after5.delivery_next_attempt_at).toBeNull();

      // Even if a stale timestamp existed on an exhausted row, cron must NOT pick it up again.
      fx.sql.exec("UPDATE wr_order_links SET delivery_next_attempt_at=datetime('now','-5 minutes') WHERE wr_order_id='wr-h08-1'");
      const r2 = await processDueCredentialDeliveries(db, 15, { paceMs: 0 });
      expect(r2.processed).toBe(0);
      expect(fetchCalls).toBe(callsAfter5);
    } finally {
      fx.close();
    }
  });

  it("[H-09] delivers emails for 2nd+ WR links in multi-item orders and repairs dedupe log after transient Resend failure", async () => {
    const fx = createD1Fixture();
    stubFulfillmentKey();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("FORWARD_FROM_EMAIL", "noreply@axvara.tech");
    try {
      seedWrBase(fx);
      const code = "AXV-20991231-H0900001";
      fx.sql.prepare(`
        INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,fulfillment_status,paid_at)
        VALUES(?,?,?,?,?,15000,'qris','lunas','paid','web','queued',datetime('now'))
      `).run(code, "Buyer H09", "628111111113", "h09@example.test", JSON.stringify([{ product_id: 1, variant_id: 1, name: "CapCut Pro", price: 7500, qty: 2 }]));
      const link1Id = Number(fx.sql.prepare(`
        INSERT INTO wr_order_links(order_code,wr_order_id,wr_variant_id,wr_cost,status,delivery_channel)
        VALUES(?,'wr-h09-1','var-1',5000,'completed','web')
      `).run(code).lastInsertRowid);
      const link2Id = Number(fx.sql.prepare(`
        INSERT INTO wr_order_links(order_code,wr_order_id,wr_variant_id,wr_cost,status,delivery_channel)
        VALUES(?,'wr-h09-2','var-1',5000,'completed','web')
      `).run(code).lastInsertRowid);

      let attempt = 0;
      const sentBodies: string[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: { body?: string }) => {
        attempt++;
        if (attempt === 1) {
          return { ok: false, status: 500, text: async () => "temporary_fail", json: async () => ({ message: "temporary_fail" }) };
        }
        sentBodies.push(String(init?.body ?? ""));
        return { ok: true, json: async () => ({ id: `em-${attempt}` }) };
      }));

      const db = createDatabaseAccess(fx.db);
      // 1. Link 1 fails transiently -> throws and leaves log row with buyer_notified_at IS NULL.
      await expect(deliverWebCredentialViaEmail(code, "Account-1", db, { linkId: link1Id })).rejects.toThrow();
      const failedRow = fx.sql.prepare("SELECT buyer_notified_at, error FROM wr_email_forward_log WHERE gmail_message_id=?").get(`wr-cred-email:${code}`) as Record<string, unknown>;
      expect(failedRow.buyer_notified_at).toBeNull();
      expect(String(failedRow.error)).toBeTruthy();

      // 2. Link 1 retry succeeds -> ON CONFLICT DO UPDATE populates buyer_notified_at and clears error.
      await deliverWebCredentialViaEmail(code, "Account-1", db, { linkId: link1Id });
      const updatedRow = fx.sql.prepare("SELECT buyer_notified_at, error FROM wr_email_forward_log WHERE gmail_message_id=?").get(`wr-cred-email:${code}`) as Record<string, unknown>;
      expect(updatedRow.buyer_notified_at).toBeTruthy();
      expect(updatedRow.error).toBeNull();

      // 3. Replaying Link 1 now dedupes cleanly (no duplicate email!).
      await deliverWebCredentialViaEmail(code, "Account-1", db, { linkId: link1Id });
      expect(sentBodies).toHaveLength(1);

      // 4. Link 2 in the same multi-item order gets its own link-scoped key and sends a 2nd email!
      await deliverWebCredentialViaEmail(code, "Account-2", db, { linkId: link2Id });
      expect(sentBodies).toHaveLength(2);
      expect(sentBodies[1]).toContain("Account-2");
      const link2Log = fx.sql.prepare("SELECT buyer_notified_at FROM wr_email_forward_log WHERE gmail_message_id=?").get(`wr-cred-email:${code}:link-${link2Id}`) as Record<string, unknown>;
      expect(link2Log?.buyer_notified_at).toBeTruthy();
    } finally {
      fx.close();
    }
  });

  it("[H-10] SK planSkRegistryWrite saves newly linked IDs after un-exclude and repairs orphaned axvara links", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("SEKALIPAY_ENABLED", "true");
    vi.stubEnv("SEKALIPAY_SYNC_ENABLED", "true");
    vi.stubEnv("SEKALIPAY_API_KEY", "fixture");
    try {
      const db = createDatabaseAccess(fx.db);
      const feed = async () => ({
        server_time: "2026-12-01",
        data: [{
          id: 1, name: "Aplikasi Premium", icon: null,
          products: [{
            id: 88801, name: "Unexclude SK", image: null,
            variants: [{
              id: 88811, sku: "UNEX1", name: "Bulanan", price: 10000, stock: 5,
              order_process: "auto" as const, h2h_provider: null, provider_meta: null,
              required_fields: null, validation: null, updated_at: null,
            }],
          }],
        }],
      });

      // Seed an already-synced row that was excluded (axvara_product_id/axvara_variant_id NULL) with identical supplier data.
      expect((await syncSkProducts(db, feed)).errors).toEqual([]);
      const before = fx.sql.prepare("SELECT axvara_product_id, axvara_variant_id FROM sk_products WHERE sk_variant_id='88811'").get() as Record<string, number>;
      expect(before.axvara_product_id).toBeGreaterThan(0);

      // Case A: Un-excluded row (axvara links NULL, supplier price/stock/name unchanged).
      fx.sql.exec("UPDATE sk_products SET axvara_product_id=NULL, axvara_variant_id=NULL WHERE sk_variant_id='88811'");
      expect((await syncSkProducts(db, feed)).errors).toEqual([]);
      const afterUnexclude = fx.sql.prepare("SELECT axvara_product_id, axvara_variant_id FROM sk_products WHERE sk_variant_id='88811'").get() as Record<string, number>;
      expect(afterUnexclude.axvara_product_id).toBeGreaterThan(0);
      expect(afterUnexclude.axvara_variant_id).toBeGreaterThan(0);

      // Case B: Orphaned axvara_product_id/axvara_variant_id pointing to deleted parent/variant.
      fx.sql.exec("PRAGMA foreign_keys = OFF");
      fx.sql.exec("DELETE FROM product_variants WHERE sk_variant_id='88811'");
      fx.sql.prepare("DELETE FROM products WHERE id=?").run(afterUnexclude.axvara_product_id);
      fx.sql.exec("UPDATE sk_products SET axvara_product_id=999999, axvara_variant_id=999999 WHERE sk_variant_id='88811'");
      fx.sql.exec("PRAGMA foreign_keys = ON");
      expect((await syncSkProducts(db, feed)).errors).toEqual([]);
      const repaired = fx.sql.prepare("SELECT axvara_product_id, axvara_variant_id FROM sk_products WHERE sk_variant_id='88811'").get() as Record<string, number>;
      expect(repaired.axvara_product_id).not.toBe(999999);
      expect(repaired.axvara_variant_id).not.toBe(999999);
      const liveVariant = fx.sql.prepare("SELECT id FROM product_variants WHERE id=?").get(repaired.axvara_variant_id);
      expect(liveVariant).toBeTruthy();
    } finally {
      fx.close();
    }
  });

  it("[H-11] WR Premium & Jaspay sync CAS-guard admin markup changes against concurrent sweep overwrites", async () => {
    const fx = createD1Fixture();
    vi.stubEnv("WARUNG_REBAHAN_ENABLED", "true");
    vi.stubEnv("WARUNG_REBAHAN_SYNC_ENABLED", "true");
    try {
      const db = createDatabaseAccess(fx.db);
      const makeProd = (price: number): WrProduct => ({
        id: "prod-race",
        name: "Race WR",
        category: "Productivity",
        description: "Test",
        variants: [{
          id: "var-race-1",
          name: "1 Bulan",
          price,
          duration: "1 Bulan",
          type: "Private",
          warranty: "30 Hari",
          stock: 10,
          terms: null,
          delivery_terms: null,
        }],
      });
      expect((await syncProducts(db, async () => [makeProd(10000)])).errors).toEqual([]);
      const vRow = fx.sql.prepare("SELECT axvara_variant_id FROM wr_variants WHERE wr_variant_id='var-race-1'").get() as { axvara_variant_id: number };
      const adminSell = calculateSellPrice(10000, 120, 0);

      // Inject concurrent admin markup edit right before WR sync writes its batch.
      const realBatch = fx.db.batch.bind(fx.db);
      let injectedPremium = false;
      fx.db.batch = (async (stmts: Parameters<typeof realBatch>[0]) => {
        const sqls = stmts.map((s) => String((s as unknown as { query: string }).query));
        if (!injectedPremium && sqls.some((q) => q.includes("UPDATE wr_variants SET"))) {
          injectedPremium = true;
          fx.sql.exec(`UPDATE wr_variants SET markup_percent=120, markup_fixed=0, axvara_sell_price=${adminSell} WHERE wr_variant_id='var-race-1'`);
          fx.sql.exec(`UPDATE product_variants SET price=${adminSell} WHERE id=${vRow.axvara_variant_id}`);
        }
        return realBatch(stmts);
      }) as typeof fx.db.batch;

      expect((await syncProducts(db, async () => [makeProd(11000)])).errors).toEqual([]);
      expect(injectedPremium).toBe(true);
      expect(fx.sql.prepare("SELECT markup_percent, axvara_sell_price FROM wr_variants WHERE wr_variant_id='var-race-1'").get()).toMatchObject({
        markup_percent: 120,
        axvara_sell_price: adminSell,
      });
      expect(fx.sql.prepare("SELECT price FROM product_variants WHERE id=?").get(vRow.axvara_variant_id)).toEqual({ price: adminSell });

      // Jaspay CAS guard: concurrent admin edit between read and Jaspay execRun.
      fx.db.batch = realBatch;
      const scribdOnly = jaspayCatalog.filter((p) => p.product === "scribd");
      expect((await syncJaspayCatalog(db, async () => scribdOnly)).errors).toEqual([]);
      const jRow = fx.sql.prepare("SELECT wr_price, axvara_variant_id FROM wr_variants WHERE wr_variant_id='jaspay:scribd:'").get() as { wr_price: number; axvara_variant_id: number };
      const jAdminSell = calculateSellPrice(jRow.wr_price, 150, 0);

      let injectedJaspay = false;
      const realExecRun = db.execRun.bind(db);
      db.execRun = (async (sql: string, ...params: unknown[]) => {
        if (!injectedJaspay && sql.includes("UPDATE wr_variants SET")) {
          injectedJaspay = true;
          fx.sql.exec(`UPDATE wr_variants SET markup_percent=150, markup_fixed=0, axvara_sell_price=${jAdminSell} WHERE wr_variant_id='jaspay:scribd:'`);
          fx.sql.exec(`UPDATE product_variants SET price=${jAdminSell} WHERE id=${jRow.axvara_variant_id}`);
        }
        return realExecRun(sql, ...params);
      }) as typeof db.execRun;

      const bumped = scribdOnly.map((p) => ({
        ...p,
        packages: p.packages.map((k) => ({ ...k, price: Number(k.price) + 1000 })),
      }));
      expect((await syncJaspayCatalog(db, async () => bumped)).errors).toEqual([]);
      expect(injectedJaspay).toBe(true);
      expect(fx.sql.prepare("SELECT markup_percent, axvara_sell_price FROM wr_variants WHERE wr_variant_id='jaspay:scribd:'").get()).toMatchObject({
        markup_percent: 150,
        axvara_sell_price: jAdminSell,
      });
      expect(fx.sql.prepare("SELECT price FROM product_variants WHERE id=?").get(jRow.axvara_variant_id)).toEqual({ price: jAdminSell });
    } finally {
      fx.close();
    }
  });

  it("[H-12] skFetch throws SkNetworkError (not SkApiError(200)) on HTTP 200 with unreadable HTML/truncated body", async () => {
    vi.stubEnv("SEKALIPAY_ENABLED", "true");
    vi.stubEnv("SEKALIPAY_API_KEY", "fixture-key");
    vi.stubEnv("SEKALIPAY_PROXY_URL", "");
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError("Unexpected token <"); },
    })));

    let caught: unknown = null;
    try {
      await fetchSkBalance();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SkNetworkError);
    expect(caught).not.toBeInstanceOf(SkApiError);
    expect((caught as Error).message).toBe("sk_network_response_unreadable");
  });
});
