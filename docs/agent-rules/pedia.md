# Aturan agent — Pedia (SMM)

## Pool Kurasi Mandiri ~500 Layanan, Live Order Monitoring Anonim & Perombakan UI Pedia — 6 Desember 2026 (lokal → rilis via CI)

- **Self-Healing Curated Pool & Kurasi Ulang (`src/lib/pedia/indosmm-auto-catalog.ts`, `src/lib/cron/lite/jobs/pedia.ts`, `src/app/api/supplier-sync/route.ts`, `src/lib/pedia/sync.ts`, `src/lib/pedia/service-stats.ts`, `src/app/api/admin/pedia/services/route.ts`):**
  - Menggantikan materialisasi penuh ~3.100 layanan dengan **`rebalancePediaCuratedPool`** (`PEDIA_POOL_TARGET_MAX = 520`, `selectPediaPoolWinners` deterministik per bucket `platform × metric × targetKind × inputKind × region × refillBucket` dengan kuota 4/3/2 dan jaminan ≥1 pemenang per produk/platform).
  - **Kurasi ulang otomatis (`recureLegacy: true`):** menonaktifkan varian lama/non-pemenang (`is_active=0`, `auto_disabled_reason='pool_replaced'|'health_degraded'|'service_missing'`, **tidak pernah** menghapus baris DB agar FK order lama aman, serta **selalu menghormati** `auto_disabled_reason='manual'`), menyatukan pemenang ke produk kanonik (mencegah duplikasi slug `auto-*`), dan menyelaraskan harga `G2` (`markup 45%`, `min_profit Rp1.500`, `min_order Rp2.000`).
  - **Auto-healing, konsolidasi produk kanonik & pembaruan deskripsi Bahasa Indonesia (v4):** ketika `applyPediaDiff`, `/api/supplier-sync`, atau `reconcilePediaAutoTierHealth` menonaktifkan layanan karena hilang (`present=0`) atau degradasi kesehatan (`health_degraded`), checkpoint `pedia_pool_v4_rebalanced_at` diinvalidasi (`invalidatePediaPoolRebalanceCheckpoint`) sehingga tick cron berikutnya otomatis mempromosikan pengganti sehat terbaik di bucket yang sama (15 upsert/tick resumable sampai `done=true`, atau 1-klik di Admin via tombol **`Kurasi Ulang (~500)`** → `POST /api/admin/pedia/services { action: "rebalance_pool" }`). Rebalance secara FK-safe memindahkan tier pemenang yang sempat tertinggal di produk duplikat `auto-*` ke produk kanonik (termasuk `comments-custom-*`) dengan menonaktifkan baris duplikat tanpa menghapus baris DB, lalu mematikan produk `auto-*` yang kosong, serta menyegarkan `description_md` & `checklist_json` produk/tier `managed='auto'` ke Bahasa Indonesia natural (`TARGET_KIND_ID_LABEL`) tanpa menyentuh deskripsi produk `managed='curated'`.
  - **Parser metrik, filter `[DELAY]` / negara asing, & ambang sehat ketat:** `classifyIndoSmmService` membaca metrik dari `rawName` terlebih dahulu sebelum kategori (mencegah kategori Promo gabungan `[Followers / Likes / Views]` melabeli Likes/Views sebagai Followers; `Likes + Impressions` dipetakan ke Likes; Instagram Video/Reels Views ke `reel`), menolak kategori/nama `[DELAY SEMUA]`/`[OFF]`/`[MAINTENANCE]` (`isSupplierMarkedUnavailable`) dan target negara asing (`isForeignCountryTargeted`), sementara `selectPediaPoolWinners` menolak layanan bervolume lemah (`orders_7d >= 10` dengan `cancel >= 25%` atau `success < 80%`) serta menghindari kandidat lemah (`orders_7d >= 5`) saat ada cadangan sehat di bucketnya.
  - **Penamaan AXVARA, Deskripsi Bersih & Refill Jujur:** `formatAxvaraServiceName` melakukan normalisasi Unicode NFKC, decode entitas HTML, `whiteLabel`, dan menghapus emoji/`[Max ...]`/`Cancel Enable`/`~`; `extractRefillDays` memetakan `Lifetime ♻️` → `3650` (`Refill Lifetime`) + mendukung `30 Days Guaranteed` dan mewajibkan `api_refill === 1` pada tier pool otomatis. Di laci detail pembeli (`describePediaServiceForMember` + `cleanPediaSpecDescription` + `alignSpecDescriptionRefill` di `src/lib/pedia/member-monitor.ts`), deskripsi mentah bridge IndoSMM dibersihkan dari emoji panel, markdown `**`, baris spek duplikat/kontradiktif (`Quality`/`Start`/`Speed`/`Refill`/`Minimum`/`Maximum`), handle/istilah pihak ketiga (`jasajoki`/`bonstore`/`provider lain`), dan teriakan ALL-CAPS menjadi `linkExample` netral + daftar `notes: string[]` berbutir, dengan `refillText` selalu selaras ke `t.refill_days` + `s.api_refill` (`No Refill` bila `api_refill=0`) dan klaim refill positif dibuang pada tier `No Refill`. Di Admin Pedia (`GET /api/admin/pedia/services?refill_mismatch=1`, `ServicesPanel.tsx`, helper `hasManualOnlyRefillClaim` di `terms.ts`), tersedia filter & badge peringatan **Klaim refill tanpa tombol API** untuk memantau layanan IndoSMM yang menyebut refill tanpa tombol API otomatis.
- **Monitoring Order Live White-Label & Detail Publik Checkout (`src/lib/pedia/member-monitor.ts`, `src/lib/buyer-account/routes/pedia-monitor.ts`, `src/app/api/pedia/catalog/route.ts`, `src/components/pedia/{PediaMemberHubClient,ServiceInfoCard}.tsx`):**
  - `GET /api/account/pedia-monitor?liveTierId=<id>` (member-only) mengambil feed publik `https://indosmm.web.id/adminapi/v2/orders?service_ids=<sid>&limit=100&sort=date-desc` dengan cache memori 60 detik, **membuang 100% PII & identitas supplier** (`user`, `link`, `ip_address`, `id`, `charge`, `provider`, `service_id`, `service_name`), mengembalikan distribusi status + label `lancar`/`padat`/`melambat` + maks 15 baris progres anonim, dengan fallback statistik 7 hari saat upstream gagal.
  - `GET /api/account/pedia-monitor?sort=best|popular|cheap` menambahkan sortir `Terstabil` / `Paling Ramai` / `Termurah` serta daftar `serviceOptions` aktif untuk picker Monitoring Live.
  - `GET /api/pedia/catalog?describeTierId=<id>` (publik, cache 300 dtk, white-label) memberi akses detail deskripsi/syarat layanan on-demand langsung di `ServiceInfoCard` (`/pedia/o/[slug]`) tanpa menambah rute Edge baru.
  - UI `/pedia/monitoring`, bar beranda `/pedia`, dan `PediaNavbar` (`Monitoring`) dibersihkan penuh dari dot dekoratif, `Pilihan AI`, skor `AI X/100`, KPI internal `Selesai 24 jam`/`Proteksi auto-jeda`, dan memperbaiki posisi panah seluruh `<select>` (`appearance-none pl-3.5 pr-9` + `ChevronDown`); item `Monitoring Pedia` dihapus dari dropdown profil `AccountNavMenu`.

