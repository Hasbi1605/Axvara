// N10 — Kartu stabil grup merge_variants (keputusan owner 29 Nov 2026):
// nama kartu = nama grup; foto/deskripsi/slug = produk prefer; varian slot
// selalu termurah tanpa bias prefer. Grup mode 'winner' tidak berubah.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import {
  decideAllGroups,
  decideGroupFromStats,
  listProductGroups,
  updateProductGroup,
  type GroupMemberStats,
} from "@/lib/product-groups";
import { getProductDetail, listActiveProducts } from "@/lib/catalog";
import { listIndexableProducts } from "@/lib/catalog-index";
import { readTelegramCatalog } from "@/lib/telegram/catalog-snapshot";
import { loadPromoProducts } from "@/lib/telegram/promo-digest";
import { getCatalogRevision } from "@/lib/catalog-cache";

let fx: ReturnType<typeof createD1Fixture>;

function member(over: Partial<GroupMemberStats>): GroupMemberStats {
  return {
    productId: 1, name: "P", slug: "p", image: null, supplier: "SK", position: 0,
    exists: true, isActive: true, archived: false, stock: 5, modal: 10000, ...over,
  };
}

/**
 * Grup 1 (merge_variants, prefer=1 margin 10.000): produk 1 (prefer, modal
 * lebih mahal) + 2 (modal lebih murah); slot "1 Bulan" = varian 11 vs 21.
 * Grup 2 (winner, prefer=4 margin 0): produk 3 (murah) vs 4.
 */
function seed() {
  fx.sql.exec(`
    INSERT OR IGNORE INTO categories(id, name, slug, sort_order) VALUES (1, 'Editing', 'editing', 1);
    INSERT INTO products(id, category_id, name, slug, price, stock, is_active, telegram_enabled, storebat_family, image_url, description, sort_order) VALUES
      (1, 1, 'CC Team Editor (SB)', 'capcut-sb', 40000, 5, 1, 1, 'capcut_a', '/r2/products/capcut-prefer.webp', 'Deskripsi prefer', 1),
      (2, 1, 'CAPCUT PRO 1 BULAN SUPPLIER', 'capcut-other', 35000, 5, 1, 1, 'capcut_b', '/r2/products/capcut-other.webp', 'Deskripsi lain', 1),
      (3, 1, 'Netflix A', 'netflix-a', 30000, 5, 1, 1, 'netflix_a', '/r2/products/netflix-a.webp', 'Netflix A', 2),
      (4, 1, 'Netflix B', 'netflix-b', 30000, 5, 1, 1, 'netflix_b', '/r2/products/netflix-b.webp', 'Netflix B', 2);
    INSERT INTO product_variants(id, product_id, sku, label, price, stock, min_qty, is_active, sort_order, storebat_product_id, storebat_cost_usd, storebat_fx_idr_per_usd, fulfillment_mode) VALUES
      (11, 1, 'SB-11', '1 Bulan', 40000, 5, 1, 1, 0, 11, 2.0, 16000, 'manual'),
      (12, 1, 'SB-12', '1 Tahun', 300000, 5, 1, 1, 1, 12, 10.0, 16000, 'manual'),
      (21, 2, 'SB-21', '1 Bulan', 35000, 5, 1, 1, 0, 21, 1.5, 16000, 'manual'),
      (31, 3, 'SB-31', 'Netflix 1 Bulan', 30000, 5, 1, 1, 0, 31, 1.0, 16000, 'manual'),
      (41, 4, 'SB-41', 'Netflix 1 Bulan', 30000, 5, 1, 1, 0, 41, 2.0, 16000, 'manual');
    INSERT INTO product_groups(id, name, mode, prefer_product_id, prefer_margin) VALUES
      (1, 'CapCut Pro', 'merge_variants', 1, 10000),
      (2, 'Netflix Premium', 'winner', 4, 0);
    INSERT INTO product_group_members(group_id, product_id, position) VALUES
      (1, 2, 0), (1, 1, 1), (2, 3, 0), (2, 4, 1);
    INSERT INTO product_group_slots(id, group_id, name, sort_order) VALUES (1, 1, '1 Bulan', 0);
    INSERT INTO product_group_slot_members(slot_id, variant_id, position) VALUES (1, 11, 0), (1, 21, 1);
  `);
}

