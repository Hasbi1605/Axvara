-- Migrasi data 0183 (tanpa DDL, idempoten):
-- Ekspansi katalog lintas supplier & pembersihan varian mati (keputusan owner 5 Desember 2026):
-- 1) Prioritas 1 — Tutup stok kosong & tambah varian di grup existing (kecuali SB-145 & WR #22):
--    - HMA VPN (Grup #10): aktifkan SK #82 (1 Bulan Sharing) & Jaspay #19 (30 Hari, biarkan WR manual #40 OFF).
--    - Surfshark VPN (Grup #20): rekey TUNVN-123 (#51981 p123 -> surfshark / surfshark-vpn-tunvn),
--      lengkapi foto/copy ID+EN, aktifkan (2 Bulan Private Full Garansi), dan gabungkan ke Grup #20.
--    - Windows 10 / 11 Pro: rekey SB-151 (#51979 product:151 -> windows / windows-11-pro-sb),
--      pindah ke kategori 6 + foto/copy ID+EN, aktifkan, lalu buat Grup merge_variants bersama #23.
--    - CapCut Pro (Grup #5): perbaiki label TUNVN-121 (#123) dari 'Pro 6 Hari' -> 'Pro 7 Hari (Full Garansi)',
--      lengkapi copy ID+EN, dan aktifkan.
-- 2) Prioritas 2 — Produk baru mandiri & paket API/AI/Developer:
--    - PDF2Go Premium: rekey SB-162 (#52003 product:162 -> pdf2go / pdf2go-sb), pasang ikon lokal
--      /brand/catalog/products/pdf2go.jpg + copy ID+EN, dan aktifkan.
--    - MiraiAPI: aktifkan 4 produk token existing (#454..#457, 15 varian) + konsolidasikan & aktifkan
--      6 paket Subscription 20x baru (2 Des) menjadi 2 produk rapi: Claude Subscription 20x (#51995,
--      arsipkan fallback #51996/#51997) dan Codex Subscription 20x (#51998, arsipkan #51999/#52000).
--    - 12 Tools AI & Developer StoreBat: aktifkan 11 produk mandiri (#385 Airtable, #389 Autodesk Admin,
--      #405 Framer Pro, #418 Lovable Pro, #420 Manus Pro, #424 Mobbin, #426 n8n Starter,
--      #429 OpenRouter Credit, #436 Railway Hobby, #440 Runway Pro, #450 Warp Build dengan koreksi
--      batas redeem 48 jam) + varian SB-2 (Creator 12 Bulan) pada #400 ElevenLabs (Grup #40).
-- 3) Pembersihan & pemetaan backup:
--    - Nonaktifkan 5 varian StoreBat yang sudah hilang dari upstream (disappeared=1): SB-137, SB-117,
--      SB-30, SB-50, SB-143 (tanpa menonaktifkan induk kartu tetap grup).
--    - Rekey, kurasi copy ID+EN, dan gabungkan 2 layanan VPN baru AIVault (#51992 Proton VPN 12M -> Grup #44,
--      #51993 NordVPN 1M -> Grup #35) agar otomatis aktif saat restok.
--    - Nonaktifkan 18 varian Sekalipay berstatus upstream 'off' dengan stok 0.

-- ============================================================================
-- 1. PRIORITAS 1A — HMA VPN (Grup #10): aktifkan SK #82 & Jaspay #19
-- ============================================================================

UPDATE products
SET is_active = 1, updated_at = datetime('now')
WHERE id = 82
  AND slug = 'hidemyass-vpn-sk'
  AND sk_product_id = '28'
  AND archived_at IS NULL
  AND is_active IS NOT 1;

UPDATE product_variants
SET
  duration_value = 30,
  duration_unit = 'day',
  updated_at = datetime('now')
WHERE product_id = 82
  AND sku IN ('SK-66', 'SK-15721')
  AND duration_unit IS NULL
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = 82 AND p.slug = 'hidemyass-vpn-sk' AND p.archived_at IS NULL);

-- Pastikan varian WR manual (#40) tetap OFF sementara Jaspay (#5642) aktif di induk #19
UPDATE product_variants
SET is_active = 0, updated_at = datetime('now')
WHERE id = 40
  AND product_id = 19
  AND wr_variant_id = '7b656dd0-045f-11f1-bf18-bc241112a182'
  AND is_active IS NOT 0;

UPDATE products
SET is_active = 1, updated_at = datetime('now')
WHERE id = 19
  AND slug = 'hma-vpn'
  AND archived_at IS NULL
  AND is_active IS NOT 1
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = 19 AND v.wr_variant_id = 'jaspay:hma:' AND v.is_active = 1
  );

-- Segarkan pemenang Slot #8 ('Key 30 Hari') di Grup #10 jika TUNVN-103 sedang kosong & Jaspay #5642 tersedia
UPDATE product_group_slots
SET
  winner_variant_id = 5642,
  reason = 'stok tersedia (Jaspay 30 Hari)',
  decided_at = datetime('now'),
  updated_at = datetime('now')
WHERE id = 8
  AND group_id = 10
  AND winner_variant_id IS NOT 5642
  AND EXISTS (
    SELECT 1 FROM product_group_slot_members sm
    JOIN product_variants v ON v.id = sm.variant_id
    JOIN products p ON p.id = v.product_id
    WHERE sm.slot_id = 8 AND v.id = 5642 AND v.is_active = 1 AND p.is_active = 1 AND p.archived_at IS NULL
      AND (v.stock = -1 OR v.stock >= MAX(v.min_qty, 1))
  )
  AND NOT EXISTS (
    SELECT 1 FROM product_variants cur
    JOIN products cp ON cp.id = cur.product_id
    WHERE cur.id = product_group_slots.winner_variant_id
      AND cur.is_active = 1 AND cp.is_active = 1 AND cp.archived_at IS NULL
      AND (cur.stock = -1 OR cur.stock >= MAX(cur.min_qty, 1))
  );

-- ============================================================================
-- 2. PRIORITAS 1B — Surfshark VPN TUNVN-123 (#51981) + Grup #20
-- ============================================================================

UPDATE products
SET
  tunvn_family = 'surfshark',
  slug = 'surfshark-vpn-tunvn',
  name = 'Surfshark VPN',
  category_id = 6,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 36 AND anchor.archived_at IS NULL),
    sort_order
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/62292fdfb8dc12fbb0c938763146dfc6.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/62292fdfb8dc12fbb0c938763146dfc6.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'Surfshark VPN 2M(FW). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.'
      THEN 'Akun Surfshark VPN privat masa aktif 2 bulan dengan garansi penuh untuk browsing aman, privasi kuat, dan akses konten lintas negara.
- Akun siap pakai beserta akses inbox email untuk verifikasi login
- Mendukung hingga 15–20 perangkat
- Masa aktif 2 bulan dengan garansi penuh
- Dikirim otomatis setelah pembayaran terkonfirmasi'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN 'Ready-to-use private Surfshark VPN account active for 2 months with full warranty for secure browsing, privacy, and global access.
- Ready-made account with email inbox access for login verification
- Supports 15–20 devices
- 2-month active period with full warranty
- Delivered automatically after payment confirmation'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51981
  AND tunvn_family = 'p123'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 6)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = 51981 AND v.sku = 'TUNVN-123' AND v.tunvn_source_product_id = 123
  )
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51981
      AND (other.slug = 'surfshark-vpn-tunvn' OR other.tunvn_family = 'surfshark')
  );

UPDATE product_variants
SET
  label = '2 Bulan Private (Full Garansi)',
  is_active = 1,
  duration_value = 2,
  duration_unit = 'month',
  duration_label = '2 Bulan',
  warranty_type = 'full',
  warranty_value = 60,
  warranty_unit = 'day',
  warranty_label = 'Full Garansi',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun siap pakai Surfshark VPN privat masa aktif 2 bulan (60 hari).
- Dapat digunakan hingga 15–20 perangkat.
- Format: Email | Password (beserta akses inbox email untuk kode verifikasi).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Jangan mengubah pengaturan tagihan atau melanggar kebijakan layanan Surfshark.

Garansi:
- Garansi penuh selama masa aktif langganan (2 bulan) sesuai ketentuan pemakaian.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Ready-to-use private Surfshark VPN account active for 2 months (60 days).
- Supports 15–20 devices.
- Format: Email | Password (with inbox access for verification codes).

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- Do not modify billing settings or violate Surfshark terms of service.

Warranty:
- Full warranty for the subscription duration (2 months) while usage rules are followed.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Pasang aplikasi resmi Surfshark VPN di perangkatmu lalu pilih Login.
2. Masukkan email dan password dari halaman Lacak Pesanan AXVARA.
3. Bila diminta kode verifikasi email, buka axvara.tech/go/otp-generator lalu tambahkan alamat email akun (atau cek kotak masuk email akun tersebut) untuk membaca kode OTP.
4. Pilih lokasi server dan mulai gunakan Surfshark VPN.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Install the official Surfshark VPN app and select Login.
2. Sign in with the email and password from AXVARA Track Order.
3. If email verification is requested, open axvara.tech/go/otp-generator and open the inbox for your delivered email address to read the OTP code.
4. Choose a server location and connect.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51981
  AND sku = 'TUNVN-123'
  AND tunvn_source_product_id = 123
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51981 AND p.slug = 'surfshark-vpn-tunvn' AND p.tunvn_family = 'surfshark' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT '2 Bulan Private (Full Garansi)'
    OR is_active IS NOT 1
    OR duration_value IS NOT 2
    OR duration_unit IS NOT 'month'
    OR warranty_type IS NOT 'full'
    OR warranty_value IS NOT 60
    OR warranty_unit IS NOT 'day'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE tunvn_products
SET visible = 1, updated_at = datetime('now')
WHERE supplier_product_id = 123
  AND visible IS NOT 1
  AND EXISTS (
    SELECT 1 FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE v.sku = 'TUNVN-123' AND v.is_active = 1 AND p.is_active = 1 AND p.archived_at IS NULL
  );

INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT
  20,
  51981,
  COALESCE((SELECT MAX(position) + 1 FROM product_group_members WHERE group_id = 20), 2)
WHERE EXISTS (SELECT 1 FROM product_groups WHERE id = 20 AND mode = 'merge_variants')
  AND EXISTS (SELECT 1 FROM products WHERE id = 51981 AND slug = 'surfshark-vpn-tunvn' AND is_active = 1 AND archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id = 51981);

-- ============================================================================
-- 3. PRIORITAS 1C — Windows 11 Pro Key SB-151 (#51979) + Grup Windows 10 / 11 Pro
-- ============================================================================

UPDATE products
SET
  storebat_family = 'windows',
  slug = 'windows-11-pro-sb',
  name = 'Windows 11 Pro',
  category_id = 6,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 23 AND anchor.archived_at IS NULL),
    sort_order
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/95e51c8d165b8e9e03072d22f78fc087.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/95e51c8d165b8e9e03072d22f78fc087.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'Windows 11 Pro  Key. Pilih varian sesuai kebutuhan. Harga dan stok dapat berubah.'
      THEN 'Lisensi resmi Windows 11 Pro Retail Key untuk aktivasi permanen di 1 PC Windows.
- Aktivasi online sekali beli (lifetime), tanpa biaya langganan
- Cocok untuk pengguna profesional, developer, dan kantor
- Dikirim otomatis setelah pembayaran terkonfirmasi'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN 'Genuine Windows 11 Pro activation key for permanent lifetime activation on 1 Windows PC.
- One-time online activation (lifetime), no recurring subscription
- Ideal for professionals, developers, and business workflows
- Delivered automatically after payment confirmation'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51979
  AND storebat_family = 'product:151'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 6)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = 51979 AND v.sku = 'SB-151' AND v.storebat_product_id = 151
  )
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51979
      AND (other.slug = 'windows-11-pro-sb' OR other.storebat_family = 'windows')
  );

UPDATE product_variants
SET
  label = 'Key 1 PC (Lifetime)',
  is_active = 1,
  duration_value = NULL,
  duration_unit = 'lifetime',
  duration_label = 'Lifetime',
  warranty_type = 'none',
  warranty_value = NULL,
  warranty_unit = NULL,
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Lisensi Windows 11 Pro Retail Key untuk 1 PC (aktivasi permanen / lifetime).
- Sekali beli tanpa langganan bulanan, mendukung aktivasi online.
- Bila PC masih memakai Windows Home, upgrade dulu ke Pro memakai kunci upgrade Home-to-Pro sebelum memasukkan retail key.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; kunci lisensi tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- 1 key hanya untuk 1 perangkat PC.
- Simpan kunci lisensi dengan aman dan segera lakukan aktivasi setelah diterima.

Garansi:
- Tanpa garansi paket setelah aktivasi berhasil. Hubungi dukungan AXVARA jika key terkendala saat aktivasi awal.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Genuine Windows 11 Pro activation key for 1 PC (lifetime activation).
- One-time purchase with no subscription, supporting online activation.
- If your PC runs Windows Home, upgrade to Windows 11 Pro with the provided Home-to-Pro upgrade key first before entering the retail key.

Process & delivery:
- Delivered automatically once payment is confirmed; your key appears on the Track Order page and in your email.

Usage rules:
- Valid for 1 PC only.
- Activate promptly after delivery and store your key safely.

Warranty:
- No ongoing plan warranty after successful activation. Contact AXVARA support if the key fails initial activation.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka Settings → System → Activation di PC Windows 11 milikmu.
2. Jika PC masih memakai edisi Windows Home, klik Change product key lalu masukkan kunci upgrade Home-to-Pro yang disertakan terlebih dahulu dan tunggu proses upgrade selesai.
3. Klik Change product key lagi, masukkan Windows 11 Pro Retail Key dari pesanan, lalu klik Activate secara online.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open Settings → System → Activation on your Windows 11 PC.
2. If your PC currently runs Windows Home, click Change product key, apply the included Home-to-Pro upgrade key first, and wait for the upgrade to finish.
3. Click Change product key again, enter your Windows 11 Pro retail key from the order, and complete online activation.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51979
  AND sku = 'SB-151'
  AND storebat_product_id = 151
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51979 AND p.slug = 'windows-11-pro-sb' AND p.storebat_family = 'windows' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Key 1 PC (Lifetime)'
    OR is_active IS NOT 1
    OR duration_unit IS NOT 'lifetime'
    OR duration_label IS NOT 'Lifetime'
    OR warranty_type IS NOT 'none'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

INSERT INTO product_groups (name, mode, prefer_product_id, prefer_margin, winner_product_id, reason, decided_at)
SELECT
  'Windows 10 / 11 Pro',
  'merge_variants',
  23,
  0,
  23,
  'kartu tetap (prefer Windows 10 / 11 Pro #23)',
  datetime('now')
WHERE EXISTS (SELECT 1 FROM products WHERE id = 23 AND is_active = 1 AND archived_at IS NULL)
  AND EXISTS (SELECT 1 FROM products WHERE id = 51979 AND slug = 'windows-11-pro-sb' AND storebat_family = 'windows' AND is_active = 1 AND archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_groups WHERE lower(name) = 'windows 10 / 11 pro')
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id IN (23, 51979));

