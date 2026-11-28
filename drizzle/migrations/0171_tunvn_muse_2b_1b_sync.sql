-- Migrasi data 0171 (tanpa DDL, idempoten):
-- Sinkronisasi pemetaan varian Muse AI (#112) terhadap katalog aktual TUNVN
-- (keputusan owner Lapis 1, 29 November 2026):
-- 1) TUNVN-97 (#97 = "MUSE AI 2B TOKEN (NW)", 0.09 USDT): koreksi label menjadi
--    "Akun 2B Token (tanpa garansi)", sort_order 22, serta selaraskan S&K dan
--    cara aktivasi ID/EN ke kuota 2B & format aktual Email | Link baca mailbox
--    (+ fallback Email | Password), mempertahankan link YouTube eksisting.
--    Harga/markup/status aktif TUNVN-97 tidak diubah.
-- 2) TUNVN-120 (#120 = "MUSE AI 1B TOKEN (NW)", 0.05 USDT): aktifkan sebagai
--    "Akun 1B Token (tanpa garansi)" di sort_order 20, set rumus markup 100%
--    (tunvn_admin_price_idr = NULL) dan hitung harga awal ceil100(price_usdt * fx * 2)
--    dari kurs mirror/snapshot agar langsung sinkron tanpa menunggu cron berikutnya.
-- 3) TUNVN-114 (#114, 25–28B): sudah tidak tercantum di kategori Muse AI TUNVN;
--    nonaktifkan (is_active = 0, sort_order 25) tanpa menghapus baris demi histori/FK.
-- 4) Selaraskan sort_order TUNVN-111 (21), TUNVN-98 (23), TUNVN-112 (24),
--    hitung ulang agregat induk #112, perbarui visible mirror, dan bump
--    catalog_revision_market.

-- 1. TUNVN-97: MUSE AI 2B TOKEN (NW) — label 2B, sort_order 22, S&K + aktivasi ID/EN
UPDATE product_variants
SET
  label = 'Akun 2B Token (tanpa garansi)',
  sort_order = 22,
  admin_terms = 'Detail paket:
- Akun Muse AI siap pakai dengan kuota awal 2 miliar token (2B).
- Format kredensial yang dikirim: Email | Link baca mailbox (atau Email | Password sesuai isi pesanan).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terverifikasi.
- Cek kredensial akun dan tautan masuk melalui Lacak Pesanan AXVARA.

Aturan pakai:
- Satu pesanan untuk satu pembeli; gunakan akun sesuai batas pemakaian normal Muse AI.
- Perubahan atau pemakaian token setelah login menjadi tanggung jawab pembeli.

Garansi:
- Tanpa garansi: segera lakukan login dan cek saldo token sesaat setelah pesanan diterima.',
  admin_terms_en = 'Package details:
- Ready-to-use Muse AI account with an initial quota of 2 billion tokens (2B).
- Delivered credential format: Email | Mailbox link (or Email | Password as shown in your order).

Process & delivery:
- Automatically delivered after payment verification.
- View your account credentials and sign-in details in AXVARA Track Order.

Usage rules:
- One order per buyer; use the account within normal Muse AI limits.
- Token changes or usage after login are the buyer''s responsibility.

Warranty:
- No warranty: sign in and check the token balance immediately after receiving your order.',
  admin_activation = 'Cara aktivasi:
