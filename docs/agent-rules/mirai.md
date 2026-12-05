# Aturan agent — MiraiAPI (18–19 November 2026)

## Aktivasi katalog Mirai & konsolidasi 6 paket Subscription 20x (Migrasi 0183) — 5 Desember 2026 (lokal → rilis via CI)

- Menggantikan status awal rollout `"seluruh paket tetap OFF"` di snapshot 18 Nov 2026 atas keputusan owner:
  - `src/lib/mirai/{families,copy}.ts`: tambah family **`claudesub`** (`Claude Subscription 20x` → `claude-subscription-20x-mr`, kategori 1) dan **`gptsub`** (`Codex Subscription 20x` → `codex-subscription-20x-mr`, kategori 1 via `miraiCategoryForName` yang kini mengenali `"codex"`), lengkap dengan copy ID+EN untuk ke-6 paket (`CLAUDESUB_100/500/1000`, `GPTSUB_100/500/1000`).
  - Migrasi data idempoten `drizzle/migrations/0183_catalog_expansion_and_cleanup_20261205.sql` (+ `drizzle/bootstrap-baseline.json`) mengaktifkan 4 produk token existing (`#454` API Claude, `#455` API GPT + Claude, `#456` API GPT, `#457` API Model China — total 15 varian + backfill `products.images`), mengonsolidasikan `#51995` (`claudesub` + `MR-CLAUDESUB_500/1000` dipindah dari `#51996`/`#51997` yang diarsipkan) dan `#51998` (`gptsub` + `MR-GPTSUB_500/1000` dipindah dari `#51999`/`#52000` yang diarsipkan) beserta `mirai_packages.axvara_product_id` sehingga `projectMiraiCatalog` tetap cocok 1-ke-1 dengan `stock = -1`. Catatan operasional (snapshot 5 Des 2026): saldo Mirai `$3.56` mencukupi paket kecil (`$0.26`–`$2.92`), namun perlu top-up sebelum order paket `$500`/`$1.000` (`$6.94`–`$25.58`).

## Hardening Wave P1 (guard SQL orphan discovery, H-14) — 1 Desember 2026 (lokal → publikasi via CI)

- `src/lib/mirai/orders.ts`: query discovery orphan `processMiraiOrders` kini memvalidasi `json_valid(o.items) AND json_type(o.items)='array'`, `j.type='object'`, non-truthy `unique_units`, serta predikat kelayakan penuh (`package_code`, `mirai_family`, `sku`, `source_variant_id`, `quantity`, `cost_usdt`) sebelum `ORDER BY o.id LIMIT 8` — mencegah crash `malformed JSON` pada elemen non-objek dan starvation `LIMIT 8`.

## Perubahan grup paket dan batas jumlah — 30 November 2026 (rilis via CI)

- Untuk SKU `MR-<package_code>` yang sudah terikat, mirror tetap merujuk induk aktual. Bila grup supplier menghasilkan family berbeda, proyeksikan stok nol dan jangan membuat produk pengganti, mengubah saklar admin, atau memindah varian. Sync memulihkan stok mengikuti feed jika family cocok kembali.
- Proyeksikan stok nol juga bila rentang jumlah supplier, batas admin, dan batas checkout 1–100 tidak beririsan, atau bila batas jumlah mirror/tersimpan non-integer/tidak valid (termasuk `min_qty > 100`). Pertahankan batas integer lokal yang aman terhadap constraint DB (`min_qty >= 1`, `max_qty <= 100`) saat tidak ada jumlah yang valid; jangan membulatkan minimum supplier turun agar tampak bisa dijual.
- Sebelum POST pertama atau replay setelah GET 404, cek family live terhadap snapshot. Family berubah → `needs_admin/source_changed`, tanpa POST. GET yang menemukan pembelian lama tetap diproses sebelum cek ini. Saat cek `/packages` untuk replay gagal: error non-ambigu (`config`/`http_error`) atau error ambigu melewati batas 24 jam dari `request_sent_at` langsung naik ke `needs_admin/package_unavailable` (tidak mengulang selamanya); error ambigu dalam 24 jam meneruskan `Retry-After` ke `deferRetry`. Tidak mengubah kunci idempotensi atau membuka Retry baru.