WITH win_members(product_id, position) AS (VALUES (23, 0), (51979, 1))
INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT g.id, m.product_id, m.position
FROM product_groups g
JOIN win_members m
WHERE lower(g.name) = 'windows 10 / 11 pro'
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 23
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = m.product_id AND p.archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members existing WHERE existing.product_id = m.product_id);

-- ============================================================================
-- 4. PRIORITAS 1D — CapCut Pro TUNVN-121 (#123): perbaiki label 6D -> 7D & aktifkan
-- ============================================================================

UPDATE product_variants
SET
  label = 'Pro 7 Hari (Full Garansi)',
  is_active = 1,
  duration_value = 7,
  duration_unit = 'day',
  duration_label = '7 Hari',
  warranty_type = 'full',
  warranty_value = 7,
  warranty_unit = 'day',
  warranty_label = 'Full Garansi',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun siap pakai CapCut Pro privat masa aktif 7 hari dengan garansi penuh.
- Fitur edit video Pro terbuka (ekspor tanpa watermark, efek, transisi, dan template premium).
- Format: Email | Password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; gunakan akun sesuai kebijakan pemakaian wajar (hindari login massal di banyak perangkat).
- Jangan mengubah pengaturan penagihan akun.

Garansi:
- Garansi penuh selama 7 hari masa aktif apabila akun terkendala langganan sesuai aturan pakai.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Ready-to-use private CapCut Pro account active for 7 days with full warranty.
- Unlocks Pro video editing features (watermark-free export, premium effects, transitions, and templates).
- Format: Email | Password.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; use within fair-use limits (avoid excessive simultaneous devices).
- Do not modify billing settings.

Warranty:
- Full 7-day subscription warranty while usage rules are followed.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka aplikasi atau situs web CapCut lalu pilih Login dengan Email.
2. Masukkan email dan password dari halaman Lacak Pesanan AXVARA.
3. Pastikan status CapCut Pro sudah aktif lalu mulai edit video.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open the CapCut app or website and select Sign in with Email.
2. Enter the email and password from AXVARA Track Order.
3. Verify that CapCut Pro is active and start editing.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 123
  AND sku = 'TUNVN-121'
  AND tunvn_source_product_id = 121
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = 123 AND p.archived_at IS NULL)
  AND (
    label IS NOT 'Pro 7 Hari (Full Garansi)'
    OR is_active IS NOT 1
    OR duration_value IS NOT 7
    OR duration_unit IS NOT 'day'
    OR warranty_type IS NOT 'full'
    OR warranty_value IS NOT 7
    OR warranty_unit IS NOT 'day'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE tunvn_products
SET visible = 1, updated_at = datetime('now')
WHERE supplier_product_id = 121
  AND visible IS NOT 1
  AND EXISTS (
    SELECT 1 FROM product_variants v
    JOIN products p ON p.id = v.product_id
    WHERE v.sku = 'TUNVN-121' AND v.is_active = 1 AND p.is_active = 1 AND p.archived_at IS NULL
  );

-- ============================================================================
-- 5. PRIORITAS 2A — PDF2Go Premium SB-162 (#52003)
-- ============================================================================

UPDATE products
SET
  storebat_family = 'pdf2go',
  slug = 'pdf2go-sb',
  name = 'PDF2Go Premium',
  category_id = 3,
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/brand/catalog/products/pdf2go.jpg'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/brand/catalog/products/pdf2go.jpg"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'pdf2go 1 years premuim. Pilih varian sesuai kebutuhan. Harga dan stok dapat berubah.'
      THEN 'Akun PDF2Go Premium masa aktif 1 tahun untuk mengedit, mengonversi, kompres, dan memproses dokumen PDF tanpa iklan.
- Buka 50+ alat PDF lengkap termasuk OCR lanjutan & fitur AI
- Unggah file hingga 64 GB dan proses batch hingga 200 dokumen sekaligus
- Antrean server prioritas tanpa menunggu lama
- Akun siap pakai (email & password), dikirim otomatis setelah pembayaran'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN '1-year PDF2Go Premium account for ad-free PDF editing, conversion, compression, and advanced document processing.
- Unlocks 50+ PDF tools including advanced OCR and AI features
- Upload files up to 64 GB and batch-process up to 200 files at once
- Priority server queue with fast processing
- Ready-made account (email & password), delivered automatically after payment'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 52003
  AND storebat_family = 'product:162'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 3)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = 52003 AND v.sku = 'SB-162' AND v.storebat_product_id = 162
  )
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 52003
      AND (other.slug = 'pdf2go-sb' OR other.storebat_family = 'pdf2go')
  );