## Otomasi Penuh IndoSMM (A1–A4), Health Guard, Cancel/Refill Member, Tiket Hybrid & Bridge Web Member — 6 Desember 2026 (lokal → rilis via CI)

- **Keputusan owner A1–A4 (`src/lib/pedia/{indosmm-auto-catalog,ops-config,sync,service-stats}.ts`):**
  - **A1 (Cakupan & Health Guard):** `materializeIndoSmmAutoCatalog` mematerialisasi layanan IndoSMM `Default` dan `Custom Comments` ke produk/varian `managed='auto'` (menolak produk non-SMM lewat `isNonSmmSupplierService` dan memverifikasi target lewat `detectPediaLink`), sementara `reconcilePediaAutoTierHealth` menjeda otomatis bila `orders_7d >= 3` dengan `cancel_rate >= 40%` atau `ai_score < 55` (`health_degraded`) dan memulihkan saat `cancel_rate < 25%` dan `ai_score >= 65`. Jangan mengendurkan `isPediaPremiumToolCandidate` agar guard kontrak `tests/pedia-sales-policy-guards.test.ts` tetap utuh.
  - **A2 (Dynamic Pricing `G2`):** varian `managed='auto'` memakai formula `G2` (`markup 45%`, `min_profit Rp1.500`, `PEDIA_AUTO_MIN_ORDER_RP = 2_000`) dan `sync.ts` menyegarkan harganya mengikuti perubahan tarif IndoSMM baik naik maupun turun tanpa menonaktifkan dengan alasan `margin`. Varian `managed='curated'` tetap memakai penjaga margin PD-32/H-18 (`auto_disabled_reason='margin'`).
  - **A3 (Tiket Hybrid + Auto-Refill, tanpa Cancel Tiket — diperbarui 6 Des 2026):** `src/lib/pedia/tickets.ts` membatasi pembuatan tiket baru ke kategori `["refill", "speed_up", "other"]` (menolak `category: "cancel"` dengan `400 invalid_category`, sembari mempertahankan kompatibilitas baca `PediaTicketStoredCategory` untuk baris historis D1). Eksekusi API langsung (`executePediaRefill`) dicoba otomatis saat kategori `refill` memenuhi syarat (`answered`), lalu meneruskan ke VPS `callPediaProxy("indosmm", "ticket_create", ...)` saat `supplier_order_id` ada, dan bila proxy/sesi web gagal (`404`/`503`/timeout/cookie belum diset) wajib langsung mengalihkan ke `waiting_admin / fallback_admin` + notifikasi admin tanpa mengembalikan error ke member. Seluruh tampilan tiket member wajib melewati `whiteLabel(...)` dan tidak pernah mengekspos `forward_status`, `supplier_ticket_ref`, `supplier_order_id`, atau kata `"IndoSMM"`.
  - **Cancel 1-klik (`src/lib/pedia/cancel-action.ts`, `followup.ts`, `dispatch.ts`):** pembatalan item `queued` tanpa `supplier_order_id` oleh member aktif melakukan transisi atomik ke `canceled` + auto-refund Saldo Belanja; item `submitted`/`in_progress` ber-`api_cancel=1` diteruskan ke `/indosmm/cancel` (`cancel_status`) dan disinkronkan saat cron poll berakhir `canceled` → `finishWithFollowup` auto-refund. Jalur cancel `pending` tamu dan kontrak JSON `{ ok: true, code, status: "dibatalkan" }` dipertahankan 100% di halaman pesanan (`/akun/pesanan` & `/pedia/pesanan/[code]`).
  - **Menu Web Member AXVARA Pedia, Update Log & Bridge VPS (`src/lib/pedia/{member-monitor,service-updates,proxy}.ts`, `src/components/pedia/PediaMemberHubClient.tsx`, `/pedia/monitoring`):** halaman langsung `/pedia/monitoring` (satu-satunya pintu dari `PediaNavbar` dan bar utilitas beranda Pedia; `/akun/pedia-hub` dihapus dari Console & dialihkan ke `/pedia/monitoring`, dan `Monitoring Pedia` dihapus dari dropdown profil `AccountNavMenu`) menyediakan **Rekomendasi AI**, **Monitoring Live + Cek Spek Live** (`/indosmm/service_description` ter-cache white-label di VPS, fallback katalog lokal), **Update Layanan** (`pedia_service_updates` terisi otomatis oleh `materializeIndoSmmAutoCatalog` & `reconcilePediaAutoTierHealth`, dipangkas maks 300 baris, entitas HTML `&amp;`/`&quot;`/`&#39;` didekode aman), serta **Refill & Tiket** (tanpa fitur cancel di tiket), dan terkunci ketat bagi tamu non-login (`401` + gate ajakan login). Token AI-client member `axv_mcp_` resmi dicabut sebelum rilis.

## Refund Otomatis Member & Refund Saldo Admin (`finishWithFollowup` & `OrdersPanel`) — 5 Desember 2026 (lokal → rilis via CI)

- **`finishWithFollowup` (`src/lib/pedia/followup.ts`):** begitu item beralih atomik ke `canceled` atau `partial`, sistem mencoba auto-refund Saldo AXVARA via `executeOrderWalletRefund` (`idempotencyKey = wallet:auto-refund:pedia:<code>`) bila budget D1 cukup (`db.canSpend(8)`) dan pembeli memiliki `buyer_users` aktif (`buyer_user_id` / Telegram tertaut): `100%` plafon (`subtotal - credit_used`) untuk `canceled`, dan `Math.floor(paidCeiling * remains / quantity)` untuk `partial` ber-`remains` integer positif. Keberhasilan auto-refund langsung menandai `pedia_followups.state = 'handled'` dalam batch yang sama (`handled_by = 'system:auto_wallet_refund'`), menghentikan email/DM instruksi WA manual untuk kasus tersebut; order tamu dan `partial` tanpa `remains` tetap `open`.
- **Antrean Admin & Guard Resubmit (`src/app/api/admin/pedia/orders{,/[code]}/route.ts`, `src/components/admin/pedia/OrdersPanel.tsx`):** `OrdersPanel` menampilkan badge `Refund Saldo` dan tombol **`Refund ke Saldo AXVARA`** (`OrderWalletRefundDialog`) untuk nominal penuh maupun partial kapan saja; `POST /api/admin/pedia/orders/[code]` (`action: "resubmit"`) menolak HTTP `409 already_refunded` bila `wallet_ledger` sudah mencatat refund pada `order_code` terkait.

