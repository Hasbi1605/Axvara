-- Migrasi data 0182 (tanpa DDL, idempoten):
-- Penyelarasan 7 varian yang teks supplier-nya berubah (6 status Copy Review
-- `changed` + 1 perubahan `supplier_copy_seen` Disney+ 3U -> 4U):
-- 1) Tambah shortlink `otp-outlookreader` -> https://outlookreader.my.id/ (Loklok).
-- 2) YouTube Premium Head (#7, vid=2468871): estimasi proses Pre-order 2-3 hari.
-- 3) LOKLOK 1 Bulan Private (#83, vid=149): lengkapi panduan akses kode email
--    via axvara.tech/go/otp-outlookreader.
-- 4) Wink 14 Hari SK (#84, vid=155): koreksi paket VIP+ -> VIP, login email,
--    dan tambahkan panduan pemulihan Multi Cloner untuk Android.
-- 5) Gemini Pro (Email Sendiri) (#58, vid=19032): antrean proses malam hari +
--    syarat akun wajib fresh (belum pernah Gemini, YouTube, atau Google Family).
-- 6) Bstation Premium 5 Bulan (#28, vid=57): selaraskan durasi 4-5 bulan.
-- 7) iLovePDF Sharing 300 Hari (#32, vid=62): selaraskan durasi 9-10 bulan &
--    hapus batasan "tidak untuk iOS" yang sudah tidak berlaku di supplier.
-- 8) Disney+ Hotstar (#34, vid=65): perbarui label 3U -> 4U (`Premium 4U 30 Hari`)
--    beserta kurasi S&K/aktivasi ID+EN sesuai teks supplier terbaru.
-- 9) Bump `catalog_revision_market`.

-- 1. Shortlink supplier untuk mailbox OTP OutlookReader (Loklok)
INSERT OR IGNORE INTO supplier_links (slug, destination, title, is_active)
VALUES ('otp-outlookreader', 'https://outlookreader.my.id/', 'Mailbox OTP OutlookReader (Loklok)', 1);

