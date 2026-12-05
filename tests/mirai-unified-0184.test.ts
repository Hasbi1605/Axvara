import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare } from "miniflare";
import { createDatabaseAccess } from "@/lib/db-access";
import type { D1 } from "@/lib/db";
import { getProductDetail, listActiveProducts } from "@/lib/catalog";
import { projectMiraiCatalog } from "@/lib/mirai/catalog";
import { MIRAI_COPY } from "@/lib/mirai/copy";
import { MIRAI_GROUP_SPECS } from "@/lib/mirai/families";
import { parseAdminVariantCopy } from "@/lib/product-copy/format";
import { decideAllGroups } from "@/lib/product-groups";
import { createD1Fixture } from "./helpers/d1-fixture";

const M0184 = fs.readFileSync("drizzle/migrations/0184_mirai_unified_catalog_20261205.sql", "utf8");
const MIGRATION_STATEMENTS = M0184
  .replace(/^\s*--.*$/gm, "")
  .split(/;\s*(?:\r?\n|$)/)
  .map((s) => s.trim())
  .filter(Boolean);

let fx: ReturnType<typeof createD1Fixture> | null = null;
beforeEach(() => {
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("MIRAI_ENABLED", "true");
  vi.stubEnv("MIRAI_API_KEY", "mr-key");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fx?.close();
  fx = null;
});