## Hardening Wave P1 (margin semua paket, cancel/expire, email Telegram, refill jujur & antrean admin) — 1 Desember 2026 (lokal → publikasi via CI)

- **Guard margin semua paket (`src/lib/pedia/sync.ts`, H-18):** `applyPediaDiff` kini memeriksa `passesMarginGuard` pada **semua** paket di `pricedPackages` (bukan hanya paket terkecil yang punya bantalan lantai `minOrderRp`/`minProfitRp`), sehingga lonjakan rate pada paket besar langsung menonaktifkan tier (`auto_disabled_reason='margin'`) dan memberi alert admin.
- **Web cancel & `expirePediaCheckouts(db, orderCode?)` (`src/lib/pedia/expire.ts`, `src/app/api/pedia/orders/[code]/cancel/route.ts`, `src/app/api/pedia/orders/route.ts`, `src/lib/telegram/{pedia-checkout,handlers/payment-dispatch}.ts`, H-19):** `expirePediaCheckouts` mendukung target `orderCode` spesifik (menghindari starvation `LIMIT 5`) + `ORDER BY i.id ASC` pada sweep massal, dan langsung dipanggil setelah `transitionPendingOrder` di web cancel maupun rollback gagal-setup pembayaran agar target segera bebas dipesan ulang tanpa `409 duplicate_active_order`.
- **Filter email Telegram pada sweep Pedia (`src/lib/pedia/{dispatch,notify-retry}.ts`, H-20):** kedua query discovery email menambahkan `AND COALESCE(o.customer_email,'') LIKE '%@%'` sehingga order Pedia Telegram (`customer_email = NULL`) tidak menyumbat `LIMIT 5`/`LIMIT 6` atau menelantarkan email pembeli web.
- **Kejujuran refill & antrean admin (`src/lib/pedia/refill-action.ts`, `src/app/api/admin/pedia/{orders,overview}/route.ts`, H-21):** `executePediaRefill` mengembalikan `{ ok: false, status: 409, reason: "supplier_rejected" }` saat ditolak supplier (`api_error`) dan `{ ok: false, status: 502, reason: "needs_check" }` + alert `notifyPediaNeedsCheck` saat proxy gagal/exception; `GET /api/admin/pedia/orders` memprioritaskan `refill_status IN ('manual_requested','needs_check','requested')` di atas order normal (mencegah refill order lama terpotong `LIMIT 100`), dan `GET /api/admin/pedia/overview` menghitungnya di `counts.needs_check` serta `counts.refill_pending`.

## Hardening Wave P0 (konfirmasi harga prefetched & privasi kode `AXP-`) — 1 Desember 2026 (lokal → publikasi via CI)

- **Konfirmasi perubahan harga web (`src/app/pedia/o/[slug]/order-client.tsx`):** quote yang datang dari `prefetch` wajib melewati gerbang konfirmasi perubahan harga yang sama dengan quote on-demand (`readyQuote !== currentQuote && readyQuote.total !== packageTotal` → simpan quote & hentikan submit pertama agar pembeli menyetujui nominal baru dulu sebelum klik Bayar kedua).
- **Privasi `duplicate_active_order` Telegram (`src/lib/telegram/pedia-checkout.ts`):** `existingOrderCode` berikut tombol status hanya ditampilkan bila order aktif dimiliki `telegram_user_id` pemanggil pada `sales_channel='telegram'`; duplikat milik pembeli/kanal lain tetap menolak tanpa menyingkap kode `AXP-`.

Job `pedia_orders` dimuat dinamis dari `src/lib/cron/lite/jobs/pedia.ts`. Dispatch/poll tetap berjalan sebelum cek saldo IndoSMM (checkpoint 5 menit) dan refresh statistik layanan. Gagal dispatch tetap ditandai sebagai subjob inti gagal; penanda sukses dikelola route.

## Saldo IndoSMM habis = tertahan, bukan needs_check — 29 November 2026 (lokal, publikasi via CI `main`)

- Meniru Market `blocked_balance` tanpa status/migrasi baru (CHECK `pedia_order_items.status` tetap). Bila `/indosmm/add` dijawab **2xx** `{error:"Not enough funds on balance"}` (`kind:"api_error"`, order pasti belum dibuat; VPS menghapus reservasi idempotensi), `dispatchOne` mengembalikan item ke `queued` (`submit_attempts-1`, `lease_until=+10 menit`, `last_error="saldo_indosmm_habis: ..."`, helper `src/lib/pedia/balance-block.ts`). Cron mengulang tiap 10 menit; setelah top up pulih otomatis. Telegram admin "💰 Saldo IndoSMM habis" hanya pada blok pertama. Lewat 72 jam sejak `paid_at` → `needs_check` dengan pesan saldo.
- `callPediaProxy` memberi `api_error` HANYA untuk 2xx + `{error}`. Non-2xx dengan `{error}` (409 `indosmm_add_needs_check`, 502/503/504) = `http` (ambigu) → `needs_check`, tidak pernah retryable. Efek samping: refill non-2xx kini `needs_check`, bukan `supplier_rejected`.
- Admin: `canResubmit` juga true untuk baris balance-blocked dan baris lama `needs_check` ber-`last_error` "Not enough funds on balance" (`can_quick_retry` di API). `resubmit` untuk kasus ini cukup `confirm:true` (UI "Coba lagi", satu konfirmasi), CAS atas status/attempts/last_error yang dibaca; baris lama juga mengurangi `submit_attempts`. `cancel_manual` tetap boleh. Label admin "Tertahan: saldo IndoSMM habis" (bukan "Sedang kami cek"); copy pembeli tidak berubah.

## Pemesanan & Refill Native di Bot Telegram (`@Axvara_bot`) — 25 November 2026 (lokal, publikasi via CI `main`)

- Pembeli dapat memesan Pedia langsung di DM `@Axvara_bot` lewat tombol hijau `📈 Sosmed Pedia` (`pdh`), reply menu `📈 Sosmed`, `/pedia`, atau **tempel link media sosial langsung di chat** (`detectPediaLink` → `pd_linkctx:` → lompati prompt link). Rail pembayaran = **QRIS + Crypto (NOWPayments)** saja (tanpa email/WA, tanpa env/migrasi baru); gerbang tetap `PEDIA_ENABLED=true` & `PEDIA_ORDERS_ENABLED=true`.
- Modul inti: `src/lib/telegram/handlers/pedia.ts`, `src/lib/telegram/pedia-checkout.ts` (termasuk guard harga/margin PD-33), `src/lib/telegram/messages/pedia.ts`, serta helper bersama `src/lib/pedia/refill-action.ts` (`executePediaRefill` — dipakai bersama oleh `POST /api/pedia/orders/[code]/refill` dan callback `pdrf:<kode>` dengan `ownerBound` + cooldown 24 jam atomik).
- Pembatalan/kegagalan definitif di Telegram tetap menggunakan daftar restock kosong `[]` dan mengekspirasi `pedia_order_items` tanpa menyentuh stok Market. DM lunas dimiliki tunggal oleh `notifyTelegramBuyerPaid`; DM selesai (+ tombol `♻️ Ajukan Refill` bila eligible) & tindak lanjut `partial`/`canceled` dikirim lewat `notifyPediaCompleted` / `sendPediaBuyerMessage` (terpagar `buyer_notice_log`). Seluruh salinan pembeli tetap 100% white-label.

