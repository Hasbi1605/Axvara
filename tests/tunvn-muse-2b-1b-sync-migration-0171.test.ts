import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAdminVariantCopy } from "@/lib/product-copy/format";
import { adminCopyOf, resolveVariantCopy } from "@/lib/product-copy/resolve";
import { translateVariantLabel } from "@/lib/i18n/variant-copy";
import { tunvnFamilyForSupplierId } from "@/lib/tunvn/families";
import { tunvnSellPriceIdr } from "@/lib/tunvn/pricing";
import { createD1Fixture } from "./helpers/d1-fixture";

const M0171 = readFileSync("drizzle/migrations/0171_tunvn_muse_2b_1b_sync.sql", "utf8");
const MUSE_YOUTUBE_URL = "https://youtu.be/Q6Bjf1wrDbs?si=VkOshNDkLq4bFjLd";

type VariantRow = {
  id: number;
  sku: string;
  label: string;
  price: number;
  compare_price: number | null;
  stock: number;
  is_active: number;
  sort_order: number;
  tunvn_admin_price_idr: number | null;
  admin_terms: string | null;
  admin_terms_en: string | null;
  admin_activation: string | null;
  admin_activation_en: string | null;
  updated_at: string;
};

function seedMuseState(sql: ReturnType<typeof createD1Fixture>["sql"]) {
  sql.exec(`
    INSERT INTO products (id, category_id, name, slug, description, description_en, price, stock, is_active) VALUES
      (112, 1, 'Muse AI', 'muse-ai-1-miliar-token', 'AI agent otonom dari Meta.', 'Autonomous AI agent by Meta.', 2000, -1, 1),
      (99, 1, 'Produk Lain', 'produk-lain', 'Tetap', 'Keep', 15000, 10, 1);

    INSERT INTO tunvn_products (supplier_product_id, name, price_vnd, price_usdt, stock, axvara_product_id, markup_percent, sell_price_idr, fx_idr_per_usdt, visible) VALUES
      (97, 'MUSE AI 2B TOKEN (NW)', 2323, 0.09, 237, 112, 90, 3100, 18086, 1),
      (111, 'MUSE AI 1B - GMAIL (W2D)', 4900, 0.19, 618, 112, 80, 6200, 18086, 1),
      (120, 'MUSE AI 1B TOKEN (NW)', 1290, 0.05, 24, 112, 35, 1300, 18086, 0),
      (114, 'MUSE AI 25-28B TOKEN (NW)', 11000, 0.45, 0, 112, 35, 12200, 18086, 1),
      (98, 'MUSE AI 31B TOKEN (NW)', 19600, 0.76, 0, 112, 35, 18900, 18086, 1),
      (112, 'MUSE AI 31B - GMAIL(W2D)', 20400, 0.79, 0, 112, 35, 19600, 18086, 1);

    INSERT INTO product_variants (
      id, product_id, sku, label, price, compare_price, stock, is_active, sort_order,
      buyer_field_key, max_qty, tunvn_source_product_id, tunvn_admin_price_idr,
      admin_terms, admin_terms_en, admin_activation, admin_activation_en
    ) VALUES
      (279, 112, 'TUNVN-BUFF-1B', 'Buff Token Muse AI per 1B', 2000, NULL, -1, 1, 10,
        'muse_invite_code', 30, NULL, 2000, 'Buff terms', 'Buff terms EN', 'Buff act', 'Buff act EN'),
      (7647, 112, 'TUNVN-97', 'Akun 1B Token (tanpa garansi)', 3100, NULL, 237, 1, 20,
        NULL, NULL, 97, NULL, 'Detail paket:\n- Akun 1B', 'Package details:\n- 1B', 'Cara aktivasi:\n1. Password', 'How to activate:\n1. Password'),
      (7649, 112, 'TUNVN-111', 'Akun 1B Token · Gmail (garansi 2 hari)', 6200, NULL, 618, 1, 21,
        NULL, NULL, 111, NULL, 'Gmail 1B', 'Gmail 1B EN', 'Act', 'Act EN'),
      (7651, 112, 'TUNVN-114', 'Akun 25–28B Token (tanpa garansi)', 12200, NULL, 0, 1, 22,
        NULL, NULL, 114, NULL, '25-28B', '25-28B EN', 'Act', 'Act EN'),
      (7648, 112, 'TUNVN-98', 'Akun 31B Token (tanpa garansi)', 18900, NULL, 0, 1, 23,
        NULL, NULL, 98, NULL, '31B NW', '31B NW EN', 'Act', 'Act EN'),
      (7650, 112, 'TUNVN-112', 'Akun 31B Token · Gmail (garansi 2 hari)', 19600, NULL, 0, 1, 24,
        NULL, NULL, 112, NULL, '31B Gmail', '31B Gmail EN', 'Act', 'Act EN'),
      (433216, 112, 'TUNVN-120', 'Akun 1B Token (tanpa garansi)', 1300, 1800, 24, 0, 25,
        NULL, NULL, 120, 1300, 'Detail paket:\n- Akun 1B mailbox', 'Package details:\n- 1B mailbox', 'Cara aktivasi:\n1. Mailbox', 'How to activate:\n1. Mailbox'),
      (9001, 99, 'SK-1', 'Zoom 1 Bulan', 15000, NULL, 10, 1, 1,
        NULL, NULL, NULL, NULL, 'Tetap', 'Keep', 'Tetap', 'Keep');

    INSERT INTO store_settings (key, value) VALUES ('catalog_revision_market', '0168-muse-variant-copy');
  `);
}