beforeEach(() => {
  fx = createD1Fixture();
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("STOREBAT_ENABLED", "true");
  vi.stubEnv("STOREBAT_API_KEY", "sb-key");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No external network calls in fixture tests"); }));
});

afterEach(() => {
  fx.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("decideGroupFromStats — kartu tetap merge_variants", () => {
  const members = [
    member({ productId: 1, name: "Murah", supplier: "SK", modal: 10000 }),
    member({ productId: 2, name: "Prefer", supplier: "WR", modal: 50000, stock: 0 }),
  ];

  it("merge_variants + prefer aktif → prefer jadi kartu walau lebih mahal dan habis", () => {
    const out = decideGroupFromStats({ mode: "merge_variants", preferProductId: 2, preferMargin: 0 }, members);
    expect(out.winnerProductId).toBe(2);
    expect(out.reason).toContain("kartu tetap");
  });

  it("merge_variants + prefer manual live menang atas Manual live lain", () => {
    const out = decideGroupFromStats({ mode: "merge_variants", preferProductId: 2, preferMargin: 0 }, [
      member({ productId: 1, supplier: "Manual", stock: -1, modal: 1000 }),
      member({ productId: 2, supplier: "SK", modal: 9000 }),
    ]);
    expect(out.winnerProductId).toBe(2);
  });

  it("prefer nonaktif/arsip/hilang → logika winner lama (termurah)", () => {
    expect(decideGroupFromStats({ mode: "merge_variants", preferProductId: 2, preferMargin: 0 }, [
      members[0], { ...members[1], isActive: false },
    ]).winnerProductId).toBe(1);
    expect(decideGroupFromStats({ mode: "merge_variants", preferProductId: 2, preferMargin: 0 }, [
      members[0], { ...members[1], archived: true },
    ]).winnerProductId).toBe(1);
    expect(decideGroupFromStats({ mode: "merge_variants", preferProductId: 99, preferMargin: 0 }, members).winnerProductId).toBe(1);
    expect(decideGroupFromStats({ mode: "merge_variants", preferProductId: null, preferMargin: 0 }, members).winnerProductId).toBe(1);
  });

  it("mode winner (dan tanpa mode) tidak berubah: termurah menang dengan margin 0", () => {
    const inStock = [members[0], { ...members[1], stock: 5 }];
    expect(decideGroupFromStats({ mode: "winner", preferProductId: 2, preferMargin: 0 }, inStock).winnerProductId).toBe(1);
    expect(decideGroupFromStats({ preferProductId: 2, preferMargin: 0 }, inStock).winnerProductId).toBe(1);
    expect(decideGroupFromStats({ mode: "winner", preferProductId: 2, preferMargin: 40000 }, inStock).winnerProductId).toBe(2);
  });
});

describe("decideAllGroups + katalog publik — kartu stabil", () => {
  it("winner = prefer, slot winner = varian termurah tanpa bias prefer, mode winner tetap termurah", async () => {
    seed();
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);
    const [capcut, netflix] = await Promise.all([listProductGroups(db, 1), listProductGroups(db, 2)]).then((r) => r.map((g) => g[0]));
    expect(capcut.winner_product_id).toBe(1);
    expect(capcut.reason).toContain("kartu tetap");
    // Slot: prefer (32.000) berselisih 8.000 ≤ margin 10.000, tetap kalah dari 24.000.
    expect(capcut.slots?.[0]?.winner_variant_id).toBe(21);
    expect(netflix.winner_product_id).toBe(3);
  });

  it("nama kartu = nama grup; foto/slug/deskripsi = prefer di listing, detail, /api/products, search, Telegram, promo, index", async () => {
    seed();
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);

    const list = await listActiveProducts();
    const card = list.find((p) => p.id === 1)!;
    expect(card).toMatchObject({ name: "CapCut Pro", nameEn: "CapCut Pro", slug: "capcut-sb", image: "/r2/products/capcut-prefer.webp", description: "Deskripsi prefer" });
    expect(list.some((p) => p.id === 2)).toBe(false);
    expect(list.find((p) => p.id === 3)).toMatchObject({ name: "Netflix A" });
    expect(list.some((p) => p.id === 4)).toBe(false);

    const detail = await getProductDetail("capcut-sb");
    expect(detail).toMatchObject({ name: "CapCut Pro", nameEn: "CapCut Pro", slug: "capcut-sb", merged_variants: true });
    // Varian 11 kalah slot dari 21; 12 (di luar slot) tetap tampil.
    expect(detail!.variants.map((v) => v.id).sort()).toEqual([12, 21]);
    expect((await getProductDetail(3))?.name).toBe("Netflix A");
    expect((await getProductDetail(1, { telegramOnly: true }))?.name).toBe("CapCut Pro");

    const { GET } = await import("@/app/api/products/route");
    const res = await GET(new NextRequest("https://axvara.tech/api/products?active=1"));
    const json = await res.json() as { products: Record<string, unknown>[] };
    expect(json.products.find((p) => p.id === "1")).toMatchObject({ name: "CapCut Pro", nameEn: "CapCut Pro", slug: "capcut-sb", image: "/r2/products/capcut-prefer.webp" });
    expect(json.products.find((p) => p.id === "3")).toMatchObject({ name: "Netflix A" });
    // Search lewat nama grup menemukan kartu walau nama produk prefer berbeda.
    const search = await GET(new NextRequest("https://axvara.tech/api/products?active=1&q=capcut%20pro"));
    const searchJson = await search.json() as { products: Record<string, unknown>[] };
    expect(searchJson.products.map((p) => p.id)).toEqual(["1"]);
    const bySlug = await GET(new NextRequest("https://axvara.tech/api/products?active=1&slug=capcut-sb"));
    expect(((await bySlug.json()) as { products: Record<string, unknown>[] }).products[0]).toMatchObject({ name: "CapCut Pro" });

    const tg = await readTelegramCatalog();
    expect(tg.find((p) => p.id === 1)).toMatchObject({ name: "CapCut Pro", name_en: "CapCut Pro" });
    expect(tg.find((p) => p.id === 3)).toMatchObject({ name: "Netflix A" });

    const promo = await loadPromoProducts(db);
    expect(promo.find((p) => p.id === 1)?.name).toBe("CapCut Pro");
    expect(promo.find((p) => p.id === 3)?.name).toBe("Netflix A");

    const index = await listIndexableProducts();
    expect(index.find((p) => p.slug === "capcut-sb")?.name).toBe("CapCut Pro");
    expect(index.find((p) => p.slug === "netflix-a")?.name).toBe("Netflix A");
  });

  it("prefer nonaktif → kartu jatuh ke winner lama, nama kartu tetap nama grup", async () => {
    seed();
    fx.sql.exec("UPDATE products SET is_active=0 WHERE id=1");
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);
    expect((await listProductGroups(db, 1))[0].winner_product_id).toBe(2);
    const card = (await listActiveProducts()).find((p) => p.id === 2);
    expect(card).toMatchObject({ name: "CapCut Pro", slug: "capcut-other" });
  });

  it("rename grup membump catalog revision agar nama kartu langsung segar", async () => {
    seed();
    const db = createDatabaseAccess(fx.db);
    await decideAllGroups(db);
    const before = await getCatalogRevision("market", db);
    await updateProductGroup(1, { name: "CapCut Pro Plus" }, db);
    expect(await getCatalogRevision("market", db)).not.toBe(before);
    expect((await getProductDetail(1))?.name).toBe("CapCut Pro Plus");
  });
});