function seedPost0183Mirai(fixture: ReturnType<typeof createD1Fixture>) {
  const sql = fixture.sql;
  sql.exec(`
    INSERT OR IGNORE INTO categories (id, name, slug, sort_order) VALUES (1, 'AI & Chatbot', 'ai-chatbot', 1);

    INSERT INTO products (
      id, category_id, name, slug, description, description_en, price, stock, is_active,
      source, fulfillment_mode, mirai_family, image_url, images, sort_order
    ) VALUES
      (454, 1, 'API Claude Token', 'api-claude-token-mr', 'Old Claude', 'Old Claude EN', 6900, -1, 1, 'manual', 'manual', 'claude', '/r2/products/c.webp', '["/r2/products/c.webp"]', 210),
      (455, 1, 'API GPT + Claude Token', 'api-gpt-claude-token-mr', 'Old Full', 'Old Full EN', 7300, -1, 1, 'manual', 'manual', 'full', '/r2/products/d09170bb829405d48d95ed9c7b9ea613.webp', '["/r2/products/d09170bb829405d48d95ed9c7b9ea613.webp"]', 220),
      (456, 1, 'API GPT Token', 'api-gpt-token-mr', 'Old GPT', 'Old GPT EN', 6400, -1, 1, 'manual', 'manual', 'gpt', '/r2/products/g.webp', '["/r2/products/g.webp"]', 230),
      (457, 1, 'API Model China Token', 'api-model-china-token-mr', 'Old TAU', 'Old TAU EN', 18300, -1, 1, 'manual', 'manual', 'tau', '/r2/products/t.webp', '["/r2/products/t.webp"]', 240),
      (51995, 1, 'Claude Subscription 20x', 'claude-subscription-20x-mr', 'Old CSub', 'Old CSub EN', 72900, -1, 1, 'manual', 'manual', 'claudesub', '/r2/products/c.webp', '["/r2/products/c.webp"]', 280),
      (51998, 1, 'Codex Subscription 20x', 'codex-subscription-20x-mr', 'Old GSub', 'Old GSub EN', 54700, -1, 1, 'manual', 'manual', 'gptsub', '/r2/products/g.webp', '["/r2/products/g.webp"]', 290);

    INSERT INTO products (
      id, category_id, name, slug, price, stock, is_active, source, fulfillment_mode, storebat_family, sort_order
    ) VALUES
      (400, 1, 'ElevenLabs', 'elevenlabs-sb', 1242100, 8, 1, 'manual', 'manual', 'elevenlabs', 300),
      (418, 1, 'Lovable Pro', 'lovable-sb', 1242100, 3, 1, 'manual', 'manual', 'lovable', 310),
      (420, 1, 'Manus Pro', 'manus-sb', 1242100, 2, 1, 'manual', 'manual', 'manus', 320),
      (429, 1, 'OpenRouter Credit', 'openrouter-sb', 1490600, 2, 1, 'manual', 'manual', 'openrouter', 330),
      (440, 1, 'Runway Pro', 'runway-sb', 1242100, 11, 1, 'manual', 'manual', 'runway', 340),
      (453, 1, 'Zoom Pro', 'zoom-sb', 25000, 10, 1, 'manual', 'manual', 'zoom', 350);

    INSERT INTO product_variants (id, product_id, sku, label, price, stock, is_active, fulfillment_mode, storebat_product_id, sort_order) VALUES
      (34534, 400, 'SB-2', 'Creator 12 Bulan', 1242100, 8, 1, 'manual', 2, 1),
      (34536, 418, 'SB-4', 'Pro 12 Bulan', 1242100, 3, 1, 'manual', 4, 1),
      (34589, 440, 'SB-77', 'Pro 12 Bulan', 1242100, 11, 1, 'manual', 77, 1),
      (34595, 420, 'SB-86', 'Pro 12 Bulan', 1242100, 2, 1, 'manual', 86, 1),
      (34623, 429, 'SB-138', 'Kredit $100 + 1 Tahun 0% Fee', 1490600, 2, 1, 'manual', 138, 1),
      (34565, 453, 'SB-46', 'Pro 1 Bulan', 25000, 8, 1, 'manual', 46, 1),
      (34567, 453, 'SB-49', 'Pro 12 Bulan (100 Peserta)', 648000, 2, 1, 'manual', 49, 4);

    INSERT INTO product_variants (
      id, product_id, sku, label, price, stock, is_active, fulfillment_mode, mirai_package_code,
      sort_order, duration_value, duration_unit, admin_terms, admin_terms_en, admin_activation, admin_activation_en
    ) VALUES
      (34628, 454, 'MR-CLAUDE_10M', '10M Token · 1 Hari', 6900, -1, 1, 'manual', 'CLAUDE_10M', 10001, 1, 'day', 'old', 'old', 'old', 'old'),
      (34631, 454, 'MR-CLAUDE_50M', '50M Token · 2 Hari', 34200, -1, 1, 'manual', 'CLAUDE_50M', 50002, 2, 'day', 'old', 'old', 'old', 'old'),
      (34635, 454, 'MR-CLAUDE_100M', '100M Token · 3 Hari', 68300, -1, 1, 'manual', 'CLAUDE_100M', 100003, 3, 'day', 'old', 'old', 'old', 'old'),
      (34639, 454, 'MR-CLAUDE_500M', '500M Token · 6 Hari', 318700, -1, 1, 'manual', 'CLAUDE_500M', 500006, 6, 'day', 'old', 'old', 'old', 'old'),
      (34629, 455, 'MR-FULL_10M', '10M Token · 1 Hari', 7300, -1, 1, 'manual', 'FULL_10M', 10001, 1, 'day', 'old', 'old', 'old', 'old'),
      (34632, 455, 'MR-FULL_50M', '50M Token · 2 Hari', 36500, -1, 1, 'manual', 'FULL_50M', 50002, 2, 'day', 'old', 'old', 'old', 'old'),
      (34636, 455, 'MR-FULL_100M', '100M Token · 3 Hari', 72900, -1, 1, 'manual', 'FULL_100M', 100003, 3, 'day', 'old', 'old', 'old', 'old'),
      (34640, 455, 'MR-FULL_500M', '500M Token · 6 Hari', 341500, -1, 1, 'manual', 'FULL_500M', 500006, 6, 'day', 'old', 'old', 'old', 'old'),
      (34630, 456, 'MR-GPT_10M', '10M Token · 1 Hari', 6400, -1, 1, 'manual', 'GPT_10M', 10001, 1, 'day', 'old', 'old', 'old', 'old'),
      (34633, 456, 'MR-GPT_50M', '50M Token · 2 Hari', 31900, -1, 1, 'manual', 'GPT_50M', 50002, 2, 'day', 'old', 'old', 'old', 'old'),
      (34637, 456, 'MR-GPT_100M', '100M Token · 3 Hari', 63800, -1, 1, 'manual', 'GPT_100M', 100003, 3, 'day', 'old', 'old', 'old', 'old'),
      (34641, 456, 'MR-GPT_500M', '500M Token · 6 Hari', 296000, -1, 1, 'manual', 'GPT_500M', 500006, 6, 'day', 'old', 'old', 'old', 'old'),
      (34634, 457, 'MR-TAU_50M', '50M Token · 2 Hari', 18300, -1, 1, 'manual', 'TAU_50M', 50002, 2, 'day', 'old', 'old', 'old', 'old'),
      (34638, 457, 'MR-TAU_100M', '100M Token · 4 Hari', 36500, -1, 1, 'manual', 'TAU_100M', 100004, 4, 'day', 'old', 'old', 'old', 'old'),
      (34642, 457, 'MR-TAU_500M', '500M Token · 7 Hari', 173100, -1, 1, 'manual', 'TAU_500M', 500007, 7, 'day', 'old', 'old', 'old', 'old'),
      (2491685, 51995, 'MR-CLAUDESUB_100', '20x $100 (100M Token) · 30 Hari', 72900, -1, 1, 'manual', 'CLAUDESUB_100', 100030, 30, 'day', 'old', 'old', 'old', 'old'),
      (2491691, 51995, 'MR-CLAUDESUB_500', '20x $500 (500M Token) · 30 Hari', 346100, -1, 1, 'manual', 'CLAUDESUB_500', 500030, 30, 'day', 'old', 'old', 'old', 'old'),
      (2491693, 51995, 'MR-CLAUDESUB_1000', '20x $1.000 (1B Token) · 30 Hari', 637400, -1, 1, 'manual', 'CLAUDESUB_1000', 1000030, 30, 'day', 'old', 'old', 'old', 'old'),
      (2491686, 51998, 'MR-GPTSUB_100', '20x $100 (100M Token) · 30 Hari', 54700, -1, 1, 'manual', 'GPTSUB_100', 100030, 30, 'day', 'old', 'old', 'old', 'old'),
      (2491692, 51998, 'MR-GPTSUB_500', '20x $500 (500M Token) · 30 Hari', 264100, -1, 1, 'manual', 'GPTSUB_500', 500030, 30, 'day', 'old', 'old', 'old', 'old'),
      (2491694, 51998, 'MR-GPTSUB_1000', '20x $1.000 (1B Token) · 30 Hari', 500800, -1, 1, 'manual', 'GPTSUB_1000', 1000030, 30, 'day', 'old', 'old', 'old', 'old');

    INSERT INTO mirai_packages (
      package_code, name, group_key, quota_tokens, duration_seconds, reseller_price_vnd,
      cost_usdt, min_quantity, max_quantity, unlimited, is_active, axvara_product_id, synced_at
    ) VALUES
      ('CLAUDE_10M', 'Claude 10M', 'claude', 10000000, 86400, 7125, 0.274038, 1, 100, 1, 1, 454, '2026-12-05T09:00:00Z'),
      ('CLAUDE_50M', 'Claude 50M', 'claude', 50000000, 172800, 35625, 1.370192, 1, 100, 1, 1, 454, '2026-12-05T09:00:00Z'),
      ('CLAUDE_100M', 'Claude 100M', 'claude', 100000000, 259200, 71250, 2.740385, 1, 100, 1, 1, 454, '2026-12-05T09:00:00Z'),
      ('CLAUDE_500M', 'Claude 500M', 'claude', 500000000, 518400, 332500, 12.788462, 1, 100, 1, 1, 454, '2026-12-05T09:00:00Z'),
      ('FULL_10M', 'Full 10M', 'full', 10000000, 86400, 7600, 0.292308, 1, 100, 1, 1, 455, '2026-12-05T09:00:00Z'),
      ('FULL_50M', 'Full 50M', 'full', 50000000, 172800, 38000, 1.461538, 1, 100, 1, 1, 455, '2026-12-05T09:00:00Z'),
      ('FULL_100M', 'Full 100M', 'full', 100000000, 259200, 76000, 2.923077, 1, 100, 1, 1, 455, '2026-12-05T09:00:00Z'),
      ('FULL_500M', 'Full 500M', 'full', 500000000, 518400, 356250, 13.701923, 1, 100, 1, 1, 455, '2026-12-05T09:00:00Z'),
      ('GPT_10M', 'GPT 10M', 'gpt', 10000000, 86400, 6650, 0.255769, 1, 100, 1, 1, 456, '2026-12-05T09:00:00Z'),
      ('GPT_50M', 'GPT 50M', 'gpt', 50000000, 172800, 33250, 1.278846, 1, 100, 1, 1, 456, '2026-12-05T09:00:00Z'),
      ('GPT_100M', 'GPT 100M', 'gpt', 100000000, 259200, 66500, 2.557692, 1, 100, 1, 1, 456, '2026-12-05T09:00:00Z'),
      ('GPT_500M', 'GPT 500M', 'gpt', 500000000, 518400, 308750, 11.875, 1, 100, 1, 1, 456, '2026-12-05T09:00:00Z'),
      ('TAU_50M', 'TAU 50M', 'tau', 50000000, 172800, 19000, 0.730769, 1, 100, 1, 1, 457, '2026-12-05T09:00:00Z'),
      ('TAU_100M', 'TAU 100M', 'tau', 100000000, 345600, 38000, 1.461538, 1, 100, 1, 1, 457, '2026-12-05T09:00:00Z'),
      ('TAU_500M', 'TAU 500M', 'tau', 500000000, 604800, 180500, 6.942308, 1, 100, 1, 1, 457, '2026-12-05T09:00:00Z'),
      ('CLAUDESUB_100', 'Claude Sub $100', 'claudesub', 100000000, 2592000, 76000, 2.923077, 1, 100, 1, 1, 51995, '2026-12-05T09:00:00Z'),
      ('CLAUDESUB_500', 'Claude Sub $500', 'claudesub', 500000000, 2592000, 361000, 13.884615, 1, 100, 1, 1, 51995, '2026-12-05T09:00:00Z'),
      ('CLAUDESUB_1000', 'Claude Sub $1000', 'claudesub', 1000000000, 2592000, 665000, 25.576923, 1, 100, 1, 1, 51995, '2026-12-05T09:00:00Z'),
      ('GPTSUB_100', 'Codex Sub $100', 'gptsub', 100000000, 2592000, 57000, 2.192308, 1, 100, 1, 1, 51998, '2026-12-05T09:00:00Z'),
      ('GPTSUB_500', 'Codex Sub $500', 'gptsub', 500000000, 2592000, 275500, 10.596154, 1, 100, 1, 1, 51998, '2026-12-05T09:00:00Z'),
      ('GPTSUB_1000', 'Codex Sub $1000', 'gptsub', 1000000000, 2592000, 522500, 20.096154, 1, 100, 1, 1, 51998, '2026-12-05T09:00:00Z');
  `);
}

