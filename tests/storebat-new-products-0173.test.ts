import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { storebatDefaultDescription, storebatFamily } from "@/lib/storebat/families";
import { STOREBAT_COPY } from "@/lib/storebat/copy";
import { decideAllGroups } from "@/lib/product-groups";
import { getProductDetail, listActiveProducts } from "@/lib/catalog";

const MIGRATION_0173 = readFileSync("drizzle/migrations/0173_storebat_new_products_20261129.sql", "utf8");
const COPILOT_IMAGE = "/r2/products/a1701a94b1f47ce83ffd1c1527fb9c89.webp";
const REPLIT_IMAGE = "/r2/products/091a14fcc1598aedd792915377518cb3.webp";
const COURSERA_IMAGE = "/r2/products/4d8ce5771e1ac2284ff51545fda494a6.webp";
const CAPCUT_IMAGE = "/r2/products/2708207331348e3492ef707bf9beffc8.webp";
const COPILOT_TUNVN_ID = "Akun Microsoft Copilot Premium siap pakai selama 1 bulan untuk akses fitur AI Microsoft di web dan aplikasi Copilot.\n- Akun jadi, langsung login\n- Masa aktif 1 bulan\n- Dikirim otomatis setelah pembayaran\n- Garansi 15 hari";
const COPILOT_TUNVN_EN = "Ready-to-use Microsoft Copilot Premium account for 1 month with access to Microsoft AI features on the web and Copilot apps.\n- Ready-made account, log in right away\n- 1-month active period\n- Delivered automatically after payment\n- 15-day warranty";

let fx: ReturnType<typeof createD1Fixture>;

beforeEach(() => {
  fx = createD1Fixture();
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("STOREBAT_ENABLED", "true");
  vi.stubEnv("STOREBAT_API_KEY", "sb-key");
  vi.stubEnv("TUNVN_ENABLED", "true");
  vi.stubEnv("TUNVN_API_KEY", "tunvn-key");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No external network calls in fixture tests"); }));
});

