-- Migrasi 0172: snapshot stok per varian untuk kartu restok DM Telegram.
--
-- Dipakai `src/lib/telegram/restock-card-detector.ts` (cron lite `promo`, tiap
-- menit). Forward-only: tabel baru, tanpa menyentuh tabel lain.
--  - level: level stok terakhir yang diamati (stok supplier WR/SK, atau stok
--    varian + reservasi order pending untuk stok sendiri/supplier lain;
--    -1 = tak terbatas). Reservasi yang dilepas (order batal/kedaluwarsa)
--    tidak mengubah level ini sehingga tidak dianggap restok.
--  - inv_max_id: id fulfillment_inventory terbesar yang sudah diamati
--    (varian unique); hanya unit BARU di atas watermark yang dihitung.
--  - pending_since/pending_added: jendela gabung 10 menit yang sedang terbuka.
-- Run pertama (tabel kosong) hanya mengisi snapshot tanpa kirim apa pun.
CREATE TABLE IF NOT EXISTS restock_card_state (
  variant_id INTEGER PRIMARY KEY,
  level INTEGER NOT NULL DEFAULT 0,
  inv_max_id INTEGER NOT NULL DEFAULT 0,
  pending_added INTEGER NOT NULL DEFAULT 0 CHECK (pending_added >= 0),
  pending_since TEXT,
  last_card_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