describe("Migration 0184 — Mirai unified AI API Key catalog", () => {
  it("ships local first-party icon and clean simplified MIRAI_COPY without internal jargon", () => {
    expect(fs.existsSync("public/brand/catalog/products/ai-api-key.jpg")).toBe(true);
    expect(MIRAI_GROUP_SPECS.full.imageUrl).toBe("/brand/catalog/products/ai-api-key.jpg");
    for (const fam of Object.values(MIRAI_COPY)) {
      for (const v of Object.values(fam.variants)) {
        expect(v.admin_activation).not.toContain("/api/redeem/new");
        expect(v.admin_terms).not.toMatch(/group TAU|group Full|group Claude|group GPT/i);
        expect(parseAdminVariantCopy(v.admin_terms, v.admin_activation)?.sections.length).toBe(4);
        expect(parseAdminVariantCopy(v.admin_terms_en, v.admin_activation_en)?.sections.length).toBe(4);
      }
    }
  });

  it("unifies all Mirai products into 1 merge_variants card with 9 curated variants, keeps sync safe, and replays with 0 writes", async () => {
    fx = createD1Fixture();
    seedPost0183Mirai(fx);

    fx.sql.exec(M0184);
    const rev = fx.sql.prepare("SELECT value FROM store_settings WHERE key='catalog_revision_market'").get() as { value: string };
    expect(rev.value).toBe("0184-mirai-unified-catalog-20261205");
    const changesBeforeRerun = fx.sql.prepare("SELECT total_changes() AS n").get() as { n: number };
    fx.sql.exec(M0184);
    const changesAfterRerun = fx.sql.prepare("SELECT total_changes() AS n").get() as { n: number };
    expect(changesAfterRerun.n - changesBeforeRerun.n).toBe(0);

    // Parent card #455
    const card = fx.sql.prepare("SELECT name, slug, image_url, images, is_active, mirai_family FROM products WHERE id=455").get() as Record<string, unknown>;
    expect(card).toEqual({
      name: "AI API Key (Claude, GPT & DeepSeek)",
      slug: "ai-api-key",
      image_url: "/brand/catalog/products/ai-api-key.jpg",
      images: '["/brand/catalog/products/ai-api-key.jpg"]',
      is_active: 1,
      mirai_family: "full",
    });

    // Redundant daily products deactivated, active members kept active
    expect((fx.sql.prepare("SELECT id, is_active FROM products WHERE id IN (454,455,456,457,51995,51998) ORDER BY id").all() as { id: number; is_active: number }[])).toEqual([
      { id: 454, is_active: 0 },
      { id: 455, is_active: 1 },
      { id: 456, is_active: 0 },
      { id: 457, is_active: 1 },
      { id: 51995, is_active: 1 },
      { id: 51998, is_active: 1 },
    ]);

    // Group + storefront projection
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);
    const activeCards = await listActiveProducts();
    expect(activeCards.map((c) => c.slug)).toEqual(["ai-api-key", "zoom-sb"]);
    expect(activeCards[0].name).toBe("AI API Key (Claude, GPT & DeepSeek)");
    expect(activeCards[0].slug).toBe("ai-api-key");
    expect(activeCards[0].image).toBe("/brand/catalog/products/ai-api-key.jpg");

    // Products & variants > Rp500.000 deactivated cleanly while Zoom #453 keeps its <=500k variant active
    expect(fx.sql.prepare("SELECT COUNT(*) AS n FROM products WHERE id IN (400,418,420,429,440) AND is_active=0").get()).toEqual({ n: 5 });
    expect(fx.sql.prepare("SELECT is_active FROM products WHERE id=453").get()).toEqual({ is_active: 1 });
    expect(fx.sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE sku IN ('SB-2','SB-4','SB-77','SB-86','SB-138','SB-49') AND is_active=0").get()).toEqual({ n: 6 });
    expect(fx.sql.prepare("SELECT is_active FROM product_variants WHERE sku='SB-46'").get()).toEqual({ is_active: 1 });
    expect(fx.sql.prepare("SELECT COUNT(*) AS n FROM product_variants v JOIN products p ON p.id=v.product_id WHERE p.is_active=1 AND v.is_active=1 AND v.price>500000").get()).toEqual({ n: 0 });

    const detail = await getProductDetail("ai-api-key");
    expect(detail?.variants?.map((v) => v.label)).toEqual([
      "All Models (GPT + Claude) · 10M (1 Hari)",
      "AI China (DeepSeek/Qwen/Kimi) · 50M (2 Hari)",
      "All Models (GPT + Claude) · 50M (2 Hari)",
      "All Models (GPT + Claude) · 100M (3 Hari)",
      "AI China (DeepSeek/Qwen/Kimi) · 100M (4 Hari)",
      "GPT / Codex · 100M (30 Hari)",
      "Claude · 100M (30 Hari)",
      "GPT / Codex · 500M (30 Hari)",
      "Claude · 500M (30 Hari)",
    ]);

    // Every Mirai variant has clean ID/EN parsed copy without internal jargon
    const allVars = fx.sql.prepare("SELECT sku, admin_terms, admin_terms_en, admin_activation, admin_activation_en FROM product_variants WHERE mirai_package_code IS NOT NULL").all() as Record<string, string>[];
    expect(allVars).toHaveLength(21);
    for (const v of allVars) {
      expect(v.admin_activation, v.sku).not.toContain("/api/redeem/new");
      expect(parseAdminVariantCopy(v.admin_terms, v.admin_activation)?.sections.length, v.sku).toBe(4);
      expect(parseAdminVariantCopy(v.admin_terms_en, v.admin_activation_en)?.sections.length, v.sku).toBe(4);
    }

    // Mirai catalog projection preserves stock = -1, labels, and active flags after unification
    const projected = await projectMiraiCatalog(db, 18459.27);
    expect(projected.ok).toBe(true);
    const postProjActive = fx.sql.prepare("SELECT sku, stock FROM product_variants WHERE mirai_package_code IS NOT NULL AND is_active=1 ORDER BY sort_order").all() as { sku: string; stock: number }[];
    expect(postProjActive).toHaveLength(9);
    for (const row of postProjActive) expect(row.stock).toBe(-1);
  });

  it("is safe on an empty fresh database", () => {
    fx = createD1Fixture();
    expect(() => fx!.sql.exec(M0184)).not.toThrow();
    expect(() => fx!.sql.exec(M0184)).not.toThrow();
  });

  it("applies and replays cleanly with 0 writes on real workerd D1 (Miniflare)", async () => {
    fx = createD1Fixture();
    const ddl = (fx.sql
      .prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END, rowid`)
      .all() as { sql: string }[])
      .map((r) => r.sql);

    const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", d1Databases: { DB: "mirai-0184-test" } });
    try {
      const d1 = await mf.getD1Database("DB");
      await d1.batch(ddl.map((s) => d1.prepare(s)));
      const access = createDatabaseAccess(d1 as unknown as D1);
      await access.execRun("INSERT OR IGNORE INTO categories(id,name,slug,sort_order) VALUES(1,'AI & Chatbot','ai-chatbot',1)");
      await access.execRun(
        `INSERT INTO products(id,category_id,name,slug,price,stock,is_active,source,fulfillment_mode,mirai_family,sort_order) VALUES
          (455,1,'API GPT + Claude Token','api-gpt-claude-token-mr',7300,-1,1,'manual','manual','full',220),
          (457,1,'API Model China Token','api-model-china-token-mr',18300,-1,1,'manual','manual','tau',240),
          (51995,1,'Claude Subscription 20x','claude-subscription-20x-mr',72900,-1,1,'manual','manual','claudesub',280),
          (51998,1,'Codex Subscription 20x','codex-subscription-20x-mr',54700,-1,1,'manual','manual','gptsub',290),
          (456,1,'API GPT Token','api-gpt-token-mr',6400,-1,1,'manual','manual','gpt',230),
          (454,1,'API Claude Token','api-claude-token-mr',6900,-1,1,'manual','manual','claude',210)`,
      );
      await access.execRun(
        `INSERT INTO product_variants(id,product_id,sku,label,price,stock,is_active,fulfillment_mode,mirai_package_code,sort_order) VALUES
          (34629,455,'MR-FULL_10M','10M',7300,-1,1,'manual','FULL_10M',1),
          (34632,455,'MR-FULL_50M','50M',36500,-1,1,'manual','FULL_50M',2),
          (34636,455,'MR-FULL_100M','100M',72900,-1,1,'manual','FULL_100M',3),
          (34640,455,'MR-FULL_500M','500M',341500,-1,1,'manual','FULL_500M',4),
          (34634,457,'MR-TAU_50M','50M',18300,-1,1,'manual','TAU_50M',1),
          (34638,457,'MR-TAU_100M','100M',36500,-1,1,'manual','TAU_100M',2),
          (2491686,51998,'MR-GPTSUB_100','100M',54700,-1,1,'manual','GPTSUB_100',1),
          (2491692,51998,'MR-GPTSUB_500','500M',264100,-1,1,'manual','GPTSUB_500',2),
          (2491685,51995,'MR-CLAUDESUB_100','100M',72900,-1,1,'manual','CLAUDESUB_100',1),
          (2491691,51995,'MR-CLAUDESUB_500','500M',346100,-1,1,'manual','CLAUDESUB_500',2)`,
      );

      await d1.batch(MIGRATION_STATEMENTS.map((s) => d1.prepare(s)));
      const replay = await d1.batch(MIGRATION_STATEMENTS.map((s) => d1.prepare(s)));
      expect(replay.every((r: { meta?: { changes?: number } }) => (r.meta?.changes ?? 0) === 0)).toBe(true);

      const g = await d1.prepare("SELECT name, mode, prefer_product_id, winner_product_id FROM product_groups").first();
      expect(g).toEqual({
        name: "AI API Key (Claude, GPT & DeepSeek)",
        mode: "merge_variants",
        prefer_product_id: 455,
        winner_product_id: 455,
      });
    } finally {
      await mf.dispose();
    }
  });
});