UPDATE product_variants
SET
  label = 'Premium 12 Bulan',
  is_active = 1,
  duration_value = 12,
  duration_unit = 'month',
  duration_label = '12 Bulan',
  warranty_type = 'none',
  warranty_value = NULL,
  warranty_unit = NULL,
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun PDF2Go Premium siap pakai masa aktif 12 bulan (1 tahun).
- Mendukung unggah file hingga 64 GB, batch processing hingga 200 file sekaligus, 50+ alat PDF & OCR, bebas iklan, dan antrean server prioritas.
- Format: Email | Password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; jangan mengubah pengaturan penagihan atau menyalahgunakan akun.
- Segera login dan cek status paket setelah pesanan diterima.

Garansi:
- Tanpa garansi paket jangka panjang. Hubungi dukungan AXVARA bila akun tidak bisa login saat diterima.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Ready-to-use PDF2Go Premium account active for 12 months (1 year).
- Supports files up to 64 GB, batch processing up to 200 files at once, 50+ PDF & OCR tools, ad-free workspace, and priority server queue.
- Format: Email | Password.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; do not alter billing settings or misuse the account.
- Sign in and verify Premium status promptly after delivery.

Warranty:
- No long-term plan warranty. Contact AXVARA support if you cannot log in upon delivery.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Buka pdf2go.com lalu klik Login.
2. Masukkan email dan password dari halaman Lacak Pesanan AXVARA.
3. Pastikan status Premium sudah aktif di akun, lalu mulai proses dokumen PDF kamu.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Open pdf2go.com and click Login.
2. Sign in with the email and password from AXVARA Track Order.
3. Verify that Premium status is active, then start editing or converting your PDF documents.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 52003
  AND sku = 'SB-162'
  AND storebat_product_id = 162
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 52003 AND p.slug = 'pdf2go-sb' AND p.storebat_family = 'pdf2go' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Premium 12 Bulan'
    OR is_active IS NOT 1
    OR duration_value IS NOT 12
    OR duration_unit IS NOT 'month'
    OR warranty_type IS NOT 'none'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- ============================================================================