## Perbaikan audit H2 — 21 November 2026 (lokal)

- Dispatch: pemulihan `GET /orders/{external_order_id}` untuk order yang `request_sent_at`-nya sudah terkirim kini berjalan **sebelum** gerbang varian aktif, sehingga order yang sudah dibeli tetap diterima walau varian dinonaktifkan/diarsipkan admin; POST baru tetap ditolak saat varian tidak aktif. Error transport GET setelah `attempt_count>=3` kini menghormati batas 24 jam dan naik ke `needs_admin` (`attempts_exhausted`), bukan `processing` selamanya.
- Katalog: `projectMiraiCatalog` menulis `product_variants.min_qty` dari `min_quantity` paket dan mengetatkan `max_qty` ke batas supplier (tidak melonggarkan batas admin yang lebih ketat), serta mengosongkan `compare_price` bila harga proyeksi menyentuh/melampauinya. Status: implementasi lokal + test.

## Urutan `sort_order` saat insert pertama — 19 November 2026 (lokal)

- Insert produk baru di `projectMiraiCatalog` memakai `buildSupplierProductInsertSql` (`src/lib/supplier/product-insert.ts`) untuk mengalokasikan `sort_order` ekor kategori (`MAX(sort_order)` produk non-arsip kategori yang sama, default `0`, `+ 10 × rank`). Baris existing tidak pernah diubah `sort_order`-nya saat re-sync; migrasi data `0143_supplier_products_category_tail.sql` memindahkan baris lama `<= 0` ke ekor kategori (menjaga satu slot per `product_group`).

## Status supplier di Admin Pesanan — 19 November 2026 (lokal)

- Admin Pesanan kini memuat link Mirai sebagai kotak status saja (label status, `last_error`, ID provider, petunjuk Supplier → Mirai → Antrean). Tidak ada Retry/Cek status di Pesanan; aksi tetap di Antrean. "Kirim ke pembeli" disembunyikan selama link pending/claimed/processing (cermin CAS `handover.ts`) dan tampil saat needs_admin.
- Resolusi manual turunan (19 Nov 2026, lokal): link belum `completed` yang item `fulfillment_items(order_code, item_index)`-nya sudah `delivered` ditandai `resolved_manually: true` di Pesanan dan `GET /api/admin/mirai/orders` (Pesanan: kotak netral "Diselesaikan manual · sudah dikirim ke pembeli" tanpa `last_error`/petunjuk Antrean; Antrean: badge netral "Diselesaikan manual" tanpa `· lewat batas`/Retry, "Lihat receipt" tetap bila ada; `estimated = 0` di Ringkasan; tidak masuk daftar macet Ringkasan Harian).

## Retry katalog pasca-audit — 19 November 2026 (lokal)

- Lease dan throttle sukses tetap 45 detik; kegagalan memperpendek klaim miliknya menjadi backoff 10 detik setelah kegagalan. Cron tetap menghormati `Retry-After` pada HTTP 429, termasuk saat lebih lama dari backoff lokal. Error durable menyimpan alasan upstream aman (mis. `packages_ambiguous:http_502`) atau kelas D1 `catalog_write_failed:<kode>`, bukan body/secret.

## Review dan batas rollout — 19 November 2026 (lokal)

