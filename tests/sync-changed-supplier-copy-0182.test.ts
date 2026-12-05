import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";

const MIGRATION_0182 = path.join(
  process.cwd(),
  "drizzle",
  "migrations",
  "0182_sync_changed_supplier_copy.sql",
);

describe("migration 0182_sync_changed_supplier_copy.sql", () => {
  it("syncs all 7 changed supplier variants, registers otp-outlookreader, and is strictly 0-write idempotent", () => {
    const fx = createD1Fixture();
    try {
      const sql = fx.sql;
      sql.exec(`
        PRAGMA foreign_keys = OFF;
        DELETE FROM product_variants;
        DELETE FROM products;

        INSERT INTO products (id, name, slug, price, stock, is_active) VALUES
          (7, 'Youtube Premium', 'youtube-premium', 22500, 9, 1),
          (28, 'Bstation', 'bstation', 10500, 1, 1),
          (32, 'I Love PDF', 'i-love-pdf', 10500, 27, 1),
          (34, 'Disney Hotstar', 'disney-hotstar', 37500, 0, 0),
          (58, 'Gemini AI Antigravity', 'gemini-ai-antigravity', 37500, 10, 0),
          (83, 'LOKLOK', 'loklok-sk', 30000, 2, 1),
          (84, 'Wink', 'wink-sk', 15000, 0, 1);

        INSERT INTO product_variants (id, product_id, sku, label, price, stock, is_active, wr_variant_id, sk_variant_id, admin_terms, admin_activation, admin_copy_fingerprint) VALUES
          (2468871, 7, 'YT-HEAD', 'Head', 22500, 9, 1, '6622fdca-ee21-11f1-af43-fa163e9e64f4', NULL, 'Old setiap pagi', '1. Login', 'xhqbxz1y5y'),
          (149, 83, 'SK-481', '1 Bulan Private', 30000, 2, 1, NULL, '481', 'Old Loklok', '1. Buka LOKLOK', '2e55aeolitg'),
          (155, 84, 'SK-15495', '14 Hari', 15000, 0, 1, NULL, '15495', 'Wink VIP+ lama', '1. Login', 'bxfg3hcvw1'),
          (19032, 58, 'WR-GEM', 'Gemini Pro (Email Sendiri)', 37500, 10, 1, '9d77058f-12ea-11f1-bf18-bc241112a182', NULL, 'Old antrean', '1. Siapkan', '1nicbbgf4h8'),
          (57, 28, 'WR-BS5', 'Premium 5 Bulan', 10500, 1, 1, '7312b303-1540-11f1-bf18-bc241112a182', NULL, 'Durasi 5 bulan+', '1. Buka', '227m8m9y8u2'),
          (62, 32, 'WR-PDF', 'Sharing 300 Hari', 10500, 27, 1, '48842698-1340-11f1-bf18-bc241112a182', NULL, 'tidak untuk iOS', '1. Buka', '1w13tik3vez'),
          (65, 34, 'WR-DIS', 'Premium 3U 30 Hari', 37500, 0, 1, 'd3f1027b-3b43-11f1-94d1-bc241112a182', NULL, NULL, NULL, NULL);

        INSERT INTO store_settings (key, value) VALUES ('catalog_revision_market', '0181-cleanup-jaspay-wr-labels-copy')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value;
      `);

      const migrationSql = fs.readFileSync(MIGRATION_0182, "utf8");
      sql.exec(migrationSql);

      expect(sql.prepare("SELECT destination FROM supplier_links WHERE slug = 'otp-outlookreader'").get())
        .toEqual({ destination: "https://outlookreader.my.id/" });

      const yt = sql.prepare("SELECT admin_terms, admin_copy_fingerprint FROM product_variants WHERE id = 2468871").get() as Record<string, string>;
      expect(yt.admin_terms).toContain("2–3 hari");
      expect(yt.admin_copy_fingerprint).toBe("1ovnapoax13");

      const loklok = sql.prepare("SELECT admin_activation, admin_copy_fingerprint FROM product_variants WHERE id = 149").get() as Record<string, string>;
      expect(loklok.admin_activation).toContain("axvara.tech/go/otp-outlookreader");
      expect(loklok.admin_copy_fingerprint).toBe("1b9knt5f34e");

      const wink = sql.prepare("SELECT admin_terms, admin_activation, admin_copy_fingerprint FROM product_variants WHERE id = 155").get() as Record<string, string>;
      expect(wink.admin_terms).toContain("Wink VIP");
      expect(wink.admin_terms).not.toContain("VIP+");
      expect(wink.admin_activation).toContain("Multi Cloner");
      expect(wink.admin_copy_fingerprint).toBe("2cefjkcqdb7");

      const gemini = sql.prepare("SELECT admin_terms, admin_copy_fingerprint FROM product_variants WHERE id = 19032").get() as Record<string, string>;
      expect(gemini.admin_terms).toContain("malam hari");
      expect(gemini.admin_terms).toContain("YouTube Premium");
      expect(gemini.admin_copy_fingerprint).toBe("19nqyafluyh");

      const bstation = sql.prepare("SELECT admin_terms, admin_copy_fingerprint FROM product_variants WHERE id = 57").get() as Record<string, string>;
      expect(bstation.admin_terms).toContain("Durasi 4–5 bulan");
      expect(bstation.admin_copy_fingerprint).toBe("1qu2dqx4pg5");

      const pdf = sql.prepare("SELECT admin_terms, admin_copy_fingerprint FROM product_variants WHERE id = 62").get() as Record<string, string>;
      expect(pdf.admin_terms).toContain("Durasi 9–10 bulan");
      expect(pdf.admin_terms).not.toContain("tidak untuk iOS");
      expect(pdf.admin_copy_fingerprint).toBe("22nv02d73zf");

      const disney = sql.prepare("SELECT label, admin_terms, admin_activation, admin_copy_fingerprint FROM product_variants WHERE id = 65").get() as Record<string, string>;
      expect(disney.label).toBe("Premium 4U 30 Hari");
      expect(disney.admin_terms).toContain("4 pengguna");
      expect(disney.admin_activation).toContain("axvara.tech/go/disney-login");
      expect(disney.admin_copy_fingerprint).toBe("15dl69c3nhu");

      expect(sql.prepare("SELECT value FROM store_settings WHERE key = 'catalog_revision_market'").get())
        .toEqual({ value: "0182-sync-changed-supplier-copy" });

      // Strict 0-write idempotency on second run
      sql.exec(`
        UPDATE product_variants SET updated_at = '2026-01-01 00:00:00';
        UPDATE store_settings SET updated_at = '2026-01-01 00:00:00' WHERE key = 'catalog_revision_market';
      `);
      sql.exec(migrationSql);
      expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE updated_at != '2026-01-01 00:00:00'").get()).toEqual({ n: 0 });
      expect(sql.prepare("SELECT updated_at FROM store_settings WHERE key = 'catalog_revision_market'").get()).toEqual({
        updated_at: "2026-01-01 00:00:00",
      });
    } finally {
      fx.close();
    }
  });
});