-- 6. PRIORITAS 2B — MiraiAPI (4 Produk Token Existing + 2 Produk Subscription 20x)
-- ============================================================================

-- 6a. Aktifkan 4 produk token Mirai existing (#454..#457) & lengkapi kolom images
UPDATE products
SET
  is_active = 1,
  images = CASE
    WHEN (images IS NULL OR trim(images) IN ('', '[]')) AND NULLIF(trim(image_url), '') IS NOT NULL
      THEN '["' || image_url || '"]'
    ELSE images
  END,
  updated_at = datetime('now')
WHERE id IN (454, 455, 456, 457)
  AND mirai_family IN ('claude', 'full', 'gpt', 'tau')
  AND archived_at IS NULL
  AND (
    is_active IS NOT 1
    OR ((images IS NULL OR trim(images) IN ('', '[]')) AND NULLIF(trim(image_url), '') IS NOT NULL)
  );

UPDATE product_variants
SET is_active = 1, updated_at = datetime('now')
WHERE product_id IN (454, 455, 456, 457)
  AND mirai_package_code IN (
    'CLAUDE_10M', 'CLAUDE_50M', 'CLAUDE_100M', 'CLAUDE_500M',
    'FULL_10M', 'FULL_50M', 'FULL_100M', 'FULL_500M',
    'GPT_10M', 'GPT_50M', 'GPT_100M', 'GPT_500M',
    'TAU_50M', 'TAU_100M', 'TAU_500M'
  )
  AND is_active IS NOT 1
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.archived_at IS NULL);

-- 6b. Konsolidasikan & aktifkan Claude Subscription 20x (#51995 <- #51996, #51997)
UPDATE products
SET
  mirai_family = 'claudesub',
  slug = 'claude-subscription-20x-mr',
  name = 'Claude Subscription 20x',
  category_id = 1,
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/6b3418cf186ff85db47cc042c2f59ad9.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/6b3418cf186ff85db47cc042c2f59ad9.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description LIKE 'Claude Subscription 20x $100%'
      THEN 'Kode redeem Mirai API paket Claude Subscription 20x berdurasi 30 hari dengan endpoint OpenAI-compatible untuk Claude Code, Cursor, VS Code, dan 9router.
- Pilihan kuota 100M ($100), 500M ($500), hingga 1B ($1.000) token selama 30 hari
- Akses model Claude Opus 4.6/4.7/4.8/5/5.5, Sonnet 5/5.5, dan Fable 5/5.1/5.2
- Base URL OpenAI-compatible: https://api.miraiapi.com/v1
- Kode belum di-redeem berlaku 30 hari; masa aktif 30 hari baru berjalan saat di-redeem'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN '30-day Mirai API Claude Subscription 20x redeem codes with an OpenAI-compatible endpoint for Claude Code, Cursor, VS Code, and 9router.
- Choose 100M ($100), 500M ($500), or 1B ($1,000) tokens valid for 30 days
- Access Claude Opus 4.6/4.7/4.8/5/5.5, Sonnet 5/5.5, and Fable 5/5.1/5.2
- OpenAI-compatible Base URL: https://api.miraiapi.com/v1
- Unredeemed codes stay valid for 30 days; 30-day validity starts upon redemption'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51995
  AND mirai_family = 'package:CLAUDESUB_100'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 1)
  AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 51995 AND v.sku = 'MR-CLAUDESUB_100')
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51995
      AND (other.slug = 'claude-subscription-20x-mr' OR other.mirai_family = 'claudesub')
  );

UPDATE product_variants
SET product_id = 51995, updated_at = datetime('now')
WHERE ((product_id = 51996 AND sku = 'MR-CLAUDESUB_500' AND mirai_package_code = 'CLAUDESUB_500')
    OR (product_id = 51997 AND sku = 'MR-CLAUDESUB_1000' AND mirai_package_code = 'CLAUDESUB_1000'))
  AND EXISTS (
    SELECT 1 FROM products dst
    WHERE dst.id = 51995 AND dst.slug = 'claude-subscription-20x-mr' AND dst.mirai_family = 'claudesub' AND dst.archived_at IS NULL
  );

WITH claude_sub_meta(sku, code, label, tier_id, tier_en, quota_id, quota_en, sort_order) AS (VALUES
  ('MR-CLAUDESUB_100', 'CLAUDESUB_100', '20x $100 (100M Token) · 30 Hari', '$100', '$100', '100 juta (100M)', '100 million (100M)', 100030),
  ('MR-CLAUDESUB_500', 'CLAUDESUB_500', '20x $500 (500M Token) · 30 Hari', '$500', '$500', '500 juta (500M)', '500 million (500M)', 500030),
  ('MR-CLAUDESUB_1000', 'CLAUDESUB_1000', '20x $1.000 (1B Token) · 30 Hari', '$1.000', '$1,000', '1 miliar (1B)', '1 billion (1B)', 1000030)
)
UPDATE product_variants AS v
SET
  label = m.label,
  is_active = 1,
  sort_order = m.sort_order,
  duration_value = 30,
  duration_unit = 'day',
  admin_terms = CASE
    WHEN COALESCE(trim(v.admin_terms), '') = '' THEN
      'Detail paket:' || char(10) ||
      '- Kode redeem Mirai API paket Claude Subscription 20x (' || m.tier_id || ') dengan kuota ' || m.quota_id || ' token.' || char(10) ||
      '- Masa aktif 30 hari dihitung sejak kode di-redeem.' || char(10) ||
      '- Model tersedia: claude-fable-5-2, claude-opus-5-5, claude-sonnet-5-5, claude-fable-5-1, claude-fable-5, claude-opus-5, claude-sonnet-5, claude-opus-4-8, claude-opus-4-7, claude-opus-4-6.' || char(10) ||
      '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
      'Proses & pengiriman:' || char(10) ||
      '- Kode redeem (format MR-...) dikirim otomatis setelah pembayaran terkonfirmasi; jumlah N menghasilkan N kode terpisah.' || char(10) || char(10) ||
      'Aturan pakai:' || char(10) ||
      '- 1 kode hanya bisa di-redeem 1 kali (untuk membuat sk- key baru atau menambah kuota ke sk- key grup yang sama via renew).' || char(10) ||
      '- Kode yang belum di-redeem berlaku maksimal 30 hari sejak diterbitkan.' || char(10) || char(10) ||
      'Garansi:' || char(10) ||
      '- Garansi kode valid saat diterima (belum terpakai dan belum melewati batas 30 hari sebelum redeem).'
    ELSE v.admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(v.admin_terms_en), '') = '' THEN
      'Package details:' || char(10) ||
      '- Mirai API Claude Subscription 20x (' || m.tier_en || ') redeem code with ' || m.quota_en || ' tokens.' || char(10) ||
      '- Valid for 30 days starting when redeemed.' || char(10) ||
      '- Available models: claude-fable-5-2, claude-opus-5-5, claude-sonnet-5-5, claude-fable-5-1, claude-fable-5, claude-opus-5, claude-sonnet-5, claude-opus-4-8, claude-opus-4-7, claude-opus-4-6.' || char(10) ||
      '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
      'Process & delivery:' || char(10) ||
      '- Redeem codes (MR-...) are delivered automatically once payment is confirmed; ordering quantity N delivers N separate codes.' || char(10) || char(10) ||
      'Usage rules:' || char(10) ||
      '- Each code can be redeemed once (to mint a new sk- key or renew/add quota onto an existing key in the same group).' || char(10) ||
      '- Unredeemed codes remain valid for 30 days from issuance.' || char(10) || char(10) ||
      'Warranty:' || char(10) ||
      '- Covers code validity upon delivery (unused and within the 30-day pre-redemption window).'
    ELSE v.admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(v.admin_activation), '') = '' THEN
      '1. Buka halaman redeem Mirai di axvara.tech/go/mirai-usage (atau kirim POST ke https://api.miraiapi.com/api/redeem/new dengan redeem_code).' || char(10) ||
      '2. Tukar kode MR-... dari pesanan untuk mendapatkan API key sk-... (atau gunakan fitur renew untuk menambah kuota ke sk- key lama di grup yang sama).' || char(10) ||
      '3. Di aplikasi/IDE OpenAI-compatible (Claude Code, Cursor, 9router, VS Code), atur Base URL ke https://api.miraiapi.com/v1 dan masukkan API key sk-... tersebut.' || char(10) ||
      '4. Pantau sisa kuota dan tanggal kedaluwarsa kapan saja di axvara.tech/go/mirai-usage.'
    ELSE v.admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(v.admin_activation_en), '') = '' THEN
      '1. Open the Mirai redeem page at axvara.tech/go/mirai-usage (or POST to https://api.miraiapi.com/api/redeem/new with redeem_code).' || char(10) ||
      '2. Redeem your MR-... code to generate an sk-... API key (or renew an existing key in the same group).' || char(10) ||
      '3. In your OpenAI-compatible client/IDE (Claude Code, Cursor, 9router, VS Code), set Base URL to https://api.miraiapi.com/v1 and paste your sk-... key.' || char(10) ||
      '4. Check remaining quota and expiry anytime at axvara.tech/go/mirai-usage.'
    ELSE v.admin_activation_en
  END,
  updated_at = datetime('now')
