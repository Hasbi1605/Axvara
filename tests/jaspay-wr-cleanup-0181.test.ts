import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseAccess } from "@/lib/db-access";
import { formatDuration, formatVariantLabel } from "@/lib/catalog";
import { labelContainsDuration } from "@/lib/catalog-duration";
import { formatJaspayInitialLabel } from "@/lib/warung-rebahan/jaspay";
import { parseWrDuration, syncJaspayCatalog } from "@/lib/warung-rebahan/sync";
import { createD1Fixture } from "./helpers/d1-fixture";

const MIGRATION_0181 = path.join(
  process.cwd(),
  "drizzle",
  "migrations",
  "0181_cleanup_jaspay_wr_labels_and_copy.sql",
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Jaspay label normalization", () => {
  it.each([
    ["VIP · Email · None · 7 hari", "VIP - 7 Hari"],
    ["VIP · Email · None · 14 hari", "VIP - 14 Hari"],
    ["VIP+ · Email · None · 7 hari", "VIP+ - 7 Hari"],
    ["VIP+ · Email · None · 14 hari", "VIP+ - 14 Hari"],
    ["VIP · Email · 7 hari", "VIP - 7 Hari"],
    ["VIP · Email · Backfree · 7 hari", "VIP - 7 Hari (Garansi Backfree)"],
    ["Akun baru · 7 hari · None", "Akun Baru - 7 Hari"],
    ["Akun baru · 7 hari · Backfree", "Akun Baru - 7 Hari (Garansi Backfree)"],
    ["Akun baru · 14 hari · None", "Akun Baru - 14 Hari"],
    ["Akun baru · 14 hari · Backfree", "Akun Baru - 14 Hari (Garansi Backfree)"],
    ["Akun sendiri · 14 hari · None", "Akun Sendiri - 14 Hari"],
    ["7 hari", "7 Hari"],
    ["30 Hari", "30 Hari"],
    ["Paket Satu", "Paket Satu"],
  ])("formatJaspayInitialLabel(%j) -> %j", (raw, expected) => {
    expect(formatJaspayInitialLabel(raw)).toBe(expected);
  });
});

describe("WR duration normalization & duplicate-duration prevention", () => {
  it("normalizes Lifetime Hari and drops Random Hari in parseWrDuration and formatDuration", () => {
    expect(parseWrDuration("Lifetime Hari")).toEqual({ value: null, unit: "lifetime", label: "Lifetime" });
    expect(parseWrDuration("Selamanya")).toEqual({ value: null, unit: "lifetime", label: "Selamanya" });
    expect(parseWrDuration("Random Hari")).toEqual({ value: null, unit: null, label: "" });
    expect(parseWrDuration("Random")).toEqual({ value: null, unit: null, label: "" });
    expect(formatDuration({ duration_label: "Lifetime Hari" })).toBe("Lifetime");
    expect(formatDuration({ duration_label: "Random Hari" })).toBe("");
  });

  it("prevents redundant duration suffixes on WR variants while keeping token labels intact", () => {
    expect(labelContainsDuration("Head Edu Lifetime")).toBe(true);
    expect(labelContainsDuration("1B Token")).toBe(false);
    expect(formatVariantLabel({ label: "Famplan 3 Bulan", duration_label: "90 Hari", wr_variant_id: "w1" })).toBe("Famplan 3 Bulan");
    expect(formatVariantLabel({ label: "6 Bulan", duration_label: "180 Hari", wr_variant_id: "w2" })).toBe("6 Bulan");
    expect(formatVariantLabel({ label: "Head Edu Lifetime", duration_label: "365 Hari", wr_variant_id: "w3" })).toBe("Head Edu Lifetime");
    expect(formatVariantLabel({ label: "Private 1 Tahun", duration_label: "365 Hari", wr_variant_id: "w4" })).toBe("Private 1 Tahun");
    expect(formatVariantLabel({ label: "No Garansi", duration_label: "Lifetime Hari", wr_variant_id: "w5" })).toBe("No Garansi - Lifetime");
    expect(formatVariantLabel({ label: "1B Token", duration_label: "Lifetime Hari", wr_variant_id: "w6" })).toBe("1B Token - Lifetime");
    expect(formatVariantLabel({ label: "Gemini Pro (Email Sendiri)", duration_label: "Random Hari", wr_variant_id: "w7" })).toBe("Gemini Pro (Email Sendiri)");
    expect(formatVariantLabel({ label: "Meitu VIP", duration_label: "7 Hari", wr_variant_id: "w8" })).toBe("Meitu VIP - 7 Hari");
  });
});