- Temuan T8a ditutup: preflight membandingkan biaya live terhadap snapshot sebelum cek saldo/POST; POST ambigu ketiga tetap mendapat GET pemulihan. Trigger grup merotasi token CAS saat identitas/modal/FX berubah; guard proyeksi/fulfillment memisahkan StoreBat dan Mirai. Pembuatan link dibatch dengan `json_each`; uji schema workerd memeriksa keberadaan DDL tanpa mengasumsikan posisi akhir berkas.
- Keputusan owner 18 November: PM memasang empat env Mirai produksi (bersama empat env StoreBat) setelah push; sync dan dispatch **ON**, semua produk/varian **tetap OFF**. Mirai **hanya fixture, tidak ada pembelian nyata** (saldo 0 pada snapshot keputusan); izin satu pembelian tes hanya untuk StoreBat, bukan Mirai. Status **implementasi lokal**, publikasi melalui CI `main`; bukan bukti deployment, saldo terkini, atau pengiriman produksi.

## Kredensial dan saklar Pages — 18 November 2026

- Klien server di `src/lib/mirai/client.ts`: base URL bawaan `https://api.miraiapi.com/api/reseller/v1`, header `Authorization: Bearer <kunci>`. HTTPS saja, redirect tidak diikuti. URL bawaan adalah konstanta publik kode, bukan salinan nilai berkas lokal.
- Sumber lokal: `axvara/.mirai-credentials` (izin `chmod 600`; pola `.gitignore` `.mirai-credentials*` di checkout utama). Hanya nama kunci: `MIRAI_API_KEY`, `MIRAI_BASE_URL`. Jangan baca untuk QA dokumentasi, cetak, log, stage, atau commit isinya.
- Empat env Pages, semuanya `secret_text`: `MIRAI_API_KEY`, `MIRAI_BASE_URL`, `MIRAI_ENABLED`, `MIRAI_SYNC_ENABLED`. **Kedua** flag wajib `true` untuk sync dan dispatch; kosong/bukan `true` = OFF. Key dan URL valid juga wajib. Pembacaan saldo administratif/monitoring dapat berjalan bila terkonfigurasi tanpa membuka pembelian. Ikuti [aturan env Pages](../ARCHITECTURE.md#162-env-pages-wajib-secret_text-bukan-plain_text).

## Identitas, katalog, dan harga — 18 November 2026

- `products.mirai_family`, `product_variants.mirai_package_code`, SKU `MR-<package_code>` (pertahankan huruf/underscore kode). `src/lib/mirai/families.ts` mengelompokkan 15 paket snapshot ke `gpt`, `claude`, `full`, `tau`; grup asing fallback `package:<code>` dengan slug berhash. Label berdasarkan kuota dan durasi. `source` dan mode internal `manual` bukan penanda fulfillment stok sendiri.
- `lite:mirai_catalog` tiap menit: `GET /packages`, throttle/lease 45 detik, hormati `Retry-After` saat 429. Paket hilang tetap dimirror sebagai tidak aktif, stok nol; paket unlimited aktif diproyeksikan `stock=-1`. Penanda sukses hanya setelah mirror + proyeksi. Induk/varian baru OFF, Arsip tidak dibuka lagi oleh sync. Nama, deskripsi, label, gambar, dan kategori milik admin sesudah insert. Kurasi ID/EN dan gambar R2 ditetapkan saat pertama dibuat **setelah paket kurasi T6b terintegrasi**, tanpa menimpa copy yang sudah tersimpan.
- Modal `reseller_price_vnd ÷ 26.000` → USDT (maks. enam desimal), harga = modal USDT × kurs snapshot AXVARA × (1 + markup/100), dibulatkan ke atas ke kelipatan Rp100. Tanpa kurs valid gagal tertutup. Default markup 35%; `mirai_cost_usdt`, `mirai_fx_idr_per_usdt`, `mirai_markup_percent`, `mirai_admin_price_idr` (NULL = rumus). Sesuai owner, **USDT saja** untuk modal/saldo Mirai di admin dan notifikasi saldo; harga jual AXVARA tetap Rupiah. VND hanya internal, termasuk verifikasi saldo sebelum beli.

## Pembelian, pemulihan, dan pengiriman — 18 November 2026

- Hanya order apps web/Telegram lunas/paid dengan snapshot `mirai_eligibility` dari server; bukan order lama tanpa snapshot, payment test, atau order dengan pembelian supplier dimatikan. Satu link per order/baris. `external_order_id` dan `Idempotency-Key` stabil `<order_code>-<item_index>`. Tidak memakai supplier cadangan atau membeli lagi untuk memperbaiki kegagalan notifikasi.
- Preflight pertama mengecek mapping aktif, kepemilikan fulfillment, paket dan min/max jumlah, stok harian bila terbatas, serta biaya live dibanding snapshot USDT. Kenaikan harga → `needs_admin` (`price_increased`) sebelum cek saldo/POST; saldo tidak cukup atau gagal dibaca juga ditahan. Lease + compare-and-set memagari order/snapshot/fulfillment dan menulis sent marker + penghitung sebelum POST. Receipt mentah dienkripsi sebelum interpretasi; respons 409 dipetakan ke kode internal (`blocked_balance`, `idempotency_mismatch`, `bad_package`, atau `http_409`).
- Maksimum tiga POST. Saat percobaan sebelumnya ambigu, dahulukan `GET /orders/{external_order_id}`: 200 diproses tanpa POST; 404 sebelum batas percobaan boleh replay body/key yang sama, bukan buat ID baru; 429/5xx ditunda dengan backoff dan `Retry-After`. Sesudah POST ambigu ketiga, tetap GET; 404 sesudah batas → `needs_admin` (`attempts_exhausted`). Retry admin hanya alasan yang diizinkan sebelum POST pertama, tanpa sent marker/kode supplier.
- Hanya `fulfilled` dengan identitas cocok dan **seluruh** kode redeem yang valid (jumlah tepat sesuai pembelian) → `completed`. Jadikan satu baris per kode; field tunggal hanya boleh untuk kuantitas satu jika array absen. Status selain `fulfilled`, kode kurang/lebih/kosong, atau identitas salah → `needs_admin`, tanpa kirim parsial. Pembeli menerima kode untuk diaktifkan sendiri dengan panduan paket (kurasi T6b); AXVARA tidak membuat kunci `sk-` pembeli ataupun melakukan redeem di server.

## Operasi admin dan kurasi — 18 November 2026

- **Supplier → Mirai** (`/admin?section=mirai`): Ringkas (saldo USDT/status), Antrean (100 link terbaru, Retry aman, reveal receipt privat/diaudit dengan field VND dan error mentah dibuang), Markup (override/aktivasi varian), Alat (sinkron paksa). Produk mengelola induk/copy; laporan punya bucket `mirai`; grup produk bukan failover transaksi. Detail schema/API: [ARCHITECTURE §16.59](../ARCHITECTURE.md#1659-storebat-dan-mirai--19-november-2026-implementasi-lokal).
- Cron order mengecek saldo maksimum 1×/30 menit jika terkonfigurasi dan ada budget. Ambang default **5 USDT** (`MIRAI_BALANCE_ALERT_USDT` opsional, di luar delapan env rollout); Telegram admin dibatasi 6 jam atau bila saldo turun ≥ 1 USDT. Gagal baca bukan saldo nol. Watchdog cleanup memantau `mirai_catalog_success_at` selama sync aktif: basi 15 menit, tenggang awal 1 jam; Ringkasan Harian menyertakan kesehatan/saldo dan order macet.
- Tidak ada SKU Mirai tertentu yang diblokir oleh review copy; **seluruh paket tetap OFF** sesuai keputusan rollout. Sebelum kurasi jual, cek tumpang tindih family `claude` dan `gpt` dengan paket kode Mirai yang dijual ulang StoreBat, serta kesiapan saldo; overlap bukan alasan memilih supplier lain untuk order yang sudah masuk.
