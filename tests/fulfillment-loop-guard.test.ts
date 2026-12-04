import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { getDueJobs, processJobItems } from "@/lib/fulfillment/deliver";

let fx: ReturnType<typeof createD1Fixture>;
beforeEach(() => { fx = createD1Fixture(); });
afterEach(() => { fx.close(); });

describe("fulfillment spin-loop guards", () => {
  it("still picks up newly paid orders whose initial fulfillment_status defaults to 'not_required'", async () => {
    fx.sql.exec(`
      INSERT INTO categories(name,slug) VALUES('Apps','apps');
      INSERT INTO products(id,name,slug,price,category_id,fulfillment_mode,is_active) VALUES(1,'Canva','canva',1000,1,'manual',1);
      INSERT INTO product_variants(id,product_id,sku,label,price,fulfillment_mode,is_active)
      VALUES(10,1,'SKU10','1M',1000,'manual',1);
    `);
    fx.sql.prepare(`
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status)
      VALUES ('AXV-NEW-PAID','Buyer','628000',?,1000,'qris','lunas','paid')
    `).run(JSON.stringify([{ product_id: 1, variant_id: 10, qty: 1, product_name: "Canva" }]));
    fx.sql.exec(`
      INSERT INTO fulfillment_jobs(order_code,variant_id,status,next_attempt_at)
      VALUES ('AXV-NEW-PAID',10,'queued',datetime('now','-1 minute'));
    `);

    const db = createDatabaseAccess(fx.db);
    const due = await getDueJobs(10, db);
    expect(due.map((r) => r.order_code)).toEqual(["AXV-NEW-PAID"]);
    const order = fx.sql.prepare("SELECT * FROM orders WHERE code='AXV-NEW-PAID'").get() as Record<string, unknown>;
    expect(order.fulfillment_status).toBe("not_required");
    await processJobItems(Number(due[0].id), order, {}, 2, undefined, db);
    expect((fx.sql.prepare("SELECT fulfillment_status FROM orders WHERE code='AXV-NEW-PAID'").get() as Record<string, unknown>).fulfillment_status)
      .toBe("manual_required");
  });

  it("paces supplier-delegated jobs with 5-minute backoff when no pending items are runnable", async () => {
    fx.sql.exec(`
      INSERT INTO categories(name,slug) VALUES('Apps','apps');
      INSERT INTO products(id,name,slug,price,category_id,is_active) VALUES(1,'Spotify','spotify',1000,1,1);
      INSERT INTO wr_products(wr_product_id,wr_product_name) VALUES('WP1','WR');
      INSERT INTO wr_variants(wr_variant_id,wr_product_id,wr_variant_name,wr_price,wr_stock) VALUES('WV1','WP1','v',500,10);
      INSERT INTO product_variants(id,product_id,sku,label,price,fulfillment_mode,wr_variant_id,is_active)
      VALUES(10,1,'SKU10','1M',1000,'manual','WV1',1);
    `);
    fx.sql.prepare(`
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,fulfillment_status)
      VALUES ('AXV-WR-WAIT','Buyer','628000',?,1000,'qris','lunas','paid','queued');
    `).run(JSON.stringify([{ product_id: 1, variant_id: 10, qty: 1, product_name: "Spotify" }]));
    fx.sql.exec(`
      INSERT INTO wr_order_links(id,order_code,wr_variant_id,quantity,wr_cost,status)
      VALUES (99,'AXV-WR-WAIT','WV1',1,500,'pending');
      INSERT INTO fulfillment_items(order_code,item_index,product_id,variant_id,qty,fulfillment_mode,status,wr_link_id)
      VALUES ('AXV-WR-WAIT',0,1,10,1,'manual','queued',99);
      INSERT INTO fulfillment_jobs(order_code,variant_id,status,next_attempt_at)
      VALUES ('AXV-WR-WAIT',10,'queued',datetime('now','-1 minute'));
    `);

    const db = createDatabaseAccess(fx.db);
    const due = await getDueJobs(10, db);
    expect(due).toHaveLength(1);
    const order = fx.sql.prepare("SELECT * FROM orders WHERE code='AXV-WR-WAIT'").get() as Record<string, unknown>;
    const res = await processJobItems(Number(due[0].id), order, {}, 2, undefined, db);
    expect(res).toMatchObject({ done: false, reason: "budget_yield", attempted: 0, finished: false });

    // Tidak langsung jatuh tempo detik itu juga (5 menit delay, bukan 0 menit).
    expect(await getDueJobs(10, db)).toHaveLength(0);
    const row = fx.sql.prepare("SELECT status, datetime(next_attempt_at) > datetime('now','+4 minutes') AS delayed FROM fulfillment_jobs WHERE order_code='AXV-WR-WAIT'").get() as Record<string, unknown>;
    expect(row).toEqual({ status: "queued", delayed: 1 });
  });
});