describe("syncJaspayCatalog clean labels & rename protection", () => {
  it("writes clean buyer label, auto-cleans untouched raw labels, preserves admin renames, and never touches admin copy columns", async () => {
    const fx = createD1Fixture();
    try {
      vi.stubEnv("WARUNG_REBAHAN_ENABLED", "true");
      const db = createDatabaseAccess(fx.db);

      await syncJaspayCatalog(db, async () => [{
        product: "wink",
        name: "Wink VIP",
        available: true,
        max_quantity: 5,
        description: "Raw supplier desc",
        after_note: "Raw after note",
        packages: [
          { id: "variant=vip|login=email|garansi=none|duration=7", name: "VIP · Email · None · 7 hari", price: 4000, available: true },
          { id: "variant=vip|login=email|garansi=backfree|duration=7", name: "VIP · Email · Backfree · 7 hari", price: 5000, available: true },
        ],
      }]);

      const newNone = fx.sql.prepare(
        `SELECT id, label, admin_terms FROM product_variants WHERE wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7'`,
      ).get() as { id: number; label: string; admin_terms: string | null };
      expect(newNone).toMatchObject({ label: "VIP - 7 Hari", admin_terms: null });

      const newBackfree = fx.sql.prepare(
        `SELECT label FROM product_variants WHERE wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dbackfree%7Cduration%3D7'`,
      ).get() as { label: string };
      expect(newBackfree).toEqual({ label: "VIP - 7 Hari (Garansi Backfree)" });

      // Simulate an untouched legacy raw label in DB -> sync auto-cleans it to clean label
      fx.sql.prepare(
        `UPDATE product_variants SET label = 'VIP · Email · Backfree · 7 hari'
         WHERE wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dbackfree%7Cduration%3D7'`,
      ).run();
      // Admin custom rename + admin_terms on newNone survive subsequent syncs
      fx.sql.prepare(
        `UPDATE product_variants SET label = 'Wink VIP Custom 7D', admin_terms = 'Curated terms' WHERE id = ?`,
      ).run(newNone.id);

      await syncJaspayCatalog(db, async () => [{
        product: "wink",
        name: "Wink VIP",
        available: true,
        max_quantity: 5,
        description: "Raw supplier desc",
        after_note: "Raw after note",
        packages: [
          { id: "variant=vip|login=email|garansi=none|duration=7", name: "VIP · Email · None · 7 hari", price: 4000, available: true },
          { id: "variant=vip|login=email|garansi=backfree|duration=7", name: "VIP · Email · Backfree · 7 hari", price: 5000, available: true },
        ],
      }]);

      expect(fx.sql.prepare("SELECT label, admin_terms FROM product_variants WHERE id = ?").get(newNone.id))
        .toEqual({ label: "Wink VIP Custom 7D", admin_terms: "Curated terms" });
      expect(fx.sql.prepare(
        `SELECT label FROM product_variants WHERE wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dbackfree%7Cduration%3D7'`,
      ).get()).toEqual({ label: "VIP - 7 Hari (Garansi Backfree)" });
    } finally {
      fx.close();
    }
  });
});