1. Salin Email beserta Link baca mailbox (atau Password bila tertera) dari Lacak Pesanan AXVARA.
2. Buka situs atau aplikasi Muse AI (https://muse.ai), lalu masukkan Email tersebut untuk masuk.
3. Jika pesanan menyertakan Link baca mailbox, buka tautan mailbox tersebut untuk membaca kode OTP masuk; jika menyertakan Password langsung, masukkan password tersebut (dan gunakan 2fa.axvara.tech bila pesanan menyertakan kode 2FA).
4. Setelah berhasil masuk, periksa saldo token pada dashboard Muse AI.

Catatan:
- Panduan login video: https://youtu.be/Q6Bjf1wrDbs?si=VkOshNDkLq4bFjLd
- Varian ini tanpa garansi; pastikan langsung login dan cek mailbox sesaat setelah pesanan diterima.',
  admin_activation_en = 'How to activate:
1. Copy the Email along with the Mailbox link (or Password if provided) from AXVARA Track Order.
2. Open Muse AI (https://muse.ai) and sign in using the delivered Email.
3. If your order includes a Mailbox link, open that mailbox link to read the sign-in OTP code; if a Password is provided directly, enter that password (and use 2fa.axvara.tech if a 2FA code is included).
4. Once signed in, verify the token balance on your Muse AI dashboard.

Notes:
- Video login guide: https://youtu.be/Q6Bjf1wrDbs?si=VkOshNDkLq4bFjLd
- This variant has no warranty; sign in and check the mailbox immediately upon delivery.',
  updated_at = datetime('now')
WHERE sku = 'TUNVN-97'
  AND tunvn_source_product_id = 97
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Akun 2B Token (tanpa garansi)'
    OR sort_order IS NOT 22
    OR admin_terms IS NOT 'Detail paket:
- Akun Muse AI siap pakai dengan kuota awal 2 miliar token (2B).
- Format kredensial yang dikirim: Email | Link baca mailbox (atau Email | Password sesuai isi pesanan).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terverifikasi.
- Cek kredensial akun dan tautan masuk melalui Lacak Pesanan AXVARA.

Aturan pakai:
- Satu pesanan untuk satu pembeli; gunakan akun sesuai batas pemakaian normal Muse AI.
- Perubahan atau pemakaian token setelah login menjadi tanggung jawab pembeli.

Garansi:
- Tanpa garansi: segera lakukan login dan cek saldo token sesaat setelah pesanan diterima.'
    OR admin_terms_en IS NOT 'Package details:
- Ready-to-use Muse AI account with an initial quota of 2 billion tokens (2B).
- Delivered credential format: Email | Mailbox link (or Email | Password as shown in your order).

Process & delivery:
- Automatically delivered after payment verification.
- View your account credentials and sign-in details in AXVARA Track Order.

Usage rules:
- One order per buyer; use the account within normal Muse AI limits.
- Token changes or usage after login are the buyer''s responsibility.

Warranty:
- No warranty: sign in and check the token balance immediately after receiving your order.'
    OR admin_activation IS NOT 'Cara aktivasi:
1. Salin Email beserta Link baca mailbox (atau Password bila tertera) dari Lacak Pesanan AXVARA.
2. Buka situs atau aplikasi Muse AI (https://muse.ai), lalu masukkan Email tersebut untuk masuk.
3. Jika pesanan menyertakan Link baca mailbox, buka tautan mailbox tersebut untuk membaca kode OTP masuk; jika menyertakan Password langsung, masukkan password tersebut (dan gunakan 2fa.axvara.tech bila pesanan menyertakan kode 2FA).
4. Setelah berhasil masuk, periksa saldo token pada dashboard Muse AI.

Catatan:
- Panduan login video: https://youtu.be/Q6Bjf1wrDbs?si=VkOshNDkLq4bFjLd
- Varian ini tanpa garansi; pastikan langsung login dan cek mailbox sesaat setelah pesanan diterima.'
    OR admin_activation_en IS NOT 'How to activate:
1. Copy the Email along with the Mailbox link (or Password if provided) from AXVARA Track Order.
2. Open Muse AI (https://muse.ai) and sign in using the delivered Email.
3. If your order includes a Mailbox link, open that mailbox link to read the sign-in OTP code; if a Password is provided directly, enter that password (and use 2fa.axvara.tech if a 2FA code is included).
4. Once signed in, verify the token balance on your Muse AI dashboard.

Notes:
- Video login guide: https://youtu.be/Q6Bjf1wrDbs?si=VkOshNDkLq4bFjLd
- This variant has no warranty; sign in and check the mailbox immediately upon delivery.'
  );

-- 2. Mirror TUNVN #120: set rumus markup 100% dan hitung sell_price_idr = ceil100(price_usdt * fx * 2)
WITH fx120 AS (
  SELECT
    t.supplier_product_id,
    t.price_usdt,
    COALESCE(
      CASE WHEN t.fx_idr_per_usdt > 0 THEN t.fx_idr_per_usdt END,
      (SELECT CASE WHEN CAST(fx_rate_text AS REAL) > 0 THEN CAST(fx_rate_text AS REAL) END
         FROM crypto_market_snapshot WHERE id = 1)
    ) AS fx
  FROM tunvn_products t
  WHERE t.supplier_product_id = 120
),
calc120 AS (
  SELECT
    supplier_product_id,
    CASE
      WHEN price_usdt > 0 AND fx > 0 THEN
        CASE
          WHEN ((price_usdt * fx * 2.0) / 100.0) = CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER)
            THEN CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER) * 100
          ELSE (CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER) + 1) * 100
        END
      ELSE NULL
    END AS next_sell
  FROM fx120
)
UPDATE tunvn_products
SET
  markup_percent = 100,
  sell_price_idr = COALESCE((SELECT next_sell FROM calc120), sell_price_idr),
  updated_at = datetime('now')
