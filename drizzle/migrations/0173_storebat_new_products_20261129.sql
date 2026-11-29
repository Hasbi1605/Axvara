-- Migrasi data 0173 (tanpa DDL, idempoten):
-- Kurasi & aktivasi 4 produk baru StoreBat (keputusan owner 29 November 2026):
-- 1) SB-122 (#51975 -> #397 coursera-sb): pindahkan ke Coursera Premium, aktifkan
--    (12 bulan, garansi 3 hari, copy ID/EN + 2fa.axvara.tech), nonaktifkan SB-19
--    yang sudah hilang dari upstream, lalu arsipkan fallback #51975.
-- 2) SB-149 (#51976 product-149-sb -> microsoft-copilot-sb): rekey ke family
--    'microsoft-copilot', pasang foto R2 Copilot & copy ID/EN, aktifkan (1 bulan,
--    garansi penuh 30 hari), lalu buat Grup Produk merge_variants 'Microsoft
--    Copilot Premium' bersama #51959 (microsoft-copilot-tunvn, kartu tetap) +
--    slot 'Premium 1 Bulan' berisi TUNVN-122 & SB-149.
-- 3) SB-150 (#51977 -> #438 replit-sb): pindahkan ke Replit Core, aktifkan #438
--    & SB-150 (1 bulan, kredit $20, copy ID/EN), lengkapi images + perbarui
--    deskripsi induk multi-varian, biarkan SB-5 (12 bulan) tetap nonaktif, lalu
--    arsipkan fallback #51977.
-- 4) SB-148 (#51973 -> #392 capcut-sb): pindahkan ke CapCut Pro (Grup #5),
--    aktifkan sebagai varian 12 bulan Individual (0 kredit AI, garansi 350 hari,
--    copy ID/EN), lalu arsipkan fallback #51973.

-- 1. Rekey #51976 (product:149 -> microsoft-copilot / microsoft-copilot-sb) & aktifkan
UPDATE products
SET
  storebat_family = 'microsoft-copilot',
  slug = 'microsoft-copilot-sb',
  name = 'Microsoft Copilot Premium',
  category_id = 1,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 51959 AND anchor.archived_at IS NULL),
    sort_order
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/a1701a94b1f47ce83ffd1c1527fb9c89.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/a1701a94b1f47ce83ffd1c1527fb9c89.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'COPILOT PREMIUM 1 MONTH - FULL WARRANTY. Pilih varian sesuai kebutuhan. Harga dan stok dapat berubah.'
      THEN 'Akun Microsoft Copilot Premium siap pakai selama 1 bulan untuk akses fitur AI Microsoft di web dan aplikasi Copilot.
- Akun jadi, langsung login beserta akses email
- Masa aktif 1 bulan
- Dikirim otomatis setelah pembayaran
- Garansi penuh selama masa aktif'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN 'Ready-to-use Microsoft Copilot Premium account for 1 month with access to Microsoft AI features on the web and Copilot apps.
- Ready-made account with email access included
- 1-month active period
- Delivered automatically after payment
- Full warranty for the active period'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51976
  AND storebat_family = 'product:149'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 1)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = 51976 AND v.sku = 'SB-149' AND v.storebat_product_id = 149 AND v.is_active = 0
  )
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51976
      AND (other.slug = 'microsoft-copilot-sb' OR other.storebat_family = 'microsoft-copilot')
  );

-- 1b. Lengkapi & aktifkan varian SB-149 di bawah #51976 (microsoft-copilot-sb)
UPDATE product_variants
SET
  label = 'Premium 1 Bulan (Full Garansi)',
  is_active = 1,
  duration_value = 1,
  duration_unit = 'month',
  warranty_type = 'full',
  warranty_value = 30,
  warranty_unit = 'day',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun Microsoft Copilot Premium siap pakai masa aktif 1 bulan.
- Termasuk akses email bawaan untuk kebutuhan login dan verifikasi.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; jangan mengubah pengaturan tagihan atau melakukan pelanggaran kebijakan layanan.