describe("0171_tunvn_muse_2b_1b_sync.sql", () => {
  it("memperbaiki TUNVN-97 ke 2B mailbox, mengaktifkan TUNVN-120 dengan markup 100%, menonaktifkan TUNVN-114, dan idempoten", () => {
    const { sql, close } = createD1Fixture();
    try {
      seedMuseState(sql);
      sql.exec(M0171);

      const bySku = (sku: string) =>
        sql
          .prepare(
            `SELECT id, sku, label, price, compare_price, stock, is_active, sort_order,
                    tunvn_admin_price_idr, admin_terms, admin_terms_en, admin_activation, admin_activation_en, updated_at
             FROM product_variants WHERE sku = ?`,
          )
          .get(sku) as VariantRow;

      // 1. TUNVN-97 -> 2B Token (tanpa garansi), sort 22, harga tetap 3100, S&K mailbox + fallback password
      const v97 = bySku("TUNVN-97");
      expect(v97.label).toBe("Akun 2B Token (tanpa garansi)");
      expect(translateVariantLabel(v97.label, "en")).toBe("Account 2B Token (no warranty)");
      expect(v97.sort_order).toBe(22);
      expect(v97.price).toBe(3100);
      expect(v97.is_active).toBe(1);
      expect(v97.admin_terms).toContain("2 miliar token (2B)");
      expect(v97.admin_terms).toContain("Email | Link baca mailbox");
      expect(v97.admin_terms_en).toContain("2 billion tokens (2B)");
      expect(v97.admin_terms_en).toContain("Email | Mailbox link");
      expect(v97.admin_activation).toContain(MUSE_YOUTUBE_URL);
      expect(v97.admin_activation_en).toContain(MUSE_YOUTUBE_URL);
      expect(v97.admin_activation).toContain("2fa.axvara.tech");
      expect(v97.admin_activation_en).toContain("2fa.axvara.tech");
      const all97 = `${v97.admin_terms}\n${v97.admin_terms_en}\n${v97.admin_activation}\n${v97.admin_activation_en}`;
      expect(all97).not.toContain("tuan89.site");
      expect(all97).not.toContain("2fa.live");
      expect(all97).not.toContain("muse-login-gmail");
      expect(parseAdminVariantCopy(v97.admin_terms, v97.admin_activation)?.sections.map((s) => s.kind)).toEqual([
        "paket",
        "proses",
        "aturan",
        "garansi",
      ]);
      expect(parseAdminVariantCopy(v97.admin_terms_en, v97.admin_activation_en)?.sections.map((s) => s.kind)).toEqual([
        "paket",
        "proses",
        "aturan",
        "garansi",
      ]);
      expect(resolveVariantCopy(null, null, adminCopyOf(v97), "id")?.source).toBe("admin");
      expect(resolveVariantCopy(null, null, adminCopyOf(v97), "en")?.source).toBe("admin");

      // 2. TUNVN-120 -> 1B Token (tanpa garansi), aktif, sort 20, rumus markup 100% (override NULL), harga = ceil100(0.05 * 18086 * 2) = 1900
      const expected120Price = tunvnSellPriceIdr(0.05, 18086, 100);
      expect(expected120Price).toBe(1900);
      const v120 = bySku("TUNVN-120");
      expect(v120.label).toBe("Akun 1B Token (tanpa garansi)");
      expect(v120.is_active).toBe(1);
      expect(v120.sort_order).toBe(20);
      expect(v120.tunvn_admin_price_idr).toBeNull();
      expect(v120.price).toBe(expected120Price);
      expect(v120.compare_price).toBeNull(); // <= 1900 dibersihkan
      expect(v120.admin_terms).toContain("Akun 1B mailbox"); // copy 0168 tidak ditimpa

      const m120 = sql
        .prepare("SELECT markup_percent, sell_price_idr, visible FROM tunvn_products WHERE supplier_product_id = 120")
        .get() as { markup_percent: number; sell_price_idr: number; visible: number };
      expect(m120).toEqual({ markup_percent: 100, sell_price_idr: 1900, visible: 1 });

      // 3. TUNVN-114 -> nonaktif & sort 25, mirror visible 0
      const v114 = bySku("TUNVN-114");
      expect(v114.is_active).toBe(0);
      expect(v114.sort_order).toBe(25);
      expect(
        sql.prepare("SELECT visible FROM tunvn_products WHERE supplier_product_id = 114").get(),
      ).toEqual({ visible: 0 });

      // 4. Urutan varian aktif Muse (#112): Buff(10) -> 1B NW(20) -> 1B Gmail(21) -> 2B NW(22) -> 31B NW(23) -> 31B Gmail(24)
      const activeSkus = (
        sql
          .prepare("SELECT sku FROM product_variants WHERE product_id = 112 AND is_active = 1 ORDER BY sort_order, id")
          .all() as Array<{ sku: string }>
      ).map((r) => r.sku);
      expect(activeSkus).toEqual([
        "TUNVN-BUFF-1B",
        "TUNVN-120",
        "TUNVN-111",
        "TUNVN-97",
        "TUNVN-98",
        "TUNVN-112",
      ]);

      // 5. Agregat produk induk #112 mengikuti MIN(price) aktif (1900) & stock -1 (Buff)
      expect(sql.prepare("SELECT price, stock FROM products WHERE id = 112").get()).toEqual({
        price: 1900,
        stock: -1,
      });

      // 6. Produk non-Muse tetap utuh & revisi katalog dibump
      expect(bySku("SK-1").price).toBe(15000);
      expect(
        sql.prepare("SELECT value FROM store_settings WHERE key = 'catalog_revision_market'").get(),
      ).toEqual({ value: "0171-tunvn-muse-2b-1b-sync" });

      // 7. Idempoten: eksekusi ulang menghasilkan zero writes
      sql.exec("UPDATE product_variants SET updated_at = '2026-01-01 00:00:00';");
      sql.exec("UPDATE tunvn_products SET updated_at = '2026-01-01 00:00:00';");
      sql.exec("UPDATE products SET updated_at = '2026-01-01 00:00:00';");
      sql.exec("UPDATE store_settings SET updated_at = '2026-01-01 00:00:00' WHERE key = 'catalog_revision_market';");
      sql.exec(M0171);

      expect(sql.prepare("SELECT DISTINCT updated_at FROM product_variants").all()).toEqual([
        { updated_at: "2026-01-01 00:00:00" },
      ]);
      expect(sql.prepare("SELECT DISTINCT updated_at FROM tunvn_products").all()).toEqual([
        { updated_at: "2026-01-01 00:00:00" },
      ]);
      expect(sql.prepare("SELECT DISTINCT updated_at FROM products").all()).toEqual([
        { updated_at: "2026-01-01 00:00:00" },
      ]);
      expect(
        sql.prepare("SELECT updated_at FROM store_settings WHERE key = 'catalog_revision_market'").get(),
      ).toEqual({ updated_at: "2026-01-01 00:00:00" });
    } finally {
      close();
    }
  });

  it("membulatkan harga pas kelipatan Rp100 dengan presisi sama seperti tunvnSellPriceIdr", () => {
    const { sql, close } = createD1Fixture();
    try {
      seedMuseState(sql);
      // 0.05 * 18000 * 2 = 1800 tepat (tidak boleh naik jadi 1900)
      sql.exec("UPDATE tunvn_products SET fx_idr_per_usdt = 18000 WHERE supplier_product_id = 120;");
      sql.exec(M0171);
      expect(tunvnSellPriceIdr(0.05, 18000, 100)).toBe(1800);
      expect(sql.prepare("SELECT price FROM product_variants WHERE sku = 'TUNVN-120'").get()).toEqual({
        price: 1800,
      });
    } finally {
      close();
    }
  });

  it("peta families.ts untuk family muse selaras dengan 0171", () => {
    expect(tunvnFamilyForSupplierId(120)).toMatchObject({
      family: { key: "muse", name: "Muse AI", slug: "muse-ai-1-miliar-token", markFamily: false },
      member: { label: "Akun 1B Token (tanpa garansi)", sort: 20 },
    });
    expect(tunvnFamilyForSupplierId(111)?.member).toEqual({
      supplier_product_id: 111,
      label: "Akun 1B Token · Gmail (garansi 2 hari)",
      sort: 21,
    });
    expect(tunvnFamilyForSupplierId(97)?.member).toEqual({
      supplier_product_id: 97,
      label: "Akun 2B Token (tanpa garansi)",
      sort: 22,
    });
    expect(tunvnFamilyForSupplierId(98)?.member).toEqual({
      supplier_product_id: 98,
      label: "Akun 31B Token (tanpa garansi)",
      sort: 23,
    });
    expect(tunvnFamilyForSupplierId(112)?.member).toEqual({
      supplier_product_id: 112,
      label: "Akun 31B Token · Gmail (garansi 2 hari)",
      sort: 24,
    });
    expect(tunvnFamilyForSupplierId(114)?.member).toEqual({
      supplier_product_id: 114,
      label: "Akun 25–28B Token (tanpa garansi)",
      sort: 25,
    });
  });
});
