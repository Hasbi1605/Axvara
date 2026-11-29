// Saldo IndoSMM habis = tertahan (queued + prefix), percobaan tidak dihitung.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { PEDIA_BALANCE_BLOCK_PREFIX, isPediaBalanceBlocked, isPediaBalanceRejection } from "@/lib/pedia/balance-block";
import { callPediaProxy } from "@/lib/pedia/proxy";

const notifyBlocked = vi.fn(async () => true);
vi.mock("@/lib/pedia/notify", async (original) => ({ ...await original<typeof import("@/lib/pedia/notify")>(), notifyPediaBalanceBlocked: (...a: unknown[]) => (notifyBlocked as (...x: unknown[]) => Promise<boolean>)(...a) }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); notifyBlocked.mockClear(); });

async function seed(paidAt = "datetime('now')") {
  const { db: d1 } = createD1Fixture();
  const db = createDatabaseAccess(d1);
  await db.execRun(`INSERT INTO orders (code, customer_name, customer_wa, customer_email, items, subtotal, payment_method, status, payment_status, sales_channel, order_kind, paid_at)
    VALUES ('AXP-T1','','62812','t@t.com','[]',10000,'qris','lunas','paid','web','pedia',${paidAt})`);
  await db.execRun(`INSERT INTO pedia_products (slug, platform, metric, target_kind, name, packages_json, step, is_active) VALUES ('followers-instagram','instagram','followers','profile','Followers Instagram','[100]',10,1)`);
  const p = await db.queryFirst(`SELECT id FROM pedia_products WHERE slug='followers-instagram'`);
  await db.execRun(`INSERT INTO pedia_tiers (product_id, tier, supplier, supplier_service_id, price_group, markup_pct, min_profit_rp, refill_days, package_prices_json, is_active) VALUES (?, 'standar','indosmm',86,'G3',20,1000,30,'{"100":5000}',1)`, Number(p?.id));
  await db.execRun(`INSERT INTO pedia_supplier_services (supplier, service_id, name, category, type, rate_idr_per_1k, min_qty, max_qty, present) VALUES ('indosmm',86,'IG','IG','Default',38750,100,1000,1)`);
  await db.execRun(`INSERT INTO pedia_order_items (order_code, product_id, tier_id, snapshot_json, target_raw, target_normalized, quantity, unit_price, total, credit_used, supplier, supplier_service_id, supplier_rate_snapshot, status, submit_attempts)
    VALUES ('AXP-T1', ?, 1, '{}', 'https://www.instagram.com/x/', 'https://www.instagram.com/x/', 100, 100, 10000, 0, 'indosmm', 86, 38750, 'queued', 0)`, Number(p?.id));
  return db;
}
const row = (db: ReturnType<typeof createDatabaseAccess>) => db.queryFirst(`SELECT status,submit_attempts,last_error,lease_until,supplier_order_id FROM pedia_order_items WHERE order_code='AXP-T1'`);
const rejection = (message = "Not enough funds on balance") => vi.fn(async () => ({ ok: false as const, kind: "api_error" as const, status: 200, supplierMessage: message }) as never);

describe("helpers", () => {
  it("matches only IndoSMM's insufficient-funds message", () => {
    expect(isPediaBalanceRejection("Not enough funds on balance")).toBe(true);
    expect(isPediaBalanceRejection("not enough funds.")).toBe(true);
    expect(isPediaBalanceRejection(`${PEDIA_BALANCE_BLOCK_PREFIX}Not enough funds on balance`)).toBe(true);
    expect(isPediaBalanceRejection("Insufficient funds")).toBe(false);
    expect(isPediaBalanceRejection("Not enough funds on balance, retry later (ambiguous)")).toBe(false);
    expect(isPediaBalanceRejection(null)).toBe(false);
    expect(isPediaBalanceBlocked({ status: "queued", last_error: `${PEDIA_BALANCE_BLOCK_PREFIX}x`, supplier_order_id: null })).toBe(true);
    expect(isPediaBalanceBlocked({ status: "queued", last_error: `${PEDIA_BALANCE_BLOCK_PREFIX}x`, supplier_order_id: "9" })).toBe(false);
    expect(isPediaBalanceBlocked({ status: "needs_check", last_error: `${PEDIA_BALANCE_BLOCK_PREFIX}x` })).toBe(false);
  });
});

