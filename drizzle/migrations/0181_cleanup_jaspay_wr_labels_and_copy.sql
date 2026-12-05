-- Migrasi data 0181 (tanpa DDL, idempoten):
-- Pembersihan menyeluruh nama varian, durasi, deskripsi, dan kurasi S&K/aktivasi
-- produk Jaspay, Warung Rebahan (WR), dan Sekalipay (SK) di katalog aktif:
-- 1) Menambahkan shortlink supplier_links untuk mailbox OTP Zoom (aksesemail)
--    dan BeautyPlus (maildropy) agar tidak membocorkan domain mentah supplier.
-- 2) Merapikan label, S&K/aktivasi ID+EN, deskripsi induk, dan menonaktifkan
--    varian legacy duplikat (pra-schema garansi=none) pada Wink VIP, Meitu VIP,
--    Zoom Pro (termasuk menonaktifkan 4 varian Jaspay mode=sendiri yang tidak
--    didukung kontrak order tanpa email), dan BeautyPlus.
-- 3) Membersihkan S&K/aktivasi mentah supplier (typo, instruksi salah aplikasi,
--    instruksi reseller, sebutan "halaman Jaspay"/"lewat BOT"/"Tanyakan stok",
--    dan instruksi password pilihanmu yang tidak didukung Jaspay) pada produk
--    Crunchyroll, Surfshark VPN, Express VPN, HMA VPN, PicsArt Pro, Scribd,
--    iLovePDF (koreksi label Private 30 Hari -> Private 300 Hari), Vidio,
--    CapCut, Prime Video, Canva Head Edu, Muse AI WR, Google AI/Gemini,
--    YouTube, Spotify, Netflix, Disney+ Hotstar, Viu SK, Bstation, Office365
--    (koreksi typo Custome -> Custom), Windows 10/11 Pro, MS Project, MS Visio.
-- 4) Menormalisasi duration_label 'Lifetime Hari' -> 'Lifetime' dan membersihkan
--    'Random Hari' -> NULL agar label pembeli tidak menampilkan akhiran janggal.
-- 5) Menyegarkan agregat produk yang berubah & bump catalog_revision_market.

-- 1. Shortlink supplier baru untuk white-label mailbox OTP
INSERT OR IGNORE INTO supplier_links (slug, destination, title, is_active)
VALUES ('otp-aksesemail', 'https://aksesemail.my.id/', 'Mailbox OTP AksesEmail (Zoom)', 1);

INSERT OR IGNORE INTO supplier_links (slug, destination, title, is_active)
VALUES ('mail-maildropy', 'https://maildropy.com/', 'Mailbox OTP Maildropy (BeautyPlus)', 1);