-- 2. YouTube Premium — Head (#7, vid=2468871, WR)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Google Family Head YouTube Premium (region Indonesia) yang dapat mengundang hingga 5 anggota.
- Durasi 30 hari.

Proses & pengiriman:
- Pre-order dengan estimasi proses 2–3 hari sesuai antrean.

Aturan pakai:
- Gunakan akun secara wajar sesuai ketentuan YouTube Family.

Garansi:
- Garansi 25 hari sesuai ketentuan pemakaian.',
  admin_terms_en = 'Package details:
- Google Family Head YouTube Premium account (Indonesia region) able to invite up to 5 members.
- 30-day duration.

Process & delivery:
- Pre-order with an estimated 2–3 day turnaround in queue order.

Usage rules:
- Use the account responsibly in accordance with YouTube Family terms.

Warranty:
- 25-day warranty while usage rules are followed.',
  admin_copy_fingerprint = '1ovnapoax13',
  updated_at = datetime('now')
WHERE id = 2468871
  AND wr_variant_id = '6622fdca-ee21-11f1-af43-fa163e9e64f4'
  AND (
    admin_copy_fingerprint IS NOT '1ovnapoax13'
    OR COALESCE(admin_terms, '') NOT LIKE '%2–3 hari%'
    OR COALESCE(admin_terms_en, '') NOT LIKE '%2–3 day%'
  );

-- 3. LOKLOK — 1 Bulan Private (#83, vid=149, SK)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Paket Basic (akun private).
- Durasi 1 bulan.
- Boleh dipakai bersama maksimal 3–4 pengguna.
- Hanya untuk HP dan PC, tidak bisa di Smart TV.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Jangan mengubah data akun maupun pengaturan pembayaran.
- Ada kendala? Hubungi admin AXVARA dengan menyertakan kode pesanan.

Garansi:
- Garansi penuh selama masa aktif.',
  admin_terms_en = 'Package details:
- Basic plan (private account).
- 1-month duration.
- May be shared across up to 3–4 users.
- Mobile and PC only, not supported on Smart TV.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Do not change account credentials or billing settings.
- Need help? Contact AXVARA admin with your order code.

Warranty:
- Full warranty during the active period.',
  admin_activation = '1. Buka aplikasi atau website LOKLOK di HP atau PC.
2. Login menggunakan data akun dari halaman Lacak Pesanan AXVARA.
3. Jika diminta kode verifikasi email, buka axvara.tech/go/otp-outlookreader lalu salin dan tempel seluruh data akses email yang dikirim pada pesanan untuk membaca kode OTP.
4. Masukkan kode verifikasi tersebut dan akun LOKLOK siap digunakan.',
  admin_activation_en = '1. Open the LOKLOK app or website on your phone or PC.
2. Sign in using the account details from AXVARA Track Order.
3. If an email verification code is requested, open axvara.tech/go/otp-outlookreader and paste the full email access line from your order to read the OTP code.
4. Enter the verification code and your LOKLOK account is ready to use.',
  admin_copy_fingerprint = '1b9knt5f34e',
  updated_at = datetime('now')
WHERE id = 149
  AND sk_variant_id = '481'
  AND (
    admin_copy_fingerprint IS NOT '1b9knt5f34e'
    OR COALESCE(admin_activation, '') NOT LIKE '%otp-outlookreader%'
    OR COALESCE(admin_activation_en, '') NOT LIKE '%otp-outlookreader%'
  );

-- 4. Wink — 14 Hari (#84, vid=155, SK)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun Wink VIP siap pakai (login menggunakan email).
- Khusus perangkat Android.
- Durasi 14 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Dilarang mengutak-atik pengaturan langganan akun.

Garansi:
- Legal dan bergaransi selama masa aktif apabila aturan pemakaian dipatuhi.',
  admin_terms_en = 'Package details:
- Ready-to-use Wink VIP account (email login).
- Android devices only.
- 14-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Do not modify the account subscription settings.

Warranty:
- Legitimate account covered by warranty during the active period while rules are followed.',
  admin_activation = '1. Pasang aplikasi Wink dari Play Store (khusus Android).
2. Buka Wink lalu login menggunakan email dan data akun dari pesanan.
3. Jika diminta kode verifikasi email, buka axvara.tech/go/otp-waroeng lalu masukkan email akun dari pesanan.
4. Ketuk banner di aplikasi untuk melihat status dan durasi langganan.

Jika status VIP belum muncul di perangkat:
1. Unduh aplikasi Multi Cloner dari Play Store.
2. Buka Multi Cloner lalu gandakan (clone) aplikasi Wink.
3. Jalankan aplikasi Wink dari dalam Multi Cloner dan login kembali dengan akun dari pesanan.',
  admin_activation_en = '1. Install the Wink app from Google Play Store (Android only).
2. Open Wink and sign in with the email credentials from your order.
3. If an email verification code is requested, open axvara.tech/go/otp-waroeng and enter the account email from your order.
4. Tap the banner in the app to check your subscription status and duration.

If VIP status does not appear on your device:
1. Install a Multi Cloner app from Google Play Store.
2. Open Multi Cloner and clone the Wink app.
3. Launch Wink from inside Multi Cloner and sign in again with your order credentials.',
  admin_copy_fingerprint = '2cefjkcqdb7',
  updated_at = datetime('now')
WHERE id = 155
  AND sk_variant_id = '15495'
  AND (
    admin_copy_fingerprint IS NOT '2cefjkcqdb7'
    OR COALESCE(admin_terms, '') LIKE '%VIP+%'
    OR COALESCE(admin_activation, '') NOT LIKE '%Multi Cloner%'
    OR COALESCE(admin_activation_en, '') NOT LIKE '%Multi Cloner%'
  );

-- 5. Google AI / Gemini — Gemini Pro (Email Sendiri) (#58, vid=19032, WR)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Aktivasi paket Gemini Pro langsung pada akun Google milikmu sendiri (dapat mengundang hingga 5 anggota Family).
- Termasuk 1.000 kredit AI Flow dan penyimpanan Google One 5 TB.

Proses & pengiriman:
- Masuk antrean proses malam hari setelah kamu mengirimkan email dan password akun Google (disarankan tidak memakai email utama).

Aturan pakai:
- Akun Google wajib fresh: belum pernah berlangganan/trial Gemini, belum pernah berlangganan/trial YouTube Premium, dan belum pernah tergabung di Google Family mana pun.
- Tidak semua akun memenuhi syarat promo; bila akun tidak mendapat penawaran, silakan siapkan email Google fresh lain.
- Segera manfaatkan kredit dan fitur setelah aktif.

Garansi:
- Tanpa garansi.',
  admin_terms_en = 'Package details:
- Direct Gemini Pro activation on your own Google account (can invite up to 5 Family members).
- Includes 1,000 Flow AI credits and 5 TB Google One storage.

Process & delivery:
- Enters the evening processing queue after you provide the Google email and password (avoid using your primary email).

Usage rules:
- The Google account must be fresh: never subscribed to or trialed Gemini or YouTube Premium, and never joined any Google Family group.
- Not all accounts are eligible for the offer; if ineligible, please provide another fresh Google account.
- Use the credits and features promptly after activation.

Warranty:
- No warranty.',
  admin_activation = '1. Siapkan akun Google fresh (belum pernah langganan/trial Gemini maupun YouTube, dan belum pernah bergabung di Google Family).
2. Kirimkan email dan password akun Google tersebut ke admin AXVARA setelah pembayaran (hindari memakai email utama).
3. Tunggu antrean proses pada malam hari hingga admin mengonfirmasi paket Gemini Pro aktif.',
  admin_activation_en = '1. Prepare a fresh Google account (never subscribed/trialed Gemini or YouTube, and never joined a Google Family group).
2. Send the Google email and password to AXVARA admin after payment (avoid using your primary email).
3. Wait for evening queue processing until admin confirms Gemini Pro is active.',
  admin_copy_fingerprint = '19nqyafluyh',
  updated_at = datetime('now')
WHERE id = 19032
  AND wr_variant_id = '9d77058f-12ea-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '19nqyafluyh'
    OR COALESCE(admin_terms, '') NOT LIKE '%malam hari%'
    OR COALESCE(admin_terms_en, '') NOT LIKE '%evening processing queue%'
  );

-- 6. Bstation — Premium 5 Bulan (#28, vid=57, WR)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun sharing Bstation Premium.
- Durasi 4–5 bulan.
- Disarankan menonton lewat website/browser (Chrome).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; data pesanan tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Login hanya di 1 perangkat, memakai email (bukan Google).
- Dilarang mengubah billing maupun informasi akun.
- Akun sharing: riwayat tontonan tercampur dan limit layar bisa terjadi pada episode VIP; tidak menerima komplain limit.
- Bila terkena limit, unduh episode untuk ditonton sementara.

Garansi:
- Garansi 1 bulan.
- Garansi hangus bila melanggar aturan.',
  admin_terms_en = 'Package details:
- Shared Bstation Premium account.
- 4–5 month duration.
- Watching via web browser (Chrome) is recommended.

Process & delivery:
- Delivered automatically after payment confirmation; order details appear on the Track Order page and in your email.

Usage rules:
- Log in on 1 device only using email sign-in (not Google).
- Do not change billing or account details.
- Shared account: watch history is shared and screen limits may occur on VIP episodes; screen limit complaints are not accepted.
- If you hit a screen limit, download the episode to watch offline temporarily.

Warranty:
- 1-month warranty.
- Warranty is void if usage rules are violated.',
  admin_copy_fingerprint = '1qu2dqx4pg5',
  updated_at = datetime('now')
WHERE id = 57
  AND wr_variant_id = '7312b303-1540-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '1qu2dqx4pg5'
    OR COALESCE(admin_terms, '') NOT LIKE '%Durasi 4–5 bulan%'
    OR COALESCE(admin_terms_en, '') NOT LIKE '%4–5 month%'
  );

-- 7. iLovePDF — Sharing 300 Hari (#32, vid=62, WR)
UPDATE product_variants
SET
  admin_terms = 'Detail paket:
- Akun sharing iLovePDF Premium siap pakai.
- Durasi 9–10 bulan (sekitar 300 hari).

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Login hanya di 1 perangkat, memakai email dan kata sandi (bukan Google).
- Dilarang mengubah email atau password.
- Dilarang mengutak-atik pembayaran maupun informasi akun lainnya.

Garansi:
- Garansi 30 hari selama aturan pemakaian dipatuhi.',
  admin_terms_en = 'Package details:
- Ready-to-use shared iLovePDF Premium account.
- 9–10 month duration (approx. 300 days).

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Log in on 1 device only using email and password (not Google sign-in).
- Do not change the email or password.
- Do not alter billing or any other account information.

Warranty:
- 30-day warranty while usage rules are followed.',
  admin_activation_en = '1. Open ilovepdf.com or the iLovePDF app.
2. Choose email sign-in (not Google).
3. Enter the email and password from your order.
4. Done, Premium features are ready to use.',
  admin_copy_fingerprint = '22nv02d73zf',
  updated_at = datetime('now')
WHERE id = 62
  AND wr_variant_id = '48842698-1340-11f1-bf18-bc241112a182'
  AND (
    admin_copy_fingerprint IS NOT '22nv02d73zf'
    OR COALESCE(admin_terms, '') NOT LIKE '%Durasi 9–10 bulan%'
    OR COALESCE(admin_terms_en, '') NOT LIKE '%9–10 month%'
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 8. Disney+ Hotstar — Premium 3U 30 Hari -> Premium 4U 30 Hari (#34, vid=65, WR)
UPDATE product_variants
SET
  label = 'Premium 4U 30 Hari',
  admin_terms = 'Detail paket:
- Akun sharing Disney+ Hotstar Premium untuk 4 pengguna (anti limit).
- Durasi 30 hari.

Proses & pengiriman:
- Dikirim otomatis setelah pembayaran terkonfirmasi; detail akun tampil di halaman Lacak Pesanan dan email.

Aturan pakai:
- Hanya untuk 1 perangkat.
- Dilarang mengubah pengaturan akun atau mengganggu pengguna lain.

Garansi:
- Garansi 25 hari selama aturan pemakaian dipatuhi.',
  admin_terms_en = 'Package details:
- Shared Disney+ Hotstar Premium account for 4 users (anti-limit).
- 30-day duration.

Process & delivery:
- Delivered automatically after payment confirmation; account details appear on the Track Order page and in your email.

Usage rules:
- Use on 1 device only.
- Do not modify account settings or disrupt other users.

Warranty:
- 25-day warranty while usage rules are followed.',
  admin_activation = '1. Baca panduan login di axvara.tech/go/disney-login.
2. Login menggunakan data akun dari pesanan pada 1 perangkat.
3. Selesai, Disney+ Hotstar siap ditonton.',
  admin_activation_en = '1. Read the login guide at axvara.tech/go/disney-login.
2. Sign in on 1 device using the account details from your order.
3. Done, Disney+ Hotstar is ready to watch.',
  admin_copy_fingerprint = '15dl69c3nhu',
  updated_at = datetime('now')
WHERE id = 65
  AND wr_variant_id = 'd3f1027b-3b43-11f1-94d1-bc241112a182'
  AND (
    label IS NOT 'Premium 4U 30 Hari'
    OR admin_copy_fingerprint IS NOT '15dl69c3nhu'
    OR COALESCE(trim(admin_terms), '') = ''
    OR COALESCE(trim(admin_terms_en), '') = ''
    OR COALESCE(trim(admin_activation), '') = ''
    OR COALESCE(trim(admin_activation_en), '') = ''
  );

-- 9. Bump revisi cache katalog publik
INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0182-sync-changed-supplier-copy', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