WHERE supplier_product_id = 120
  AND (
    markup_percent IS NOT 100
    OR sell_price_idr IS NOT COALESCE((SELECT next_sell FROM calc120), sell_price_idr)
  );

-- 3. Varian TUNVN-120: aktifkan (is_active = 1), sort_order 20, ikut rumus markup 100%
WITH fx120 AS (
  SELECT
    t.price_usdt,
    COALESCE(
      CASE WHEN t.fx_idr_per_usdt > 0 THEN t.fx_idr_per_usdt END,
      (SELECT CASE WHEN CAST(fx_rate_text AS REAL) > 0 THEN CAST(fx_rate_text AS REAL) END
         FROM crypto_market_snapshot WHERE id = 1)
    ) AS fx
  FROM tunvn_products t
  WHERE t.supplier_product_id = 120
),
calc120 AS (
  SELECT
    CASE
      WHEN price_usdt > 0 AND fx > 0 THEN
        CASE
          WHEN ((price_usdt * fx * 2.0) / 100.0) = CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER)
            THEN CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER) * 100
          ELSE (CAST(((price_usdt * fx * 2.0) / 100.0) AS INTEGER) + 1) * 100
        END
      ELSE NULL
    END AS next_price
  FROM fx120
)
UPDATE product_variants
SET
  label = 'Akun 1B Token (tanpa garansi)',
  sort_order = 20,
  tunvn_admin_price_idr = NULL,
  price = COALESCE((SELECT next_price FROM calc120), price),
  compare_price = CASE
    WHEN compare_price IS NOT NULL AND compare_price <= COALESCE((SELECT next_price FROM calc120), price)
      THEN NULL
    ELSE compare_price
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE sku = 'TUNVN-120'
  AND tunvn_source_product_id = 120
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Akun 1B Token (tanpa garansi)'
    OR sort_order IS NOT 20
    OR tunvn_admin_price_idr IS NOT NULL
    OR price IS NOT COALESCE((SELECT next_price FROM calc120), price)
    OR is_active IS NOT 1
  );

-- 4. TUNVN-114 (25–28B): nonaktifkan karena tidak lagi tersedia di daftar Muse AI TUNVN
UPDATE product_variants
SET
  is_active = 0,
  sort_order = 25,
  updated_at = datetime('now')
WHERE sku = 'TUNVN-114'
  AND tunvn_source_product_id = 114
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL
  )
  AND (is_active IS NOT 0 OR sort_order IS NOT 25);

-- 5. Selaraskan sort_order varian Muse lainnya sesuai src/lib/tunvn/families.ts
UPDATE product_variants SET sort_order = 21, updated_at = datetime('now')
WHERE sku = 'TUNVN-111' AND tunvn_source_product_id = 111 AND sort_order IS NOT 21
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL);

UPDATE product_variants SET sort_order = 23, updated_at = datetime('now')
WHERE sku = 'TUNVN-98' AND tunvn_source_product_id = 98 AND sort_order IS NOT 23
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL);

UPDATE product_variants SET sort_order = 24, updated_at = datetime('now')
WHERE sku = 'TUNVN-112' AND tunvn_source_product_id = 112 AND sort_order IS NOT 24
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.slug = 'muse-ai-1-miliar-token' AND p.archived_at IS NULL);

-- 6. Sinkronkan tunvn_products.visible untuk varian yang status aktifnya berubah (#120, #114)
UPDATE tunvn_products
SET
  visible = CASE
    WHEN EXISTS (
      SELECT 1 FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE pv.tunvn_source_product_id = tunvn_products.supplier_product_id
        AND pv.is_active = 1 AND p.is_active = 1 AND p.archived_at IS NULL
    ) THEN 1 ELSE 0
  END,
  updated_at = datetime('now')
WHERE supplier_product_id IN (120, 114)
  AND visible IS NOT CASE
    WHEN EXISTS (
      SELECT 1 FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE pv.tunvn_source_product_id = tunvn_products.supplier_product_id
        AND pv.is_active = 1 AND p.is_active = 1 AND p.archived_at IS NULL
    ) THEN 1 ELSE 0
  END;

-- 7. Hitung ulang agregat harga & stok produk induk Muse AI (#112)
UPDATE products
SET
  price = COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price),
  stock = CASE
    WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
  END,
  updated_at = datetime('now')
WHERE slug = 'muse-ai-1-miliar-token'
  AND archived_at IS NULL
  AND (
    price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price)
    OR stock IS NOT CASE
      WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
      ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
    END
  );

-- 8. Bump revisi cache katalog publik
INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0171-tunvn-muse-2b-1b-sync', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