FROM claude_sub_meta m
WHERE v.product_id = 51995
  AND v.sku = m.sku
  AND v.mirai_package_code = m.code
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51995 AND p.slug = 'claude-subscription-20x-mr' AND p.mirai_family = 'claudesub' AND p.archived_at IS NULL
  )
  AND (
    v.label IS NOT m.label
    OR v.is_active IS NOT 1
    OR v.sort_order IS NOT m.sort_order
    OR v.duration_value IS NOT 30
    OR v.duration_unit IS NOT 'day'
    OR COALESCE(trim(v.admin_terms), '') = ''
    OR COALESCE(trim(v.admin_terms_en), '') = ''
    OR COALESCE(trim(v.admin_activation), '') = ''
    OR COALESCE(trim(v.admin_activation_en), '') = ''
  );

UPDATE mirai_packages
SET axvara_product_id = 51995, updated_at = datetime('now')
WHERE package_code IN ('CLAUDESUB_100', 'CLAUDESUB_500', 'CLAUDESUB_1000')
  AND axvara_product_id IS NOT 51995
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51995 AND p.slug = 'claude-subscription-20x-mr' AND p.mirai_family = 'claudesub' AND p.archived_at IS NULL
  );

-- 6c. Konsolidasikan & aktifkan Codex Subscription 20x (#51998 <- #51999, #52000)
UPDATE products
SET
  mirai_family = 'gptsub',
  slug = 'codex-subscription-20x-mr',
  name = 'Codex Subscription 20x',
  category_id = 1,
  sort_order = COALESCE(
    (SELECT anchor.sort_order + 10 FROM products anchor WHERE anchor.id = 51995 AND anchor.archived_at IS NULL),
    290
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/f87f491ee2f9034845db18eb08c9236d.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/f87f491ee2f9034845db18eb08c9236d.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description LIKE 'Codex Subscription 20x $100%'
      THEN 'Kode redeem Mirai API paket Codex Subscription 20x berdurasi 30 hari dengan endpoint OpenAI-compatible untuk Codex, Cursor, VS Code, dan 9router.
- Pilihan kuota 100M ($100), 500M ($500), hingga 1B ($1.000) token selama 30 hari
- Akses model GPT seri 5.6, 6, 6.1, dan 6.2 (astra, sol, luna, terra)
- Base URL OpenAI-compatible: https://api.miraiapi.com/v1
- Kode belum di-redeem berlaku 30 hari; masa aktif 30 hari baru berjalan saat di-redeem'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN '30-day Mirai API Codex Subscription 20x redeem codes with an OpenAI-compatible endpoint for Codex, Cursor, VS Code, and 9router.
- Choose 100M ($100), 500M ($500), or 1B ($1,000) tokens valid for 30 days
- Access GPT 5.6, 6, 6.1, and 6.2 series (astra, sol, luna, terra)
- OpenAI-compatible Base URL: https://api.miraiapi.com/v1
- Unredeemed codes stay valid for 30 days; 30-day validity starts upon redemption'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51998
  AND mirai_family = 'package:GPTSUB_100'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 1)
  AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 51998 AND v.sku = 'MR-GPTSUB_100')
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51998
      AND (other.slug = 'codex-subscription-20x-mr' OR other.mirai_family = 'gptsub')
  );

UPDATE product_variants
SET product_id = 51998, updated_at = datetime('now')
WHERE ((product_id = 51999 AND sku = 'MR-GPTSUB_500' AND mirai_package_code = 'GPTSUB_500')
    OR (product_id = 52000 AND sku = 'MR-GPTSUB_1000' AND mirai_package_code = 'GPTSUB_1000'))
  AND EXISTS (
    SELECT 1 FROM products dst
    WHERE dst.id = 51998 AND dst.slug = 'codex-subscription-20x-mr' AND dst.mirai_family = 'gptsub' AND dst.archived_at IS NULL
  );