afterEach(() => {
  fx.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PRODUCTION_LIKE_SEED = `
    INSERT OR IGNORE INTO categories(id, name, slug, sort_order) VALUES
      (1, 'AI & Chatbot', 'ai-chatbot', 1),
      (3, 'Produktivitas & Office', 'produktivitas-office', 3),
      (5, 'Desain & Video', 'desain-video', 5),
      (6, 'Developer & Tools', 'developer-tools', 6);
    INSERT OR REPLACE INTO crypto_market_snapshot(id, fx_rate_text, updated_at)
      VALUES (1, '18356.37', datetime('now'));

    -- Existing canonical products
    INSERT INTO products(id, category_id, name, slug, description, description_en, price, stock, is_active, telegram_enabled, storebat_family, tunvn_family, image_url, images, sort_order) VALUES
      (76, 5, 'Capcut', 'capcut-sk', 'CapCut SK', 'CapCut SK', 6000, 69, 1, 1, NULL, NULL, '${CAPCUT_IMAGE}', '["${CAPCUT_IMAGE}"]', 1040),
      (392, 5, 'CapCut Pro', 'capcut-sb', 'Akun CapCut Pro', 'CapCut Pro EN', 185800, 53, 1, 1, 'capcut', NULL, '${CAPCUT_IMAGE}', '["${CAPCUT_IMAGE}"]', 1040),
      (397, 3, 'Coursera Premium', 'coursera-sb', 'Akun Coursera', 'Coursera EN', 86700, 0, 1, 1, 'coursera', NULL, '${COURSERA_IMAGE}', '["${COURSERA_IMAGE}"]', 820),
      (438, 6, 'Replit Core', 'replit-sb',
        'Kode kupon resmi Replit Core 12 bulan untuk coding, deployment instan, dan AI agent di cloud IDE.
- Aktivasi langsung di akun Replit milikmu
- Berlaku untuk paket Replit Core Annual Billing
- Garansi penuh setelah aktivasi kupon',
        'Official 12-month Replit Core coupon for cloud coding, instant deployment, and AI agent workflows.
- Activated directly on your own Replit account
- Valid for Replit Core Annual Billing
- Full warranty after coupon activation',
        639800, 0, 0, 1, 'replit', NULL, '${REPLIT_IMAGE}', NULL, 1430),
      (51959, 1, 'Microsoft Copilot Premium', 'microsoft-copilot-tunvn', '${COPILOT_TUNVN_ID}', '${COPILOT_TUNVN_EN}', 18100, 0, 1, 1, NULL, 'microsoft-copilot', '${COPILOT_IMAGE}', '["${COPILOT_IMAGE}"]', 250);

    -- Fallback products created by StoreBat cron sync
    INSERT INTO products(id, category_id, name, slug, description, description_en, price, stock, is_active, telegram_enabled, storebat_family, image_url, images, sort_order) VALUES
      (51973, 3, 'Capcut Pro 1 Year Individual (FW)', 'product-148-sb', '${storebatDefaultDescription("Capcut Pro 1 Year Individual (FW)")}', NULL, 396300, 0, 0, 1, 'product:148', NULL, NULL, 990),
      (51975, 3, 'Coursera Premium •12 Months(3d warranty)', 'product-122-sb', '${storebatDefaultDescription("Coursera Premium •12 Months(3d warranty)")}', NULL, 62000, 0, 0, 1, 'product:122', NULL, NULL, 1000),
      (51976, 1, 'COPILOT PREMIUM 1 MONTH - FULL WARRANTY', 'product-149-sb', '${storebatDefaultDescription("COPILOT PREMIUM 1 MONTH - FULL WARRANTY")}', NULL, 44700, 0, 0, 1, 'product:149', NULL, NULL, 280),
      (51977, 1, 'Replit Core plan 1 mounts', 'product-150-sb', '${storebatDefaultDescription("Replit Core plan 1 mounts")}', NULL, 49400, 0, 0, 1, 'product:150', NULL, NULL, 290);

    -- Existing variants
    INSERT INTO product_variants(id, product_id, sku, label, price, stock, min_qty, is_active, sort_order, fulfillment_mode, storebat_product_id, storebat_markup_percent, storebat_cost_usd, storebat_fx_idr_per_usd, tunvn_source_product_id, duration_value, duration_unit, warranty_type, warranty_value, warranty_unit) VALUES
      (168, 76, 'SK-692', '1 Bulan Private', 30000, 9, 1, 1, 0, 'manual', NULL, NULL, NULL, NULL, NULL, 1, 'month', 'none', NULL, NULL),
      (34601, 392, 'SB-97', 'Pro 6–7 Bulan Individual', 185800, 53, 1, 1, 0, 'manual', 97, 35, 7.5, 18356.37, NULL, 6, 'month', 'limited', 150, 'day'),
      (34547, 397, 'SB-19', 'Premium 12 Bulan', 86700, 0, 1, 1, 0, 'manual', 19, 35, 3.5, 18356.37, NULL, 12, 'month', 'limited', 7, 'day'),
      (34537, 438, 'SB-5', 'Core 12 Bulan', 643700, 4, 1, 0, 0, 'manual', 5, 35, 25.99, 18356.37, NULL, NULL, NULL, 'none', NULL, NULL),
      (640452, 51959, 'TUNVN-122', 'Premium 1 Bulan', 18100, 0, 1, 1, 0, 'manual', NULL, NULL, NULL, NULL, 122, NULL, NULL, 'none', NULL, NULL),
      (1537521, 51973, 'SB-148', 'Capcut Pro 1 Year Individual (FW)', 396500, 10, 1, 0, 0, 'manual', 148, 35, 16.0, 18356.37, NULL, NULL, NULL, 'none', NULL, NULL),
      (1725071, 51975, 'SB-122', 'Coursera Premium •12 Months(3d warranty)', 62000, 4, 1, 0, 0, 'manual', 122, 35, 2.5, 18356.37, NULL, NULL, NULL, 'none', NULL, NULL),
      (1725489, 51976, 'SB-149', 'COPILOT PREMIUM 1 MONTH - FULL WARRANTY', 33500, 4, 1, 0, 0, 'manual', 149, 35, 1.35, 18356.37, NULL, NULL, NULL, 'none', NULL, NULL),
      (1815310, 51977, 'SB-150', 'Replit Core plan 1 mounts', 49400, 10, 1, 0, 0, 'manual', 150, 35, 1.99, 18356.37, NULL, NULL, NULL, 'none', NULL, NULL);

    -- TUNVN mirror for Copilot modal calculation in product_groups
    INSERT INTO tunvn_products(supplier_product_id, name, price_usdt, stock, axvara_product_id, fx_idr_per_usdt, visible)
      VALUES (122, 'Copilot Premium 1M (FW)', 0.73, 0, 51959, 18356.37, 1);

    -- Existing CapCut merge_variants group #5
    INSERT INTO product_groups(id, name, mode, prefer_product_id, prefer_margin, winner_product_id)
      VALUES (5, 'CapCut Pro', 'merge_variants', 76, 2000, 76);
    INSERT INTO product_group_members(group_id, product_id, position)
      VALUES (5, 76, 0), (5, 392, 1);
    INSERT INTO product_group_slots(id, group_id, name, winner_variant_id, sort_order)
      VALUES (6, 5, '1 Bulan Private', 168, 1);
    INSERT INTO product_group_slot_members(slot_id, variant_id, position)
      VALUES (6, 168, 0);
`;

describe("StoreBat new products 2026-11-29 (families + copy + migration 0173)", () => {
  it("maps SB-122, SB-148, SB-149, SB-150 to canonical StoreBat families with full curated copy", () => {
    expect(storebatFamily(122, "feed")).toMatchObject({ key: "coursera", slug: "coursera-sb", category: 3, label: "Premium 12 Bulan", imageUrl: COURSERA_IMAGE });
    expect(storebatFamily(148, "feed")).toMatchObject({ key: "capcut", slug: "capcut-sb", category: 5, label: "Pro 12 Bulan Individual" });
    expect(storebatFamily(149, "feed")).toMatchObject({ key: "microsoft-copilot", name: "Microsoft Copilot Premium", slug: "microsoft-copilot-sb", category: 1, label: "Premium 1 Bulan (Full Garansi)", imageUrl: COPILOT_IMAGE });
    expect(storebatFamily(150, "feed")).toMatchObject({ key: "replit", slug: "replit-sb", category: 6, label: "Core 1 Bulan", imageUrl: REPLIT_IMAGE });

    expect(STOREBAT_COPY.coursera.variants["SB-122"].admin_activation).toContain("2fa.axvara.tech");
    expect(STOREBAT_COPY.capcut.variants["SB-148"].admin_terms).toContain("350 hari");
    expect(STOREBAT_COPY["microsoft-copilot"].variants["SB-149"].admin_terms).toContain("30 hari");
    expect(STOREBAT_COPY.replit.variants["SB-150"].admin_terms).toContain("$20");
  });

  it("0173 migrates, activates, groups, archives fallbacks, works with decideAllGroups/catalog, and reruns with 0 writes", async () => {
    const sql = fx.sql;
    sql.exec(PRODUCTION_LIKE_SEED);

    sql.exec(MIGRATION_0173);

    // 1. Coursera #397: SB-122 moved & active, SB-19 deactivated, #51975 archived
    expect(sql.prepare("SELECT product_id, label, is_active, duration_value, duration_unit, warranty_type, warranty_value, warranty_unit FROM product_variants WHERE sku='SB-122'").get())
      .toEqual({ product_id: 397, label: "Premium 12 Bulan", is_active: 1, duration_value: 12, duration_unit: "month", warranty_type: "limited", warranty_value: 3, warranty_unit: "day" });
    expect(sql.prepare("SELECT is_active FROM product_variants WHERE sku='SB-19'").get()).toEqual({ is_active: 0 });
    expect(sql.prepare("SELECT price, stock, is_active FROM products WHERE id=397").get()).toEqual({ price: 62000, stock: 4, is_active: 1 });
    expect(sql.prepare("SELECT is_active, archived_at FROM products WHERE id=51975").get()).toEqual({ is_active: 0, archived_at: expect.any(String) });

    // 2. Microsoft Copilot #51976: rekeyed, active, grouped with #51959 in merge_variants
    expect(sql.prepare("SELECT storebat_family, slug, name, category_id, sort_order, image_url, images, is_active, price, stock FROM products WHERE id=51976").get())
      .toEqual({
        storebat_family: "microsoft-copilot",
        slug: "microsoft-copilot-sb",
        name: "Microsoft Copilot Premium",
        category_id: 1,
        sort_order: 250,
        image_url: COPILOT_IMAGE,
        images: JSON.stringify([COPILOT_IMAGE]),
        is_active: 1,
        price: 33500,
        stock: 4,
      });
    expect(sql.prepare("SELECT label, is_active, duration_value, duration_unit, warranty_type, warranty_value, warranty_unit FROM product_variants WHERE sku='SB-149'").get())
      .toEqual({ label: "Premium 1 Bulan (Full Garansi)", is_active: 1, duration_value: 1, duration_unit: "month", warranty_type: "full", warranty_value: 30, warranty_unit: "day" });
    // Duration is filled on TUNVN-122; the shared card no longer advertises its warranty for both variants.
    expect(sql.prepare("SELECT duration_value, duration_unit FROM product_variants WHERE sku='TUNVN-122'").get())
      .toEqual({ duration_value: 1, duration_unit: "month" });

    const copilotGroup = sql.prepare("SELECT id, name, mode, prefer_product_id, prefer_margin, winner_product_id FROM product_groups WHERE lower(name)='microsoft copilot premium'").get() as {
      id: number; name: string; mode: string; prefer_product_id: number; prefer_margin: number; winner_product_id: number;
    };
    expect(copilotGroup).toMatchObject({ name: "Microsoft Copilot Premium", mode: "merge_variants", prefer_product_id: 51959, prefer_margin: 0, winner_product_id: 51959 });
    const copilotSlot = sql.prepare("SELECT id, name, winner_variant_id FROM product_group_slots WHERE group_id=?").get(copilotGroup.id) as {
      id: number; name: string; winner_variant_id: number;
    };
    expect(copilotSlot).toMatchObject({ name: "Premium 1 Bulan", winner_variant_id: 1725489 });

    // 3. Replit #438: SB-150 moved & active, SB-5 stays inactive, images & multi-variant description updated, #51977 archived
    expect(sql.prepare("SELECT product_id, label, is_active, duration_value, duration_unit, warranty_type FROM product_variants WHERE sku='SB-150'").get())
      .toEqual({ product_id: 438, label: "Core 1 Bulan", is_active: 1, duration_value: 1, duration_unit: "month", warranty_type: "none" });
    expect(sql.prepare("SELECT is_active FROM product_variants WHERE sku='SB-5'").get()).toEqual({ is_active: 0 });
    expect(STOREBAT_COPY.replit.description).not.toContain("12 bulan");
    expect(sql.prepare("SELECT is_active, price, stock, image_url, images, description, description_en FROM products WHERE id=438").get())
      .toMatchObject({
        is_active: 1,
        price: 49400,
        stock: 10,
        image_url: REPLIT_IMAGE,
        images: JSON.stringify([REPLIT_IMAGE]),
        description: STOREBAT_COPY.replit.description,
        description_en: STOREBAT_COPY.replit.description_en,
      });
    expect(sql.prepare("SELECT is_active, archived_at FROM products WHERE id=51977").get()).toEqual({ is_active: 0, archived_at: expect.any(String) });

    // 4. CapCut #392: SB-148 moved & active in Group #5, #51973 archived
    expect(sql.prepare("SELECT product_id, label, sort_order, is_active, duration_value, duration_unit, warranty_type, warranty_value, warranty_unit FROM product_variants WHERE sku='SB-148'").get())
      .toEqual({ product_id: 392, label: "Pro 12 Bulan Individual", sort_order: 1, is_active: 1, duration_value: 12, duration_unit: "month", warranty_type: "limited", warranty_value: 350, warranty_unit: "day" });
    expect(sql.prepare("SELECT price, stock FROM products WHERE id=392").get()).toEqual({ price: 185800, stock: 63 });
    expect(sql.prepare("SELECT is_active, archived_at FROM products WHERE id=51973").get()).toEqual({ is_active: 0, archived_at: expect.any(String) });

    for (const [sku, family] of [["SB-122", "coursera"], ["SB-148", "capcut"], ["SB-149", "microsoft-copilot"], ["SB-150", "replit"]]) {
      expect(sql.prepare("SELECT admin_terms, admin_terms_en, admin_activation, admin_activation_en FROM product_variants WHERE sku=?").get(sku))
        .toEqual(STOREBAT_COPY[family].variants[sku]);
    }

    // Foreign keys & revision bump
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(sql.prepare("SELECT value FROM store_settings WHERE key='catalog_revision_market'").get())
      .toEqual({ value: "0173-storebat-new-products-20261129" });

    // Strict idempotency: second run causes ZERO writes
    const changesBeforeRerun = sql.prepare("SELECT total_changes() AS n").get();
    sql.exec(MIGRATION_0173);
    expect(sql.prepare("SELECT total_changes() AS n").get()).toEqual(changesBeforeRerun);

    // End-to-end check with decideAllGroups & public catalog projection
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);

    const active = await listActiveProducts();
    const slugs = active.map((p) => p.slug);
    expect(slugs).toContain("coursera-sb");
    expect(slugs).toContain("replit-sb");
    expect(slugs).toContain("microsoft-copilot-tunvn");
    expect(slugs).not.toContain("microsoft-copilot-sb"); // hidden behind merge_variants card #51959

    // Copilot PDP shows SB-149 (in stock) while TUNVN-122 is out of stock
    const copilotDetail1 = await getProductDetail("microsoft-copilot-tunvn");
    expect(copilotDetail1?.description).toContain("Garansi mengikuti varian yang dipilih");
    expect(copilotDetail1?.descriptionEn).toContain("Warranty depends on the selected variant");
    expect(copilotDetail1?.variants?.map((v) => ({ id: v.id, price: v.price, stock: v.stock })))
      .toEqual([{ id: 1725489, price: 33500, stock: 4 }]);

    // Once TUNVN-122 restocks (cheaper modal), slot automatically switches to TUNVN-122
    sql.exec("UPDATE product_variants SET stock = 5 WHERE id = 640452; UPDATE tunvn_products SET stock = 5 WHERE supplier_product_id = 122;");
    await decideAllGroups(db);
    const copilotDetail2 = await getProductDetail("microsoft-copilot-tunvn");
    expect(copilotDetail2?.variants?.map((v) => ({ id: v.id, price: v.price, stock: v.stock })))
      .toEqual([{ id: 640452, price: 18100, stock: 5 }]);

    // CapCut Group #5 PDP exposes new 12M Individual variant alongside existing variants
    const capcutDetail = await getProductDetail("capcut-sk");
    expect(capcutDetail?.variants?.some((v) => v.id === 1537521 && v.label === "Pro 12 Bulan Individual" && v.stock === 10)).toBe(true);
  });

  it("0173 safely no-ops on empty database and skips collision/modified rows", () => {
    const sql = fx.sql;
    expect(() => sql.exec(MIGRATION_0173)).not.toThrow();
    expect(sql.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // Re-seed with colliding slug and archived destination
    sql.exec(PRODUCTION_LIKE_SEED);
    sql.exec(`
      INSERT INTO products(id, category_id, name, slug, price, stock, is_active, storebat_family)
        VALUES (999, 1, 'Existing Copilot', 'microsoft-copilot-sb', 10000, 1, 1, 'microsoft-copilot');
      UPDATE products SET archived_at='2026-11-28 00:00:00', is_active=0 WHERE id=397;
      UPDATE products SET description='Custom Admin Replit', description_en='Custom Admin Replit EN' WHERE id=438;
    `);
    sql.exec(MIGRATION_0173);

    // #51976 skipped due to collision; #51975 skipped because #397 archived; #438 keeps admin custom copy
    expect(sql.prepare("SELECT slug, storebat_family, is_active FROM products WHERE id=51976").get())
      .toEqual({ slug: "product-149-sb", storebat_family: "product:149", is_active: 0 });
    expect(sql.prepare("SELECT product_id, is_active FROM product_variants WHERE sku='SB-122'").get())
      .toEqual({ product_id: 51975, is_active: 0 });
    expect(sql.prepare("SELECT description, description_en, is_active FROM products WHERE id=438").get())
      .toEqual({ description: "Custom Admin Replit", description_en: "Custom Admin Replit EN", is_active: 1 });
    expect(sql.prepare("SELECT description, description_en FROM products WHERE id=51959").get())
      .toEqual({ description: COPILOT_TUNVN_ID, description_en: COPILOT_TUNVN_EN });
  });

  it("applies and replays the actual SQL on workerd D1", async () => {
    const runtime = new Miniflare({
      modules: true,
      compatibilityDate: "2026-08-06",
      d1Databases: ["DB"],
      script: 'export default { fetch() { return new Response("ok"); } };',
    });
    try {
      const db = await runtime.getD1Database("DB");
      const schema = fx.sql.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND (
        (type='table' AND name IN ('categories','products','product_variants','crypto_market_snapshot','tunvn_products',
          'product_groups','product_group_members','product_group_slots','product_group_slot_members','product_group_dirty','store_settings'))
        OR name IN ('idx_pg_slot_members_slot','idx_product_group_slots_group_name','idx_products_storebat_family','pg_dirty_member_insert')
      ) ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all();
      await db.batch(schema.map(row => db.prepare(String(row.sql))));
      const prepareStatements = (sql: string) => sql.replace(/^--.*$/gm, "").split(/;\s*(?:\n|$)/)
        .map(statement => statement.trim()).filter(Boolean).map(statement => db.prepare(statement));
      await db.batch(prepareStatements(PRODUCTION_LIKE_SEED));
      await db.batch(prepareStatements(MIGRATION_0173));
      expect((await db.prepare("SELECT sku,product_id FROM product_variants WHERE storebat_product_id IN (122,148,149,150) AND is_active=1 ORDER BY sku").all()).results)
        .toEqual([{ sku: "SB-122", product_id: 397 }, { sku: "SB-148", product_id: 392 }, { sku: "SB-149", product_id: 51976 }, { sku: "SB-150", product_id: 438 }]);
      const replay: { meta: { changes: number } }[] = await db.batch(prepareStatements(MIGRATION_0173));
      expect(replay.every(({ meta }) => meta.changes === 0)).toBe(true);
    } finally {
      await runtime.dispose();
    }
  }, 30000);
});