Garansi:
- Garansi penuh selama masa aktif (30 hari) sesuai ketentuan pemakaian.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Ready-to-use Microsoft Copilot Premium account active for 1 month.
- Includes email access for login and verification.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; do not alter billing settings or violate service policies.

Warranty:
- Full warranty for the active period (30 days) while usage rules are followed.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka copilot.microsoft.com atau aplikasi Microsoft Copilot.
2. Login memakai email dan password dari pesanan di Lacak Pesanan AXVARA.
3. Bila diminta kode verifikasi, gunakan data akses email yang disertakan pada pesanan untuk membaca kode OTP.
4. Setelah berhasil masuk, Microsoft Copilot Premium langsung siap digunakan.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open copilot.microsoft.com or the Microsoft Copilot app.
2. Sign in with the email and password from AXVARA Track Order.
3. If asked for a verification code, use the email access details included in your order to retrieve the OTP.
4. Once signed in, Microsoft Copilot Premium is ready to use.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51976
  AND sku = 'SB-149'
  AND storebat_product_id = 149
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51976 AND p.slug = 'microsoft-copilot-sb' AND p.storebat_family = 'microsoft-copilot' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Premium 1 Bulan (Full Garansi)'
    OR is_active IS NOT 1
    OR duration_value IS NOT 1
    OR duration_unit IS NOT 'month'
    OR warranty_type IS NOT 'full'
    OR warranty_value IS NOT 30
    OR warranty_unit IS NOT 'day'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 2a. Pindahkan SB-122 (#51975 -> #397 coursera-sb), lengkapi metadata/copy, dan aktifkan
UPDATE product_variants
SET
  product_id = 397,
  label = 'Premium 12 Bulan',
  sort_order = 0,
  is_active = 1,
  duration_value = 12,
  duration_unit = 'month',
  warranty_type = 'limited',
  warranty_value = 3,
  warranty_unit = 'day',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun siap pakai Coursera Org+ Premium masa aktif 12 bulan (akses semua kursus & sertifikat, global).
- Format: Email | Password | Kunci 2FA.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Garansi:
- Garansi 3 hari sejak pesanan dikirim.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Ready-made Coursera Org+ Premium account for 12 months (global access to all courses & certificates).
- Format: Mail | Password | 2FA key.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Warranty:
- 3-day warranty from delivery.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka coursera.org lalu login memakai email dan password dari pesanan.
2. Saat diminta kode 2FA, buka 2fa.axvara.tech, masukkan kunci 2FA dari pesanan, lalu salin kode 6 digit.
3. Masukkan kode 2FA tersebut dan mulai ikuti kursus.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open coursera.org and log in with the email and password from your order.
2. When asked for a 2FA code, open 2fa.axvara.tech, paste the 2FA key from your order, and copy the 6-digit code.
3. Enter the code and start learning.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51975
  AND sku = 'SB-122'
  AND storebat_product_id = 122
  AND is_active = 0
  AND NOT EXISTS (SELECT 1 FROM product_variants other WHERE other.product_id = 51975 AND other.id <> product_variants.id)
  AND EXISTS (
    SELECT 1 FROM products src
    WHERE src.id = 51975 AND src.storebat_family = 'product:122' AND src.is_active = 0 AND src.archived_at IS NULL
  )
  AND EXISTS (
    SELECT 1 FROM products dst
    WHERE dst.id = 397 AND dst.slug = 'coursera-sb' AND dst.storebat_family = 'coursera' AND dst.archived_at IS NULL
  );

-- 2b. Nonaktifkan SB-19 yang sudah hilang dari upstream setelah SB-122 aktif di #397
UPDATE product_variants
SET
  is_active = 0,
  updated_at = datetime('now')
WHERE product_id = 397
  AND sku = 'SB-19'
  AND storebat_product_id = 19
  AND is_active IS NOT 0
  AND EXISTS (
    SELECT 1 FROM product_variants v122
    WHERE v122.product_id = 397 AND v122.sku = 'SB-122' AND v122.storebat_product_id = 122 AND v122.is_active = 1
  );

-- 3a. Pindahkan SB-148 (#51973 -> #392 capcut-sb), lengkapi metadata/copy, dan aktifkan
UPDATE product_variants
SET
  product_id = 392,
  label = 'Pro 12 Bulan Individual',
  sort_order = 1,
  is_active = 1,
  duration_value = 12,
  duration_unit = 'month',
  warranty_type = 'limited',
  warranty_value = 350,
  warranty_unit = 'day',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun CapCut Pro Individual masa aktif 12 bulan (ekspor 4K tanpa watermark, efek, template, dan fitur Pro).
- Kredit AI: 0 kredit (fitur Pro aktif tanpa kuota kredit AI).
- Format: Email | Password | Akses Email.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Kamu dapat mengganti email dan password akun setelah pembelian.
- Maksimal login di 2 perangkat; memakai lebih dari 2 perangkat atau penyalahgunaan menyebabkan akun terkunci tanpa penggantian.

Garansi:
- Garansi paket Pro 350 hari selama aturan pakai dipatuhi.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- CapCut Pro Individual account active for 12 months (watermark-free 4K export, premium effects, templates, and Pro tools).
- AI credits: 0 credits (Pro features unlocked without AI credit allowance).
- Format: Email | Password | Email Access.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- You may change the account email and password after purchase.
- Log in on 2 devices at most; exceeding 2 devices or misuse locks the account without replacement.

Warranty:
- 350-day Pro package warranty while usage rules are followed.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka aplikasi atau web CapCut lalu login memakai email dan password dari pesanan.
2. Gunakan data akses email pada pesanan bila diminta kode verifikasi, dan kamu dapat mengganti email serta password ke milikmu sendiri.
3. Gunakan akun maksimal di 2 perangkat.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open the CapCut app or website and log in with the email and password from your order.
2. Use the email access included in your order if verification is requested, and change the email and password to your own if desired.
3. Use the account on 2 devices at most.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51973
  AND sku = 'SB-148'
  AND storebat_product_id = 148
  AND is_active = 0
  AND NOT EXISTS (SELECT 1 FROM product_variants other WHERE other.product_id = 51973 AND other.id <> product_variants.id)
  AND EXISTS (
    SELECT 1 FROM products src
    WHERE src.id = 51973 AND src.storebat_family = 'product:148' AND src.is_active = 0 AND src.archived_at IS NULL
  )
  AND EXISTS (
    SELECT 1 FROM products dst
    WHERE dst.id = 392 AND dst.slug = 'capcut-sb' AND dst.storebat_family = 'capcut' AND dst.archived_at IS NULL
  );

-- 4a. Pindahkan SB-150 (#51977 -> #438 replit-sb), lengkapi metadata/copy, dan aktifkan
UPDATE product_variants
SET
  product_id = 438,
  label = 'Core 1 Bulan',
  sort_order = 0,
  is_active = 1,
  duration_value = 1,
  duration_unit = 'month',
  warranty_type = 'none',
  warranty_value = NULL,
  warranty_unit = NULL,
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun Replit Core resmi masa aktif 1 bulan dengan kuota kredit $20.
- Format: Email | Password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; gunakan akun sesuai kebijakan pemakaian normal Replit.
- Segera login dan cek status paket serta kuota kredit setelah pesanan diterima.

Garansi:
- Tanpa garansi paket. Hubungi dukungan AXVARA jika tidak bisa masuk saat akun diterima.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Official Replit Core account active for 1 month with a $20 credit plan.
- Format: Email | Password.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; use the account within normal Replit usage policies.
- Sign in and check the plan status and credit allowance immediately after delivery.

Warranty:
- No plan warranty. Contact AXVARA support if you cannot sign in upon delivery.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka replit.com/login.
2. Login memakai email dan password yang dikirim di Lacak Pesanan AXVARA.
3. Periksa status paket Replit Core dan kuota kredit $20 pada dashboard akun, lalu mulai coding.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open replit.com/login.
2. Sign in with the email and password delivered in AXVARA Track Order.
3. Verify your Replit Core plan and $20 credit allowance on the dashboard, then start building.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51977
  AND sku = 'SB-150'
  AND storebat_product_id = 150
  AND is_active = 0
  AND NOT EXISTS (SELECT 1 FROM product_variants other WHERE other.product_id = 51977 AND other.id <> product_variants.id)
  AND EXISTS (
    SELECT 1 FROM products src
    WHERE src.id = 51977 AND src.storebat_family = 'product:150' AND src.is_active = 0 AND src.archived_at IS NULL
  )
  AND EXISTS (
    SELECT 1 FROM products dst
    WHERE dst.id = 438 AND dst.slug = 'replit-sb' AND dst.storebat_family = 'replit' AND dst.archived_at IS NULL
  );

-- 4b. Aktifkan induk #438 (replit-sb), lengkapi images, dan selaraskan deskripsi multi-varian (tanpa mengaktifkan SB-5)
UPDATE products
SET
  is_active = 1,
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/091a14fcc1598aedd792915377518cb3.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/091a14fcc1598aedd792915377518cb3.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'Kode kupon resmi Replit Core 12 bulan untuk coding, deployment instan, dan AI agent di cloud IDE.
- Aktivasi langsung di akun Replit milikmu
- Berlaku untuk paket Replit Core Annual Billing
- Garansi penuh setelah aktivasi kupon'
      THEN 'Akses Replit Core untuk coding di cloud IDE, deployment instan, dan alur kerja AI agent.
- Dikirim otomatis setelah pembayaran terkonfirmasi
- Durasi, format pengiriman, dan garansi mengikuti varian yang dipilih'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      OR description_en = 'Official 12-month Replit Core coupon for cloud coding, instant deployment, and AI agent workflows.
- Activated directly on your own Replit account
- Valid for Replit Core Annual Billing
- Full warranty after coupon activation'
      THEN 'Replit Core access for cloud IDE coding, instant deployment, and AI agent workflows.
- Delivered automatically after payment confirmation
- Duration, delivery format, and warranty depend on the selected variant'
    ELSE description_en
  END,
  updated_at = datetime('now')
WHERE id = 438
  AND slug = 'replit-sb'
  AND storebat_family = 'replit'
  AND archived_at IS NULL
  AND EXISTS (
    SELECT 1 FROM product_variants v150
    WHERE v150.product_id = 438 AND v150.sku = 'SB-150' AND v150.storebat_product_id = 150 AND v150.is_active = 1
  )
  AND (
    is_active IS NOT 1
    OR NULLIF(trim(image_url), '') IS NULL
    OR images IS NULL OR trim(images) IN ('', '[]')
    OR description IS NULL OR trim(description) = ''
    OR description = 'Kode kupon resmi Replit Core 12 bulan untuk coding, deployment instan, dan AI agent di cloud IDE.
- Aktivasi langsung di akun Replit milikmu
- Berlaku untuk paket Replit Core Annual Billing
- Garansi penuh setelah aktivasi kupon'
    OR description_en IS NULL OR trim(description_en) = ''
    OR description_en = 'Official 12-month Replit Core coupon for cloud coding, instant deployment, and AI agent workflows.
- Activated directly on your own Replit account
- Valid for Replit Core Annual Billing
- Full warranty after coupon activation'
  );

-- 5. Arsipkan 3 fallback kosong (#51973, #51975, #51977) setelah variannya pindah
WITH merged(old_id, old_key, sku, sb_id, new_id) AS (VALUES
  (51975, 'product:122', 'SB-122', 122, 397),
  (51973, 'product:148', 'SB-148', 148, 392),
  (51977, 'product:150', 'SB-150', 150, 438)
)
UPDATE products AS p
SET archived_at = datetime('now'), is_active = 0, updated_at = datetime('now')
FROM merged m
WHERE p.id = m.old_id
  AND p.storebat_family = m.old_key
  AND p.is_active = 0
  AND p.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM product_variants remaining WHERE remaining.product_id = p.id)
  AND EXISTS (SELECT 1 FROM products target WHERE target.id = m.new_id AND target.archived_at IS NULL)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = m.new_id AND v.sku = m.sku AND v.storebat_product_id = m.sb_id
  );

-- 6. Lengkapi durasi 1 bulan pada TUNVN-122 (#51959) agar normalisasi biaya/30 hari grup setara
UPDATE product_variants
SET
  duration_value = 1,
  duration_unit = 'month',
  updated_at = datetime('now')
WHERE product_id = 51959
  AND sku = 'TUNVN-122'
  AND tunvn_source_product_id = 122
  AND duration_unit IS NULL
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51959 AND p.slug = 'microsoft-copilot-tunvn' AND p.archived_at IS NULL
  );

-- 7. Buat Grup Produk merge_variants 'Microsoft Copilot Premium' (#51959 TUNVN + #51976 StoreBat)
INSERT INTO product_groups (name, mode, prefer_product_id, prefer_margin, winner_product_id, reason, decided_at)
SELECT
  'Microsoft Copilot Premium',
  'merge_variants',
  51959,
  0,
  51959,
  'kartu tetap (prefer Microsoft Copilot Premium #51959)',
  datetime('now')
WHERE EXISTS (SELECT 1 FROM products WHERE id = 51959 AND slug = 'microsoft-copilot-tunvn' AND is_active = 1 AND archived_at IS NULL)
  AND EXISTS (SELECT 1 FROM products WHERE id = 51976 AND slug = 'microsoft-copilot-sb' AND storebat_family = 'microsoft-copilot' AND is_active = 1 AND archived_at IS NULL)
  AND EXISTS (SELECT 1 FROM product_variants WHERE product_id = 51959 AND sku = 'TUNVN-122' AND tunvn_source_product_id = 122 AND is_active = 1)
  AND EXISTS (SELECT 1 FROM product_variants WHERE product_id = 51976 AND sku = 'SB-149' AND storebat_product_id = 149 AND is_active = 1)
  AND NOT EXISTS (SELECT 1 FROM product_groups WHERE lower(name) = 'microsoft copilot premium')
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id IN (51959, 51976));

WITH members(product_id, position) AS (VALUES (51959, 0), (51976, 1))
INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT g.id, m.product_id, m.position
FROM product_groups g
JOIN members m
WHERE lower(g.name) = 'microsoft copilot premium'
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 51959
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = m.product_id AND p.archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members existing WHERE existing.product_id = m.product_id);

-- 7b. Slot kompetisi 'Premium 1 Bulan' di grup Microsoft Copilot Premium
INSERT OR IGNORE INTO product_group_slots (group_id, name, winner_variant_id, reason, decided_at, sort_order)
SELECT
  g.id,
  'Premium 1 Bulan',
  CASE
    WHEN v_tun.is_active = 1 AND (v_tun.stock = -1 OR v_tun.stock >= MAX(v_tun.min_qty, 1)) THEN v_tun.id
    WHEN v_sb.is_active = 1 AND (v_sb.stock = -1 OR v_sb.stock >= MAX(v_sb.min_qty, 1)) THEN v_sb.id
    ELSE v_tun.id
  END,
  CASE
    WHEN v_tun.is_active = 1 AND (v_tun.stock = -1 OR v_tun.stock >= MAX(v_tun.min_qty, 1)) THEN 'stok tersedia (TUNVN-122)'
    WHEN v_sb.is_active = 1 AND (v_sb.stock = -1 OR v_sb.stock >= MAX(v_sb.min_qty, 1)) THEN 'stok tersedia (SB-149)'
    ELSE 'semua habis — wakil TUNVN-122'
  END,
  datetime('now'),
  0
FROM product_groups g
JOIN product_variants v_tun ON v_tun.product_id = 51959 AND v_tun.sku = 'TUNVN-122'
JOIN product_variants v_sb ON v_sb.product_id = 51976 AND v_sb.sku = 'SB-149'
WHERE lower(g.name) = 'microsoft copilot premium'
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 51959
  AND EXISTS (SELECT 1 FROM product_group_members WHERE group_id = g.id AND product_id = 51959)
  AND EXISTS (SELECT 1 FROM product_group_members WHERE group_id = g.id AND product_id = 51976);

INSERT OR IGNORE INTO product_group_slot_members (slot_id, variant_id, position)
SELECT s.id, v.id, CASE WHEN v.sku = 'TUNVN-122' THEN 0 ELSE 1 END
FROM product_groups g
JOIN product_group_slots s ON s.group_id = g.id AND lower(s.name) = 'premium 1 bulan'
JOIN product_variants v ON (v.product_id = 51959 AND v.sku = 'TUNVN-122') OR (v.product_id = 51976 AND v.sku = 'SB-149')
WHERE lower(g.name) = 'microsoft copilot premium'
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 51959
  AND EXISTS (SELECT 1 FROM product_group_members WHERE group_id = g.id AND product_id = v.product_id)
  AND NOT EXISTS (SELECT 1 FROM product_group_slot_members existing WHERE existing.variant_id = v.id);

-- 7c. Tandai grup Copilot dirty bila belum berstatus pending=1 (idempoten 0-write pada rerun)
INSERT INTO product_group_dirty (group_id, version, pending)
SELECT g.id, lower(hex(randomblob(16))), 1
FROM product_groups g
WHERE lower(g.name) = 'microsoft copilot premium'
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 51959
  AND EXISTS (SELECT 1 FROM product_group_members WHERE group_id = g.id AND product_id = 51959)
  AND EXISTS (SELECT 1 FROM product_group_members WHERE group_id = g.id AND product_id = 51976)
  AND NOT EXISTS (SELECT 1 FROM product_group_dirty d WHERE d.group_id = g.id AND d.pending = 1)
ON CONFLICT(group_id) DO UPDATE SET version = excluded.version, pending = 1;

-- 7d. Kartu tetap jangan menjanjikan garansi TUNVN saat slot memakai StoreBat.
WITH old_copy(id_text, en_text) AS (VALUES (
  'Akun Microsoft Copilot Premium siap pakai selama 1 bulan untuk akses fitur AI Microsoft di web dan aplikasi Copilot.
- Akun jadi, langsung login
- Masa aktif 1 bulan
- Dikirim otomatis setelah pembayaran
- Garansi 15 hari',
  'Ready-to-use Microsoft Copilot Premium account for 1 month with access to Microsoft AI features on the web and Copilot apps.
- Ready-made account, log in right away
- 1-month active period
- Delivered automatically after payment
- 15-day warranty'
))
UPDATE products AS p
SET description = CASE WHEN p.description = c.id_text
      THEN replace(c.id_text, '- Garansi 15 hari', '- Garansi mengikuti varian yang dipilih') ELSE p.description END,
    description_en = CASE WHEN p.description_en = c.en_text
      THEN replace(c.en_text, '- 15-day warranty', '- Warranty depends on the selected variant') ELSE p.description_en END,
    updated_at = datetime('now')
FROM old_copy c
WHERE p.id = 51959 AND p.slug = 'microsoft-copilot-tunvn' AND p.archived_at IS NULL
  AND (p.description = c.id_text OR p.description_en = c.en_text)
  AND EXISTS (
    SELECT 1 FROM product_group_slots s
    JOIN product_groups g ON g.id = s.group_id AND g.prefer_product_id = p.id AND g.mode = 'merge_variants'
    JOIN product_group_slot_members sm ON sm.slot_id = s.id
    JOIN product_variants v ON v.id = sm.variant_id AND v.product_id = 51976 AND v.sku = 'SB-149'
    WHERE lower(g.name) = 'microsoft copilot premium' AND lower(s.name) = 'premium 1 bulan'
  );

-- 8. Hitung ulang agregat harga & stok untuk 4 produk StoreBat yang berubah
UPDATE products
SET
  price = COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price),
  stock = CASE
    WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
  END,
  updated_at = datetime('now')
WHERE id IN (392, 397, 438, 51976)
  AND archived_at IS NULL
  AND (
    price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price)
    OR stock IS NOT CASE
      WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
      ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
    END
  );

-- 9. Bump revisi cache katalog publik
INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0173-storebat-new-products-20261129', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