## Simpan harga kurasi dari admin — 21 November 2026 (lokal)

- POST tier menyimpan `input_kind`, `drop_label`, `speed_per_day` dan harga paket pada INSERT yang sama; bila tidak ada paket yang dapat dihargai, gagal tanpa menulis tier. Custom Comments memakai batas jumlah yang sama dengan quote.
- PUT menyimpan edit tier bersama harganya; edit paket/step produk dan reprice semua tier memakai satu batch D1. Gagal tulis berarti rollback, bukan `saved:true`; naikkan revisi katalog hanya setelah berhasil.

## Expiry tanpa restock lintas katalog — 18 November 2026 (lokal)

Guard SQL apps/legacy NULL kini berlaku di **kedua** helper bersama,
`transitionPendingOrder` dan `transitionPendingPaymentOrder`, termasuk cron
expiry/`stale_initializing`. Pedia dan Games tidak boleh menulis stok produk/
varian atau sold_count Market dari ID item; pertahankan daftar restock kosong
pada caller Pedia. Fixture ID bertabrakan + Games `items=[]` dan D1 native
terverifikasi lokal; bukan koreksi data/deployment produksi.

## Keputusan owner 13 November 2026 — IndoSMM satu-satunya supplier (menggantikan bagian 12 November)

Bagian 12 November di bawah adalah **snapshot historis yang digantikan**; jangan
menghidupkan kembali katalog otomatis/ProviderSMM dari catatan itu.

- **Supplier jual.** `src/lib/pedia/sales-policy.ts`: `PEDIA_SALE_PROVIDER='indosmm'`
  untuk katalog/pembanding/draft-aktivasi admin/shortlist/overview. Quote publik memakai
  `isPediaProvider` (hanya IndoSMM); token order non-IndoSMM ditolak 409 sebagai quote tidak valid.
  Payload `provider_retired` tetap berlaku di admin produk.
  Katalog publik menampilkan tier kurasi IndoSMM yang aktif dan punya cermin live
  (batas/harga); baris supplier lain yang masih aktif di D1 TIDAK pernah dijual.
  Sesudah verifikasi token, retry order tersimpan dicari lewat `quote_id` sebelum guard order baru.
- **ProviderSMM dihapus dari kode.** `auto-catalog.ts`, `metadata-refresh.ts`,
  `supplier-descriptions.ts`, proxy `/psmm/*`, jalur materialisasi/deskripsi,
  `pedia_diff_*`, dan panel/endpoint khusus katalog otomatis sudah tidak ada.
  Jangan menambah cabang supplier baru.
- **Diff VPS supplier lama (sementara).** `/api/supplier-sync` membalas HTTP 200
  `{ok:true, ignored:true}` untuk `source:"providersmm"` TANPA menulis D1, agar
  snapshot VPS maju tanpa retry berulang; hapus cabang ini setelah VPS berhenti
  mengirim. Diff IndoSMM tidak berubah (validasi IDR/batas 100, checkpoint
  `pedia_indosmm_diff_*`, ack non-2xx pada tulis parsial).
- **VPS 13 November 2026.** `PROVIDERSMM_API_KEY` di `/opt/axvara/wr-proxy/.env`
  dikomentari (backup `.env.bak-psmm-20261113050941`), service restart, `/health`
  kini `psmm:false`; log hanya loop diff IndoSMM 10 mnt + WR/SK 3 mnt. Kode psmm di
  repo proxy BELUM dibersihkan (follow-up), jadi cabang 200-`ignored` di
  `/api/supplier-sync` tetap dipertahankan sebagai fallback tanpa tulis D1.
- **Skema 0117 tetap.** Kolom `managed`/`managed_snapshot_at` dipertahankan karena
  prod sudah menerapkan 0117, tetapi **inert sejak 13 November 2026** (tidak
  dibaca/ditulis jalur jual). Migrasi data ada di paket B2 di bawah.
- **Order lama.** `pedia_order_items.supplier` yang tidak dikenal build ini
  dirender generik dan TIDAK pernah dispatch (`needs_check`); jangan hapus/remap
  baris sebelum migrasi pembersihan data dijalankan.
- **Nilai operasional.** Minimum order dan ambang alert saldo selalu dari env
  (`src/lib/pedia/ops-config.ts`: `PEDIA_MIN_ORDER_RP`, `PEDIA_BALANCE_ALERT_RP`);
  GET admin settings mengembalikan nilai EFEKTIF itu, bukan nilai tersimpan.

### Migrasi data B2 — purge ProviderSMM + reaktivasi kurasi IndoSMM (13 November 2026)

- **`0119_pedia_providersmm_purge.sql`.** Idempoten + FK-safe. Menghapus HANYA
  order legacy yang cocok guard (`item status='expired'` + `supplier_order_id IS NULL`,
  order `order_kind='pedia'`, `paid_at IS NULL`, `payment_status='expired'`,
  `status IN ('expired','kadaluarsa')`) beserta dependennya (payments, invoice
  history, notice log, claims, followups, credits/ledger, dst.), lalu tier
  `providersmm` tanpa referensi order, produk yang hanya berisi tier supplier lama
  (auto/`psmm-`, atau seluruh tier-nya psmm) tanpa order, mirror/statistik/saldo
  providersmm, dan key `store_settings` `pedia_pending:*`, `pedia_psmm_*`,
  `pedia_managed_*`, `pedia_diff_*`, `pedia_balance_alert_at`,
  `pedia_balance_checked_at`. Prefix `pedia_indosmm_*`, kolom 0117,
  `pedia_tiers_archive0062*`, IndoSMM/Market/Games tidak disentuh. Item/order yang
  tidak cocok guard bertahan, sehingga tier/produknya ikut bertahan.