WITH gpt_sub_meta(sku, code, label, tier_id, tier_en, quota_id, quota_en, sort_order) AS (VALUES
  ('MR-GPTSUB_100', 'GPTSUB_100', '20x $100 (100M Token) · 30 Hari', '$100', '$100', '100 juta (100M)', '100 million (100M)', 100030),
  ('MR-GPTSUB_500', 'GPTSUB_500', '20x $500 (500M Token) · 30 Hari', '$500', '$500', '500 juta (500M)', '500 million (500M)', 500030),
  ('MR-GPTSUB_1000', 'GPTSUB_1000', '20x $1.000 (1B Token) · 30 Hari', '$1.000', '$1,000', '1 miliar (1B)', '1 billion (1B)', 1000030)
)
UPDATE product_variants AS v
SET
  label = m.label,
  is_active = 1,
  sort_order = m.sort_order,
  duration_value = 30,
  duration_unit = 'day',
  admin_terms = CASE
    WHEN COALESCE(trim(v.admin_terms), '') = '' THEN
      'Detail paket:' || char(10) ||
      '- Kode redeem Mirai API paket Codex Subscription 20x (' || m.tier_id || ') dengan kuota ' || m.quota_id || ' token.' || char(10) ||
      '- Masa aktif 30 hari dihitung sejak kode di-redeem.' || char(10) ||
      '- Model tersedia: gpt-6.2-astra, gpt-6-astra, gpt-6.2-sol, gpt-6.1-sol, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra.' || char(10) ||
      '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
      'Proses & pengiriman:' || char(10) ||
      '- Kode redeem (format MR-...) dikirim otomatis setelah pembayaran terkonfirmasi; jumlah N menghasilkan N kode terpisah.' || char(10) || char(10) ||
      'Aturan pakai:' || char(10) ||
      '- 1 kode hanya bisa di-redeem 1 kali (untuk membuat sk- key baru atau menambah kuota ke sk- key grup yang sama via renew).' || char(10) ||
      '- Kode yang belum di-redeem berlaku maksimal 30 hari sejak diterbitkan.' || char(10) || char(10) ||
      'Garansi:' || char(10) ||
      '- Garansi kode valid saat diterima (belum terpakai dan belum melewati batas 30 hari sebelum redeem).'
    ELSE v.admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(v.admin_terms_en), '') = '' THEN
      'Package details:' || char(10) ||
      '- Mirai API Codex Subscription 20x (' || m.tier_en || ') redeem code with ' || m.quota_en || ' tokens.' || char(10) ||
      '- Valid for 30 days starting when redeemed.' || char(10) ||
      '- Available models: gpt-6.2-astra, gpt-6-astra, gpt-6.2-sol, gpt-6.1-sol, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra.' || char(10) ||
      '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
      'Process & delivery:' || char(10) ||
      '- Redeem codes (MR-...) are delivered automatically once payment is confirmed; ordering quantity N delivers N separate codes.' || char(10) || char(10) ||
      'Usage rules:' || char(10) ||
      '- Each code can be redeemed once (to mint a new sk- key or renew/add quota onto an existing key in the same group).' || char(10) ||
      '- Unredeemed codes remain valid for 30 days from issuance.' || char(10) || char(10) ||
      'Warranty:' || char(10) ||
      '- Covers code validity upon delivery (unused and within the 30-day pre-redemption window).'
    ELSE v.admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(v.admin_activation), '') = '' THEN
      '1. Buka halaman redeem Mirai di axvara.tech/go/mirai-usage (atau kirim POST ke https://api.miraiapi.com/api/redeem/new dengan redeem_code).' || char(10) ||
      '2. Tukar kode MR-... dari pesanan untuk mendapatkan API key sk-... (atau gunakan fitur renew untuk menambah kuota ke sk- key lama di grup yang sama).' || char(10) ||
      '3. Di aplikasi/IDE OpenAI-compatible (Codex, Cursor, 9router, VS Code), atur Base URL ke https://api.miraiapi.com/v1 dan masukkan API key sk-... tersebut.' || char(10) ||
      '4. Pantau sisa kuota dan tanggal kedaluwarsa kapan saja di axvara.tech/go/mirai-usage.'
    ELSE v.admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(v.admin_activation_en), '') = '' THEN
      '1. Open the Mirai redeem page at axvara.tech/go/mirai-usage (or POST to https://api.miraiapi.com/api/redeem/new with redeem_code).' || char(10) ||
      '2. Redeem your MR-... code to generate an sk-... API key (or renew an existing key in the same group).' || char(10) ||
      '3. In your OpenAI-compatible client/IDE (Codex, Cursor, 9router, VS Code), set Base URL to https://api.miraiapi.com/v1 and paste your sk-... key.' || char(10) ||
      '4. Check remaining quota and expiry anytime at axvara.tech/go/mirai-usage.'
    ELSE v.admin_activation_en
  END,
  updated_at = datetime('now')
FROM gpt_sub_meta m
WHERE v.product_id = 51998
  AND v.sku = m.sku
  AND v.mirai_package_code = m.code
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51998 AND p.slug = 'codex-subscription-20x-mr' AND p.mirai_family = 'gptsub' AND p.archived_at IS NULL
  )
  AND (
    v.label IS NOT m.label
    OR v.is_active IS NOT 1
    OR v.sort_order IS NOT m.sort_order
    OR v.duration_value IS NOT 30
    OR v.duration_unit IS NOT 'day'
    OR COALESCE(trim(v.admin_terms), '') = ''
    OR COALESCE(trim(v.admin_terms_en), '') = ''
    OR COALESCE(trim(v.admin_activation), '') = ''
    OR COALESCE(trim(v.admin_activation_en), '') = ''
  );

UPDATE mirai_packages
SET axvara_product_id = 51998, updated_at = datetime('now')
WHERE package_code IN ('GPTSUB_100', 'GPTSUB_500', 'GPTSUB_1000')
  AND axvara_product_id IS NOT 51998
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51998 AND p.slug = 'codex-subscription-20x-mr' AND p.mirai_family = 'gptsub' AND p.archived_at IS NULL
  );

-- 6d. Arsipkan 4 fallback kosong Mirai (#51996, #51997, #51999, #52000) setelah variannya pindah
WITH mirai_merged(old_id, old_key, sku, code, new_id) AS (VALUES
  (51996, 'package:CLAUDESUB_500', 'MR-CLAUDESUB_500', 'CLAUDESUB_500', 51995),
  (51997, 'package:CLAUDESUB_1000', 'MR-CLAUDESUB_1000', 'CLAUDESUB_1000', 51995),
  (51999, 'package:GPTSUB_500', 'MR-GPTSUB_500', 'GPTSUB_500', 51998),
  (52000, 'package:GPTSUB_1000', 'MR-GPTSUB_1000', 'GPTSUB_1000', 51998)
)
UPDATE products AS p
SET archived_at = datetime('now'), is_active = 0, updated_at = datetime('now')
FROM mirai_merged m
WHERE p.id = m.old_id
  AND p.mirai_family = m.old_key
  AND p.is_active = 0
  AND p.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM product_variants remaining WHERE remaining.product_id = p.id)
  AND EXISTS (SELECT 1 FROM products target WHERE target.id = m.new_id AND target.archived_at IS NULL)
  AND EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = m.new_id AND v.sku = m.sku AND v.mirai_package_code = m.code
  );

-- ============================================================================
-- 7. PRIORITAS 2C — 12 Tools AI & Developer StoreBat (11 produk mandiri + SB-2 ElevenLabs)
-- ============================================================================

UPDATE products
SET
  is_active = 1,
  images = CASE
    WHEN (images IS NULL OR trim(images) IN ('', '[]')) AND NULLIF(trim(image_url), '') IS NOT NULL
      THEN '["' || image_url || '"]'
    ELSE images
  END,
  updated_at = datetime('now')
WHERE id IN (385, 389, 400, 405, 418, 420, 424, 426, 429, 436, 440, 450)
  AND storebat_family IN (
    'airtable', 'autodesk', 'elevenlabs', 'framer', 'lovable', 'manus',
    'mobbin', 'n8n', 'openrouter', 'railway', 'runway', 'warp'
  )
  AND archived_at IS NULL
  AND (
    is_active IS NOT 1
    OR ((images IS NULL OR trim(images) IN ('', '[]')) AND NULLIF(trim(image_url), '') IS NOT NULL)
  );