describe("migration 0181_cleanup_jaspay_wr_labels_and_copy.sql", () => {
  it("cleans Jaspay/WR/SK labels, copy, descriptions, ghost variants, durations, and is strictly idempotent", () => {
    const fx = createD1Fixture();
    try {
      const sql = fx.sql;
      sql.exec(`
        PRAGMA foreign_keys = OFF;
        DELETE FROM product_variants;
        DELETE FROM products;

        INSERT INTO products (id, name, slug, description, admin_description_override, description_en, price, stock, is_active) VALUES
          (84, 'Wink', 'wink-sk', '', 'Wink lama Khusus Android Legal dan bergaransi', 'Old EN', 6000, -1, 1),
          (115, 'Wink VIP', 'wink-vip', 'VIP untuk Android aja', 'VIP untuk Android aja', 'Signs of detection', 6000, -1, 1),
          (113, 'Zoom Pro', 'zoom-pro', 'Kamu menerima akun Zoom yang sudah aktif', NULL, NULL, 4000, 0, 1),
          (122, 'Beautyplus', 'beautyplus', 'Mendapatkan aku: email + link inbox', 'BeautyPlus clean', 'Clean EN', 5500, -1, 1),
          (22, 'Office365 Lifetime', 'office365-lifetime', 'Office', NULL, NULL, 10000, 10, 1),
          (28, 'Bstation', 'bstation', 'Bstation', NULL, NULL, 5500, 5, 1),
          (32, 'I Love PDF', 'i-love-pdf', 'PDF', NULL, NULL, 47500, 2, 1),
          (58, 'Gemini AI', 'gemini-ai-antigravity', 'Gemini', NULL, NULL, 13500, 5, 1),
          (51970, 'Beauty Plus', 'beauty-plus-sk', 'BP', NULL, NULL, 4000, 5, 1);

        INSERT INTO product_variants (id, product_id, sku, label, duration_label, warranty_type, price, stock, is_active, wr_variant_id, sk_variant_id, admin_terms, admin_activation) VALUES
          (261, 115, 'W-OLD1', 'VIP - 7 hari', '7 Hari', 'none', 7000, 0, 1, 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cduration%3D7', NULL, NULL, NULL),
          (1219260, 115, 'W-NEW1', 'VIP · Email · None · 7 hari', '7 Hari', 'none', 6000, -1, 1, 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', NULL, NULL, NULL),
          (1219931, 115, 'W-NEW3', 'VIP+ · Email · None · 7 hari', '7 Hari', 'none', 7500, -1, 1, 'jaspay:wink:variant%3Dvipplus%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', NULL, NULL, NULL),
          (1217967, 113, 'Z-OWN1', 'Akun sendiri · 7 hari · None', '7 Hari', 'none', 4500, 0, 1, 'jaspay:zoom:mode%3Dsendiri%7Cduration%3D7%7Cgaransi%3Dnone', NULL, NULL, NULL),
          (1217972, 113, 'Z-NEW2', 'Akun baru · 7 hari · Backfree', '7 Hari', 'none', 4000, 0, 1, 'jaspay:zoom:mode%3Dbaru%7Cduration%3D7%7Cgaransi%3Dbackfree', NULL, NULL, NULL),
          (6664, 122, 'BP-OLD', 'Akun baru', '7 Hari', 'none', 6000, 0, 1, 'jaspay:beautyplus:', NULL, NULL, NULL),
          (12953, 122, 'BP-NEW', '7 hari', '7 Hari', 'none', 5500, -1, 1, 'jaspay:beautyplus:duration%3D7', NULL, 'Curated', '1. Login'),
          (1302761, 51970, 'SK-15753', '7 Hari', NULL, 'none', 4000, 5, 1, NULL, '15753', 'Curated SK', NULL),
          (45, 22, 'O365-2', 'Custome Username No Garansi', 'Lifetime Hari', 'none', 10000, 10, 1, '6e527bc9-39eb-11f1-94d1-bc241112a182', NULL, NULL, NULL),
          (57, 28, 'BS-5B', 'Premium 5B', '150 Hari', 'limited', 10500, 1, 1, '7312b303-1540-11f1-bf18-bc241112a182', NULL, NULL, NULL),
          (63, 32, 'PDF-P', 'Private 30 Hari', '300 Hari', 'limited', 47500, 2, 1, 'a7f7588a-1340-11f1-bf18-bc241112a182', NULL, 'Old', '1. Login'),
          (19032, 58, 'GEM-J', 'Jaspay Gemini PRO', 'Random Hari', 'none', 37500, 0, 1, '9d77058f-12ea-11f1-bf18-bc241112a182', NULL, NULL, NULL);

        INSERT INTO store_settings (key, value) VALUES ('catalog_revision_market', 'old-rev')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value;
      `);

      const migrationSql = fs.readFileSync(MIGRATION_0181, "utf8");
      sql.exec(migrationSql);

      // Ghosts & unsupported Zoom mode=sendiri deactivated
      expect(sql.prepare("SELECT is_active FROM product_variants WHERE id = 261").get()).toEqual({ is_active: 0 });
      expect(sql.prepare("SELECT is_active FROM product_variants WHERE id = 1217967").get()).toEqual({ is_active: 0 });
      expect(sql.prepare("SELECT is_active FROM product_variants WHERE id = 6664").get()).toEqual({ is_active: 0 });

      // Wink VIP & VIP+ cleaned and do not mention Meitu
      const winkVip = sql.prepare("SELECT label, admin_terms, admin_activation, admin_copy_fingerprint FROM product_variants WHERE id = 1219260").get() as Record<string, string>;
      expect(winkVip.label).toBe("VIP - 7 Hari");
      expect(winkVip.admin_copy_fingerprint).toBe("271sc8mpwju");
      expect(winkVip.admin_activation).not.toMatch(/meitu/i);
      expect(winkVip.admin_terms).toContain("Khusus perangkat Android");

      const winkPlus = sql.prepare("SELECT label, admin_terms, admin_activation FROM product_variants WHERE id = 1219931").get() as Record<string, string>;
      expect(winkPlus.label).toBe("VIP+ - 7 Hari");
      expect(winkPlus.admin_terms).toContain("Android dan iOS");
      expect(winkPlus.admin_activation).not.toMatch(/meitu/i);

      // Zoom Backfree cleaned with warranty & shortlink
      const zoomBf = sql.prepare("SELECT label, warranty_type, warranty_label, admin_activation FROM product_variants WHERE id = 1217972").get() as Record<string, string>;
      expect(zoomBf).toMatchObject({
        label: "Akun Baru - 7 Hari (Garansi Backfree)",
        warranty_type: "custom",
        warranty_label: "Garansi Backfree",
      });
      expect(zoomBf.admin_activation).toContain("axvara.tech/go/otp-aksesemail");

      // BeautyPlus SK activation uses shortlink without sekalipay.com
      const bpSk = sql.prepare("SELECT admin_activation, admin_copy_fingerprint FROM product_variants WHERE id = 1302761").get() as Record<string, string>;
      expect(bpSk.admin_activation).toContain("axvara.tech/go/mail-maildropy");
      expect(bpSk.admin_activation).not.toMatch(/sekalipay/i);
      expect(bpSk.admin_copy_fingerprint).toBe("2fkik6qqlyy");

      // Other cleanups: Office365, Bstation, iLovePDF, Gemini, descriptions, shortlinks, revision
      expect(sql.prepare("SELECT label, duration_label FROM product_variants WHERE id = 45").get()).toEqual({
        label: "Custom Username No Garansi",
        duration_label: "Lifetime",
      });
      expect(sql.prepare("SELECT label FROM product_variants WHERE id = 57").get()).toEqual({ label: "Premium 5 Bulan" });
      expect(sql.prepare("SELECT label FROM product_variants WHERE id = 63").get()).toEqual({ label: "Private 300 Hari" });
      expect(sql.prepare("SELECT label, duration_label FROM product_variants WHERE id = 19032").get()).toEqual({
        label: "Gemini Pro (Email Sendiri)",
        duration_label: null,
      });
      expect((sql.prepare("SELECT admin_description_override FROM products WHERE id = 84").get() as { admin_description_override: string }).admin_description_override)
        .toContain("VIP (Android) dan VIP+ (Android & iOS)");
      expect((sql.prepare("SELECT description FROM products WHERE id = 122").get() as { description: string }).description)
        .not.toContain("Mendapatkan aku");
      expect(sql.prepare("SELECT destination FROM supplier_links WHERE slug = 'otp-aksesemail'").get())
        .toEqual({ destination: "https://aksesemail.my.id/" });
      expect(sql.prepare("SELECT destination FROM supplier_links WHERE slug = 'mail-maildropy'").get())
        .toEqual({ destination: "https://maildropy.com/" });
      expect(sql.prepare("SELECT value FROM store_settings WHERE key = 'catalog_revision_market'").get())
        .toEqual({ value: "0181-cleanup-jaspay-wr-labels-copy" });

      // Strict 0-write idempotency on second run
      sql.exec(`
        UPDATE product_variants SET updated_at = '2026-01-01 00:00:00';
        UPDATE products SET updated_at = '2026-01-01 00:00:00';
        UPDATE store_settings SET updated_at = '2026-01-01 00:00:00' WHERE key = 'catalog_revision_market';
      `);
      sql.exec(migrationSql);
      expect(sql.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE updated_at != '2026-01-01 00:00:00'").get()).toEqual({ n: 0 });
      expect(sql.prepare("SELECT COUNT(*) AS n FROM products WHERE updated_at != '2026-01-01 00:00:00'").get()).toEqual({ n: 0 });
      expect(sql.prepare("SELECT updated_at FROM store_settings WHERE key = 'catalog_revision_market'").get()).toEqual({
        updated_at: "2026-01-01 00:00:00",
      });
    } finally {
      fx.close();
    }
  });
});