- **`0120_pedia_indosmm_reactivate.sql`.** Daftar ID dihitung dari SELECT baca-saja
  produksi memakai helper repo (`pediaBounds`/`computePediaPrice`/`passesMarginGuard`,
  minimum order env): curated indosmm nonaktif, alasan NULL/margin, mirror `present=1`,
  rate>0, tipe cocok, margin paket termurah lulus, bukan premium tool, dan bukan ID
  yang dinonaktifkan 0089. Hasil aktual 13 November: **21 tier** (5 alasan NULL +
  16 margin pulih); 149 dari 190 kandidat adalah deaktivasi sengaja 0089 sehingga
  tidak dihidupkan. Tabel lengkap: `B2-reactivation.md` (orchestration).
  Guard `supplier='indosmm' AND managed='curated' AND is_active=0` membuat re-run
  tidak mengubah apa pun.
- **UI admin (13 November 2026).** `PediaManager.tsx` = `PageHeader` + 3 StatCard
  (saldo IndoSMM dengan aksi outline "Periksa", produk siap dijual, perlu tindakan)
  dan 4 tab **Perlu tindakan · Produk · Layanan IndoSMM · Pengaturan**; `?tab=` lama
  dipetakan (`orders` → Perlu tindakan, `services`/`curation` → Layanan IndoSMM,
  `credits` → Produk), default Perlu tindakan bila ada tindakan. Panel di
  `src/components/admin/pedia/` (`OrdersPanel`, `ProductsPanel`, `ProductEditor`,
  `ServicesPanel`, `SettingsPanel`, `shared`), tiap tab memuat datanya sendiri dan
  TIDAK merender judul/deskripsi sendiri (satu PageHeader per halaman). Tab "Perlu
  tindakan" HANYA memuat pesanan yang memerlukan tindakan dengan seluruh guard aksi
  existing; riwayat penuh ada di Pesanan utama (`/admin?section=orders&kind=pedia`)
  dan ditautkan dari toolbar. Tab "Arsip lama" dihapus (API kredit tetap); kurasi =
  "Bandingkan per kebutuhan" di Layanan IndoSMM; minimum order/ambang saldo read-only
  dari konfigurasi server. Payload mutasi dan guard API tidak berubah. Implementasi
  lokal; UI3 belum di-commit dan publikasi melalui CI.

## Snapshot historis 12 November 2026 — katalog otomatis Pedia (ProviderSMM), digantikan 13 November

Satu fitur (implementasi lokal; publikasi lewat CI). Bootstrap produksi, deployment, dan
QA admin produksi belum dijalankan — jangan klaim live/terverifikasi.

**Supplier jual saat itu.** `src/lib/pedia/sales-policy.ts`: `PEDIA_SALE_PROVIDER='providersmm'`,
`PEDIA_LEGACY_PROVIDER='indosmm'`. Konstanta ini satu-satunya gate katalog/pembanding/quote/
order/draft-aktivasi admin/shortlist/overview; jangan menyebar cabang supplier baru. Penjualan
baru IndoSMM → 409 `provider_retired`; URUTAN ORDER WAJIB: lookup order tersimpan via `quote_id`
LEBIH DULU, baru gate. Dispatch/poll/refill/refund supplier-generic via
`pedia_order_items.supplier`; jangan remap tier/produk/snapshot lama. Diff VPS ProviderSMM
ditulis ke cermin D1 (`applyPediaDiff`, checkpoint `pedia_diff_*`; IndoSMM `pedia_indosmm_diff_*`),
validasi IDR/batas 100/ack non-2xx parsial dipertahankan; jangan hapus katalog dari delta tanpa ID.

**Skema 0117.** `managed` (`curated` default / `auto`) di `pedia_products` DAN `pedia_tiers`,
plus `pedia_tiers.managed_snapshot_at`. Deskripsi BUKAN tabel: satu snapshot JSON tervalidasi di
`store_settings.pedia_psmm_desc_snapshot`.

**Materialisasi (`auto-catalog.ts`).** Satu produk+tier `auto` per layanan, slug
`psmm-<service_id>`, G2 default, paket kanonis dari batas API, `input_kind='comments'` hanya
Custom Comments; maks 25/pemanggilan. Kepemilikan diperiksa SEBELUM mutasi; baris kurasi tidak
pernah diubah. Hanya alasan mesin (`service_missing`, `description_*`, `warranty_unconfirmed`,
`terms_conflict`, `type_unsupported`, `platform_*`, `metric_*`, `target_unmapped`,
`premium_tool_excluded`, `bounds_invalid`, `packages_empty`, `invalid_service`) boleh pulih;
`manual`/`margin`/`NULL` tidak pernah dihidupkan mesin. Baris dijeda tetap direkonsiliasi metadata
+ cap versinya sambil mempertahankan `is_active=0`, alasan manusia persis, dan basis
markup/min-profit admin (CAS `is_active`+reason); rencana tidak layak hanya mencap versi.
Mapping qualifier-aware dan hanya target yang dideteksi `detectPediaLink` (Facebook Story,
Spotify album, SnackVideo konten-video ditahan); nama dibersihkan dari badge/emoji supplier.

**Refill.** Durasi hanya dijanjikan bila eksplisit DAN anchor eksplisit koheren; `No Refill`/
`Tidak Bergaransi` menang lebih dulu; klaim tanpa durasi / `api_refill` saja =
`warranty_unconfirmed`; "bulan" tidak dikonversi paksa. Jangan parse nama/deskripsi ke
`refill_days`/min/max tanpa durasi + anchor.

**Deskripsi resmi.** `https://providersmm.id/services`, `HTMLRewriter` native workerd, redirect
manual, timeout 15 dtk, batas 3 MiB; status per baris `ok|empty|oversize`; >3000 karakter =
`oversize` (tidak dijual, TIDAK dipotong); cakupan ±5% per baris; contoh URL target dipertahankan,
kontak/tautan promosi dibuang; `whiteLabel()` di ingest/render. Snapshot dibaca SEKALI per request,
tanpa fetch per pembeli.

**Commit atomik.** Snapshot + enqueue SEMUA layanan present (`pedia_pending:<id>`) + penanda
`pedia_psmm_desc_last_at` dalam SATU `D1.batch`; kegagalan statement mana pun me-rollback
ketiganya (last-good lama tetap otoritatif). Tanpa D1 native = `kept_last_good`. Refresh otomatis
dari heartbeat `supplier-sync` terautentikasi (throttle >6 jam) dan resync admin pertama.

**Antrean durable.** Token generasi acak per ID; enqueue = upsert token (`INSERT…SELECT`, bukan
loop per ID), ack CAS `DELETE … WHERE key=? AND value=?` sehingga enqueue ID yang sama tidak
hilang. Drain `MANAGED_DRAIN_PER_CALL=20` per request, memutuskan aktif/nonaktif dari `present`
cermin terkini (`present=0`/hilang = `service_missing`), sisa tetap pending. Kegagalan baca/tulis
selalu dilaporkan (`errors`), bukan ack palsu.

