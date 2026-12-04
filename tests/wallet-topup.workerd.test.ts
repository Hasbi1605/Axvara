import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { transitionPendingPaymentToPaid } from "@/lib/db/orders-transition";
import type { D1 } from "@/lib/db/types";
import { readBuyerWallet, readLinkedTelegramWallet } from "@/lib/wallet/link";
import { createD1Fixture } from "./helpers/d1-fixture";

it("native D1: only the verified winner commits a top-up, its event and the matching ledger entry", async () => {
  const runtime = new Miniflare({ modules: true, compatibilityDate: "2026-08-06", script: "export default {}", d1Databases: ["DB"] });
  const fx = createD1Fixture();
  try {
    const db = await runtime.getD1Database("DB");
    const ddl = fx.sql.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
      AND (type = 'table' OR name LIKE 'wallet_%' OR name = 'idx_wallet_one_pending_topup') ORDER BY rowid`).all();
    for (let offset = 0; offset < ddl.length; offset += 50) {
      await db.batch(ddl.slice(offset, offset + 50).map(r => db.prepare(String(r.sql))));
    }
    const code = "AXV-20261204-11111111";
    const access = { d1: db as unknown as D1 };
    const tg = { kind: "telegram", id: "111", chatId: "111" } as const;
    await db.batch([
      db.prepare("INSERT INTO telegram_users(user_id,chat_id) VALUES('111','111')"),
      db.prepare("INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at) VALUES('b','qa@example.test','QA','workerd',datetime('now'),datetime('now'))"),
      db.prepare("INSERT INTO wallet_accounts(id,buyer_id,telegram_user_id) VALUES('w','b','111')"),
      db.prepare(`INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,sales_channel,order_kind,telegram_user_id,telegram_chat_id,expires_at)
        VALUES(?,'QA','','[]',25000,'qris','telegram','wallet_topup','111','111',datetime('now','+10 minutes'))`).bind(code),
      db.prepare("INSERT INTO wallet_topups VALUES(?,'w',25000,'qris','0123456789abcdef')").bind(code),
      db.prepare(`INSERT INTO payment_transactions(order_code,provider,provider_mode,provider_order_id,merchant_id,requested_amount,payable_amount,status,expires_at)
        VALUES(?,'klikqris','inhouse',?,'fixture',25000,25089,'pending',datetime('now','+10 minutes'))`).bind(code,code),
      db.prepare(`INSERT INTO dana_webhook_events(id,event_key,payload_hash,amount,provider,order_code)
        VALUES(1,?,'fixture',25089,'klikqris',?),(2,'wrong','ignored',25089,'klikqris',?)`).bind(`klikqris:${code}:paid`,code,code),
    ]);
    const settle = (id?: number) => transitionPendingPaymentToPaid(code,null,{ variantId:null, inventoryId:null, salesChannel:"telegram" },
      id ? { id } : undefined, undefined, access.d1);
    expect(await settle()).toBe(false);
    expect(await settle(2)).toBe(false);
    await db.prepare("UPDATE payment_transactions SET expires_at=datetime('now','-1 minute')").run();
    expect(await settle(1)).toBe(false);
    await db.prepare("UPDATE payment_transactions SET expires_at=datetime('now','+10 minutes')").run();
    await db.prepare(`CREATE TRIGGER interrupt_event BEFORE UPDATE ON dana_webhook_events BEGIN SELECT RAISE(ABORT,'interrupted'); END`).run();
    await expect(settle(1)).rejects.toThrow(/interrupted/);
    expect(await db.prepare("SELECT o.payment_status,p.status,e.status AS event FROM orders o JOIN payment_transactions p ON p.order_code=o.code JOIN dana_webhook_events e ON e.id=1").first())
      .toEqual({payment_status:"unpaid",status:"pending",event:"received"});
    expect((await readBuyerWallet(access,"b")).history).toHaveLength(0);
    await db.prepare("DROP TRIGGER interrupt_event").run();
    expect((await Promise.all([settle(1), settle(1)])).sort()).toEqual([false,true]);
    const view = await readBuyerWallet(access,"b");
    expect(view).toMatchObject({ shopping:25000, affiliate:0, history:[{reference:code, amount:25000}] });
    expect(await readLinkedTelegramWallet(access,tg)).toEqual(view);
    await db.prepare("INSERT OR IGNORE INTO fulfillment_jobs(order_code) VALUES(?)").bind(code).run();
    expect(await db.prepare("SELECT count(*) n FROM fulfillment_jobs").first()).toEqual({n:0});
  } finally { fx.close(); await runtime.dispose(); }
}, 30000);