-- Selaraskan batas redeem Warp Build (#450 / SB-16) dari 7 hari -> 48 jam sesuai upstream
UPDATE products
SET
  description = replace(description, 'maksimal 7 hari', 'maksimal 48 jam'),
  description_en = replace(description_en, 'within 7 days', 'within 48 hours'),
  updated_at = datetime('now')
WHERE id = 450
  AND storebat_family = 'warp'
  AND archived_at IS NULL
  AND (description LIKE '%maksimal 7 hari%' OR description_en LIKE '%within 7 days%');

UPDATE product_variants
SET
  admin_terms = replace(admin_terms, 'dalam 7 hari', 'dalam 48 jam'),
  admin_terms_en = replace(admin_terms_en, 'within 7 days', 'within 48 hours'),
  updated_at = datetime('now')
WHERE product_id = 450
  AND sku = 'SB-16'
  AND storebat_product_id = 16
  AND (admin_terms LIKE '%dalam 7 hari%' OR admin_terms_en LIKE '%within 7 days%');

WITH sb_tools(product_id, sku, sb_id, dur_val, dur_unit, war_type, war_val, war_unit, war_label) AS (VALUES
  (400, 'SB-2', 2, 12, 'month', 'full', 300, 'day', NULL),
  (418, 'SB-4', 4, 12, 'month', 'full', 300, 'day', NULL),
  (405, 'SB-7', 7, 12, 'month', 'full', 12, 'month', NULL),
  (424, 'SB-11', 11, 12, 'month', 'full', 12, 'month', NULL),
  (450, 'SB-16', 16, 12, 'month', 'full', 300, 'day', NULL),
  (426, 'SB-27', 27, 12, 'month', 'full', 300, 'day', NULL),
  (389, 'SB-53', 53, 3, 'year', 'custom', NULL, NULL, 'Garansi Login'),
  (385, 'SB-76', 76, 12, 'month', 'none', NULL, NULL, NULL),
  (440, 'SB-77', 77, 12, 'month', 'full', 300, 'day', NULL),
  (420, 'SB-86', 86, 12, 'month', 'full', 300, 'day', NULL),
  (436, 'SB-87', 87, 12, 'month', 'full', 300, 'day', NULL),
  (429, 'SB-138', 138, 12, 'month', 'none', NULL, NULL, NULL)
)
UPDATE product_variants AS v
SET
  is_active = 1,
  duration_value = COALESCE(v.duration_value, m.dur_val),
  duration_unit = COALESCE(v.duration_unit, m.dur_unit),
  warranty_type = CASE WHEN v.warranty_type = 'none' AND m.war_type <> 'none' THEN m.war_type ELSE v.warranty_type END,
  warranty_value = CASE WHEN v.warranty_type = 'none' AND m.war_type <> 'none' THEN m.war_val ELSE v.warranty_value END,
  warranty_unit = CASE WHEN v.warranty_type = 'none' AND m.war_type <> 'none' THEN m.war_unit ELSE v.warranty_unit END,
  warranty_label = CASE WHEN v.warranty_type = 'none' AND m.war_label IS NOT NULL THEN m.war_label ELSE v.warranty_label END,
  updated_at = datetime('now')
FROM sb_tools m
WHERE v.product_id = m.product_id
  AND v.sku = m.sku
  AND v.storebat_product_id = m.sb_id
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = m.product_id AND p.archived_at IS NULL)
  AND (
    v.is_active IS NOT 1
    OR v.duration_unit IS NULL
    OR (v.warranty_type = 'none' AND m.war_type <> 'none')
  );

-- ============================================================================
-- 8. PEMBERSIHAN & PEMETAAN BACKUP ("sisanya ikut rekomendasi")
-- ============================================================================

-- 8a. Nonaktifkan 5 varian StoreBat yang sudah hilang (disappeared=1) tanpa menonaktifkan kartu tetap grup
UPDATE product_variants
SET is_active = 0, updated_at = datetime('now')
WHERE sku IN ('SB-137', 'SB-117', 'SB-30', 'SB-50', 'SB-143')
  AND is_active IS NOT 0
  AND EXISTS (
    SELECT 1 FROM storebat_products sp
    WHERE sp.id = product_variants.storebat_product_id AND sp.disappeared = 1
  );

-- 8b. Rekey, kurasi, dan gabungkan 2 layanan baru AIVault VPN (#51992 Proton 12M -> Grup #44, #51993 Nord 1M -> Grup #35)
UPDATE products
SET
  aivault_family = 'proton-vpn-1y',
  slug = 'proton-vpn-1y-av',
  name = 'Proton VPN',
  category_id = 6,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 382 AND anchor.archived_at IS NULL),
    sort_order
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/eb3f656d67def67ee72c35baf41544ab.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/eb3f656d67def67ee72c35baf41544ab.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'Proton VPN Plus (1 Year). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.'
      THEN 'Akun privat Proton VPN Plus masa aktif 1 tahun untuk koneksi cepat, aman, dan bebas iklan di berbagai perangkat.
- Server hingga 10 Gbps di 110+ negara dengan NetShield pemblokir iklan
- Masa aktif 12 bulan (1 tahun)
- Dikirim otomatis setelah pembayaran terkonfirmasi'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN '1-year private Proton VPN Plus account for fast, secure, ad-free browsing across devices.
- Up to 10 Gbps servers across 110+ countries with NetShield ad-blocker
- 12-month (1-year) active period
- Delivered automatically after payment confirmation'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51992
  AND aivault_family = 'service:service_proton_vpn_1y'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 6)
  AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 51992 AND v.sku = 'AV-service_proton_vpn_1y')
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51992
      AND (other.slug = 'proton-vpn-1y-av' OR other.aivault_family = 'proton-vpn-1y')
  );

UPDATE product_variants
SET
  label = 'Plus 12 Bulan',
  is_active = 1,
  duration_value = 12,
  duration_unit = 'month',
  duration_label = '12 Bulan',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun privat Proton VPN Plus masa aktif 12 bulan (1 tahun).
- Mendukung hingga 10 perangkat, server cepat 110+ negara, dan fitur NetShield pemblokir iklan.
- Format: Email | Password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; jangan mengubah pengaturan penagihan atau melanggar kebijakan layanan.

Garansi:
- Garansi login awal saat akun diterima; hubungi dukungan AXVARA jika terkendala login.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Private Proton VPN Plus account active for 12 months (1 year).
- Supports up to 10 devices, high-speed servers in 110+ countries, and NetShield ad-blocker.
- Format: Email | Password.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; do not alter billing settings or violate service policies.

Warranty:
- Initial login warranty upon delivery; contact AXVARA support if you cannot sign in.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Pasang aplikasi resmi Proton VPN di HP atau PC lalu pilih Sign In.
2. Login memakai email dan password dari halaman Lacak Pesanan AXVARA.
3. Pilih lokasi server dan sambungkan.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Install the official Proton VPN app on mobile or desktop and choose Sign In.
2. Sign in with the email and password from AXVARA Track Order.
3. Pick a server location and connect.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51992
  AND sku = 'AV-service_proton_vpn_1y'
  AND aivault_service_id = 'service_proton_vpn_1y'
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51992 AND p.slug = 'proton-vpn-1y-av' AND p.aivault_family = 'proton-vpn-1y' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT 'Plus 12 Bulan'
    OR is_active IS NOT 1
    OR duration_value IS NOT 12
    OR duration_unit IS NOT 'month'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT
  44,
  51992,
  COALESCE((SELECT MAX(position) + 1 FROM product_group_members WHERE group_id = 44), 3)