**Gate penjualan.** Katalog/quote/order baru hanya menerima baris `auto` supplier jual dengan
layanan live valid, deskripsi `ok`, dan cap `managed_snapshot_at` = versi snapshot aktif;
`managedTermsFresh` FAIL CLOSED (cap kosong/beda = tidak dijual). Quote menandatangani
`terms_version`; quote/order baru menolak token tanpa versi/beda versi (409 `service_unavailable`)
SETELAH retry order tersimpan dilayani. Snapshot copy memakai deskripsi resmi; payload publik tanpa
ID/biaya/nama supplier.

**Admin.** Overview: `managed_products/managed_tiers/managed_active/managed_blocked` +
`catalog.{blocked,blocked_total,queue_pending,description_fresh_at}`. Services GET:
`tier_managed/tier_active/tier_disabled_reason/description_status` + filter `?managed=` di SQL
sebelum `COUNT`/`LIMIT`; default semua tipe (kompatibilitas OFF), filter supplier kedua provider
untuk diagnosa riwayat. Resync resumable (`cursor`/`done`, 25/request, validasi penuh, sumber gagal
tidak menyapu). Products PUT: baris/produk `auto` hanya menerima pricing, jeda, tampilan aman
(field sumber dibuang sebelum gate); aktivasi menolak alasan mesin/`margin` ATAU
`managedActivationEligible` gagal (cap versi, cermin valid, `planManagedService` eligible) → 409
`managed_ineligible` tanpa mutasi; jeda/pricing/unpause sah tetap boleh.

**UI & fixture.** *(Histori 12 November 2026; digantikan redesign admin 13 November.)* `PediaManager`: ringkasan berlabel manusiawi, "Tarik ulang" resumable (`busy`
terpisah dari progres dipertahankan, lanjut cursor terakhir, `refresh` request pertama, cursor
tidak maju = error, sukses `done` mengaktifkan kembali + reload). Fixture dev aman:
`scripts/pedia-managed-fixture.mjs` (mencap versi baris auto); helper
`tests/helpers/pedia-managed-fixture.ts`. Comment Likes/Invites belum didukung.

## Perluasan bersama 9 November 2026: Games B2
- Atas keputusan owner di `payments.md`, guard pembayaran bersama kini menerima AXV|AXP|AXG (consent/IPN/callback dan helper gateway); `isValidOrderCode` tetap AXV-only. Ini memperluas snapshot AXV|AXP fase B di bawah, tanpa mengubah katalog, metode, TTL, klaim, restock atau fulfillment Pedia. Games memakai ulang serializer/validator Pedia dan adapter pembayaran existing, bukan cabang finansial baru.

## Keputusan owner 7 November 2026 (final i18n Pedia): metadata, coming-soon, email pembeli
- Metadata setiap route Pedia memakai `generateMetadata` + `requestLocale()` (cookie `axv_locale`; gagal baca = ID). Canonical dan robots TIDAK boleh berubah: jangan menambah/menghapus `alternates.canonical`, dan jangan menambahkan `robots` baru. Route yang page-nya client (status pesanan) menaruh metadata di layout server.
- Halaman "segera hadir" (`PEDIA_ENABLED!=true`) wajib ID/EN dari kamus `pediaCopy`; jangan menulis string baru langsung di page.
- Email pembeli memakai `orders.locale` (kolom existing, default `id`) yang diisi saat create dari locale quote bertanda tangan (`quote.locale ?? locale` request). JANGAN menambah kolom/migrasi baru untuk locale; jangan mengubah sender, penerima, idempotency key, claim/settle, atau retry.
- Bahasa email: subject, judul, paragraf, label detail, CTA, dan footer ID/EN. Nama/deskripsi layanan EN memakai penerjemah fase A (`pediaServiceName`/`pediaServiceText`); angka, batas, dan fakta kebijakan tidak berubah. Pesan followup pembeli mengikuti locale order; notis admin (Telegram/queue) tetap Indonesia.
- Shell email bersama (`renderBrandedNotice` di `src/lib/warung-rebahan/email-forward.ts`) TIDAK diubah oleh Pedia; footer EN diterjemahkan di lapisan `src/lib/pedia/notify.ts`. Jika teks footer shell berubah, tes `tests/pedia-email-locale.integration.test.ts` harus ikut diperbarui (kontrak terpantau).
- Bukti: suite Pedia 57 file/799 tes (metadata ID/EN + canonical, coming-soon, email ID/EN + subject, followup, notis admin, locale create); payment group 22/370; full suite 372/4994 dengan 3 kegagalan hanya file Market (`variant-copy-editor`); tsc error hanya di file tes Market; lint/diff-check bersih. Belum deployment/browser.

