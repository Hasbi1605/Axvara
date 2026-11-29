-- Migrasi 0174: Telegram group promo (share promo channel ke grup publik lewat userbot).
--
-- Dipakai `src/lib/telegram/group-promo/` (tick cron-lite `promo`, tiap menit) dan
-- admin API `/api/admin/telegram/group-promo`. Forward-only: hanya tabel baru + seed.
--  - telegram_promo_groups: grup tujuan + mode kirim (forward | text | en | en_text),
--    penghitung kegagalan/penghapusan dan alasan penonaktifan otomatis.
--  - telegram_promo_group_sources: satu baris per (tanggal, slot) berisi HTML channel
--    dan id pesan staging per varian.
--  - telegram_promo_group_deliveries: antrean kirim per grup per slot (UNIQUE
--    (business_date, slot, group_id) = idempoten).
CREATE TABLE IF NOT EXISTS telegram_promo_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL UNIQUE CHECK (chat_id GLOB '-100[0-9]*'),
  username TEXT,
  title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('forward','text','en','en_text')),
  enabled INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  last_sent_at TEXT,
  last_status TEXT,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  deleted_count INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT,
  auto_switched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_promo_group_sources (
  business_date TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('morning','games','pedia','evening')),
  campaign_id TEXT,
  channel_chat_id TEXT,
  channel_message_id TEXT,
  channel_html TEXT NOT NULL,
  banner_url TEXT,
  staging_text_id TEXT,
  staging_en_id TEXT,
  staging_en_text_id TEXT,
  en_status TEXT NOT NULL DEFAULT 'pending' CHECK (en_status IN ('pending','ready','unavailable')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (business_date, slot)
);

CREATE TABLE IF NOT EXISTS telegram_promo_group_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_date TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('morning','games','pedia','evening')),
  group_id INTEGER NOT NULL REFERENCES telegram_promo_groups(id) ON DELETE CASCADE,
  variant TEXT NOT NULL CHECK (variant IN ('forward','text','en','en_text')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','skipped','unknown','deleted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  message_id TEXT,
  error TEXT,
  sent_at TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (business_date, slot, group_id)
);
CREATE INDEX IF NOT EXISTS idx_tpgd_status_next ON telegram_promo_group_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_tpgd_status_sent ON telegram_promo_group_deliveries(status, sent_at);
CREATE INDEX IF NOT EXISTS idx_tpgd_group ON telegram_promo_group_deliveries(group_id);

-- Seed 39 grup awal (keputusan owner 29 Nov 2026). INSERT OR IGNORE: aman diulang,
-- tidak menimpa perubahan admin. Tiga grup enabled=0 (menunggu approve admin / akun dikeluarkan).
INSERT OR IGNORE INTO telegram_promo_groups (chat_id, username, title, mode, enabled, notes, created_at, updated_at) VALUES
  ('-1003812308476', 'gemini12pro', 'Gemini GPT Upgrade', 'en', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002127277842', 'gmailbuyandsellzeus', 'Gmail Sell and buy', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003964040672', 'Nexvora2', 'Nexvora Buy Sell', 'en', 1, 'slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003784202677', 'hitterlite', 'Nexvora Chats', 'en', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1004416539405', 'sharingbansosdisini', 'Sharing Bansos Disini', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001091177516', 'verifikasime', 'INFO WEBINAR, WORKSHOP', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001317731019', 'freelance_01', 'Freelance Project IT', 'en_text', 1, 'links banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002150496231', 'Komenaan', 'Comsect', 'text', 1, 'links+media banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1004267267073', 'majukitabersama3', 'MAJU KITA BERSAMA', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1004440191749', 'harmegiddo1', 'HarMegiddo [ Grup Chat ]', 'forward', 1, 'slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002018331207', 'fjbsekalipay', 'SekaliJubel', 'forward', 1, 'grup supplier Sekalipay', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002266672875', 'ladangcuan789', 'BEBAS SHARE APK 1', 'text', 1, 'links+media banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002469178376', 'ladangcuan889', 'BEBAS SHARE APK 2', 'text', 1, 'links+media banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002319391976', 'salvatorrei', 'LPM JUALAN (bebas promosi)', 'text', 1, 'links+media banned, slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003964945650', 'lpmjualbelijualan', 'Lpm Jualan online', 'text', 1, 'links+media banned, slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003741123855', 'lpmpromosijualann', 'LPM Promosi Jual Beli', 'text', 1, 'links+media banned, slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001332537427', 'wtbwtsaliannn', 'WTB/WTS ALIAN • JUBEL', 'forward', 1, 'slowmode 10s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003708769505', 'lpmshinobu', 'LPM JUALAN BEBAS PROMOSI', 'text', 1, 'links+media banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003764740503', 'lapak_promosi2', 'LPM BEBAS PROMOSI', 'forward', 1, 'slowmode 5s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001908563963', 'LPMAlcazzer', 'LPM ALCAZZER (BEBAS PROMOSI)', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003620058662', 'lpm_promosii', 'LPM BEBAS', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001581750937', 'jualbeliapppremm', 'Group jual beli app premium', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001338768686', 'resellerappremium', 'Reseller apps premium', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002243920885', 'allappspremium', 'ALL APPS PREMIUM', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001954950895', 'DiskusiAryaWangy', 'Jual beli akun roblox and ml', 'forward', 1, 'media banned, links ok (auto-switch to text if rejected)', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002621190931', 'WTBWTSNEBULA', 'WTB & WTS @JASTIPNEBULA', 'text', 1, 'links+media banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001211846518', 'jualbeliakunsosmed', 'JUAL BELI AKUN SOSMED (JBAS)', 'text', 1, 'links banned, slowmode 10s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001643148020', 'freesaleetiktok', 'JUAL BELI TIK TOK AKUN', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001774128354', 'promosigratis_id', 'Promosi Gratis', 'forward', 1, 'slowmode 900s', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002561883036', 'JUALBELIAKUNTIKTOK01', 'JUAL BELI AKUN TIKTOK', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001915142805', 'jualbeligithub', 'JUAL BELI GITHUB CLOUD & AKUN PREMIUM', 'forward', 0, 'akun keluar/di-kick 29 Nov', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1003183054375', 'apppremress', 'App Premium Store', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001636724350', 'apps_premium0', 'Apps premium and movies', 'en', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002372083642', 'pasardigitalmu', 'Digitalin Group Chat', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001709901855', 'bebas_promosi_grup', 'Bebas share Link', 'text', 1, 'auto-deletes forwards (verified 29 Nov)', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002472143536', 'jualbeliapi', 'Jual Beli Api Premium', 'text', 1, 'links banned', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001340975578', 'promosi_bebas', 'BEBAS PROMOSI', 'forward', 1, NULL, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1001134897744', 'gsuiteX', 'Google Workspace - Gsuite市场', 'en', 0, 'menunggu approve admin', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z'),
  ('-1002873143924', 'blenki610', 'Jual Beli Akun FB/IG/THREADS Fresh & Old', 'text', 0, 'menunggu approve admin', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');

INSERT OR IGNORE INTO store_settings (key, value) VALUES
  ('telegram_group_promo_config', '{"enabled":true,"slots":{"morning":true,"games":true,"pedia":true,"evening":true},"minGapSec":60}');