-- 2. Nonaktifkan varian ghost Jaspay legacy (pra-schema garansi=none, stok=0)
--    dan 4 varian Zoom Jaspay mode=sendiri (kontrak order Jaspay belum mengirim email buyer)
UPDATE product_variants
SET is_active = 0, updated_at = datetime('now')
WHERE is_active IS NOT 0
  AND (
    (id = 261 AND wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cduration%3D7')
    OR (id = 262 AND wr_variant_id = 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cduration%3D14')
    OR (id = 263 AND wr_variant_id = 'jaspay:wink:variant%3Dvipplus%7Clogin%3Demail%7Cduration%3D7')
    OR (id = 264 AND wr_variant_id = 'jaspay:wink:variant%3Dvipplus%7Clogin%3Demail%7Cduration%3D14')
    OR (id = 257 AND wr_variant_id = 'jaspay:meitu:variant%3Dvip%7Clogin%3Demail%7Cduration%3D7')
    OR (id = 258 AND wr_variant_id = 'jaspay:meitu:variant%3Dvip%7Clogin%3Demail%7Cduration%3D14')
    OR (id = 259 AND wr_variant_id = 'jaspay:meitu:variant%3Dvipplus%7Clogin%3Demail%7Cduration%3D7')
    OR (id = 260 AND wr_variant_id = 'jaspay:meitu:variant%3Dvipplus%7Clogin%3Demail%7Cduration%3D14')
    OR (id = 255 AND wr_variant_id = 'jaspay:zoom:mode%3Dbaru%7Cduration%3D7')
    OR (id = 256 AND wr_variant_id = 'jaspay:zoom:mode%3Dbaru%7Cduration%3D14')
    OR (id = 1217967 AND wr_variant_id = 'jaspay:zoom:mode%3Dsendiri%7Cduration%3D7%7Cgaransi%3Dnone')
    OR (id = 1217968 AND wr_variant_id = 'jaspay:zoom:mode%3Dsendiri%7Cduration%3D7%7Cgaransi%3Dbackfree')
    OR (id = 1217969 AND wr_variant_id = 'jaspay:zoom:mode%3Dsendiri%7Cduration%3D14%7Cgaransi%3Dnone')
    OR (id = 1217970 AND wr_variant_id = 'jaspay:zoom:mode%3Dsendiri%7Cduration%3D14%7Cgaransi%3Dbackfree')
    OR (id = 6664 AND wr_variant_id = 'jaspay:beautyplus:')
  );

-- 3. Wink VIP Jaspay (#115): label rapi + S&K/aktivasi akurat (aplikasi Wink, bukan Meitu)
-- 3a. Wink VIP - 7 Hari & 14 Hari (khusus Android)
WITH wink_vip(id, wr_vid, label, dur_id, dur_en) AS (VALUES
  (1219260, 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', 'VIP - 7 Hari', '7 hari', '7 days'),
  (1219930, 'jaspay:wink:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D14', 'VIP - 14 Hari', '14 hari', '14 days')
)
UPDATE product_variants AS pv
SET
  label = w.label,
  admin_terms = 'Detail paket:
- Akun Wink VIP siap pakai (login menggunakan email).
- Khusus perangkat Android (untuk iOS, pilih paket VIP+).
- Durasi ' || w.dur_id || '.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perangkat dapat terkena deteksi/flag oleh aplikasi Wink (tanda: badge VIP tidak muncul di profil, fitur VIP tidak bisa dipakai, atau muncul pesan Account error meski tanggal kedaluwarsa masih terlihat).
- Jika perangkat terdeteksi, ikuti langkah pemulihan di panduan aktivasi atau gunakan akun di perangkat lain.

Garansi:
- Tidak ada garansi apabila perangkat terdeteksi oleh aplikasi Wink.
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Wink VIP account (email login).
- Android devices only (for iOS, choose a VIP+ plan).
- Duration: ' || w.dur_en || '.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Devices may be flagged by the Wink app (signs: the VIP badge does not show on your profile, VIP features stay locked, or an account error appears even though an expiry date is shown).
- If your device is flagged, follow the recovery steps in the activation guide or try another device.

Warranty:
- No warranty if your device is flagged by the Wink app.
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi Wink dari Play Store (khusus Android).
2. Buka aplikasi Wink, pilih masuk dengan email, lalu masukkan data akun dari pesanan.
3. Jika status VIP tidak muncul atau muncul Account error, perangkat kemungkinan terdeteksi. Coba langkah berikut:
   a. Hapus data atau instal ulang aplikasi Wink.
   b. Login menggunakan jaringan data seluler (jangan Wi-Fi).
   c. Jika masih belum berhasil, coba login melalui aplikasi clone atau gunakan perangkat lain.

Catatan:
- Langkah pemulihan tidak menjamin 100% berhasil di semua perangkat, tetapi disarankan dicoba terlebih dahulu saat terjadi deteksi login.',
  admin_activation_en = '1. Install the Wink app from Google Play Store (Android only).
2. Open Wink, choose email login, and enter the credentials from your order.
3. If the VIP badge does not appear or an account error shows, your device may be flagged. Try these steps:
   a. Clear app data or reinstall the Wink app.
   b. Sign in using mobile data instead of Wi-Fi.
   c. If it still fails, try signing in via an app cloner or on another device.

Notes:
- These recovery steps are not guaranteed to work on every device, but are worth trying first if login detection occurs.',
  admin_copy_fingerprint = '271sc8mpwju',
  updated_at = datetime('now')
FROM wink_vip w
WHERE pv.id = w.id
  AND pv.wr_variant_id = w.wr_vid
  AND (
    pv.label IS NOT w.label
    OR pv.admin_copy_fingerprint IS NOT '271sc8mpwju'
    OR COALESCE(pv.admin_terms, '') NOT LIKE '%Khusus perangkat Android%'
    OR COALESCE(pv.admin_activation, '') LIKE '%Meitu%'
    OR COALESCE(pv.admin_terms_en, '') = ''
    OR COALESCE(pv.admin_activation_en, '') = ''
  );

-- 3b. Wink VIP+ - 7 Hari & 14 Hari (Android & iOS)
WITH wink_vipplus(id, wr_vid, label, dur_id, dur_en) AS (VALUES
  (1219931, 'jaspay:wink:variant%3Dvipplus%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', 'VIP+ - 7 Hari', '7 hari', '7 days'),
  (1219932, 'jaspay:wink:variant%3Dvipplus%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D14', 'VIP+ - 14 Hari', '14 hari', '14 days')
)
UPDATE product_variants AS pv
SET
  label = w.label,
  admin_terms = 'Detail paket:
- Akun Wink VIP+ siap pakai (login menggunakan email).
- Mendukung perangkat Android dan iOS.
- Durasi ' || w.dur_id || '.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perangkat iOS cenderung lebih mudah terdeteksi oleh aplikasi Wink, dan Android juga tidak sepenuhnya bebas deteksi.
- Tanda perangkat terdeteksi: badge VIP+ tidak tampil di profil, fitur VIP+ tidak bisa diakses, atau muncul pesan Account error meski tanggal kedaluwarsa masih terlihat.
- Jika perangkat terdeteksi, ikuti langkah pemulihan di panduan aktivasi atau gunakan perangkat lain.

Garansi:
- Tidak ada garansi apabila perangkat terdeteksi oleh aplikasi Wink.
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Wink VIP+ account (email login).
- Supports both Android and iOS devices.
- Duration: ' || w.dur_en || '.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- iOS devices are more likely to be flagged by the Wink app, and Android devices are not completely exempt either.
- Signs of detection: the VIP+ badge does not show on your profile, VIP+ features stay locked, or an account error appears even though an expiry date is shown.
- If your device is flagged, follow the recovery steps in the activation guide or try another device.

Warranty:
- No warranty if your device is flagged by the Wink app.
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi Wink dari Play Store (Android) atau App Store (iOS).
2. Buka aplikasi Wink, pilih masuk dengan email, lalu masukkan data akun dari pesanan.

Android (bila terdeteksi):
1. Hapus data atau instal ulang aplikasi Wink.
2. Login menggunakan data seluler (jangan Wi-Fi).
3. Jika masih belum berhasil, coba pakai aplikasi clone atau perangkat lain.

iOS (bila terdeteksi):
1. Hapus lalu instal ulang aplikasi Wink dari App Store.
2. Aktifkan Mode Pesawat sekitar 5 detik, lalu matikan kembali.
3. Bersihkan cache aplikasi Wink lalu login memakai akun dari pesanan.
4. Jika masih belum aktif, restart HP atau coba perangkat lain.

Catatan:
- Langkah pemulihan tidak menjamin 100% berhasil di semua perangkat, tetapi disarankan dicoba lebih dulu bila terjadi deteksi saat login.',
  admin_activation_en = '1. Install the Wink app from Google Play Store (Android) or the App Store (iOS).
2. Open Wink, choose email login, and enter the credentials from your order.

Android (if flagged):
1. Clear app data or reinstall the Wink app.
2. Sign in using mobile data instead of Wi-Fi.
3. If it still fails, try an app cloner or another device.

iOS (if flagged):
1. Uninstall and reinstall the Wink app from the App Store.
2. Turn Airplane Mode on for about 5 seconds, then turn it off.
3. Clear the Wink app cache and sign in with the account from your order.
4. If VIP+ still does not appear, restart your phone or try another device.

Notes:
- These recovery steps are not guaranteed to work on every device, but are worth trying first if login detection occurs.',
  admin_copy_fingerprint = '271sc8mpwju',
  updated_at = datetime('now')
FROM wink_vipplus w
WHERE pv.id = w.id
  AND pv.wr_variant_id = w.wr_vid
  AND (
    pv.label IS NOT w.label
    OR pv.admin_copy_fingerprint IS NOT '271sc8mpwju'
    OR COALESCE(pv.admin_terms, '') NOT LIKE '%Mendukung perangkat Android dan iOS%'
    OR COALESCE(pv.admin_activation, '') LIKE '%Meitu%'
    OR COALESCE(pv.admin_terms_en, '') = ''
    OR COALESCE(pv.admin_activation_en, '') = ''
  );

-- 4. Meitu VIP Jaspay (#114): label rapi + S&K/aktivasi akurat (aplikasi Meitu, bukan Wink)
-- 4a. Meitu VIP - 7 Hari & 14 Hari (khusus Android)
WITH meitu_vip(id, wr_vid, label, dur_id, dur_en) AS (VALUES
  (1219276, 'jaspay:meitu:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', 'VIP - 7 Hari', '7 hari', '7 days'),
  (1219277, 'jaspay:meitu:variant%3Dvip%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D14', 'VIP - 14 Hari', '14 hari', '14 days')
)
UPDATE product_variants AS pv
SET
  label = m.label,
  admin_terms = 'Detail paket:
- Akun Meitu VIP siap pakai (login menggunakan email).
- Khusus perangkat Android (untuk iOS, pilih paket VIP+).
- Durasi ' || m.dur_id || '.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perangkat dapat terkena deteksi/flag oleh aplikasi Meitu (tanda: badge VIP tidak muncul di profil, fitur VIP tidak bisa dipakai, atau muncul pesan Account error meski tanggal kedaluwarsa masih terlihat).
- Jika perangkat terdeteksi, ikuti langkah pemulihan di panduan aktivasi atau gunakan akun di perangkat lain.

Garansi:
- Tidak ada garansi apabila perangkat terdeteksi oleh aplikasi Meitu.
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Meitu VIP account (email login).
- Android devices only (for iOS, choose a VIP+ plan).
- Duration: ' || m.dur_en || '.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Devices may be flagged by the Meitu app (signs: the VIP badge does not show on your profile, VIP features stay locked, or an account error appears even though an expiry date is shown).
- If your device is flagged, follow the recovery steps in the activation guide or try another device.

Warranty:
- No warranty if your device is flagged by the Meitu app.
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi Meitu dari Play Store (khusus Android).
2. Buka aplikasi Meitu, buka tab Me lalu pilih masuk dengan email, dan masukkan data akun dari pesanan.
3. Jika status VIP tidak muncul atau muncul Account error, perangkat kemungkinan terdeteksi. Coba langkah berikut:
   a. Hapus data atau instal ulang aplikasi Meitu.
   b. Login menggunakan jaringan data seluler (jangan Wi-Fi).
   c. Jika masih belum berhasil, coba login melalui aplikasi clone atau gunakan perangkat lain.

Catatan:
- Langkah pemulihan tidak menjamin 100% berhasil di semua perangkat, tetapi disarankan dicoba terlebih dahulu saat terjadi deteksi login.',
  admin_activation_en = '1. Install the Meitu app from Google Play Store (Android only).
2. Open Meitu, go to the Me tab, choose email login, and enter the credentials from your order.
3. If the VIP badge does not appear or an account error shows, your device may be flagged. Try these steps:
   a. Clear app data or reinstall the Meitu app.
   b. Sign in using mobile data instead of Wi-Fi.
   c. If it still fails, try signing in via an app cloner or on another device.

Notes:
- These recovery steps are not guaranteed to work on every device, but are worth trying first if login detection occurs.',
  admin_copy_fingerprint = 'nrakf232x3',
  updated_at = datetime('now')
FROM meitu_vip m
WHERE pv.id = m.id
  AND pv.wr_variant_id = m.wr_vid
  AND (
    pv.label IS NOT m.label
    OR pv.admin_copy_fingerprint IS NOT 'nrakf232x3'
    OR COALESCE(pv.admin_terms, '') NOT LIKE '%Khusus perangkat Android%'
    OR COALESCE(pv.admin_activation, '') LIKE '%Wink%'
    OR COALESCE(pv.admin_terms_en, '') = ''
    OR COALESCE(pv.admin_activation_en, '') = ''
  );

-- 4b. Meitu VIP+ - 7 Hari & 14 Hari (Android & iOS)
WITH meitu_vipplus(id, wr_vid, label, dur_id, dur_en) AS (VALUES
  (1219278, 'jaspay:meitu:variant%3Dvipplus%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D7', 'VIP+ - 7 Hari', '7 hari', '7 days'),
  (1219279, 'jaspay:meitu:variant%3Dvipplus%7Clogin%3Demail%7Cgaransi%3Dnone%7Cduration%3D14', 'VIP+ - 14 Hari', '14 hari', '14 days')
)
UPDATE product_variants AS pv
SET
  label = m.label,
  admin_terms = 'Detail paket:
- Akun Meitu VIP+ siap pakai (login menggunakan email).
- Mendukung perangkat Android dan iOS.
- Durasi ' || m.dur_id || '.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perangkat iOS cenderung lebih mudah terdeteksi oleh aplikasi Meitu, dan Android juga tidak sepenuhnya bebas deteksi.
- Tanda perangkat terdeteksi: badge VIP+ tidak tampil di profil, fitur VIP+ tidak bisa diakses, atau muncul pesan Account error meski tanggal kedaluwarsa masih terlihat.
- Jika perangkat terdeteksi, ikuti langkah pemulihan di panduan aktivasi atau gunakan perangkat lain.

Garansi:
- Tidak ada garansi apabila perangkat terdeteksi oleh aplikasi Meitu.
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Meitu VIP+ account (email login).
- Supports both Android and iOS devices.
- Duration: ' || m.dur_en || '.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- iOS devices are more likely to be flagged by the Meitu app, and Android devices are not completely exempt either.
- Signs of detection: the VIP+ badge does not show on your profile, VIP+ features stay locked, or an account error appears even though an expiry date is shown.
- If your device is flagged, follow the recovery steps in the activation guide or try another device.

Warranty:
- No warranty if your device is flagged by the Meitu app.
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi Meitu dari Play Store (Android) atau App Store (iOS).
2. Buka aplikasi Meitu, buka tab Me lalu pilih masuk dengan email, dan masukkan data akun dari pesanan.

Android (bila terdeteksi):
1. Hapus data atau instal ulang aplikasi Meitu.
2. Login menggunakan data seluler (jangan Wi-Fi).
3. Jika masih belum berhasil, coba pakai aplikasi clone atau perangkat lain.

iOS (bila terdeteksi):
1. Hapus lalu instal ulang aplikasi Meitu dari App Store.
2. Aktifkan Mode Pesawat sekitar 5 detik, lalu matikan kembali.
3. Bersihkan cache aplikasi Meitu lalu login memakai akun dari pesanan.
4. Jika masih belum aktif, restart HP atau coba perangkat lain.

Catatan:
- Langkah pemulihan tidak menjamin 100% berhasil di semua perangkat, tetapi disarankan dicoba lebih dulu bila terjadi deteksi saat login.',
  admin_activation_en = '1. Install the Meitu app from Google Play Store (Android) or the App Store (iOS).
2. Open Meitu, go to the Me tab, choose email login, and enter the credentials from your order.

Android (if flagged):
1. Clear app data or reinstall the Meitu app.
2. Sign in using mobile data instead of Wi-Fi.
3. If it still fails, try an app cloner or another device.

iOS (if flagged):
1. Uninstall and reinstall the Meitu app from the App Store.
2. Turn Airplane Mode on for about 5 seconds, then turn it off.
3. Clear the Meitu app cache and sign in with the account from your order.
4. If VIP+ still does not appear, restart your phone or try another device.

Notes:
- These recovery steps are not guaranteed to work on every device, but are worth trying first if login detection occurs.',
  admin_copy_fingerprint = 'nrakf232x3',
  updated_at = datetime('now')
FROM meitu_vipplus m
WHERE pv.id = m.id
  AND pv.wr_variant_id = m.wr_vid
  AND (
    pv.label IS NOT m.label
    OR pv.admin_copy_fingerprint IS NOT 'nrakf232x3'
    OR COALESCE(pv.admin_terms, '') NOT LIKE '%Mendukung perangkat Android dan iOS%'
    OR COALESCE(pv.admin_activation, '') LIKE '%Wink%'
    OR COALESCE(pv.admin_terms_en, '') = ''
    OR COALESCE(pv.admin_activation_en, '') = ''
  );

-- 5. Zoom Pro Jaspay (#113, Akun Baru): label bersih + garansi akurat + shortlink OTP
WITH zoom_new(id, wr_vid, label, dur_id, dur_en, w_type, w_label, w_id, w_en) AS (VALUES
  (1217971, 'jaspay:zoom:mode%3Dbaru%7Cduration%3D7%7Cgaransi%3Dnone', 'Akun Baru - 7 Hari', '7 hari', '7 days', 'none', NULL,
   'Tidak ada garansi atau refund setelah aktivasi berhasil.',
   'No warranty or refund after successful activation.'),
  (1217972, 'jaspay:zoom:mode%3Dbaru%7Cduration%3D7%7Cgaransi%3Dbackfree', 'Akun Baru - 7 Hari (Garansi Backfree)', '7 hari', '7 days', 'custom', 'Garansi Backfree',
   'Garansi backfree selama masa aktif bila akun kembali ke versi gratis (tidak mencakup akun terblokir akibat salah password berulang atau pelanggaran).',
   'Backfree warranty during the active period if the account reverts to the free plan (does not cover accounts locked due to repeated wrong passwords or violations).'),
  (1217973, 'jaspay:zoom:mode%3Dbaru%7Cduration%3D14%7Cgaransi%3Dnone', 'Akun Baru - 14 Hari', '14 hari', '14 days', 'none', NULL,
   'Tidak ada garansi atau refund setelah aktivasi berhasil.',
   'No warranty or refund after successful activation.'),
  (1217974, 'jaspay:zoom:mode%3Dbaru%7Cduration%3D14%7Cgaransi%3Dbackfree', 'Akun Baru - 14 Hari (Garansi Backfree)', '14 hari', '14 days', 'custom', 'Garansi Backfree',
   'Garansi backfree selama masa aktif bila akun kembali ke versi gratis (tidak mencakup akun terblokir akibat salah password berulang atau pelanggaran).',
   'Backfree warranty during the active period if the account reverts to the free plan (does not cover accounts locked due to repeated wrong passwords or violations).')
)
UPDATE product_variants AS pv
SET
  label = z.label,
  warranty_type = z.w_type,
  warranty_label = z.w_label,
  admin_terms = 'Detail paket:
- Akun Zoom Pro baru yang sudah aktif (email dan password dari pesanan).
- Kapasitas rapat hingga 100 peserta tanpa batas 40 menit.
- Durasi ' || z.dur_id || '.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Jangan salah memasukkan password sampai 5 kali; akun yang terblokir akibat kesalahan input tidak dapat digaransikan.

Garansi:
- ' || z.w_id,
  admin_terms_en = 'Package details:
- Ready-to-use active Zoom Pro account (email and password from your order).
- Supports up to 100 meeting participants without the 40-minute limit.
- Duration: ' || z.dur_en || '.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Do not enter the wrong password 5 times; accounts locked due to wrong input are not covered by warranty.

Warranty:
- ' || z.w_en,
  admin_activation = '1. Buka aplikasi atau website Zoom lalu login menggunakan email dan password dari pesanan.
2. Jika diminta verifikasi, pilih verifikasi lewat One-Time Passcode (OTP).
3. Buka kotak masuk OTP di axvara.tech/go/otp-aksesemail untuk mengambil kode verifikasi.
4. Masukkan kode OTP tersebut dan akun Zoom Pro siap digunakan.',
  admin_activation_en = '1. Open the Zoom app or website and sign in using the email and password from your order.
2. When prompted for verification, choose verification via One-Time Passcode (OTP).
3. Open the OTP inbox at axvara.tech/go/otp-aksesemail to retrieve the verification code.
4. Enter the OTP code and your Zoom Pro account is ready to use.',
  admin_copy_fingerprint = '14hs4xbfrhc',
  updated_at = datetime('now')
FROM zoom_new z
WHERE pv.id = z.id
  AND pv.wr_variant_id = z.wr_vid
  AND (
    pv.label IS NOT z.label
    OR pv.warranty_type IS NOT z.w_type
    OR pv.warranty_label IS NOT z.w_label
    OR pv.admin_copy_fingerprint IS NOT '14hs4xbfrhc'
    OR COALESCE(pv.admin_terms_en, '') = ''
    OR COALESCE(pv.admin_activation_en, '') = ''
  );

-- Rapikan nama slot Zoom Pro (hilangkan '(None)' pada slot Grup #27)
UPDATE product_group_slots
SET name = CASE id WHEN 36 THEN 'Akun Baru 7 Hari' WHEN 37 THEN 'Akun Baru 14 Hari' ELSE name END
WHERE group_id = 27
  AND id IN (36, 37)
  AND name IN ('Akun Baru 7 Hari (None)', 'Akun Baru 14 Hari (None)');

-- 6. Deskripsi induk Wink (#84/#115), Meitu (#95/#114), Zoom (#113), Express VPN (#121), BeautyPlus (#122)
UPDATE products
SET
  admin_description_override = 'Wink VIP untuk edit dan mempercantik video dengan AI: perbaiki kualitas video, retouch wajah, dan efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari, 14 hari, hingga 1 bulan
- Detail garansi dan ketentuan pemakaian mengikuti varian yang dipilih',
  description_en = 'Wink VIP for AI video editing and enhancement: improve video quality, retouch faces, and use premium effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day, 14-day, and 1-month duration options
- Warranty and usage terms follow the selected variant',
  updated_at = datetime('now')
WHERE id = 84
  AND slug = 'wink-sk'
  AND (
    admin_description_override IS NOT 'Wink VIP untuk edit dan mempercantik video dengan AI: perbaiki kualitas video, retouch wajah, dan efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari, 14 hari, hingga 1 bulan
- Detail garansi dan ketentuan pemakaian mengikuti varian yang dipilih'
    OR description_en IS NOT 'Wink VIP for AI video editing and enhancement: improve video quality, retouch faces, and use premium effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day, 14-day, and 1-month duration options
- Warranty and usage terms follow the selected variant'
  );

UPDATE products
SET
  description = 'Wink VIP untuk edit dan mempercantik video dengan AI: perbaiki kualitas video, retouch wajah, dan efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari dan 14 hari',
  admin_description_override = 'Wink VIP untuk edit dan mempercantik video dengan AI: perbaiki kualitas video, retouch wajah, dan efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari dan 14 hari',
  description_en = 'Wink VIP for AI video editing and enhancement: improve video quality, retouch faces, and use premium effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day and 14-day duration options',
  updated_at = datetime('now')
WHERE id = 115
  AND slug = 'wink-vip'
  AND (
    description LIKE '%Android aja%'
    OR admin_description_override LIKE '%Android aja%'
    OR description_en LIKE '%Signs of detection%'
  );

UPDATE products
SET
  admin_description_override = 'Meitu VIP untuk edit foto dan retouch wajah dengan AI, filter, serta efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari, 14 hari, hingga 1 bulan
- Detail garansi dan ketentuan pemakaian mengikuti varian yang dipilih',
  description_en = 'Meitu VIP for AI photo editing and face retouching with premium filters and effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day, 14-day, and 1-month duration options
- Warranty and usage terms follow the selected variant',
  updated_at = datetime('now')
WHERE id = 95
  AND slug = 'meitu-sk'
  AND (
    admin_description_override IS NOT 'Meitu VIP untuk edit foto dan retouch wajah dengan AI, filter, serta efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari, 14 hari, hingga 1 bulan
- Detail garansi dan ketentuan pemakaian mengikuti varian yang dipilih'
    OR description_en IS NOT 'Meitu VIP for AI photo editing and face retouching with premium filters and effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day, 14-day, and 1-month duration options
- Warranty and usage terms follow the selected variant'
  );

UPDATE products
SET
  description = 'Meitu VIP untuk edit foto dan retouch wajah dengan AI, filter, serta efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari dan 14 hari',
  admin_description_override = 'Meitu VIP untuk edit foto dan retouch wajah dengan AI, filter, serta efek premium.
- Tersedia paket VIP (Android) dan VIP+ (Android & iOS)
- Pilihan durasi 7 hari dan 14 hari',
  description_en = 'Meitu VIP for AI photo editing and face retouching with premium filters and effects.
- Available in VIP (Android) and VIP+ (Android & iOS) plans
- 7-day and 14-day duration options',
  updated_at = datetime('now')
WHERE id = 114
  AND slug = 'meitu-vip'
  AND (
    description LIKE '%Android aja%'
    OR admin_description_override LIKE '%Android aja%'
    OR description_en LIKE '%Signs of detection%'
  );

UPDATE products
SET
  description = 'Zoom Pro untuk meeting tanpa batas 40 menit dengan kapasitas hingga 100 peserta.
- Akun siap pakai, langsung login
- Pilihan durasi 7 hari dan 14 hari',
  description_en = 'Zoom Pro for meetings without the 40-minute limit for up to 100 participants.
- Ready-to-use account, log in right away
- 7-day and 14-day duration options',
  updated_at = datetime('now')
WHERE id = 113
  AND slug = 'zoom-pro'
  AND description LIKE '%Kamu menerima akun Zoom%';

UPDATE products
SET
  description = 'ExpressVPN untuk koneksi internet cepat, terenkripsi, dan privat di hingga 5 perangkat.
- Aktivasi melalui website dan aplikasi resmi
- Mendukung hingga 5 perangkat',
  description_en = 'ExpressVPN for fast, encrypted, and private internet access on up to 5 devices.
- Activate via the official website and app
- Supports up to 5 devices',
  updated_at = datetime('now')
WHERE id = 121
  AND slug = 'express-vpn-wr'
  AND description LIKE '%Mendapatkan akun, password dan key%';

UPDATE products
SET
  description = 'BeautyPlus Premium untuk edit foto dan selfie dengan filter, retouch AI, dan efek premium.
- Akun baru khusus, login tanpa password lewat kode email
- Termasuk akses kotak masuk email
- Durasi 7 hari',
  updated_at = datetime('now')
WHERE id = 122
  AND slug = 'beautyplus'
  AND description LIKE '%Mendapatkan aku:%';

-- 7. BeautyPlus (#122 & #51970): normalisasi label 12953 & kurasi aktivasi SK-15753 (#1302761)
UPDATE product_variants
SET label = '7 Hari', updated_at = datetime('now')
WHERE id = 12953
  AND wr_variant_id = 'jaspay:beautyplus:duration%3D7'
  AND label IS NOT '7 Hari';

UPDATE product_variants
SET
  admin_activation = '1. Pasang aplikasi BeautyPlus di HP atau perangkatmu.
2. Pilih masuk menggunakan email, lalu masukkan email akun dari pesanan.
3. Jika diminta kode verifikasi OTP, buka axvara.tech/go/mail-maildropy lalu masukkan email akun untuk membaca kode masuk.
4. Masukkan kode OTP ke aplikasi BeautyPlus dan fitur Premium siap digunakan.',
  admin_activation_en = '1. Install the BeautyPlus app on your phone or device.
2. Choose email sign-in and enter the account email from your order.
3. If an OTP verification code is requested, open axvara.tech/go/mail-maildropy and enter the account email to read the code.
4. Enter the OTP code in BeautyPlus and Premium features are ready to use.',
  admin_copy_fingerprint = '2fkik6qqlyy',
  updated_at = datetime('now')
WHERE id = 1302761
  AND sk_variant_id = '15753'
  AND (
    COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
    OR admin_copy_fingerprint IS NOT '2fkik6qqlyy'
  );

-- 8. Crunchyroll Jaspay (#30, vid=5637): hapus kalimat "Kirim password yang kamu mau"
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Crunchyroll paket Mega Fan siap pakai.
- Email dan password akun dibuat otomatis oleh sistem setelah pembayaran terverifikasi.
- Durasi 7 hari.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Crunchyroll Mega Fan account.
- Account email and password are generated automatically after payment verification.
- 7-day duration.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Buka crunchyroll.com atau aplikasi Crunchyroll.
2. Pilih Log In lalu masukkan email dan password dari pesanan.
3. Pastikan status Mega Fan aktif di menu profil, lalu mulai menonton.',
  admin_activation_en = '1. Open crunchyroll.com or the Crunchyroll app.
2. Choose Log In and enter the email and password from your order.
3. Confirm Mega Fan status on your profile and start watching.',
  admin_copy_fingerprint = '8ncv09ukmb',
  updated_at = datetime('now')
WHERE id = 5637
  AND wr_variant_id = 'jaspay:crunchyroll:'
  AND (
    admin_copy_fingerprint IS NOT '8ncv09ukmb'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 9. Surfshark VPN Jaspay (#36, vid=5652): hapus kalimat "password pilihanmu"
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun private Surfshark VPN siap pakai (email dan password dibuat otomatis oleh sistem).
- Durasi 7 hari.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use private Surfshark VPN account (email and password generated automatically by the system).
- 7-day duration.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi Surfshark VPN atau buka situs resminya.
2. Login menggunakan email dan password dari pesanan.
3. Pilih lokasi server dan mulai terhubung.',
  admin_activation_en = '1. Install the Surfshark VPN app or open its official website.
2. Sign in with the email and password from your order.
3. Pick a server location and connect.',
  admin_copy_fingerprint = '25dbk3e3tuh',
  updated_at = datetime('now')
WHERE id = 5652
  AND wr_variant_id = 'jaspay:surfshark:'
  AND (
    admin_copy_fingerprint IS NOT '25dbk3e3tuh'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 10. Express VPN Jaspay (#121, vid=5641)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Mendapatkan akun ExpressVPN beserta password dan activation/license key.
- Durasi 3 hari.
- Aktivasi melalui website dan aplikasi resmi ExpressVPN.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal digunakan di 5 perangkat.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Includes ExpressVPN account credentials along with password and activation/license key.
- 3-day duration.
- Activate via the official ExpressVPN website and app.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use on up to 5 devices at most.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi resmi ExpressVPN atau buka expressvpn.com.
2. Masuk menggunakan email dan password/activation code yang diterima di pesanan.
3. Pilih server VPN dan mulai terhubung (maksimal 5 perangkat).',
  admin_activation_en = '1. Install the official ExpressVPN app or open expressvpn.com.
2. Sign in with the email and password/activation code from your order.
3. Select a VPN server and connect (up to 5 devices).',
  admin_copy_fingerprint = '1zbhtndtrw0',
  updated_at = datetime('now')
WHERE id = 5641
  AND wr_variant_id = 'jaspay:expressvpn:'
  AND (
    admin_copy_fingerprint IS NOT '1zbhtndtrw0'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 11. HMA VPN Jaspay (#19, vid=5642)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Berupa kode lisensi (license key) HMA VPN, bukan akun email.
- Durasi 30 hari.
- Hanya untuk perangkat Windows dan Android.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; kode lisensi tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal digunakan di 5 perangkat.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- HMA VPN license key (not an email account).
- 30-day duration.
- For Windows and Android devices only.

Process & delivery:
- Processed automatically after payment confirmation; the license key appears on the Track Order page and in your email.

Usage rules:
- Use on up to 5 devices at most.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi HMA VPN di Windows atau Android.
2. Buka aplikasi lalu pilih "Already purchased?" / "Enter activation code".
3. Masukkan kode lisensi dari pesanan untuk mengaktifkan paket.',
  admin_activation_en = '1. Install the HMA VPN app on Windows or Android.
2. Open the app and select "Already purchased?" / "Enter activation code".
3. Enter the license code from your order to activate your plan.',
  admin_copy_fingerprint = '18hzjzm91bv',
  updated_at = datetime('now')
WHERE id = 5642
  AND wr_variant_id = 'jaspay:hma:'
  AND (
    admin_copy_fingerprint IS NOT '18hzjzm91bv'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 12. PicsArt Pro (#24: live Jaspay vid=5646 & WR vid=50 — hapus "silahkan ke halaman Jaspay")
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun PicsArt Pro siap pakai (email dan password).
- Durasi 7 hari.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use PicsArt Pro account (email and password).
- 7-day duration.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Pasang aplikasi PicsArt atau buka picsart.com.
2. Pilih Sign In lalu masukkan email dan password dari pesanan.
3. Selesai, fitur PicsArt Pro siap dipakai.',
  admin_activation_en = '1. Install the PicsArt app or open picsart.com.
2. Choose Sign In and enter the email and password from your order.
3. Done, PicsArt Pro features are ready to use.',
  admin_copy_fingerprint = '1g2tjvorks2',
  updated_at = datetime('now')
WHERE id = 5646
  AND wr_variant_id = 'jaspay:picsart:'
  AND (
    admin_copy_fingerprint IS NOT '1g2tjvorks2'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun PicsArt Member Pro siap pakai dengan akses fitur Pro.
- Durasi 7 hari.

Proses & pengiriman:
- Diproses setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Garansi:
- Garansi 5 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Ready-to-use PicsArt Member Pro account with Pro features unlocked.
- 7-day duration.

Process & delivery:
- Processed after payment confirmation; account details appear on the Track Order page and in your email.

Warranty:
- 5-day warranty while usage rules are followed.',
  admin_activation = '1. Pasang aplikasi PicsArt atau buka picsart.com.
2. Pilih Sign In lalu masukkan email dan password dari pesanan.
3. Selesai, fitur PicsArt Pro siap dipakai.',
  admin_activation_en = '1. Install the PicsArt app or open picsart.com.
2. Choose Sign In and enter the email and password from your order.
3. Done, PicsArt Pro features are ready to use.',
  admin_copy_fingerprint = '19fnkl31qg0',
  updated_at = datetime('now')
WHERE id = 50
  AND wr_variant_id = 'c5148e6f-12ef-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '19fnkl31qg0'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 13. Scribd (#18: live WR vid=39 hapus "silahkan ke halaman Jaspay", live Jaspay vid=5648)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Scribd Premium siap pakai.
- Durasi 30 hari.

Proses & pengiriman:
- Dibuat setelah pesanan masuk (made by order, antre sesuai urutan).

Aturan pakai:
- Maksimal login di 2 perangkat.
- Dilarang mengubah email, password, atau pengaturan pembayaran.

Garansi:
- Garansi 20 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Ready-to-use Scribd Premium account.
- 30-day duration.

Process & delivery:
- Made to order after payment confirmation (processed in queue order).

Usage rules:
- Log in on up to 2 devices at most.
- Do not change the email, password, or billing settings.

Warranty:
- 20-day warranty while usage rules are followed.',
  admin_activation = '1. Buka scribd.com atau pasang aplikasi Scribd.
2. Login menggunakan email dan password dari pesanan.
3. Selesai, akses ebook, audiobook, dan dokumen siap digunakan.',
  admin_activation_en = '1. Open scribd.com or install the Scribd app.
2. Sign in with the email and password from your order.
3. Done, unlimited ebooks, audiobooks, and documents are ready to use.',
  admin_copy_fingerprint = '1ye9iemd1kd',
  updated_at = datetime('now')
WHERE id = 39
  AND wr_variant_id = '7271e8a3-133e-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1ye9iemd1kd'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Scribd Premium siap pakai (email dan password).
- Durasi 30 hari.

Proses & pengiriman:
- Diproses otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal login di 2 perangkat.

Garansi:
- Tidak ada garansi atau refund setelah aktivasi berhasil.',
  admin_terms_en = 'Package details:
- Ready-to-use Scribd Premium account (email and password).
- 30-day duration.

Process & delivery:
- Processed automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on up to 2 devices at most.

Warranty:
- No warranty or refund after successful activation.',
  admin_activation = '1. Buka scribd.com atau pasang aplikasi Scribd.
2. Login menggunakan email dan password dari pesanan.
3. Selesai, akses penuh Scribd siap digunakan.',
  admin_activation_en = '1. Open scribd.com or install the Scribd app.
2. Sign in with the email and password from your order.
3. Done, full Scribd access is ready to use.',
  admin_copy_fingerprint = '1frzk31qo9p',
  updated_at = datetime('now')
WHERE id = 5648
  AND wr_variant_id = 'jaspay:scribd:'
  AND (
    admin_copy_fingerprint IS NOT '1frzk31qo9p'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 14. iLovePDF (#32, live WR vid=63): perbaiki typo label 'Private 30 Hari' -> 'Private 300 Hari'
UPDATE product_variants
SET
  label = 'Private 300 Hari',
  admin_terms = 'Detail paket:
- Akun private iLovePDF Premium siap pakai.
- Termasuk 2.000 kredit/bulan dengan durasi 10 bulan+ (300 hari).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal login di 3 perangkat; khusus iOS hanya 1 perangkat.
- Login memakai email dan kata sandi (bukan tombol Google).

Garansi:
- Garansi 60 hari selama aturan pemakaian dipatuhi.',
  admin_terms_en = 'Package details:
- Ready-to-use private iLovePDF Premium account.
- Includes 2,000 credits/month with a 10-month+ (300-day) duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on up to 3 devices at most (1 device only on iOS).
- Sign in using email and password (not Google sign-in).

Warranty:
- 60-day warranty while usage rules are followed.',
  admin_activation_en = '1. Open ilovepdf.com or the iLovePDF app.
2. Choose email sign-in (not Google).
3. Enter the email and password from your order.
4. Done, Premium features are ready to use.',
  admin_copy_fingerprint = 'uwu21v5ya7',
  updated_at = datetime('now')
WHERE id = 63
  AND wr_variant_id = 'a7f7588a-1340-11f1-bf18-bc241112a182'
  AND (
    label IS NOT 'Private 300 Hari'
    OR admin_copy_fingerprint IS NOT 'uwu21v5ya7'
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 15. Vidio (#13: live WR vid=29 & sold-out vid=28 — hapus "Tanyakan stok ke admin" & "NOGAR")
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Vidio Platinum khusus perangkat mobile (HP dan tablet).
- Durasi 28 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Batas tontonan (screen limit) 1 perangkat.
- Simpan bukti screenshot login berhasil maksimal 2 jam setelah akun diterima.
- Boleh mengganti email dan password untuk keamanan, tetapi jangan mengganti nomor HP yang tertaut di akun agar klaim garansi tetap berlaku.

Garansi:
- Garansi 25 hari untuk kendala banned dan backfree (kembali ke versi gratis).
- Tidak berlaku untuk akun terblokir/disable akibat login melebihi batas perangkat, lupa password, atau kelalaian pengguna.',
  admin_terms_en = 'Package details:
- Vidio Platinum account for mobile devices (phone and tablet).
- 28-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- 1-device screen limit.
- Keep a screenshot of your successful login within 2 hours of receiving the account.
- You may update the email and password for security, but do not change the linked phone number so warranty claims remain eligible.

Warranty:
- 25-day warranty covering banned or backfree (reverted to free) issues.
- Does not cover disabled accounts from exceeding device limits, forgotten passwords, or user negligence.',
  admin_activation = '1. Buka aplikasi Vidio di HP atau tablet.
2. Login menggunakan email dan password dari pesanan.
3. Cek status Platinum Mobile lalu simpan tangkapan layar (screenshot) login berhasil dalam 2 jam pertama.
4. Selesai, layanan Vidio siap digunakan.',
  admin_activation_en = '1. Open the Vidio app on your phone or tablet.
2. Sign in with the email and password from your order.
3. Verify the Platinum Mobile plan and keep a login screenshot within the first 2 hours.
4. Done, Vidio is ready to watch.',
  admin_copy_fingerprint = '1agtp3m2ib2',
  updated_at = datetime('now')
WHERE id = 29
  AND wr_variant_id = 'fa3b85a8-1339-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1agtp3m2ib2'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Vidio Platinum khusus perangkat TV.
- Durasi 240 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal login di 2 perangkat.
- Dilarang mengubah email, password, atau pengaturan pembayaran.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Vidio Platinum account for TV devices only.
- 240-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on up to 2 devices at most.
- Do not change the email, password, or billing settings.

Warranty:
- No warranty.',
  admin_activation = '1. Buka aplikasi Vidio di Smart TV.
2. Login menggunakan email dan password dari pesanan.
3. Pastikan status paket Platinum aktif, lalu mulai menonton.',
  admin_activation_en = '1. Open the Vidio app on your Smart TV.
2. Sign in with the email and password from your order.
3. Confirm the Platinum plan is active and start watching.',
  admin_copy_fingerprint = '1akbvui2863',
  updated_at = datetime('now')
WHERE id = 28
  AND wr_variant_id = '42223d86-133a-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1akbvui2863'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 16. CapCut (#5: live WR vid=89 & sold-out WR vid=308)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun CapCut Member Pro siap pakai (pembayaran legal).
- Durasi langsung 1 bulan (29 hari, bukan sistem perpanjangan).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perbarui aplikasi CapCut ke versi terbaru sebelum login untuk menghindari pesan email tidak terdaftar.
- Login menggunakan email dan password (bukan tombol Google).
- Maksimal login di 2 perangkat; untuk login di PC/laptop, login dulu di HP lalu pindai kode QR.
- Jangan sering login-logout dan dilarang membagikan atau menjual ulang akses sharing.

Garansi:
- Garansi 25 hari khusus untuk kendala backfree (akun kembali ke versi gratis).
- Tidak berlaku untuk limit perangkat (maximum login), akun terkunci (lock), atau suspend akibat melebihi batas login.',
  admin_terms_en = 'Package details:
- Ready-to-use CapCut Member Pro account (legitimate billing).
- Full 1-month duration (29 days, no renewal needed).

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Update the CapCut app to the latest version before signing in to avoid "email not registered" errors.
- Sign in with email and password (not Google sign-in).
- Maximum 2 devices; to use on PC/laptop, sign in on your phone first and scan the QR code.
- Avoid frequent sign-in/sign-out and do not share or resell access.

Warranty:
- 25-day warranty covering backfree (account reverts to free plan) only.
- Does not cover maximum-login limits, locked accounts, or suspensions from exceeding device limits.',
  admin_activation = '1. Perbarui aplikasi CapCut ke versi terbaru.
2. Pilih masuk dengan Email (bukan Google), lalu masukkan email dan password dari pesanan.
3. Untuk login di PC/laptop, login terlebih dahulu di HP lalu pindai kode QR dari aplikasi PC.
4. Selesai, fitur CapCut Pro siap dipakai.',
  admin_activation_en = '1. Update the CapCut app to the latest version.
2. Choose Email login (not Google) and enter the email and password from your order.
3. To sign in on PC/laptop, sign in on your phone first and scan the QR code from the desktop app.
4. Done, CapCut Pro features are ready to use.',
  admin_copy_fingerprint = '1t7vacmx37o',
  updated_at = datetime('now')
WHERE id = 89
  AND wr_variant_id = 'e6a8e71a-0448-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1t7vacmx37o'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun CapCut Pro Individual siap pakai (pembayaran legal) dengan kuota 500 kredit AI.
- Durasi langsung 1 bulan (28 hari, bukan sistem perpanjangan).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Perbarui aplikasi CapCut ke versi terbaru sebelum login untuk menghindari pesan email tidak terdaftar.
- Login menggunakan email dan password (bukan tombol Google).
- Maksimal login di 1 perangkat (untuk login di PC/laptop, pindai QR dari HP).
- Jangan sering login-logout dan dilarang membagikan atau menjual ulang akses sharing.

Garansi:
- Garansi 20 hari khusus untuk kendala backfree (akun kembali ke versi gratis).
- Tidak berlaku untuk limit perangkat (maximum login), akun terkunci (lock), atau suspend.',
  admin_terms_en = 'Package details:
- Ready-to-use CapCut Pro Individual account (legitimate billing) with 500 AI credits.
- Full 1-month duration (28 days, no renewal needed).

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Update the CapCut app to the latest version before signing in to avoid "email not registered" errors.
- Sign in with email and password (not Google sign-in).
- Maximum 1 device (scan QR from your phone if signing in on PC/laptop).
- Avoid frequent sign-in/sign-out and do not share or resell access.

Warranty:
- 20-day warranty covering backfree (account reverts to free plan) only.
- Does not cover maximum-login limits, locked accounts, or suspensions.',
  admin_activation = '1. Perbarui aplikasi CapCut ke versi terbaru.
2. Pilih masuk dengan Email (bukan Google), lalu masukkan email dan password dari pesanan.
3. Cek status Pro Individual serta kuota 500 kredit AI, lalu mulai mengedit.',
  admin_activation_en = '1. Update the CapCut app to the latest version.
2. Choose Email login (not Google) and enter the email and password from your order.
3. Verify your Pro Individual plan and 500 AI credits, then start editing.',
  admin_copy_fingerprint = '2avbv3g4f06',
  updated_at = datetime('now')
WHERE id = 308
  AND wr_variant_id = '02f91b6b-0449-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '2avbv3g4f06'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 17. Prime Video (#16: live WR vid=36, 242, 2763403)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Prime Video siap pakai untuk semua perangkat (all device).
- Durasi 30 hari.
- Tidak termasuk film sewa/rental berbayar.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Maksimal login di 2 perangkat.
- Dilarang mengubah email, password, atau pengaturan pembayaran.

Garansi:
- Garansi 25 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Ready-to-use Prime Video account for all devices.
- 30-day duration.
- Paid movie rentals are not included.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on up to 2 devices at most.
- Do not change the email, password, or billing settings.

Warranty:
- 25-day warranty while usage rules are followed.',
  admin_activation = '1. Buka primevideo.com atau aplikasi Prime Video.
2. Login menggunakan email dan password dari pesanan.
3. Selesai, Prime Video siap ditonton.',
  admin_activation_en = '1. Open primevideo.com or the Prime Video app.
2. Sign in with the email and password from your order.
3. Done, Prime Video is ready to watch.',
  admin_copy_fingerprint = '2crbdwbgjm5',
  updated_at = datetime('now')
WHERE id = 36
  AND wr_variant_id = '8b74d5a2-1342-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '2crbdwbgjm5'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Prime Video full durasi 5–6 bulan (bukan sistem perpanjangan), mendukung semua perangkat.
- Tidak termasuk film sewa/rental berbayar.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Dilarang mengubah email, password, atau pengaturan pembayaran.

Garansi:
- Garansi 2 bulan (60 hari) untuk kendala backfree, akun dinonaktifkan, atau terkunci.',
  admin_terms_en = 'Package details:
- Full-duration Prime Video account active for 5–6 months (no renewal needed), supported on all devices.
- Paid movie rentals are not included.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Do not change the email, password, or billing settings.

Warranty:
- 2-month (60-day) warranty covering backfree, disabled, or locked account issues.',
  admin_activation = '1. Buka primevideo.com atau aplikasi Prime Video.
2. Login menggunakan email dan password dari pesanan.
3. Selesai, Prime Video siap ditonton.',
  admin_activation_en = '1. Open primevideo.com or the Prime Video app.
2. Sign in with the email and password from your order.
3. Done, Prime Video is ready to watch.',
  admin_copy_fingerprint = '2gnu96luu70',
  updated_at = datetime('now')
WHERE id = 242
  AND wr_variant_id = 'd8cc80dc-cb2a-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT '2gnu96luu70'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Prime Video sharing 3 pengguna (anti limit), siap pakai.
- Durasi 5–6 bulan.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Gunakan sesuai profil masing-masing dan dilarang mengubah email, password, atau pembayaran.

Garansi:
- Garansi 1 bulan (30 hari) sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Ready-to-use Prime Video 3-user sharing account (anti-limit).
- 5–6 month duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use your assigned profile only and do not change the email, password, or billing settings.

Warranty:
- 1-month (30-day) warranty while usage rules are followed.',
  admin_activation = '1. Buka primevideo.com atau aplikasi Prime Video.
2. Login menggunakan email dan password dari pesanan.
3. Pilih profil lalu mulai menonton.',
  admin_activation_en = '1. Open primevideo.com or the Prime Video app.
2. Sign in with the email and password from your order.
3. Select a profile and start watching.',
  admin_copy_fingerprint = 'bz16xdknkt',
  updated_at = datetime('now')
WHERE id = 2763403
  AND wr_variant_id = '95b57d95-ef3e-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT 'bz16xdknkt'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 18. Canva Head Edu Lifetime (#57, live WR vid=98): hapus kalimat reseller "Jual 1 slot 5k x 500 = auto cuan"
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Canva Education Head dengan kapasitas mengundang hingga 500 anggota tim/kelas.
- Durasi lifetime (selama layanan kelas/akun tetap aktif).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Gunakan akun secara wajar sesuai ketentuan Canva Education.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Canva Education Head account capable of inviting up to 500 team/class members.
- Lifetime duration (for as long as the class/account remains active).

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use the account responsibly in accordance with Canva Education terms.

Warranty:
- No warranty.',
  admin_activation = '1. Buka canva.com atau aplikasi Canva.
2. Login menggunakan email dan password dari pesanan.
3. Buka menu Tim/Kelas untuk mulai mengundang anggota.',
  admin_activation_en = '1. Open canva.com or the Canva app.
2. Sign in with the email and password from your order.
3. Open the Team/Class menu to start inviting members.',
  admin_copy_fingerprint = '1h09kazjhea',
  updated_at = datetime('now')
WHERE id = 98
  AND wr_variant_id = 'd6eeb5d4-044a-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1h09kazjhea'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 19. Muse AI WR (#51991: live vid=2356764 & sold-out vid=2357049)
WITH muse_wr(id, wr_vid, quota_id, quota_en, fp) AS (VALUES
  (2356764, 'c4d2b319-edb0-11f1-af43-fa163e9e64f4', '1 miliar token (1B)', '1 billion tokens (1B)', 'du7zr83qh1'),
  (2357049, '113487fe-edb1-11f1-af43-fa163e9e64f4', '6 miliar token (6B)', '6 billion tokens (6B)', 'avwftweirl')
)
UPDATE product_variants AS pv
SET
  duration_label = 'Lifetime',
  admin_terms = 'Detail paket:
- Akun Muse AI siap pakai dengan kuota awal ' || m.quota_id || '.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Wajib menggunakan VPN lokasi Amerika Serikat (USA) saat login dan selama pemakaian untuk menghindari akun terputus (disconnect).
- Segera periksa saldo token setelah akun diterima; kendala kuota tidak sesuai atau gagal login wajib dilaporkan maksimal 1 jam sejak pesanan dikirim.
- Disarankan mengganti email akun ke email pribadimu setelah berhasil login.

Garansi:
- Tanpa garansi lanjutan setelah akun berhasil dicek dan digunakan.',
  admin_terms_en = 'Package details:
- Ready-to-use Muse AI account with an initial quota of ' || m.quota_en || '.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use a United States (USA) VPN while signing in and using the account to prevent disconnections.
- Check the token balance right after delivery; report any quota mismatch or login failure within 1 hour of delivery.
- We recommend updating the account email to your own personal email after signing in.

Warranty:
- No ongoing warranty once the account is verified and in use.',
  admin_activation = '1. Aktifkan VPN lokasi USA terlebih dahulu.
2. Buka muse.ai lalu pilih masuk dengan email.
3. Masukkan email dan password dari pesanan (bila diminta OTP, cek link kotak masuk OTP yang disertakan).
4. Setelah berhasil masuk, cek saldo token dan disarankan mengganti email akun ke email pribadi.',
  admin_activation_en = '1. Connect to a USA VPN first.
2. Open muse.ai and choose email login.
3. Enter the email and password from your order (if an OTP is requested, check the provided OTP mailbox link).
4. Once signed in, verify your token balance and optionally switch the account email to your own.',
  admin_copy_fingerprint = m.fp,
  updated_at = datetime('now')
FROM muse_wr m
WHERE pv.id = m.id
  AND pv.wr_variant_id = m.wr_vid
  AND (
    pv.duration_label IS NOT 'Lifetime'
    OR pv.admin_copy_fingerprint IS NOT m.fp
    OR COALESCE(trim(pv.admin_terms), '') = ''
    OR COALESCE(trim(pv.admin_terms_en), '') = ''
    OR COALESCE(trim(pv.admin_activation), '') = ''
    OR COALESCE(trim(pv.admin_activation_en), '') = ''
  );

-- 20. Google AI / Gemini (#58 WR & #96 SK)
-- 20a. WR Pro Member 60 Hari (live vid=94)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Undangan (invite) Google AI / Gemini Pro ke email pribadimu dalam paket Family sharing.
- Durasi minimal 2 bulan+ (estimasi 60 hari).
- Termasuk akses Flow, Antigravity, NotebookLM, dan penyimpanan Google One 5 TB bersama (data tiap anggota tetap privat).

Proses & pengiriman:
- Proses undangan dilakukan manual setelah pembayaran terkonfirmasi.

Aturan pakai:
- Pastikan email belum tergabung di Google Family lain; bila pernah bergabung, keluar terlebih dahulu atau gunakan email berbeda.
- Kuota kredit AI dan kapasitas penyimpanan digunakan bersama antar anggota.
- Segera manfaatkan setelah aktif karena layanan berisiko terkena pembatasan sewaktu-waktu.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Google AI / Gemini Pro Family plan invitation sent to your own email.
- Active for at least 2 months+ (estimated 60 days).
- Includes Flow, Antigravity, NotebookLM, and shared 5 TB Google One storage (each member''s files stay private).

Process & delivery:
- Invitations are sent manually after payment confirmation.

Usage rules:
- Make sure your email is not currently in another Google Family group; leave first or use another email if needed.
- AI credits and cloud storage are shared across family members.
- Start using right away as family plans carry a risk of restriction at any time.

Warranty:
- No warranty.',
  admin_activation = '1. Pastikan email Google yang kamu kirim tidak sedang tergabung di Google Family lain.
2. Tunggu undangan Family masuk ke kotak masuk emailmu setelah pesanan diproses.
3. Buka email undangan lalu klik Gabung Keluarga (Join Family).
4. Selesai, akses Gemini Pro dan fitur Google One aktif di akunmu.',
  admin_activation_en = '1. Ensure your Google email is not currently part of another Google Family group.
2. Wait for the Family invitation email once your order is processed.
3. Open the email and click Join Family.
4. Done, Gemini Pro and Google One benefits are active on your account.',
  admin_copy_fingerprint = '188b3don064',
  updated_at = datetime('now')
WHERE id = 94
  AND wr_variant_id = '1da6f384-12ea-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '188b3don064'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 20b. WR Pro Member 510 Hari (vid=95)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Undangan (invite) Google AI / Gemini Pro ke email pribadimu dalam paket Family sharing.
- Durasi 17–18 bulan (sekitar 510 hari).
- Termasuk akses Flow, Antigravity, NotebookLM, dan penyimpanan Google One 5 TB bersama (data tiap anggota tetap privat).

Proses & pengiriman:
- Proses undangan dilakukan bertahap pada sore hingga malam hari.

Aturan pakai:
- Pastikan email belum tergabung di Google Family lain; bila pernah bergabung, keluar terlebih dahulu atau gunakan email berbeda.
- Kuota kredit AI dan kapasitas penyimpanan digunakan bersama antar anggota.

Garansi:
- Garansi 30 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Google AI / Gemini Pro Family plan invitation sent to your own email.
- 17–18 month duration (approx. 510 days).
- Includes Flow, Antigravity, NotebookLM, and shared 5 TB Google One storage (each member''s files stay private).

Process & delivery:
- Invitations are sent in batches during afternoon to evening hours.

Usage rules:
- Make sure your email is not currently in another Google Family group; leave first or use another email if needed.
- AI credits and cloud storage are shared across family members.

Warranty:
- 30-day warranty while usage rules are followed.',
  admin_activation = '1. Pastikan email Google yang kamu kirim tidak sedang tergabung di Google Family lain.
2. Tunggu undangan Family masuk ke kotak masuk emailmu (diproses sore–malam).
3. Buka email undangan lalu klik Gabung Keluarga (Join Family).
4. Selesai, akses Gemini Pro aktif di akunmu.',
  admin_activation_en = '1. Ensure your Google email is not currently part of another Google Family group.
2. Wait for the Family invitation email (processed afternoon to evening).
3. Open the email and click Join Family.
4. Done, Gemini Pro is active on your account.',
  admin_copy_fingerprint = '1rhm56p217f',
  updated_at = datetime('now')
WHERE id = 95
  AND wr_variant_id = 'd5469aa6-5a9f-11f1-94d1-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1rhm56p217f'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 20c. WR Head 510 Hari (vid=96): perbaiki typo & sinkronkan durasi 17–18 bulan + diamkan 7 hari
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Google Family Head Gemini Pro (region Indonesia) yang dapat mengundang hingga 5 anggota.
- Durasi 17–18 bulan (sekitar 510 hari).
- Termasuk 1.000 kredit AI Flow, Antigravity, NotebookLM, dan penyimpanan Google One 5 TB.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Wajib login pertama kali melalui HP (jangan langsung dari laptop/PC) agar akun Google tidak terkunci.
- Diamkan akun minimal 7 hari pada perangkat baru sebelum mengubah pengaturan keamanan.

Garansi:
- Garansi 30 hari khusus untuk kendala backfree (tidak mencakup suspend, disable, atau akun dinonaktifkan).',
  admin_terms_en = 'Package details:
- Google Family Head Gemini Pro account (Indonesia region) able to invite up to 5 members.
- 17–18 month duration (approx. 510 days).
- Includes 1,000 Flow AI credits, Antigravity, NotebookLM, and 5 TB Google One storage.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- First login must be done on a mobile phone (do not log in on a laptop/PC first) to prevent Google account locks.
- Let the account sit for at least 7 days on the new device before changing security settings.

Warranty:
- 30-day warranty covering backfree only (excludes suspend, disable, or deactivation).',
  admin_activation = '1. Login pertama kali melalui HP (bukan laptop/PC) memakai email dan password dari pesanan.
2. Jika diminta verifikasi nomor telepon/OTP saat login perangkat baru, gunakan nomor pribadi (hanya untuk verifikasi perangkat dan tidak tersimpan permanen di akun).
3. Diamkan akun selama 7 hari terlebih dahulu.
4. Setelah 7 hari, amankan akun dengan memperbarui password, email pemulihan, 2FA, lalu bersihkan sesi perangkat lain.
5. Jika login Antigravity meminta verifikasi, undang email utamamu ke Family lalu gunakan email utama untuk login.',
  admin_activation_en = '1. Sign in for the first time on a mobile phone (not laptop/PC) with the email and password from your order.
2. If prompted for phone/OTP verification on the new device, enter a personal number (used only for device verification, not permanently saved).
3. Wait 7 days before changing account security settings.
4. After 7 days, secure the account by updating password, recovery email, and 2FA, then clear other active device sessions.
5. If Antigravity asks for verification, invite your personal email to the Family group and log in with it.',
  admin_copy_fingerprint = '1cafw7e5wvh',
  updated_at = datetime('now')
WHERE id = 96
  AND wr_variant_id = '47730dc0-12e8-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1cafw7e5wvh'
    OR COALESCE(admin_terms, '') LIKE '%dikarenkan%'
    OR COALESCE(admin_activation, '') LIKE '%nomer%'
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 20d. WR Gemini PRO Email Sendiri (vid=19032): hapus kata 'Jaspay' & durasi 'Random Hari'
UPDATE product_variants
SET
  label = 'Gemini Pro (Email Sendiri)',
  duration_unit = NULL,
  duration_label = NULL,
  admin_terms = 'Detail paket:
- Aktivasi paket Gemini Pro langsung pada akun Google milikmu sendiri (dapat mengundang hingga 5 anggota Family).
- Termasuk 1.000 kredit AI Flow dan penyimpanan Google One 5 TB.

Proses & pengiriman:
- Diproses sesuai antrean setelah kamu mengirimkan email dan password akun Google (disarankan tidak memakai email utama).

Aturan pakai:
- Akun Google belum pernah berlangganan atau mengambil trial Gemini sebelumnya.
- Tidak semua akun memenuhi syarat promo; bila akun tidak mendapat penawaran, silakan siapkan email Google lain.
- Segera manfaatkan kredit dan fitur setelah aktif.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Direct Gemini Pro activation on your own Google account (can invite up to 5 Family members).
- Includes 1,000 Flow AI credits and 5 TB Google One storage.

Process & delivery:
- Processed in queue order after you provide the Google email and password (avoid using your primary email).

Usage rules:
- The Google account must never have subscribed to or trialed Gemini before.
- Not all accounts are eligible for the offer; if ineligible, please provide another Google account.
- Use the credits and features promptly after activation.

Warranty:
- No warranty.',
  admin_activation = '1. Siapkan akun Google baru/sekunder yang belum pernah berlangganan atau mencoba trial Gemini.
2. Kirimkan email dan password akun Google tersebut ke admin AXVARA setelah pembayaran.
3. Tunggu proses aktivasi sesuai antrean hingga admin mengonfirmasi paket Gemini Pro aktif.',
  admin_activation_en = '1. Prepare a secondary Google account that has never subscribed to or trialed Gemini.
2. Send the Google email and password to AXVARA admin after payment.
3. Wait for queued activation until admin confirms Gemini Pro is active.',
  admin_copy_fingerprint = '1nicbbgf4h8',
  updated_at = datetime('now')
WHERE id = 19032
  AND wr_variant_id = '9d77058f-12ea-11f1-bf18-bc241112a182'
  AND (
    label IS NOT 'Gemini Pro (Email Sendiri)'
    OR duration_label IS NOT NULL
    OR admin_copy_fingerprint IS NOT '1nicbbgf4h8'
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 20e. WR Ultra Member 28 Hari (vid=2844259)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Undangan (invite) Google AI Ultra ke email pribadimu dalam paket Family sharing, termasuk bonus YouTube Premium.
- Durasi 28 hari.
- Termasuk akses Flow, Antigravity, NotebookLM, dan penyimpanan Google One 30 TB bersama (data tiap anggota tetap privat).

Proses & pengiriman:
- Proses undangan dilakukan setelah pembayaran terkonfirmasi.

Aturan pakai:
- Pastikan email belum tergabung di Google Family lain; bila pernah bergabung, keluar terlebih dahulu atau gunakan email berbeda.
- Kuota kredit AI dan penyimpanan digunakan bersama antar anggota.
- Segera manfaatkan setelah aktif karena layanan berisiko terkena pembatasan sewaktu-waktu.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Google AI Ultra Family plan invitation sent to your own email, including bonus YouTube Premium.
- 28-day duration.
- Includes Flow, Antigravity, NotebookLM, and shared 30 TB Google One storage (each member''s files stay private).

Process & delivery:
- Invitations are sent after payment confirmation.

Usage rules:
- Make sure your email is not currently in another Google Family group; leave first or use another email if needed.
- AI credits and cloud storage are shared across family members.
- Start using promptly as family plans carry a risk of restriction at any time.

Warranty:
- No warranty.',
  admin_activation = '1. Pastikan email Google yang kamu kirim tidak sedang tergabung di Google Family lain.
2. Tunggu undangan Family masuk ke kotak masuk emailmu setelah pesanan diproses.
3. Buka email undangan lalu klik Gabung Keluarga (Join Family).
4. Selesai, akses Google AI Ultra dan bonus YouTube Premium aktif di akunmu.',
  admin_activation_en = '1. Ensure your Google email is not currently part of another Google Family group.
2. Wait for the Family invitation email once your order is processed.
3. Open the email and click Join Family.
4. Done, Google AI Ultra and bonus YouTube Premium are active on your account.',
  admin_copy_fingerprint = 'auve6gh2r4',
  updated_at = datetime('now')
WHERE id = 2844259
  AND wr_variant_id = 'b57ac71c-ef8b-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT 'auve6gh2r4'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 20f. SK Gemini Sharing 1 Bulan (#96, vid=215): perbaiki typo DIALRANG & TINGGAL PAKA SAJA
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun sharing Gemini AI siap pakai dari admin untuk semua perangkat.
- Durasi 30 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Dilarang mengganti kata sandi atau mengubah pengaturan apa pun pada akun.

Garansi:
- Legal dan bergaransi sesuai ketentuan selama masa aktif.',
  admin_terms_en = 'Package details:
- Ready-to-use shared Gemini AI account for all devices.
- 30-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Do not change the password or alter any account settings.

Warranty:
- Legitimate account with warranty during the active period.',
  admin_activation = '1. Buka gemini.google.com atau aplikasi Gemini.
2. Login menggunakan email dan password dari pesanan.
3. Selesai, akun langsung siap digunakan.',
  admin_activation_en = '1. Open gemini.google.com or the Gemini app.
2. Sign in with the email and password from your order.
3. Done, the account is ready to use.',
  admin_copy_fingerprint = '2eemy6kbxgg',
  updated_at = datetime('now')
WHERE id = 215
  AND sk_variant_id = '1020'
  AND (
    admin_copy_fingerprint IS NOT '2eemy6kbxgg'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 21. YouTube Premium (#7: live vid=90, live vid=2468871, sold-out vid=17)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Undangan (link join) YouTube Family Premium untuk akun pribadimu.
- Durasi 30 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; link undangan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Link undangan berlaku selama 3 hari; segera terima setelah dikirim.
- Pastikan email tidak sedang tergabung di Google Family lain (keluar terlebih dahulu jika sebelumnya baru 1 kali bergabung).
- 1 akun Google dibatasi maksimal 2 kali bergabung ke grup Family dalam 1 tahun; bila terkena batas, gunakan email lain.

Garansi:
- Garansi 25 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- YouTube Family Premium join link for your personal Google account.
- 30-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; the join link appears on the Track Order page and in your email.

Usage rules:
- The invite link is valid for 3 days; accept it promptly.
- Ensure your email is not currently in another Google Family group (leave first if you have only joined once before).
- Each Google account can switch Family groups at most twice per year; use another email if limited.

Warranty:
- 25-day warranty while usage rules are followed.',
  admin_activation = '1. Pastikan email Google yang akan dipakai sudah login di browser dan tidak tergabung di Family lain.
2. Buka link join Family dari pesanan dalam 3 hari.
3. Klik Gabung Keluarga (Join Family) dan YouTube Premium langsung aktif.',
  admin_activation_en = '1. Ensure your Google account is signed in on your browser and not in another Family group.
2. Open the Family join link from your order within 3 days.
3. Click Join Family and YouTube Premium activates immediately.',
  admin_copy_fingerprint = '1f834045vx',
  updated_at = datetime('now')
WHERE id = 90
  AND wr_variant_id = 'f65204dd-a374-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT '1f834045vx'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Google Family Head YouTube Premium (region Indonesia) yang dapat mengundang hingga 5 anggota.
- Durasi 30 hari.

Proses & pengiriman:
- Pre-order, dikirim setiap pagi sesuai antrean.

Aturan pakai:
- Gunakan akun secara wajar sesuai ketentuan YouTube Family.

Garansi:
- Garansi 25 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Google Family Head YouTube Premium account (Indonesia region) able to invite up to 5 members.
- 30-day duration.

Process & delivery:
- Pre-order, delivered every morning in queue order.

Usage rules:
- Use the account responsibly in accordance with YouTube Family terms.

Warranty:
- 25-day warranty while usage rules are followed.',
  admin_activation = '1. Login ke akun Google dari pesanan.
2. Buka pengaturan Google Family (families.google.com) untuk mengundang hingga 5 anggota.
3. Pastikan anggota menerima undangan agar YouTube Premium aktif di akun mereka.',
  admin_activation_en = '1. Sign in to the Google account from your order.
2. Open Google Family settings (families.google.com) to invite up to 5 members.
3. Have each member accept the invitation to activate YouTube Premium.',
  admin_copy_fingerprint = 'xhqbxz1y5y',
  updated_at = datetime('now')
WHERE id = 2468871
  AND wr_variant_id = '6622fdca-ee21-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT 'xhqbxz1y5y'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Undangan (invite) YouTube Family Premium ke email pribadimu.
- Durasi 30 hari.

Proses & pengiriman:
- Proses undangan dilakukan bertahap pada sore hingga malam hari.

Aturan pakai:
- Pastikan email tidak sedang tergabung di Google Family lain (keluar terlebih dahulu jika sebelumnya baru 1 kali bergabung).
- 1 akun Google dibatasi maksimal 2 kali bergabung ke grup Family dalam 1 tahun; bila terkena batas, gunakan email lain.

Garansi:
- Garansi 20 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- YouTube Family Premium invitation sent to your personal Google email.
- 30-day duration.

Process & delivery:
- Invitations are sent in batches during afternoon to evening hours.

Usage rules:
- Ensure your email is not currently in another Google Family group (leave first if you have only joined once before).
- Each Google account can switch Family groups at most twice per year; use another email if limited.

Warranty:
- 20-day warranty while usage rules are followed.',
  admin_activation = '1. Pastikan email Google yang kamu kirim tidak tergabung di Family lain.
2. Tunggu email undangan Family (diproses sore–malam).
3. Buka email undangan lalu klik Gabung Keluarga (Join Family) dan YouTube Premium langsung aktif.',
  admin_activation_en = '1. Ensure your Google email is not currently in another Family group.
2. Wait for the Family invitation email (processed afternoon to evening).
3. Open the email and click Join Family to activate YouTube Premium.',
  admin_copy_fingerprint = '25vi9cwi73w',
  updated_at = datetime('now')
WHERE id = 17
  AND wr_variant_id = 'd701c1c8-044b-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '25vi9cwi73w'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 22. Spotify Premium (#9: live vid=4816, sold-out vid=20 & vid=21)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Spotify Family Plan siap pakai langsung login.
- Durasi 3 bulan (90 hari) dan dapat diperpanjang pada akun yang sama.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Jika akun sebelumnya memiliki playlist lama, silakan hapus playlist tersebut dan buat playlist barumu sendiri.
- Dilarang mengubah email atau pengaturan pembayaran akun.

Garansi:
- Garansi 80 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Ready-to-use Spotify Family Plan account.
- 3-month (90-day) duration, renewable on the same account.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- If the account contains previous playlists, simply delete them and create your own playlists.
- Do not change the account email or billing settings.

Warranty:
- 80-day warranty while usage rules are followed.',
  admin_activation = '1. Sebelum login, disarankan hapus data aplikasi Spotify (Android) atau instal ulang aplikasi Spotify (iOS) agar tidak muncul error password salah.
2. Buka Spotify lalu masuk menggunakan email dan password dari pesanan (beberapa akun memiliki password sama dengan email).
3. Selesai, Spotify Premium siap digunakan.',
  admin_activation_en = '1. Before signing in, clear Spotify app data (Android) or reinstall the Spotify app (iOS) to avoid false incorrect-password errors.
2. Open Spotify and sign in with the email and password from your order (some accounts use the email address as the password).
3. Done, Spotify Premium is ready to use.',
  admin_copy_fingerprint = '1xxsys803rv',
  updated_at = datetime('now')
WHERE id = 4816
  AND wr_variant_id = '031d3a96-df54-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT '1xxsys803rv'
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Spotify Premium siap pakai dengan durasi langsung 3 bulan (90 hari).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Login hanya di 1 perangkat dan dilarang mengubah email maupun password.
- Segera cek status tagihan setelah login; bila durasi tidak sesuai 3 bulan, lapor ke admin AXVARA maksimal 24 jam setelah akun diterima.

Garansi:
- Hanya garansi login awal; tidak ada garansi apabila akun backfree atau tersuspend di kemudian hari.',
  admin_terms_en = 'Package details:
- Ready-to-use Spotify Premium account for a straight 3-month (90-day) duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on 1 device only and do not change the email or password.
- Check the billing status right after login; report any duration mismatch to AXVARA admin within 24 hours of delivery.

Warranty:
- Initial login warranty only; no warranty if the account later goes backfree or is suspended.',
  admin_activation = '1. Hapus data atau instal ulang aplikasi Spotify sebelum login, lalu aktifkan dan matikan Mode Pesawat 1 kali.
2. Login menggunakan data seluler (jangan Wi-Fi) dengan email dan password dari pesanan.
3. Jika diminta kode OTP, pilih opsi masuk dengan password.
4. Periksa status paket Premium 3 bulan di pengaturan akun.',
  admin_activation_en = '1. Clear app data or reinstall Spotify before signing in, then toggle Airplane Mode once.
2. Sign in using mobile data (avoid Wi-Fi) with the email and password from your order.
3. If asked for an OTP code, choose sign in with password instead.
4. Verify your 3-month Premium status in account settings.',
  admin_copy_fingerprint = '1c8e01yguoh',
  updated_at = datetime('now')
WHERE id = 20
  AND wr_variant_id = '7a49e602-0461-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1c8e01yguoh'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun private Spotify Premium siap pakai.
- Durasi 28 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Login hanya di 1 perangkat (Spotify sensitif terhadap perubahan IP/perangkat).
- Dilarang mengubah email maupun mengutak-atik menu pembayaran/paket.
- Jika muncul banner "pembayaran batal / tidak dapat diselesaikan", cukup abaikan dan tutup (X).

Garansi:
- Garansi 25 hari dengan perbaikan/penggantian sesuai ketersediaan stok (tidak menerima permintaan refund).',
  admin_terms_en = 'Package details:
- Ready-to-use private Spotify Premium account.
- 28-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on 1 device only (Spotify is sensitive to IP/device changes).
- Do not change the email or alter billing/plan settings.
- If a red "payment canceled / could not be completed" banner appears, ignore and dismiss (X) it.

Warranty:
- 25-day warranty with fix/replacement subject to stock availability (no refund requests).',
  admin_activation = '1. Perbarui aplikasi Spotify ke versi terbaru, hapus data/instal ulang, lalu aktifkan dan matikan Mode Pesawat 1 kali.
2. Login menggunakan data seluler (jangan Wi-Fi) memakai email dan password dari pesanan.
3. Jika diminta kode OTP, pilih opsi masuk dengan password.
4. Selesai, Spotify Premium siap digunakan.',
  admin_activation_en = '1. Update Spotify to the latest version, clear data/reinstall, then toggle Airplane Mode once.
2. Sign in using mobile data (avoid Wi-Fi) with the email and password from your order.
3. If asked for an OTP code, choose sign in with password instead.
4. Done, Spotify Premium is ready to use.',
  admin_copy_fingerprint = '1o3086s3ak2',
  updated_at = datetime('now')
WHERE id = 21
  AND wr_variant_id = '15d0d4cb-1754-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1o3086s3ak2'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 23. Netflix (#4: sold-out WR vid=3515 & 4194 — perbaiki typo 'cancle'/'Incor' & format)
WITH nf_wr(id, wr_vid, dur_id, dur_en, war_id, war_en, fp) AS (VALUES
  (3515, 'c8d7f21a-de9e-11f1-af43-fa163e9e64f4', '1 bulan (30 hari)', '1 month (30 days)', '25 hari', '25 days', '7gy02t3zdx'),
  (4194, '60d58a82-defd-11f1-af43-fa163e9e64f4', '2 bulan (60 hari)', '2 months (60 days)', '50 hari', '50 days', '1isccimszhv')
)
UPDATE product_variants AS pv
SET
  admin_terms = 'Detail paket:
- Akun Netflix Premium Ultra HD 4K sharing (1 profil untuk 1 pengguna), mendukung semua perangkat (HP, tablet, laptop/PC, dan Smart TV).
- Durasi ' || n.dur_id || '.
- Boleh mengganti PIN profil (laporkan data baru ke admin bila mengubah profil/PIN).
- OTP login / Household diproses manual melalui admin.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Login hanya di 1 perangkat dan wajib login pertama kali menggunakan data seluler (tidak semua Wi-Fi mendukung login Netflix).
- Dilarang mengubah email, password, paket, atau pengaturan pembayaran, dan dilarang menekan Cancel Membership.
- Dilarang membagikan password ke orang lain.
- Jika muncul pesan password salah, coba pakai data seluler atau hubungi admin (jangan klik reset password).
- Pelanggaran aturan menyebabkan akses ditarik dan garansi hangus.

Garansi:
- Garansi ' || n.war_id || ' dengan estimasi penanganan perbaikan 1×12 jam selama aturan dipatuhi.',
  admin_terms_en = 'Package details:
- Shared Netflix Premium Ultra HD 4K account (1 profile per user), supported on all devices (phone, tablet, laptop/PC, and Smart TV).
- Duration: ' || n.dur_en || '.
- Profile PIN may be updated (notify admin if you change your profile/PIN).
- Login OTP / Household verification is handled manually by admin.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on 1 device only and use mobile data for the first login (some Wi-Fi networks cause login errors).
- Do not change the email, password, plan, or billing settings, and never click Cancel Membership.
- Do not share the password with anyone else.
- If an incorrect password error appears, switch to mobile data or contact admin (do not click reset password).
- Violating these rules revokes access and voids the warranty.

Warranty:
- ' || n.war_en || ' warranty with an estimated 12-hour fix turnaround while rules are followed.',
  admin_activation = 'Aplikasi:
1. Hapus lalu instal ulang aplikasi Netflix terlebih dahulu.
2. Pastikan menggunakan data seluler (bukan Wi-Fi), buka Netflix lalu klik Masuk (Sign In).
3. Masukkan email dari pesanan; jika diminta kode, klik Dapatkan Bantuan (Get Help) lalu pilih Gunakan Password.
4. Masukkan password dari pesanan dan pilih profilmu.

Website:
1. Hapus cache dan cookies browser bila pernah login sebelumnya.
2. Buka netflix.com lalu klik Masuk, pilih Dapatkan Bantuan > Pelajari selengkapnya tentang masuk.
3. Klik Gabung Netflix di pojok kanan atas lalu klik Masuk, dan masukkan email serta password dari pesanan.',
  admin_activation_en = 'App:
1. Uninstall and reinstall the Netflix app first.
2. Use mobile data (not Wi-Fi), open Netflix, and tap Sign In.
3. Enter the email from your order; if prompted for a code, tap Get Help and choose Use Password.
4. Enter the password from your order and select your profile.

Website:
1. Clear browser cache and cookies if previously signed in.
2. Open netflix.com, click Sign In, then Get Help > Learn more about signing in.
3. Click Join Netflix at the top right, click Sign In, and enter the email and password from your order.',
  admin_copy_fingerprint = n.fp,
  updated_at = datetime('now')
FROM nf_wr n
WHERE pv.id = n.id
  AND pv.wr_variant_id = n.wr_vid
  AND (
    pv.admin_copy_fingerprint IS NOT n.fp
    OR COALESCE(trim(pv.admin_terms), '') = ''
    OR COALESCE(trim(pv.admin_terms_en), '') = ''
    OR COALESCE(trim(pv.admin_activation), '') = ''
    OR COALESCE(trim(pv.admin_activation_en), '') = ''
  );

-- 24. Disney+ Hotstar (#34 & #89): bersihkan label 'Jaspay'/'NOGAR'/spasi ganda + kurasi vid=2049320
UPDATE product_variants
SET label = 'Premium 30 Hari (Nomor Sendiri)', updated_at = datetime('now')
WHERE id = 66
  AND wr_variant_id = '424638cb-3b40-11f1-94d1-bc241112a182'
  AND label IS NOT 'Premium 30 Hari (Nomor Sendiri)';

UPDATE product_variants
SET label = 'Premium 365 Hari (Nomor Sendiri)', updated_at = datetime('now')
WHERE id = 68
  AND wr_variant_id = 'bb5c2492-3b40-11f1-94d1-bc241112a182'
  AND label IS NOT 'Premium 365 Hari (Nomor Sendiri)';

UPDATE product_variants
SET label = '1 Bulan Private - Premium Plan', updated_at = datetime('now')
WHERE id = 169
  AND sk_variant_id = '693'
  AND label IS NOT '1 Bulan Private - Premium Plan';

UPDATE product_variants
SET
  label = 'Anti Limit (No Garansi)',
  admin_terms = 'Detail paket:
- Akun sharing Disney+ Hotstar Premium untuk 4 pengguna (anti limit).
- Durasi 30 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Hanya untuk 1 perangkat.
- Dilarang mengubah pengaturan akun atau mengganggu pengguna lain.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Shared Disney+ Hotstar Premium account for 4 users (anti-limit).
- 30-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use on 1 device only.
- Do not modify account settings or disrupt other users.

Warranty:
- No warranty.',
  admin_activation = '1. Baca panduan login di axvara.tech/go/disney-login.
2. Login menggunakan data akun dari pesanan pada 1 perangkat.
3. Selesai, Disney+ Hotstar siap ditonton.',
  admin_activation_en = '1. Read the login guide at axvara.tech/go/disney-login.
2. Sign in on 1 device using the account details from your order.
3. Done, Disney+ Hotstar is ready to watch.',
  admin_copy_fingerprint = 'muspmtb55l',
  updated_at = datetime('now')
WHERE id = 2049320
  AND wr_variant_id = 'c1a8e03f-ec68-11f1-af43-fa163e9e64f4'
  AND (
    label IS NOT 'Anti Limit (No Garansi)'
    OR admin_copy_fingerprint IS NOT 'muspmtb55l'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 25. Viu SK Sewa Bot 1 Bulan (#70, vid=196): pakai shortlink axvara.tech/go/bot-viu (hapus @sekalipayviu_bot mentah)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akses bot pembuat akun Viu Premium selama 30 hari.
- Bebas membuat akun (unlimited) selama 7 hari aktif dengan masa pakai tiap akun 1–3 bulan, serta bebas mengatur domain dan password.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; pastikan ID Telegram yang dimasukkan saat checkout sudah benar.

Aturan pakai:
- Cek ID Telegram kamu terlebih dahulu melalui @userinfobot sebelum melakukan pemesanan.',
  admin_terms_en = 'Package details:
- 30-day access to the Viu Premium account generator bot.
- Unlimited account creation for 7 active days with 1–3 month account validity and customizable domain and password.

Process & delivery:
- Processed automatically after payment confirmation; ensure your Telegram ID entered at checkout is correct.

Usage rules:
- Check your Telegram ID via @userinfobot before placing an order.',
  admin_activation = '1. Pastikan ID Telegram kamu sudah terdaftar pada pesanan.
2. Buka bot Telegram melalui axvara.tech/go/bot-viu.
3. Ikuti menu di bot untuk membuat akun Viu sesuai kebutuhan.',
  admin_activation_en = '1. Make sure your Telegram ID is submitted with your order.
2. Open the Telegram bot via axvara.tech/go/bot-viu.
3. Follow the bot menu to generate Viu accounts as needed.',
  admin_copy_fingerprint = 'vdr2maltbj',
  updated_at = datetime('now')
WHERE id = 196
  AND sk_variant_id = '1025'
  AND (
    admin_copy_fingerprint IS NOT 'vdr2maltbj'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 26. Bstation (#28): perjelas singkatan '1B'/'5B'/'12B' agar langsung dipahami pembeli
UPDATE product_variants
SET label = 'Premium 1 Bulan', updated_at = datetime('now')
WHERE id = 56
  AND wr_variant_id = '73a2e6a1-1339-11f1-bf18-bc241112a182'
  AND label IS NOT 'Premium 1 Bulan';

UPDATE product_variants
SET label = 'Premium 5 Bulan', updated_at = datetime('now')
WHERE id = 57
  AND wr_variant_id = '7312b303-1540-11f1-bf18-bc241112a182'
  AND label IS NOT 'Premium 5 Bulan';

UPDATE product_variants
SET label = 'Premium 10 Bulan+', updated_at = datetime('now')
WHERE id = 241
  AND wr_variant_id = '193b6ec8-c34d-11f1-af43-fa163e9e64f4'
  AND label IS NOT 'Premium 10 Bulan+';

-- 27. Office365 (#22): perbaiki typo 'Custome' -> 'Custom'
UPDATE product_variants
SET label = 'Custom Username No Garansi', updated_at = datetime('now')
WHERE id = 45
  AND wr_variant_id = '6e527bc9-39eb-11f1-94d1-bc241112a182'
  AND label = 'Custome Username No Garansi';

-- 28. Normalisasi global duration_label WR: 'Lifetime Hari' -> 'Lifetime' & 'Random Hari' -> NULL
UPDATE product_variants
SET duration_label = 'Lifetime', updated_at = datetime('now')
WHERE lower(trim(COALESCE(duration_label, ''))) IN ('lifetime hari', 'lifetime day', 'lifetime days');

UPDATE product_variants
SET duration_unit = NULL, duration_label = NULL, updated_at = datetime('now')
WHERE lower(trim(COALESCE(duration_label, ''))) IN ('random hari', 'random day', 'random days', 'random');

-- 28a. Claude Pro WR (#6: live vid=15 & sold-out vid=16, 265, 266)
WITH claude_slot(id, wr_vid) AS (VALUES
  (15, '28bc8af1-9613-11f1-97d9-bc241112a182'),
  (16, '34a93c31-438d-11f1-94d1-bc241112a182')
)
UPDATE product_variants AS pv
SET
  admin_terms = 'Detail paket:
- Akun Claude Pro sharing berbasis slot jadwal (masa aktif mengikuti jadwal slot, bukan 72 jam sejak login).
- Khusus digunakan melalui website claude.ai atau aplikasi resmi di HP.

Proses & pengiriman:
- Akses login dikirim H-1 pada malam hari; disarankan memesan sebelum atau pada hari pertama jadwal.
- Karena sistem keep slot, durasi tetap berjalan sesuai jadwal meski login tertunda; bila hingga hari ke-3 belum login maka slot dianggap hangus.

Aturan pakai:
- Dilarang memakai model Fable, menghasilkan gambar, memakai untuk coding / tools coding, API, atau menghubungkan ke layanan pihak ketiga (seperti 9Router dan sejenisnya).
- Dilarang memakai mode upaya (effort) Tinggi / Ekstra / Maksimal.
- Akun bersifat sharing sehingga limit pemakaian digunakan bersama dan berisiko terkena batas sementara; harap antre bila terkena limit.

Garansi:
- Garansi penuh selama masa jadwal bila akun terkena banned atau suspend.',
  admin_terms_en = 'Package details:
- Shared Claude Pro scheduled-slot account (validity follows the slot schedule, not 72 hours from login).
- For use only on claude.ai web or the official mobile app.

Process & delivery:
- Login access is delivered the evening before (H-1); ordering before or on day 1 of the schedule is recommended.
- Because slots are reserved on a fixed schedule, validity keeps running even if login is delayed; unused slots by day 3 are forfeited.

Usage rules:
- Do not use the Fable model, generate images, use for coding / coding tools, APIs, or connect third-party tools (such as 9Router).
- Do not use High / Extra / Max effort modes.
- Usage limits are shared across users and temporary limits may occur; please wait your turn if limited.

Warranty:
- Full warranty during the scheduled slot if the account is banned or suspended.',
  admin_activation = '1. Tunggu akses login dikirim pada H-1 malam hari melalui halaman Lacak Pesanan dan email.
2. Buka claude.ai atau aplikasi resmi Claude di HP lalu login dengan kredensial dari pesanan.
3. Gunakan sesuai aturan pakai selama periode jadwal slot berlangsung.',
  admin_activation_en = '1. Wait for login credentials delivered the evening before (H-1) on Track Order and in your email.
2. Open claude.ai or the official Claude mobile app and sign in with your order credentials.
3. Use within the usage rules during your scheduled slot period.',
  admin_copy_fingerprint = '1rnek7fnm74',
  updated_at = datetime('now')
FROM claude_slot c
WHERE pv.id = c.id
  AND pv.wr_variant_id = c.wr_vid
  AND (
    pv.admin_copy_fingerprint IS NOT '1rnek7fnm74'
    OR COALESCE(trim(pv.admin_terms), '') = ''
    OR COALESCE(trim(pv.admin_terms_en), '') = ''
    OR COALESCE(trim(pv.admin_activation), '') = ''
    OR COALESCE(trim(pv.admin_activation_en), '') = ''
  );

WITH claude_team(id, wr_vid, fp, w_id, w_en) AS (VALUES
  (265, '1a485ed2-438c-11f1-94d1-bc241112a182', 'jnxmrs8k7m',
   'Garansi 20 hari sesuai ketentuan pemakaian.',
   '20-day warranty while usage rules are followed.'),
  (266, 'd5b90a59-d8db-11f1-af43-fa163e9e64f4', '17z1mxkp8c7',
   'Tanpa garansi; langsung gunakan setelah akun aktif.',
   'No warranty; start using immediately once active.')
)
UPDATE product_variants AS pv
SET
  admin_terms = 'Detail paket:
- Undangan (invite) Claude Pro Team ke akun pribadimu (kapasitas penggunaan privat, limit tidak dibagi dengan anggota lain).
- Mendukung kebutuhan coding dan produktivitas harian.
- Durasi 28 hari.

Proses & pengiriman:
- Pre-order dengan estimasi proses maksimal 1 minggu (jika melewati 1 minggu belum aktif, pembeli dapat mengajukan refund).

Aturan pakai:
- Dilarang menghubungkan akun ke layanan pihak ketiga yang melanggar kebijakan Claude (seperti 9Router dan sejenisnya).

Garansi:
- ' || c.w_id,
  admin_terms_en = 'Package details:
- Claude Pro Team invitation to your personal account (private usage limits, not shared with other members).
- Supports coding and daily productivity workflows.
- 28-day duration.

Process & delivery:
- Pre-order with up to 1 week processing estimate (if not activated after 1 week, you may request a refund).

Usage rules:
- Do not connect the account to unauthorized third-party relays or services (such as 9Router).

Warranty:
- ' || c.w_en,
  admin_activation = '1. Pastikan email akun Claude pribadimu benar saat memesan.
2. Tunggu undangan Claude Pro Team dikirim sesuai antrean pre-order (estimasi maksimal 1 minggu).
3. Buka email undangan lalu terima untuk mengaktifkan akses Claude Pro Team.',
  admin_activation_en = '1. Ensure your personal Claude account email is entered accurately at checkout.
2. Wait for the Claude Pro Team invitation according to the pre-order queue (up to 1 week estimate).
3. Open the invitation email and accept it to activate Claude Pro Team.',
  admin_copy_fingerprint = c.fp,
  updated_at = datetime('now')
FROM claude_team c
WHERE pv.id = c.id
  AND pv.wr_variant_id = c.wr_vid
  AND (
    pv.admin_copy_fingerprint IS NOT c.fp
    OR COALESCE(trim(pv.admin_terms), '') = ''
    OR COALESCE(trim(pv.admin_terms_en), '') = ''
    OR COALESCE(trim(pv.admin_activation), '') = ''
    OR COALESCE(trim(pv.admin_activation_en), '') = ''
  );

-- 28b. ChatGPT Premium WR (#12: live vid=27, live vid=247, sold-out vid=271)
WITH gpt_plus(id, wr_vid, fp, w_id, w_en) AS (VALUES
  (27, '5c9f2172-4780-11f1-94d1-bc241112a182', 't6jnwrannn',
   'Garansi 20 hari dengan penggantian akun maksimal 1 kali (tidak ada penggantian ulang setelah klaim garansi pertama).',
   '20-day warranty with up to 1 account replacement (no further replacement after the first claim).'),
  (271, 'df1b163a-47aa-11f1-94d1-bc241112a182', 'gnbavr43jl',
   'Tanpa garansi.',
   'No warranty.')
)
UPDATE product_variants AS pv
SET
  admin_terms = 'Detail paket:
- Akun ChatGPT Plus siap pakai (pembayaran stabil).
- Durasi 28 hari.

Proses & pengiriman:
- Dikirim otomatis bila stok tersedia atau pre-order estimasi 2–3 hari sesuai antrean.

Aturan pakai:
- Maksimal login di 5 perangkat (disarankan 2–3 perangkat agar akun lebih awet).
- Dilarang mengubah email atau pengaturan pembayaran akun.
- Untuk pemakaian Codex, wajib verifikasi nomor WhatsApp dan disarankan sesekali membuka ChatGPT di browser/aplikasi.
- Verifikasi usia di menu pengaturan akun bersifat opsional untuk menjaga stabilitas akun.

Garansi:
- ' || g.w_id,
  admin_terms_en = 'Package details:
- Ready-to-use ChatGPT Plus account (stable billing).
- 28-day duration.

Process & delivery:
- Delivered automatically when in stock, or pre-order with an estimated 2–3 day turnaround.

Usage rules:
- Maximum 5 devices (2–3 devices recommended for better account longevity).
- Do not change the account email or billing settings.
- Using Codex requires WhatsApp number verification; occasionally use ChatGPT via browser/app as well.
- Age verification in account settings is optional to help keep the account stable.

Warranty:
- ' || g.w_en,
  admin_activation = '1. Buka chatgpt.com atau aplikasi resmi ChatGPT.
2. Login menggunakan email dan password dari pesanan (disarankan maksimal 2–3 perangkat).
3. Pastikan status ChatGPT Plus aktif di akun, lalu mulai menggunakan.',
  admin_activation_en = '1. Open chatgpt.com or the official ChatGPT app.
2. Sign in with the email and password from your order (2–3 devices recommended).
3. Verify that ChatGPT Plus is active on the account, then start using it.',
  admin_copy_fingerprint = g.fp,
  updated_at = datetime('now')
FROM gpt_plus g
WHERE pv.id = g.id
  AND pv.wr_variant_id = g.wr_vid
  AND (
    pv.admin_copy_fingerprint IS NOT g.fp
    OR COALESCE(trim(pv.admin_terms), '') = ''
    OR COALESCE(trim(pv.admin_terms_en), '') = ''
    OR COALESCE(trim(pv.admin_activation), '') = ''
    OR COALESCE(trim(pv.admin_activation_en), '') = ''
  );

UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun ChatGPT Plus sharing untuk 5 pengguna (durasi 7 hari).
- Khusus digunakan melalui website chatgpt.com atau aplikasi resmi di HP.

Proses & pengiriman:
- Akses login dikirim pada malam hari sekitar pukul 20.00–21.00 WIB.
- Karena sistem keep slot, durasi tetap berjalan sesuai jadwal meski login tertunda.

Aturan pakai:
- Tidak dapat digunakan untuk Coding, Codex, OpenCode, atau layanan pihak ketiga seperti 9Router.
- Dilarang memakai mode upaya (effort) Tinggi.
- Limit pemakaian digunakan bersama antar 5 pengguna sehingga berisiko terkena batas sementara; harap antre bila terkena limit.

Garansi:
- Garansi 7 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Shared ChatGPT Plus account for 5 users (7-day duration).
- For use only on chatgpt.com web or the official mobile app.

Process & delivery:
- Login access is sent in the evening around 20:00–21:00 WIB.
- Because slots are reserved on a schedule, validity runs according to the slot even if login is delayed.

Usage rules:
- Not allowed for Coding, Codex, OpenCode, or third-party relays such as 9Router.
- Do not use High effort mode.
- Usage limits are shared across 5 users and temporary limits may occur; please wait your turn if limited.

Warranty:
- 7-day warranty while usage rules are followed.',
  admin_activation = '1. Tunggu akses login dikirim pada pukul 20.00–21.00 WIB melalui halaman Lacak Pesanan dan email.
2. Buka chatgpt.com atau aplikasi resmi ChatGPT lalu login menggunakan data dari pesanan.
3. Gunakan sesuai aturan pakai selama periode 7 hari berlangsung.',
  admin_activation_en = '1. Wait for login credentials sent around 20:00–21:00 WIB on Track Order and in your email.
2. Open chatgpt.com or the official ChatGPT app and sign in with your order credentials.
3. Use within the usage rules during the 7-day period.',
  admin_copy_fingerprint = '102thwlo4f4',
  updated_at = datetime('now')
WHERE id = 247
  AND wr_variant_id = 'b3c2efd3-2a53-11f1-9873-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '102thwlo4f4'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 29. Hitung ulang agregat harga & stok produk yang variannya dinonaktifkan
UPDATE products
SET
  price = COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price),
  stock = CASE
    WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
  END,
  updated_at = datetime('now')
WHERE id IN (113, 114, 115, 122)
  AND archived_at IS NULL
  AND (
    price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price)
    OR stock IS NOT CASE
      WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
      ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
    END
  );

-- 30. Bump revisi cache katalog publik
INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0181-cleanup-jaspay-wr-labels-copy', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