## Keputusan owner 7 November 2026 (fase B): rail pembayaran Pedia = QRIS + Sekalipay gateway + crypto NOWPayments
- Checkout Pedia WEB menawarkan rail yang sama dengan Market web: QRIS (bawaan), Sekalipay gateway VA/e-wallet dari katalog kurasi yang SAMA (kanal `SHOPEEPAY` biasa + `DANA_REALTIME` berlabel "DANA"; `SHOPEEPAY_REALTIME` tidak pernah ditawarkan), dan crypto NOWPayments (USD, biaya layanan dari `CRYPTO_SURCHARGE_BPS` + `cryptoFixedFeeCents`/`cryptoPricing(base, ticker)`, minimum per koin ×1,15). Jangan hardcode 1,5%/2%/US$2 atau angka biaya tetap — pakai konstanta/helper (`CRYPTO_SURCHARGE_BPS`, `cryptoFixedFeeCents`, `cryptoPricing`, `cryptoRequiredTotalCents`). Saat `error_code: "payment_method_unavailable"` klien TIDAK pindah ke halaman pesanan: pesan server ditampilkan, quote+prefetch dibuang, metode dimuat ulang, `attempted` direset, dan metode gagal tidak dipilih ulang. **Kegagalan definitif** (`sekalipay_gateway_create_rejected` + GET read-only 404 via `confirmGatewayInvoiceAbsent`) membatalkan order + meng-expire item sehingga quote baru pada target sama bisa 201; selain itu (ambigu/timeout/504/proxy unreadable/GET rate-limited/error/200) klaim DIPERTAHANKAN dan order baru masih `409 duplicate_active_order`. Jangan menambah POST ulang atau membatalkan tanpa bukti GET; detail di `docs/agent-rules/payments.md` aturan teratas.
- Mesin Market dipakai ulang, bukan diduplikasi: `buildMethodCatalog` untuk katalog, bentuk token + `isCanonicalMethodOption` untuk baris bertanda tangan, `createNowpaymentsInvoice`/`createSekalipayGatewayInvoice` untuk invoice, `GatewayPaymentPanel` + `displayCryptoAmount` + `usePaymentConsent` (satu klik → redirect) untuk UI/persetujuan, `build*PaymentView` + klaim poll untuk status, dan rute `POST /api/orders/[code]/payment-consent`.
- Pilihan metode HARUS berasal dari token quote bertanda tangan; metode hilang/tidak sah = 409 `quote_stale` (tanpa fallback diam-diam). Kegagalan rail = 503 `error_code:"payment_method_unavailable"`; ambigu klaim dipertahankan tanpa POST ulang, definitif membatalkan order + item. Client kembali ke QRIS dan memuat ulang daftar metode.
- Pedia TIDAK pernah mereservasi stok Market: klaim order hanya menulis `orders` + `pedia_order_items` (tidak ada UPDATE `products`/`product_variants`). Semua cancel/expiry Pedia karena itu WAJIB memakai daftar restock KOSONG — `transitionPendingOrder(... , [])` di `src/app/api/pedia/orders/route.ts` (crypto definitif, gateway rejected, preclaim) dan `src/app/api/pedia/orders/[code]/cancel/route.ts` — dan `transitionPendingOrder` punya guard SQL `COALESCE(o.order_kind,'apps')!='pedia'` untuk pemanggil bersama (admin/cron/webhook/Telegram). Jangan pernah mengirim `orders.items` Pedia ke restock: `product_id` adalah id `pedia_products` yang bisa bertabrakan angka dengan `products.id` dan menambah stok Market (`tests/pedia-cancel-stock.regression.test.ts` mengunci ini).
- `orders.payment_method` = `qris` | `nowpayments:<ticker>` | `sekalipay_gateway:<channel>`; `payment_account` = `QRIS` | `NOWPayments` | `Sekalipay`. Saat lunas, transisi bersama menulis `crypto`/`sekalipay_gateway` (perilaku Market).
- Expiry order = `min(15 menit, deadline provider)` dan tidak pernah dipanjangkan; pembayaran telat/underpaid crypto → manual review TANPA dispatch. Dispatch Pedia tetap dipicu order `lunas` (`processPediaPaidOrders` via paid-fulfillment + cron), bukan oleh metode.
- Shared module HANYA boleh berubah aditif tanpa ubah signature. Yang disetujui fase B: `isValidBuyerOrderCode` (AXV|AXP) di `src/lib/security.ts` dipakai consent/IPN/callback gateway, serta dua regex kode order di `sekalipay-gateway.ts` menerima AXP. `isValidOrderCode` tetap AXV-only agar route Market tidak melebar.
- Kredit Pedia tetap pensiun (tanpa saldo/refund otomatis); Telegram/WA tidak berubah. Fase B ini lokal: belum deployment, belum ada transaksi provider nyata.

## Keputusan owner 7 November 2026: Pedia memakai bahasa + mata uang Market (fase A)
- Ini MENGGANTIKAN catatan lama "Pedia tetap ID" (termasuk komentar scope di `src/lib/i18n/locale.ts`): seluruh teks pembeli Pedia mengikuti `axv_locale` (ID default) dan harga tampil mengikuti `axv_currency` lewat jalur FX Market. Admin/WA tetap Indonesia.
- Kontrol: `PreferenceControls` Market yang sama di `PediaNavbar` (desktop + mobile), provider `DisplayPreferencesProvider` dipasang di `src/app/pedia/layout.tsx`. Jangan membuat kontrol/endpoint preferensi kedua atau cookie baru.
- Sumber teks: chrome UI di `src/lib/pedia/copy.ts` (+ `terms.ts`, `help-content.ts`, `platforms.ts`, `refill-policy.ts`, `custom-comments.ts`) dengan kunci ID/EN; string baru wajib punya kedua bahasa (fallback ID boleh untuk teks data tak dikenal). Nama/deskripsi/syarat layanan dari DB/manifest diterjemahkan SAAT RENDER (`pediaServiceName`/`pediaServiceText`/`localizePediaServiceCopy`): jangan menambah kolom EN, mengubah migrasi 0086/0093/0102, atau menulis ulang `pedia_tiers` untuk terjemahan.
- Istilah SMM tetap bahasa supplier di kedua locale (No Drop, Less Drop, High Drop, Refill N Days, Refill Lifetime, No Refill, Drop rate, Start time, Speed, Avg time, Success rate); jangan menerjemahkan istilah ini ke bahasa Indonesia/alias baru. Angka, batas min/max, masa refill, anchor, dan fakta kebijakan tidak boleh berubah karena terjemahan; teks EN yang tidak dikenali jatuh ke Indonesia.
- Harga: USD hanya tampilan (server `POST /api/display-prices`, tanpa FX/`usdCents` → Rupiah). Quote, nominal tagihan, dan charge tetap IDR/QRIS; jangan memakai hasil tampilan sebagai nominal order/invoice.
- Galat pembeli dari `/api/pedia/*` memilih ID/EN dari cookie (`pediaApiLocale` + `pick`), tanpa cookie = Indonesia; jangan mengubah status code, `error`/`message` keys, atau field lain saat menerjemahkan.
- Fase B (rail Sekalipay gateway VA/e-wallet + crypto NOWPayments di checkout Pedia) DISETUJUI dan diimplementasikan 7 November 2026 — lihat seksi teratas. `payment_method` kini dinamis dari token; jangan mengembalikannya ke `qris` hardcoded.
- Bukti fase A: suite Pedia 50 file/762 tes lulus (termasuk `tests/pedia-i18n.behavior.test.tsx` untuk EN beranda/order, switcher, USD + fallback IDR); `npx tsc --noEmit` bersih untuk file Pedia; ESLint 0 error (warning lama tetap). Chromium lokal :3010 memverifikasi route Pedia 200, switcher EN→ID, dan cookie USD tanpa error konsol; harga USD di halaman order belum bisa dilihat lokal karena katalog D1 kosong. Deployment dan perubahan env/flags belum diverifikasi.

> Dipindah utuh dari `AGENTS.md` pada 2 November 2026 tanpa perubahan isi. Aturan di sini tetap berlaku (keputusan owner bertanggal); baca sebelum menyentuh area terkait. Indeks ada di `AGENTS.md` bagian "Aturan per area". Rujukan "di atas" menunjuk bagian lain di file asal; cari di file `docs/agent-rules/` lain.

## Kebijakan Pedia 24 Oktober 2026 (menggantikan kredit pada snapshot lama)
- Spec terkini `docs/pedia/manual-resolution-2026-10-24.md`: QRIS per order, tanpa wallet/deposit/kredit/refund otomatis.
- Partial/canceled disimpan atomik dengan antrean tindak lanjut manual; pembayaran paid tetap paid. Unknown remains jangan diasumsikan nol.
- Arsip kredit/ledger lama dipertahankan, tidak dapat dibelanjakan. Retry order yang sudah tersimpan mempertahankan nominal; quote lama berkredit tanpa order ditolak sebelum mutasi.
- Expiry reservasi pra-pensiun dibalik sekali hanya ke arsip beku + follow-up owner. Penyelesaian dengan pembeli di luar AXVARA, bukan saldo baru.
- Status Pedia wajib kontak checkout penuh; kredensial Market mengikuti aturan PIN/proof checkout 28 Oktober di atas beserta kompatibilitas legacy, bukan kontak saja untuk order PIN6. Pengecualian admin24Oktober: adminView hanya sesudah requireAdmin server-side, URL tanpa kontak/token buyer dan tidak menerbitkan capability buyer. Tidak menampilkan kode kredit lama ke browser.

