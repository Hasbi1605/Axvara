import { afterEach, expect, it, vi } from "vitest";
import { Miniflare } from "miniflare";
import { createDatabaseAccess } from "@/lib/db-access";
import { processBroadcasts } from "@/lib/broadcasts/worker";
import { RESTOCK_CARD_MERGE_WINDOW_MS, detectRestockCards } from "@/lib/telegram/restock-card-detector";
import { createD1Fixture } from "./helpers/d1-fixture";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("workerd D1: restock card seed → window → idempotent enqueue → silent delivery at night", async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } }',
    compatibilityDate: "2026-08-06",
    d1Databases: ["DB"],
  });
  const fixture = createD1Fixture();
  try {
    const binding = await runtime.getD1Database("DB");
    const tables = fixture.sql
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { sql: string }[];
    await binding.batch(tables.map((row) => binding.prepare(row.sql)));
    await binding.batch([
      binding.prepare("INSERT OR IGNORE INTO broadcast_dispatch_control(id) VALUES(1)"),
      binding.prepare("INSERT INTO products(id,name,slug,price,is_active) VALUES(1,'Netflix Premium','netflix',20500,1)"),
      binding.prepare("INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active) VALUES(10,1,'N1','1 Bulan',20500,0,'shared',1)"),
      binding.prepare("INSERT INTO telegram_users(user_id,chat_id,locale,display_currency,is_blocked,broadcast_opt_out) VALUES('101','101',NULL,NULL,0,0),('102','102','en','IDR',0,0)"),
      binding.prepare("INSERT INTO crypto_market_snapshot(id,fx_rate_text,fx_source,fx_effective_at) VALUES(1,'18363.07','nowpayments-estimate','2026-11-29T15:00:00.000Z')"),
      binding.prepare("INSERT INTO store_settings(key,value) VALUES('telegram_restock_cards_enabled','true')"),
    ]);
    vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "workerd-bot-token");
    const db = createDatabaseAccess(binding as never);

    const t0 = new Date("2026-11-29T15:30:00Z"); // 22.30 WIB
    expect(await detectRestockCards(db, t0)).toMatchObject({ seeded: true, written: 1 });
    await binding.prepare("UPDATE product_variants SET stock=8 WHERE id=10").run();
    expect(await detectRestockCards(db, new Date(t0.getTime() + 60_000))).toMatchObject({ opened: 1 });
    const due = new Date(t0.getTime() + 60_000 + RESTOCK_CARD_MERGE_WINDOW_MS);
    const [a, b] = await Promise.all([detectRestockCards(db, due), detectRestockCards(db, due)]);
    expect(a.campaigns + b.campaigns).toBe(2); // satu kampanye ID + satu EN, tanpa duplikat
    const deliveries = await db.queryAll("SELECT recipient_id, status FROM broadcast_deliveries ORDER BY recipient_id");
    expect(deliveries).toEqual([
      { recipient_id: "101", status: "pending" },
      { recipient_id: "102", status: "pending" },
    ]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(due);
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json({ ok: true, result: { message_id: 9 } }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await processBroadcasts(db, 10, 20_000)).toMatchObject({ sent: 2 });
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
    const idBody = bodies.find((x) => x.chat_id === "101")!;
    const enBody = bodies.find((x) => x.chat_id === "102")!;
    expect(idBody).toMatchObject({ chat_id: "101", parse_mode: "HTML", disable_notification: true });
    expect(idBody.text).toContain("Harga: Rp20.500");
    expect(idBody.text).toContain("Ditambah: +8 stok");
    expect((idBody.reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard[0][0]).toMatchObject({ callback_data: "var:10", style: "success" });
    expect(enBody).toMatchObject({ chat_id: "102", parse_mode: "HTML", disable_notification: true });
    expect(enBody.text).toContain("Price: $1.12");
    expect(enBody.text).toContain("Added: +8 stock");
    expect((enBody.reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard[0][0]).toMatchObject({ text: "🛒 Buy now", callback_data: "var:10", style: "success" });
  } finally {
    fixture.close();
    await runtime.dispose();
  }
}, 20000);