WHERE EXISTS (SELECT 1 FROM product_groups WHERE id = 44 AND mode = 'merge_variants')
  AND EXISTS (SELECT 1 FROM products WHERE id = 51992 AND slug = 'proton-vpn-1y-av' AND is_active = 1 AND archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id = 51992);

UPDATE products
SET
  aivault_family = 'nord-vpn',
  slug = 'nord-vpn-av',
  name = 'NordVPN',
  category_id = 6,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 107 AND anchor.archived_at IS NULL),
    sort_order
  ),
  image_url = COALESCE(NULLIF(trim(image_url), ''), '/r2/products/d310316331e6973275748f9adcd4db83.webp'),
  images = CASE
    WHEN images IS NULL OR trim(images) IN ('', '[]')
      THEN '["/r2/products/d310316331e6973275748f9adcd4db83.webp"]'
    ELSE images
  END,
  description = CASE
    WHEN description IS NULL OR trim(description) = ''
      OR description = 'NordVPN (1 Month). Pilih varian sesuai kebutuhan; garansi mengikuti varian. Stok dan harga dapat berubah.'
      THEN 'Akun privat NordVPN masa aktif 1 bulan untuk koneksi cepat, enkripsi kuat, dan akses server global.
- Akun siap pakai untuk browsing dan streaming aman
- Masa aktif 1 bulan (30 hari)
- Dikirim otomatis setelah pembayaran terkonfirmasi'
    ELSE description
  END,
  description_en = CASE
    WHEN description_en IS NULL OR trim(description_en) = ''
      THEN '1-month private NordVPN account for fast speeds, strong encryption, and global server coverage.
- Ready-to-use account for secure browsing and streaming
- 1-month (30-day) active period
- Delivered automatically after payment confirmation'
    ELSE description_en
  END,
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 51993
  AND aivault_family = 'service:service_nord_vpn_1m'
  AND is_active = 0
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 6)
  AND EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = 51993 AND v.sku = 'AV-service_nord_vpn_1m')
  AND NOT EXISTS (
    SELECT 1 FROM products other
    WHERE other.id <> 51993
      AND (other.slug = 'nord-vpn-av' OR other.aivault_family = 'nord-vpn')
  );

UPDATE product_variants
SET
  label = '1 Bulan Private',
  is_active = 1,
  duration_value = 1,
  duration_unit = 'month',
  duration_label = '1 Bulan',
  admin_terms = CASE
    WHEN COALESCE(trim(admin_terms), '') = '' THEN 'Detail paket:
- Akun privat NordVPN masa aktif 1 bulan (30 hari).
- Format: Email | Password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Satu pesanan untuk satu pembeli; jangan mengubah pengaturan tagihan atau melanggar kebijakan layanan NordVPN.

Garansi:
- Garansi login awal saat akun diterima; hubungi dukungan AXVARA jika terkendala login.'
    ELSE admin_terms
  END,
  admin_terms_en = CASE
    WHEN COALESCE(trim(admin_terms_en), '') = '' THEN 'Package details:
- Private NordVPN account active for 1 month (30 days).
- Format: Email | Password.

Process & delivery:
- Delivered automatically once payment is confirmed; your order details appear on the Track Order page and in your email.

Usage rules:
- One order per buyer; do not alter billing settings or violate NordVPN policies.

Warranty:
- Initial login warranty upon delivery; contact AXVARA support if you cannot sign in.'
    ELSE admin_terms_en
  END,
  admin_activation = CASE
    WHEN COALESCE(trim(admin_activation), '') = '' THEN '1. Pasang aplikasi resmi NordVPN di perangkatmu lalu pilih Log In.
2. Masuk menggunakan email dan password dari halaman Lacak Pesanan AXVARA.
3. Pilih lokasi server yang diinginkan lalu sambungkan.'
    ELSE admin_activation
  END,
  admin_activation_en = CASE
    WHEN COALESCE(trim(admin_activation_en), '') = '' THEN '1. Install the official NordVPN app on your device and select Log In.
2. Sign in with the email and password from AXVARA Track Order.
3. Choose a server location and connect.'
    ELSE admin_activation_en
  END,
  updated_at = datetime('now')
WHERE product_id = 51993
  AND sku = 'AV-service_nord_vpn_1m'
  AND aivault_service_id = 'service_nord_vpn_1m'
  AND EXISTS (
    SELECT 1 FROM products p
    WHERE p.id = 51993 AND p.slug = 'nord-vpn-av' AND p.aivault_family = 'nord-vpn' AND p.archived_at IS NULL
  )
  AND (
    label IS NOT '1 Bulan Private'
    OR is_active IS NOT 1
    OR duration_value IS NOT 1
    OR duration_unit IS NOT 'month'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT
  35,
  51993,
  COALESCE((SELECT MAX(position) + 1 FROM product_group_members WHERE group_id = 35), 3)
WHERE EXISTS (SELECT 1 FROM product_groups WHERE id = 35 AND mode = 'merge_variants')
  AND EXISTS (SELECT 1 FROM products WHERE id = 51993 AND slug = 'nord-vpn-av' AND is_active = 1 AND archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id = 51993);

-- 8c. Nonaktifkan 18 varian Sekalipay yang status upstream-nya sudah 'off' dengan stok 0
UPDATE product_variants
SET is_active = 0, updated_at = datetime('now')
WHERE sku IN (
  'SK-21', 'SK-57', 'SK-17', 'SK-1025',
  'SK-3333', 'SK-3334', 'SK-5436', 'SK-11013',
  'SK-5398', 'SK-5434', 'SK-1390', 'SK-5', 'SK-59',
  'SK-9248', 'SK-15', 'SK-39', 'SK-40', 'SK-41'
)
  AND is_active IS NOT 0
  AND EXISTS (
    SELECT 1 FROM sk_products sp
    WHERE sp.axvara_variant_id = product_variants.id
      AND sp.sk_status = 'off'
      AND sp.sk_stock = 0
  );

-- ============================================================================
-- 9. AGREGAT HARGA/STOK INDUK, GROUP DIRTY, DAN REVISI KATALOG
-- ============================================================================

UPDATE products
SET
  price = COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price),
  stock = CASE
    WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
  END,
  updated_at = datetime('now')
WHERE id IN (
  19, 23, 62, 69, 70, 72, 76, 81, 82, 101, 102, 106, 123,
  385, 389, 394, 399, 400, 405, 407, 418, 420, 424, 426, 429, 436, 440, 441, 450,
  454, 455, 456, 457, 51968, 51979, 51981, 51992, 51993, 51995, 51998, 52003
)
  AND archived_at IS NULL
  AND (
    price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price)
    OR stock IS NOT CASE
      WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
      ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
    END
  );

INSERT INTO product_group_dirty (group_id, version, pending)
SELECT g.id, lower(hex(randomblob(16))), 1
FROM product_groups g
WHERE (
  g.id IN (5, 10, 18, 20, 34, 35, 37, 40, 42, 44)
  OR lower(g.name) = 'windows 10 / 11 pro'
)
  AND NOT EXISTS (SELECT 1 FROM product_group_dirty d WHERE d.group_id = g.id AND d.pending = 1)
ON CONFLICT(group_id) DO UPDATE SET version = excluded.version, pending = 1;

INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0183-catalog-expansion-20261205', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