describe("proxy classification", () => {
  it("api_error only for 2xx {error}; non-2xx {error} stays ambiguous http", async () => {
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "t");
    for (const status of [409, 502, 503, 504]) {
      vi.stubGlobal("fetch", async () => new Response('{"error":"Not enough funds on balance"}', { status }));
      expect(await callPediaProxy("indosmm", "add")).toMatchObject({ ok: false, kind: "http", status });
    }
    vi.stubGlobal("fetch", async () => new Response('{"error":"Not enough funds on balance"}', { status: 200 }));
    expect(await callPediaProxy("indosmm", "add")).toMatchObject({ ok: false, kind: "api_error", supplierMessage: "Not enough funds on balance" });
  });
});

describe("dispatch balance hold", () => {
  it("2xx balance rejection → queued, attempt restored, 10 min lease, prefix; admin notified once", async () => {
    const db = await seed();
    const { processPediaPaidOrders } = await import("@/lib/pedia/dispatch");
    const out = await processPediaPaidOrders(rejection(), db);
    expect(out).toMatchObject({ dispatched: 0, needsCheck: 0, blocked: 1 });
    const r = await row(db);
    expect(r).toMatchObject({ status: "queued", submit_attempts: 0, supplier_order_id: null });
    expect(String(r?.last_error)).toBe(`${PEDIA_BALANCE_BLOCK_PREFIX}Not enough funds on balance`);
    const mins = await db.queryFirst(`SELECT (julianday(lease_until)-julianday('now'))*1440 AS m FROM pedia_order_items WHERE order_code='AXP-T1'`);
    expect(Number(mins?.m)).toBeGreaterThan(9); expect(Number(mins?.m)).toBeLessThanOrEqual(10.1);
    expect(notifyBlocked).toHaveBeenCalledTimes(1);
    // lease expiry → picked again, still blocked, no second notification, still attempt 0
    await db.execRun(`UPDATE pedia_order_items SET lease_until=datetime('now','-1 minutes') WHERE order_code='AXP-T1'`);
    await processPediaPaidOrders(rejection(), db);
    expect(await row(db)).toMatchObject({ status: "queued", submit_attempts: 0 });
    expect(notifyBlocked).toHaveBeenCalledTimes(1);
    // top-up: next tick succeeds
    await db.execRun(`UPDATE pedia_order_items SET lease_until=datetime('now','-1 minutes') WHERE order_code='AXP-T1'`);
    const ok = vi.fn(async () => ({ ok: true as const, data: { order: "SUP-1" }, status: 200 }) as never);
    expect(await processPediaPaidOrders(ok, db)).toMatchObject({ dispatched: 1 });
    expect(await row(db)).toMatchObject({ status: "submitted", supplier_order_id: "SUP-1", last_error: null });
  });

  it("non-2xx {error} (kind http) goes to needs_check, never retryable", async () => {
    const db = await seed();
    const { processPediaPaidOrders } = await import("@/lib/pedia/dispatch");
    const call = vi.fn(async () => ({ ok: false as const, kind: "http" as const, status: 409, supplierMessage: "Not enough funds on balance" }) as never);
    expect(await processPediaPaidOrders(call, db)).toMatchObject({ needsCheck: 1 });
    expect(await row(db)).toMatchObject({ status: "needs_check", submit_attempts: 1 });
    expect(notifyBlocked).not.toHaveBeenCalled();
    const { canResubmit } = await import("@/app/api/admin/pedia/_shared");
    expect(canResubmit({ ...(await row(db))! })).toBe(false);
  });

  it("other api_error messages still go to needs_check", async () => {
    const db = await seed();
    const { processPediaPaidOrders } = await import("@/lib/pedia/dispatch");
    expect(await processPediaPaidOrders(rejection("Incorrect quantity"), db)).toMatchObject({ needsCheck: 1 });
    expect(await row(db)).toMatchObject({ status: "needs_check", submit_attempts: 1 });
  });

  it("older than 72 hours since payment → needs_check with the balance message", async () => {
    const db = await seed("datetime('now','-73 hours')");
    const { processPediaPaidOrders } = await import("@/lib/pedia/dispatch");
    expect(await processPediaPaidOrders(rejection(), db)).toMatchObject({ needsCheck: 1 });
    expect(await row(db)).toMatchObject({ status: "needs_check", last_error: "Not enough funds on balance" });
    const { canResubmit } = await import("@/app/api/admin/pedia/_shared");
    expect(canResubmit({ ...(await row(db))! })).toBe(true);
  });
});
