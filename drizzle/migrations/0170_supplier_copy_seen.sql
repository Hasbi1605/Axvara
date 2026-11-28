-- 0170_supplier_copy_seen.sql — Snapshot teks supplier terakhir yang dilihat cek tinjauan S&K.
--
-- Dipakai `src/lib/product-copy/review-alert.ts` (cron lite cleanup, tiap 30 menit) untuk
-- menghitung diff baris saat supplier mengubah S&K/cara aktivasi, mendeteksi kurasi AXVARA
-- yang lepas (copy_status 'axvara' -> bukan), dan menandai suntingan EN admin perlu dicek.
-- Baris pertama dibuat diam-diam (seed) tanpa alert; hanya tulis setelah Telegram ok:true.
CREATE TABLE IF NOT EXISTS supplier_copy_seen (
  variant_id INTEGER PRIMARY KEY,
  supplier_key TEXT NOT NULL,
  terms TEXT,
  delivery_terms TEXT,
  copy_status TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