### Email processing Pedia 3 November 2026 (lokal)
- Email processing menunggu paid, resi supplier durable, status submitted/in_progress dan jumlah awal/sisa tervalidasi dari DB; 0 valid. Jika belum lengkap jangan claim/bakar percobaan; discovery maksimal dua/fase memilih processing siap tanpa batas 24 jam, paid/completed tetap 24 jam. Email processing yang sudah terkirim tidak dikirim ulang. Ini tidak mengubah Telegram, paid/completed atau template; deployment belum diverifikasi.

### Histori Pedia (dipindah 2 November 2026)
- Snapshot Pedia 12, 15 dan 19 Oktober 2026 dipindah utuh tanpa perubahan isi ke `docs/agents-history.md` agar konteks agent lebih ringan. Itu bukti bertanggal, bukan status produksi atau izin rollout.
- Pengaman di sana (secret supplier hanya di VPS, idempotensi/reservasi durable proxy SMM, retry ambigu `needs_check`, quote JWE/snapshot order lama, larangan reset direktori idempotensi) tetap berlaku untuk jalur legacy yang kompatibel. Baca file itu sebelum menyentuh order/refill/recovery Pedia lama, proxy SMM atau kurasi.

### Copy layanan Pedia 3 November 2026 (terkini)
- Nama/deskripsi layanan hanya membawa karakteristik yang tertulis di sumber (Real Look, Real People, Real Human, Real, HQ, Akun berpostingan, Akun lama, Campuran, Instant Start). Jangan memakai "kelas/label Real", mengarang active/buzzer/story/kualitas, atau memberi kata Real/HQ pada sumber campuran/bot. Perubahan lewat manifest + `scripts/generate-pedia-copy-20261103.mjs`; migrasi 0093 sudah guard nama/deskripsi lama, jangan mengedit manual.
- `Instant Start` hanya segmen nama dari sumber; jangan mengisinya ke `eta_start` (dibaca dari tier hidup oleh API order sehingga mengubah janji order lama) dan jangan mengarang rentang.
- Kalimat refill: `Refill N hari [sejak pesanan dibuat|selesai], selama layanan masih tersedia.` memakai `refill_anchor` nyata; tanpa "dari/lewat AXVARA". Pembersihan teks historis hanya kosmetik, tanpa mengubah angka/anchor/kelayakan.
- Tier 285 / svc 5834: konflik sumber (nama 30 hari vs deskripsi 90 hari) belum diputuskan; kontrak tetap 90 sampai owner memutuskan. Jangan memperpanjang 30→35 hari hanya karena nama sumber.

### Pedia IndoSMM 1 November 2026 (terkini)
- ProviderSMM diputus: jangan menambah cek saldo/notif/penjualan ProviderSMM. Diff VPS ProviderSMM dibalas 200 `ignored`; order/snapshot lama tetap dibaca.
- Istilah SMM keputusan owner tetap bahasa supplier (No Drop, Less Drop, High Drop, Refill N Days, Refill Lifetime, No Refill, Drop rate, Start time, Speed, Avg time, Success rate) dari `src/lib/pedia/terms.ts`; jangan menerjemahkan ke istilah Indonesia.
- Layanan High Drop/No Refill boleh dijual dengan label jelas. Refill manual (bergaransi tanpa tombol API) sah: admin meneruskan ke CS IndoSMM lalu `refill_resolve`.
- Statistik supplier dari alat publik IndoSMM bukan API resmi dan bukan uji kualitas AXVARA. Manifest kurasi 1 November tetap disimpan; generator bertanggal hanya di riwayat Git. Jangan mengedit migrasi 0086.
- Komentar custom: tier `input_kind='comments'` hanya boleh dipetakan ke layanan tipe "Custom Comments"; jangan menjual layanan Custom Comments tanpa kolom komentar.
- White label 100%: teks yang dilihat pembeli Pedia tidak boleh menyebut supplier/IndoSMM/ProviderSMM. Teks baru wajib lolos `whiteLabel()`/test leak; admin boleh menyebut IndoSMM.
- Nama layanan (2 November): [Metrik] [Wilayah] [Kualitas] (+ " · keterangan" bermakna); jangan memasukkan Refill/drop/"Ekonomis"/"Max N" ke nama karena sudah chip. Kurasi berikutnya satu layanan per (wilayah, masa refill, kualitas, keterangan); migrasi data memakai guard nama lama.
- Spec: `docs/pedia/indosmm-catalog-refill-2026-11-01.md`.

### Pedia IndoSMM 20 Oktober 2026 (snapshot historis)
- Spec `docs/pedia/indosmm-only-2026-10-20.md` saat itu membatasi penjualan baru ke IndoSMM tetapi mempertahankan transport ProviderSMM lama. Untuk guard saat ini lihat aturan 13 November di atas; jangan ubah snapshot order lama.
- Pada snapshot ini quote ProviderSMM tanpa order tersimpan ditolak 409 sebelum reservasi/debit/invoice; retry tersimpan diperiksa dahulu.
- Migrasi 0073 menonaktifkan penjualan PSMM dan menambah tier IndoSMM baru, tidak remap tier lama. Konflik slug/draf owner dan tier IndoSMM existing dijaga. Produk premium Canva/Gemini/CapCut dikecualikan.
- Manifest 20 Oktober: 53 kebutuhan baru, tujuh pengganti, 61 mapping, 18 platform tambahan. Quote Threads dan Share Video Facebook tidak dipaksakan tanpa padanan terverifikasi. Registry/target/ikon diperluas; semua penawaran baru tanpa refill AXVARA. Nama API/deskripsi bukan bukti kualitas.
- API akun IDR 4.395 layanan/saldo0 dibaca saja. Tidak ada order berbayar, top-up, env/cron/proxy baru. Rencana sampling dua supplier 19 Oktober historis; saldo uji selanjutnya IndoSMM.
- FX-11b (lokal): `needs_check` biasa (termasuk submit yang terputus) memakai satu klaim Telegram admin per order dan satu kunci idempoten email pembeli untuk menghubungi admin/tidak pesan ulang. Cron mengulang email gagal dengan jeda 5 menit, maksimal 3 percobaan dalam 23 jam; `sending` lama tanpa hitungan percobaan tidak dikirim ulang. Tidak memesan ulang, menulis refund, atau mengubah aturan `partial`/`canceled`.
