-- AXVARA D1 Schema — lihat docs/ARCHITECTURE.md
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  icon TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER REFERENCES categories(id),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  price INTEGER NOT NULL,
  compare_price INTEGER,
  image_url TEXT,
  images TEXT,
  badge TEXT,
  sold_count INTEGER DEFAULT 0,
  stock INTEGER DEFAULT -1,
  aliases TEXT DEFAULT '[]',
  whatsapp_alias TEXT,
  archived_at TEXT,
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  fulfillment_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK (fulfillment_mode IN ('manual','shared','unique')),
  shared_secret_ciphertext TEXT,
  shared_secret_iv TEXT,
  telegram_enabled INTEGER NOT NULL DEFAULT 1,
  -- Warung Rebahan H2H (migrasi 0027) + Sekalipay (migrasi 0049): sumber katalog.
  -- CHECK tetap dua nilai (D1 prod menolak rebuild — lihat 0049): baris SK
  -- memakai source='manual' + sk_product_id NOT NULL (pola fulfillment WR:
  -- mode 'manual' + wr_link_id NOT NULL). Predikat SK = sk_product_id IS NOT
  -- NULL (helper skProductWhere di sync.ts), BUKAN source='sekalipay'.
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'warung_rebahan')),
  wr_product_id TEXT,
  wr_auto_managed INTEGER NOT NULL DEFAULT 0,
  -- Sekalipay supplier kedua (migrasi 0049): tautan produk SK + auto-managed.
  sk_product_id TEXT,
  sk_auto_managed INTEGER NOT NULL DEFAULT 0,
  -- Migrasi 0030: deskripsi milik admin. NULL = pakai `description` (milik WR).
  -- Sync WR tidak pernah menulis kolom ini.
  admin_description_override TEXT,
  -- Migrasi 0103: deskripsi Inggris milik admin. NULL/kosong = fallback ke
  -- admin_description_override ?? description. Sync WR/SK tidak pernah menulis.
  description_en TEXT,
  -- Migrasi 0105: nama Inggris milik admin. NULL/kosong = fallback name.
  name_en TEXT,
  -- Migrasi 0033: toggle email wajib per produk (untuk non-WR masa depan).
  -- Varian WR tipe Invite/Link otomatis butuh email tanpa toggle ini.
  require_email INTEGER NOT NULL DEFAULT 0
    CHECK (require_email IN (0, 1)),
  -- Migrasi 0123: key keluarga produk TUNVN (badge/identitas asal di admin).
  -- Ditulis publisher SEKALI saat produk dibuat dan tidak pernah ditimpa sync.
  tunvn_family TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_source ON products(source) WHERE source = 'warung_rebahan';
CREATE INDEX IF NOT EXISTS idx_products_sk_id ON products(sk_product_id) WHERE sk_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_wr_id ON products(wr_product_id) WHERE wr_product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_tunvn_family ON products(tunvn_family) WHERE tunvn_family IS NOT NULL;
CREATE TABLE IF NOT EXISTS orders (
  supplier_purchase_disabled INTEGER NOT NULL DEFAULT 0 CHECK(supplier_purchase_disabled IN (0,1)),
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_wa TEXT NOT NULL,
  customer_email TEXT,
  buyer_access_version INTEGER NOT NULL DEFAULT 0 CHECK (buyer_access_version >= 0),
  buyer_access_format TEXT NOT NULL DEFAULT 'code26' CHECK (buyer_access_format IN ('code26','pin6')),
  items TEXT NOT NULL,
  subtotal INTEGER NOT NULL,
  payment_method TEXT NOT NULL,
  payment_account TEXT,
  proof_url TEXT,
  status TEXT DEFAULT 'pending',
  admin_note TEXT,
  quote_id TEXT,
  expires_at TEXT,
  sales_channel TEXT NOT NULL DEFAULT 'web'
    CHECK (sales_channel IN ('web','telegram','whatsapp')),
  telegram_chat_id TEXT,
  telegram_user_id TEXT,
  channel_conversation_id TEXT,
  channel_member_id TEXT,
  payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid','pending','paid','expired','failed','refunded')),
  fulfillment_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (fulfillment_status IN (
      'not_required','reserved','queued','sending','delivered',
      'manual_required','retry','failed'
    )),
  variant_id INTEGER REFERENCES product_variants(id),
  variant_snapshot TEXT,
  telegram_order_notified_at TEXT,
  telegram_paid_notified_at TEXT,
  telegram_paid_admin_notified_at TEXT,
  telegram_reminder_count INTEGER NOT NULL DEFAULT 0,
  telegram_reminder_sent_at TEXT,
  -- Penanda pengiriman foto invoice Telegram (RR3-05, migrasi 0021):
  -- NULL = foto belum (terbukti) sampai; timestamp = sendPhoto {ok:true}.
  -- Cron menyapu invoice pending dan mengirim ulang foto yang SAMA.
  telegram_invoice_sent_at TEXT,
  telegram_invoice_attempts INTEGER NOT NULL DEFAULT 0,
  -- Berapa kali pembeli meminta QRIS baru untuk order ini (migrasi 0024).
  -- Sejak 2026-10-11 (keputusan owner): masa hidup order DISAMAKAN dengan QR
  -- (15 menit) — QR mati = order kadaluarsa = stok kembali; tidak ada lagi
  -- jendela 60 menit tempat stok dikunci order yang tidak dibayar.
  qris_reissue_count INTEGER NOT NULL DEFAULT 0,
  -- Waktu pembayaran tetap untuk laporan pendapatan (issue #12): ditulis
  -- sekali saat transisi lunas, tidak pernah diubah oleh pengiriman/catatan/
  -- notifikasi. Hari/bulan bisnis = WIB atas kolom ini (lihat src/lib/revenue.ts).
  paid_at TEXT,
  -- PEDIA (migrasi 0059): penanda jenis order ('apps' | 'pedia').
  -- Tanpa rebuild tabel; CHECK sales_channel tidak disentuh.
  order_kind TEXT NOT NULL DEFAULT 'apps',
  -- W3 bilingual + USD (migrasi 0095, LOCAL ONLY): locale buyer web/TG.
  -- Default 'id'; verification pakai token, bukan client JSON.
  locale TEXT NOT NULL DEFAULT 'id' CHECK (locale IN ('id','en')),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  wr_aggregate_refresh_token TEXT DEFAULT NULL,
  buyer_user_id TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_kind_created ON orders(order_kind, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_buyer_user_created ON orders(buyer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_completed_notice_candidates
  ON orders(julianday(paid_at), code) WHERE status='lunas' AND payment_status='paid';
CREATE UNIQUE INDEX IF NOT EXISTS orders_quote_id_unique
  ON orders(quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_paid_at
  ON orders(status, paid_at);
CREATE INDEX IF NOT EXISTS idx_orders_channel
  ON orders(sales_channel, channel_conversation_id);
CREATE INDEX IF NOT EXISTS idx_orders_status
  ON orders(status, payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_paid_recovery
  ON orders(status, payment_status, datetime(COALESCE(paid_at, created_at)), id)
  WHERE status='lunas' AND payment_status='paid';
CREATE INDEX IF NOT EXISTS idx_orders_telegram_notifications
  ON orders(sales_channel, telegram_order_notified_at, telegram_paid_notified_at);
CREATE INDEX IF NOT EXISTS idx_orders_telegram_paid_admin
  ON orders(sales_channel, telegram_paid_admin_notified_at);
CREATE INDEX IF NOT EXISTS idx_orders_qris_reissue
  ON orders(status, payment_method, qris_reissue_count);
-- Index EKSPRESI: predikat penjadwalan selalu membungkus kolom dengan
-- datetime() (wajib karena baris lama berformat spasi dan baris baru ISO),
-- dan index kolom biasa tidak dapat dipakai untuk ekspresi fungsi.
CREATE INDEX IF NOT EXISTS idx_orders_expires_dt
  ON orders(status, datetime(expires_at));
CREATE INDEX IF NOT EXISTS idx_wr_aggregate_refresh_pending
  ON orders(code) WHERE wr_aggregate_refresh_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS operation_guards (
  operation_id TEXT PRIMARY KEY,
  valid INTEGER NOT NULL CHECK (valid = 1)
);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payment_methods (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  account_number TEXT,
  account_name TEXT,
  qris_url TEXT,
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'footer',
  unsubscribe_token TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS telegram_promo_digests (
  business_date TEXT NOT NULL,
  slot TEXT NOT NULL CHECK (slot IN ('morning','evening')),
  product_ids TEXT NOT NULL,
  full_message_id TEXT,
  short_message_id TEXT,
  full_attempts INTEGER NOT NULL DEFAULT 0,
  short_attempts INTEGER NOT NULL DEFAULT 0,
  full_error TEXT,
  short_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (business_date, slot)
);
-- Taksonomi 6 kategori (migrasi 0046, issue 3-in-1 bagian C). Slug bundle-hemat
-- dipertahankan agar filter ?cat= lama tidak 404; slug lama lain
-- (ai-gateway, akun-premium, tools-pro) dipetakan di LEGACY_CATEGORY_SLUG_ALIASES.
INSERT OR IGNORE INTO categories (id, name, slug, icon, sort_order) VALUES
  (1,'AI & Chatbot','ai-chatbot','lightning-bolt',1),
  (2,'Streaming & Hiburan','streaming-hiburan','star',2),
  (3,'Produktivitas & Office','produktivitas-office','bag',3),
  (5,'Desain & Video','desain-video','box',4),
  (6,'Developer & Tools','developer-tools','shield',5),
  (4,'Bundle Hemat','bundle-hemat','packaging',6);

-- Seed 24 produk (idempotent)
INSERT OR IGNORE INTO products (id, category_id, name, slug, description, price, compare_price, image_url, badge, sold_count, stock, sort_order) VALUES
  (1,1,'ChatGPT Plus 1 Bulan','chatgpt-plus-1-bulan','Akses GPT-4o penuh, private account, garansi full.',89000,300000,'https://images.unsplash.com/photo-1677442136019-21780ecad995?w=600&h=450&fit=crop','Terlaris',342,48,1),
  (2,1,'Claude Pro 1 Bulan','claude-pro-1-bulan','Anthropic Claude 3.5 Sonnet unlimited, untuk coding & writing.',95000,320000,'https://images.unsplash.com/photo-1620712943543-bcc4688e7485?w=600&h=450&fit=crop','Baru',128,22,2),
  (3,1,'AI Gateway 1 Juta Token','ai-gateway-1jt-token','Gateway hemat GPT-4o, Claude, Gemini — 1 key untuk semua model.',75000,NULL,'https://images.unsplash.com/photo-1635070041078-e363dbe005cb?w=600&h=450&fit=crop',NULL,512,999,3),
  (4,1,'Midjourney Basic 1 Bulan','midjourney-1-bulan','Generate 200+ gambar AI, fast mode, private.',110000,180000,'https://images.unsplash.com/photo-1541701494587-cb58502866ab?w=600&h=450&fit=crop',NULL,87,15,4),
  (5,5,'Canva Pro 1 Tahun','canva-pro-1-tahun','Invite team, semua template & Brand Kit premium.',45000,600000,'https://images.unsplash.com/photo-1611224923853-80b023f02d71?w=600&h=450&fit=crop','Hemat 92%',412,60,5),
  (6,5,'CapCut Pro 1 Bulan','capcut-pro-1-bulan','No watermark, AI tools, cloud 100GB.',35000,120000,'https://images.unsplash.com/photo-1611224923853-80b023f02d71?w=600&h=450&fit=crop&crop=center',NULL,234,33,6),
  (7,1,'Perplexity Pro 1 Tahun','perplexity-pro-1-tahun','AI search pro, GPT-4o + Claude + Gemini.',125000,800000,'https://images.unsplash.com/photo-1485827404703-89b55fcc595e?w=600&h=450&fit=crop',NULL,76,18,7),
  (8,4,'Bundle Creator 3-in-1','bundle-creator-3in1','ChatGPT Plus + Canva Pro + CapCut Pro — hemat 60%.',135000,450000,'https://images.unsplash.com/photo-1553877522-43269d4ea984?w=600&h=450&fit=crop','Bundle',189,27,8),
  (9,1,'AI Gateway 5 Juta Token','ai-gateway-5jt-token','Untuk developer & agency — 5jt token, key anti-limit.',299000,500000,'https://images.unsplash.com/photo-1451187580459-43490279c0fa?w=600&h=450&fit=crop',NULL,64,40,9),
  (10,5,'Adobe CC All Apps 1 Bulan','adobe-cc-1-bulan','Photoshop, Illustrator, Premiere — full.',150000,800000,'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?w=600&h=450&fit=crop',NULL,45,12,10),
  (11,3,'Notion Plus 1 Tahun','notion-plus-1-tahun','AI blocks, unlimited upload, team 10 orang.',65000,400000,'https://images.unsplash.com/photo-1454165205744-3b78555e5572?w=600&h=450&fit=crop',NULL,92,25,11),
  (12,4,'Bundle AI Master','bundle-ai-master','GPT Plus + Claude Pro + Midjourney + Perplexity — ultimate.',299000,1200000,'https://images.unsplash.com/photo-1526379095098-d400fd0bf935?w=600&h=450&fit=crop','Ultimate',58,9,12),
  (13,2,'YouTube Premium 1 Bulan','youtube-premium-1-bulan','No ads, background play, YouTube Music included.',25000,70000,'https://images.unsplash.com/photo-1611162616475-46b635cb6868?w=600&h=450&fit=crop','Hemat',267,50,13),
  (14,2,'Netflix Premium 1 Bulan','netflix-premium-1-bulan','4K UHD, 4 device, private profile.',35000,186000,'https://images.unsplash.com/photo-1574375927938-d5a98e8ffe85?w=600&h=450&fit=crop',NULL,198,30,14),
  (15,2,'Spotify Premium 1 Bulan','spotify-premium-1-bulan','No ads, offline, high quality.',20000,55000,'https://images.unsplash.com/photo-1614680376573-df3480f0c6ff?w=600&h=450&fit=crop',NULL,312,55,15),
  (16,1,'Gemini Advanced 1 Bulan','gemini-advanced-1-bulan','Google Gemini 1.5 Pro + 2TB Drive.',89000,300000,'https://images.unsplash.com/photo-1573804633927-bfcbcd909acd?w=600&h=450&fit=crop',NULL,71,16,16),
  (17,6,'VPN Premium 1 Tahun','vpn-premium-1-tahun','Nord/Express style, 60+ negara, no log.',99000,1200000,'https://images.unsplash.com/photo-1563013544-824ae1b704d3?w=600&h=450&fit=crop',NULL,39,20,17),
  (18,3,'Microsoft 365 Family 1 Tahun','microsoft-365-1-tahun','Word, Excel, PowerPoint + 1TB OneDrive (6 user).',75000,1300000,'https://images.unsplash.com/photo-1586953208448-b95a79798f07?w=600&h=450&fit=crop',NULL,84,28,18),
  (19,5,'Figma Professional 1 Bulan','figma-professional-1-bulan','Team library, unlimited projects, dev mode.',55000,220000,'https://images.unsplash.com/photo-1618005198919-d3d4b5a92ead?w=600&h=450&fit=crop',NULL,53,14,19),
  (20,1,'AI Gateway 10 Juta Token','ai-gateway-10jt-token','Enterprise — 10jt token, priority & log dashboard.',549000,900000,'https://images.unsplash.com/photo-1558494949-ef010cbdcc31?w=600&h=450&fit=crop','Enterprise',22,100,20),
  (21,4,'Bundle Productivity','bundle-productivity','Notion + Microsoft 365 + VPN — kerja tanpa batas.',149000,2800000,'https://images.unsplash.com/photo-1497215728101-856f4ea42174?w=600&h=450&fit=crop',NULL,41,11,21),
  (22,2,'Bundle Streaming Hemat','bundle-streaming','YouTube Premium + Netflix + Spotify — nonton & denger puas.',65000,311000,'https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=600&h=450&fit=crop',NULL,156,35,22),
  (23,6,'Cursor Pro 1 Bulan','cursor-pro-1-bulan','AI code editor — Tab, Chat, Composer premium.',85000,320000,'https://images.unsplash.com/photo-1555066931-4365d14bab8c?w=600&h=450&fit=crop',NULL,67,19,23),
  (24,3,'Grammarly Premium 1 Tahun','grammarly-premium-1-tahun','AI writing, plagiarism check, tone rewrite.',95000,1440000,'https://images.unsplash.com/photo-1455390582262-044cdead277a?w=600&h=450&fit=crop',NULL,48,21,24);
INSERT OR IGNORE INTO payment_methods (id, label, account_number, account_name, qris_url, sort_order) VALUES
  ('qris','QRIS Dinamis','', 'DANA Business',NULL,1),
  ('ewallet','DANA / Gopay / Shopeepay','082135277434','Brotherstore06',NULL,2),
  ('seabank','SeaBank','901812349386','Brotherstore06',NULL,3);

-- Artikel & Banner CMS
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  excerpt TEXT,
  cover_url TEXT,
  content TEXT NOT NULL,
  status TEXT DEFAULT 'draft',
  author_type TEXT DEFAULT 'admin',
  author_name TEXT,
  source_urls TEXT,
  idempotency_key TEXT,
  scheduled_at TEXT,
  reviewed_at TEXT,
  reviewed_by TEXT,
  is_published INTEGER DEFAULT 0,
  published_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS articles_idempotency_key_unique
  ON articles(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS agent_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  scopes TEXT NOT NULL,
  is_active INTEGER DEFAULT 1,
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS article_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER REFERENCES articles(id),
  actor_type TEXT NOT NULL,
  actor_name TEXT,
  action TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS banners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT,
  image_url TEXT,
  cta_label TEXT,
  cta_href TEXT,
  is_active INTEGER DEFAULT 0,
  delay_ms INTEGER DEFAULT 1500,
  max_show_per_session INTEGER DEFAULT 1,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS banners_sort_order_unique ON banners(sort_order);

-- Telegram, payment, and fulfillment tables
CREATE TABLE IF NOT EXISTS telegram_users (
  user_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  username TEXT,
  first_name TEXT,
  last_name TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  broadcast_opt_out INTEGER NOT NULL DEFAULT 0,
  pending_action TEXT DEFAULT NULL,
  -- Migrasi 0033: email pembeli tersimpan (alur email_for:) untuk produk
  -- Invite/Link WR + require_email. Ditanya sekali, dipakai ulang.
  buyer_email TEXT DEFAULT NULL,
  -- W3 (migrasi 0095): locale tersimpan buyer TG; nullable = belum memilih.
  -- Paket TG berikutnya yang persist; kolom disiapkan sekarang.
  locale TEXT CHECK (locale IN ('id','en')),
  -- TG1 (migrasi 0100): currency tampilan independen; nullable = belum seed.
  -- Di-seed sekali dari pilihan bahasa; perubahan berikutnya tidak menyentuh locale.
  display_currency TEXT CHECK (display_currency IN ('IDR','USD')),
  -- Migrasi 0169: cache verifikasi keanggotaan channel resmi Telegram (@axvaratech).
  channel_joined_checked_at TEXT DEFAULT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS telegram_updates (
  update_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('processing','done','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 1,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
-- Migrasi 0159: stash terenkripsi AES-GCM lintas-isolat untuk input 3 langkah
-- Pixel Verification di Telegram (TTL keras 10 menit, dibersihkan selesai/batal/cleanup).
CREATE TABLE IF NOT EXISTS telegram_pixelverif_stashes (
  user_id TEXT PRIMARY KEY,
  variant_id INTEGER NOT NULL,
  flow_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tg_pv_stashes_expires
  ON telegram_pixelverif_stashes(expires_at);
-- Migrasi 0144: langganan notifikasi restok per produk (Item 13).
-- UNIQUE(user_id, product_id) membuat tap ulang idempoten.
CREATE TABLE IF NOT EXISTS telegram_restock_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  product_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  notified_at TEXT,
  UNIQUE(user_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_telegram_restock_alerts_status
  ON telegram_restock_alerts(status, product_id);
CREATE INDEX IF NOT EXISTS idx_telegram_restock_alerts_user
  ON telegram_restock_alerts(user_id, status);
CREATE TABLE IF NOT EXISTS payment_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  provider TEXT NOT NULL,
  provider_mode TEXT NOT NULL,
  provider_order_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  requested_amount INTEGER NOT NULL,
  payable_amount INTEGER,
  unique_code INTEGER,
  status TEXT NOT NULL DEFAULT 'initializing',
  provider_signature TEXT,
  provider_qris_url TEXT,
  invoice_issued_at TEXT,
  expiry_notice_state TEXT,
  qris_url TEXT,
  qris_payload TEXT,
  direct_url TEXT,
  expires_at TEXT,
  paid_at TEXT,
  last_checked_at TEXT,
  last_error TEXT,
  -- Ledger crypto/provider-independent (migrasi 0094, LOCAL ONLY W1): semua
  -- nullable/default agar writer QRIS lama + baris lama tetap valid. Nilai
  -- crypto selalu teks desimal (*_text) — jangan float/Number untuk nominal.
  -- Bisnis tetap integer IDR di requested_amount/subtotal.
  currency TEXT NOT NULL DEFAULT 'IDR',
  pay_currency TEXT,
  pay_network TEXT,
  price_amount_text TEXT,
  price_currency TEXT,
  pay_amount_text TEXT,
  actually_paid_text TEXT,
  outcome_amount_text TEXT,
  outcome_currency TEXT,
  fee_paid_by_user INTEGER,
  fixed_rate INTEGER,
  provider_payment_id TEXT,
  pay_address TEXT,
  last_reconciled_at TEXT,
  -- W3 USD snapshot (migrasi 0095, LOCAL ONLY): audit trail rate operator +
  -- waktu efektif; price_amount_text/price_currency bawa '15.63'/'usd'.
  fx_rate_text TEXT,
  fx_effective_at TEXT,
  -- Durable provider status (migrasi 0096, LOCAL ONLY W3): raw
  -- payment_status provider terakhir dari GET terverifikasi — dipakai
  -- fail-closed cancel guard + buyer state mapping. NULL = belum diketahui
  -- (jangan tandai paid/confirming darinya); never guessed from amounts.
  -- last_admin_alert_at = throttle alert manual review (dedupe per order).
  provider_status_text TEXT,
  last_admin_alert_at TEXT,
  -- Biaya layanan crypto AXVARA (migrasi 0102, LOCAL ONLY): rincian USD sen.
  -- total = base + surcharge = price_amount_text; NULL untuk rail lain / baris lama.
  crypto_base_usd_cents INTEGER,
  crypto_surcharge_usd_cents INTEGER,
  crypto_surcharge_bps INTEGER,
  gateway_channel TEXT,
  gateway_label TEXT,
  gateway_estimated_fee INTEGER,
  gateway_fee INTEGER,
  gateway_fee_consent_required INTEGER,
  gateway_fee_consented_at TEXT,
  gateway_virtual_account TEXT,
  gateway_checkout_url TEXT,
  gateway_is_sandbox INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(provider, provider_order_id),
  UNIQUE(order_code)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_provider_payment
  ON payment_transactions(provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_transactions_status ON payment_transactions(status);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_expires ON payment_transactions(expires_at);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_order ON payment_transactions(order_code);
CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_active_dana_amount
  ON payment_transactions(payable_amount)
  WHERE provider='dana' AND status IN ('initializing','pending');
-- Rail GoPay (migrasi 0054): nominal aktif unik per provider — GoPay boleh
-- sama dengan DANA karena matcher selalu filter provider.
CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_active_gopay_amount
  ON payment_transactions(payable_amount)
  WHERE provider='gopay' AND status IN ('initializing','pending');
-- Rail Binance Pay (migrasi 0186): nominal USDT unik aktif + Order ID Binance unik anti-replay.
CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_active_binance_pay_amount
  ON payment_transactions(pay_amount_text)
  WHERE provider='binance_pay' AND status IN ('initializing','pending') AND pay_amount_text IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_binance_order_id
  ON payment_transactions(provider, provider_signature)
  WHERE provider='binance_pay' AND provider_signature IS NOT NULL;
CREATE TABLE IF NOT EXISTS dana_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  amount INTEGER NOT NULL,
  sender_name TEXT,
  raw_text TEXT,
  -- Rail asal event (migrasi 0054): 'dana' (Hook HP) atau 'gopay' (poller
  -- server). Default dana agar writer lama tetap valid.
  provider TEXT NOT NULL DEFAULT 'dana',
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','matched','ignored','failed')),
  order_code TEXT REFERENCES orders(code),
  last_error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  processed_at TEXT,
  reviewed_by TEXT,
  review_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_dana_webhook_events_status ON dana_webhook_events(status, created_at);
-- Migrasi 0054: event webhook ber-provider (dana vs gopay).
CREATE INDEX IF NOT EXISTS idx_dana_webhook_events_provider
  ON dana_webhook_events(provider, status, created_at);
CREATE INDEX IF NOT EXISTS idx_dana_events_created ON dana_webhook_events(created_at);
CREATE INDEX IF NOT EXISTS idx_payment_amount_history ON payment_transactions(provider,payable_amount);
-- QRIS issuance history (0025): retained independently of the mutable ledger.
CREATE TABLE IF NOT EXISTS payment_invoice_history (
  provider TEXT NOT NULL,
  order_code TEXT NOT NULL,
  payable_amount INTEGER NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  PRIMARY KEY (provider, order_code, payable_amount)
);
CREATE INDEX IF NOT EXISTS idx_payment_invoice_history_amount
  ON payment_invoice_history(provider, payable_amount, order_code);

-- Old reissues erased their prior amounts. Preserve the affected ranges as
-- uncertain, rather than inventing a history or automatically matching them.
CREATE TABLE IF NOT EXISTS dana_qris_legacy_ranges (
  min_amount INTEGER NOT NULL,
  max_amount INTEGER NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (min_amount, max_amount)
);

CREATE TRIGGER IF NOT EXISTS payment_invoice_history_insert
AFTER INSERT ON payment_transactions
WHEN NEW.provider IN ('dana','gopay') AND NEW.payable_amount IS NOT NULL
BEGIN
  INSERT INTO payment_invoice_history
    (provider,order_code,payable_amount,issued_at,expires_at)
  VALUES (NEW.provider,NEW.order_code,NEW.payable_amount,
          COALESCE(NEW.invoice_issued_at,NEW.created_at,datetime('now')),NEW.expires_at)
  ON CONFLICT(provider, order_code, payable_amount) DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS payment_invoice_history_update
AFTER UPDATE OF payable_amount ON payment_transactions
WHEN NEW.provider IN ('dana','gopay') AND NEW.payable_amount IS NOT NULL
  AND NEW.payable_amount IS NOT OLD.payable_amount
BEGIN
  -- CI applies migrations before deploying code. An old writer can still
  -- rotate an amount during that interval without knowing invoice_issued_at.
  UPDATE payment_transactions
  SET invoice_issued_at=CASE WHEN NEW.invoice_issued_at IS OLD.invoice_issued_at
    THEN datetime('now') ELSE NEW.invoice_issued_at END
  WHERE id=NEW.id;
  INSERT INTO payment_invoice_history
    (provider,order_code,payable_amount,issued_at,expires_at)
  SELECT OLD.provider,OLD.order_code,OLD.payable_amount,
         COALESCE(OLD.invoice_issued_at,OLD.created_at,datetime('now')),OLD.expires_at
  WHERE OLD.payable_amount IS NOT NULL
  ON CONFLICT(provider, order_code, payable_amount) DO NOTHING;
  INSERT INTO payment_invoice_history
    (provider,order_code,payable_amount,issued_at,expires_at)
  SELECT provider,order_code,payable_amount,
         COALESCE(invoice_issued_at,created_at,datetime('now')),expires_at
  FROM payment_transactions WHERE id=NEW.id
  ON CONFLICT(provider, order_code, payable_amount) DO NOTHING;
END;
-- End QRIS issuance history.

CREATE TABLE IF NOT EXISTS fulfillment_inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  variant_id INTEGER REFERENCES product_variants(id),
  secret_ciphertext TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  secret_fingerprint TEXT NOT NULL,
  sort_order INTEGER,
  status TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available','reserved','delivered','revoked')),
  order_code TEXT,
  reserved_at TEXT,
  delivered_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(product_id, secret_fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_fulfillment_inventory_product_status
  ON fulfillment_inventory(product_id, status);
CREATE INDEX IF NOT EXISTS idx_inventory_priority
  ON fulfillment_inventory(product_id, variant_id, status, COALESCE(sort_order,id), id);
CREATE TABLE IF NOT EXISTS fulfillment_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE REFERENCES orders(code),
  variant_id INTEGER REFERENCES product_variants(id),
  inventory_id INTEGER REFERENCES fulfillment_inventory(id),
  sales_channel TEXT DEFAULT 'telegram',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','delivered','manual_required','retry','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  locked_until TEXT,
  telegram_message_id TEXT,
  last_error TEXT,
  -- Checkpoint pengiriman per item (RR4-01): index item berikutnya yang
  -- harus diproses. Disimpan di DB (bukan memori) agar kemajuan bertahan
  -- lintas invocation/restart worker. NULL = mulai dari item pertama yang
  -- belum terminal.
  item_cursor INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fulfillment_jobs_status ON fulfillment_jobs(status);
CREATE INDEX IF NOT EXISTS idx_fulfillment_jobs_next ON fulfillment_jobs(next_attempt_at);
-- Index ekspresi: query lease/penjadwalan memakai `datetime(kolom)`, sehingga
-- index kolom di atas tidak terpakai oleh planner.
CREATE INDEX IF NOT EXISTS idx_fulfillment_jobs_next_dt ON fulfillment_jobs(status, datetime(next_attempt_at));
CREATE INDEX IF NOT EXISTS idx_fulfillment_jobs_locked_dt ON fulfillment_jobs(status, datetime(locked_until));

-- Fulfillment per item (migration 0015, issue #4): satu baris per
-- (order, item) agar setiap item punya status sendiri; order selesai hanya
-- setelah seluruh baris terminal sukses. Job lama tetap kompatibel.
-- Immutable financial facts written atomically with payment (migration 0063).
-- Product/variant IDs intentionally have no FK: deleting a catalog entry must
-- not delete its historical cost. Absent snapshots remain estimates.
CREATE TABLE IF NOT EXISTS order_item_costs (
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  product_id INTEGER,
  variant_id INTEGER,
  source TEXT NOT NULL CHECK (source IN ('manual','wr','sk')),
  supplier_variant_id TEXT,
  unit_cost INTEGER CHECK (unit_cost IS NULL OR unit_cost >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_code, item_index)
);
CREATE TABLE IF NOT EXISTS fulfillment_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  variant_id INTEGER,
  qty INTEGER NOT NULL DEFAULT 1,
  fulfillment_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK (fulfillment_mode IN ('manual','shared','unique','mixed')),
  inventory_id INTEGER REFERENCES fulfillment_inventory(id),
  recipient_channel TEXT NOT NULL DEFAULT 'telegram'
    CHECK (recipient_channel IN ('web','telegram','whatsapp')),
  recipient_target TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','delivered','manual_required','retry','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  locked_until TEXT,
  delivered_message_id TEXT,
  last_error TEXT,
  -- Warung Rebahan H2H (migrasi 0029): item milik pipeline WR (bukan manual
  -- palsu) — diselesaikan via wr_order_links, dilewati processItem generik.
  wr_link_id INTEGER REFERENCES wr_order_links(id) ON DELETE SET NULL,
  -- Sekalipay (migrasi 0049): item milik pipeline SK (bukan manual palsu) —
  -- diselesaikan via sk_order_links, dilewati processItem generik (pola WR).
  sk_link_id INTEGER REFERENCES sk_order_links(id) ON DELETE SET NULL,
  tunvn_link_id INTEGER REFERENCES tunvn_order_links(id),
  -- Migrasi 0043: salinan terenkripsi isi yang dikirim ke pembeli (dibaca
  -- halaman pesanan setelah verifikasi WA/token).
  delivered_ciphertext TEXT,
  delivered_iv TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(order_code, item_index)
);
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_wr_link
  ON fulfillment_items(wr_link_id) WHERE wr_link_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_sk_link
  ON fulfillment_items(sk_link_id) WHERE sk_link_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_order
  ON fulfillment_items(order_code, status);
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_next
  ON fulfillment_items(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_next_dt
  ON fulfillment_items(status, datetime(next_attempt_at));

-- Product Variants (migration 0007)
CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sku TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,

  duration_value INTEGER,
  duration_unit TEXT CHECK (duration_unit IS NULL OR duration_unit IN ('day','month','year','lifetime','custom')),
  duration_label TEXT,

  warranty_type TEXT NOT NULL DEFAULT 'none' CHECK (warranty_type IN ('none','limited','full','custom')),
  warranty_value INTEGER,
  warranty_unit TEXT CHECK (warranty_unit IS NULL OR warranty_unit IN ('day','month','year','lifetime')),
  warranty_label TEXT,

  price INTEGER NOT NULL CHECK (price >= 0),
  compare_price INTEGER CHECK (compare_price IS NULL OR compare_price > price),
  stock INTEGER NOT NULL DEFAULT -1,
  bulk_pricing_enabled INTEGER NOT NULL DEFAULT 0 CHECK (bulk_pricing_enabled IN (0,1)),
  bulk_pricing_tiers TEXT NOT NULL DEFAULT '[]' CHECK (CASE WHEN json_valid(bulk_pricing_tiers) THEN json_type(bulk_pricing_tiers)='array' AND json_array_length(bulk_pricing_tiers)<=5 ELSE 0 END),

  -- Migrasi 0034: minimum pembelian per varian (mode generik, milik admin).
  -- Default 1 = tanpa perubahan perilaku. GSuite dikunci 50 via UPDATE di
  -- migrasi; sync WR tidak pernah menulis kolom ini. Label pembeli:
  -- "Min. N pembelian" bila N > 1.
  min_qty INTEGER NOT NULL DEFAULT 1
    CHECK (min_qty >= 1),
  buyer_field_key TEXT CHECK(buyer_field_key IS NULL OR buyer_field_key='muse_invite_code'),
  max_qty INTEGER CHECK(max_qty IS NULL OR (max_qty BETWEEN 1 AND 100)),

  -- Migrasi 0112: metadata Buff Token TUNVN pada varian Muse manual.
  tunvn_buff_quantity_b INTEGER CHECK (tunvn_buff_quantity_b IS NULL OR (tunvn_buff_quantity_b >= 1 AND tunvn_buff_quantity_b <= 30)),
  tunvn_cost_usdt REAL CHECK (tunvn_cost_usdt IS NULL OR tunvn_cost_usdt > 0),
  tunvn_markup_percent INTEGER CHECK (tunvn_markup_percent IS NULL OR tunvn_markup_percent >= 0),
  tunvn_fx_idr_per_usdt REAL CHECK (tunvn_fx_idr_per_usdt IS NULL OR tunvn_fx_idr_per_usdt > 0),
  -- Migrasi 0113: override harga jual manual admin untuk varian Buff.
  tunvn_admin_price_idr INTEGER CHECK (tunvn_admin_price_idr IS NULL OR tunvn_admin_price_idr >= 0),
  -- Migrasi 0123: id produk upstream TUNVN untuk varian akun mana pun.
  -- Identitas dispatch/eligibility (bukan slug) — lihat src/lib/tunvn/families.ts.
  tunvn_source_product_id INTEGER CHECK (tunvn_source_product_id IS NULL OR tunvn_source_product_id >= 1),

  -- Migrasi 0058: modal manual per varian (rupiah, milik admin, default 0).
  -- Untuk produk manual/stok sendiri yang modalnya tidak tercatat di link
  -- supplier (akun invite berbayar, stok beli putus). Untuk varian WR/SK
  -- sebagai biaya tambahan di luar modal supplier. Sync tidak pernah menulis.
  manual_cost INTEGER NOT NULL DEFAULT 0
    CHECK (manual_cost >= 0),

  fulfillment_mode TEXT NOT NULL DEFAULT 'manual' CHECK (fulfillment_mode IN ('manual','shared','unique')),
  shared_secret_ciphertext TEXT,
  shared_secret_iv TEXT,

  -- Warung Rebahan H2H (migrasi 0027): tautan varian WR + auto-managed.
  wr_variant_id TEXT,
  wr_auto_managed INTEGER NOT NULL DEFAULT 0,
  -- Sekalipay (migrasi 0049): tautan varian SK + auto-managed.
  sk_variant_id TEXT,
  sk_auto_managed INTEGER NOT NULL DEFAULT 0,

  -- Migrasi 0041: S&K + cara aktivasi versi admin per varian (milik admin,
  -- sync WR tidak pernah menulis). Tampil selama admin_copy_fingerprint sama
  -- dengan sidik jari teks WR saat ini ('' untuk varian non-WR); lihat
  -- src/lib/product-copy/resolve.ts.
  admin_terms TEXT,
  admin_activation TEXT,
  -- Migrasi 0105: versi Inggris, hanya tampil selama admin_copy_fingerprint valid.
  admin_terms_en TEXT,
  admin_activation_en TEXT,
  admin_copy_fingerprint TEXT,

  -- Migrasi 0043: template pesan serah terima (varian Made By Order non-WR).
  -- Milik admin; ditulis hanya lewat POST /api/admin/fulfillment.
  handover_template TEXT,

  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_variants_wr_id ON product_variants(wr_variant_id) WHERE wr_variant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_variants_sk_id ON product_variants(sk_variant_id) WHERE sk_variant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_variants_tunvn_source ON product_variants(tunvn_source_product_id) WHERE tunvn_source_product_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_variants_product ON product_variants(product_id, is_active, sort_order);
CREATE INDEX IF NOT EXISTS idx_product_variants_sku ON product_variants(sku);

-- Fresh provisioning must have the same default variants as migration 0007.
-- This is idempotent and keeps variant-mode catalog reads populated.
INSERT INTO product_variants (
  product_id, sku, label, price, compare_price, stock, fulfillment_mode,
  shared_secret_ciphertext, shared_secret_iv, is_active, sort_order,
  created_at, updated_at
)
SELECT
  p.id, 'DEFAULT-' || p.id, 'Default', p.price, p.compare_price, p.stock,
  COALESCE(p.fulfillment_mode, 'manual'), p.shared_secret_ciphertext,
  p.shared_secret_iv, p.is_active, 0,
  COALESCE(p.created_at, datetime('now')), datetime('now')
FROM products p
WHERE NOT EXISTS (
  SELECT 1 FROM product_variants pv WHERE pv.product_id=p.id
);

-- WhatsApp sessions (migration 0007)
CREATE TABLE IF NOT EXISTS whatsapp_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL DEFAULT 'baileys',
  conversation_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  selected_product_id INTEGER,
  numbered_variant_map TEXT,
  selected_variant_id INTEGER,
  variant_message_id TEXT,
  payment_message_id TEXT,
  current_order_id INTEGER,
  current_order_code TEXT,
  current_payment_transaction_id INTEGER,
  catalog_version TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(provider, conversation_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_wa_sessions_expiry ON whatsapp_sessions(expires_at);

-- WhatsApp inbox events (migration 0007)
CREATE TABLE IF NOT EXISTS whatsapp_inbox_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL DEFAULT 'baileys',
  external_message_id TEXT NOT NULL,
  event_type TEXT NOT NULL DEFAULT 'message',
  conversation_id TEXT,
  member_id TEXT,
  payload_hash TEXT,
  status TEXT NOT NULL DEFAULT 'processed' CHECK (status IN ('processed','failed','ignored')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(provider, external_message_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_inbox_member_time
  ON whatsapp_inbox_events(conversation_id,member_id,created_at);

-- WhatsApp outbox (migration 0007)
CREATE TABLE IF NOT EXISTS whatsapp_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  destination TEXT NOT NULL,
  message_type TEXT NOT NULL DEFAULT 'text',
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_error TEXT,
  provider_message_id TEXT,
  worker_id TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_outbox_status ON whatsapp_outbox(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_wa_outbox_lease ON whatsapp_outbox(status, locked_until, next_attempt_at);
-- Index ekspresi: predikat outbox memakai `datetime(kolom)`.
CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_next_dt ON whatsapp_outbox(status, datetime(next_attempt_at));
CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_locked_dt ON whatsapp_outbox(status, datetime(locked_until));

-- Payment proofs (migration 0007)
CREATE TABLE IF NOT EXISTS payment_proofs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  sales_channel TEXT NOT NULL DEFAULT 'whatsapp',
  conversation_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  external_message_id TEXT NOT NULL,
  reply_to_message_id TEXT,
  claimed_method TEXT NOT NULL CHECK (claimed_method IN ('QRIS','SEABANK','EWALLET')),
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  rejection_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(sales_channel, external_message_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_proofs_one_active_per_order
  ON payment_proofs(order_code) WHERE status IN ('submitted','approved');

CREATE INDEX IF NOT EXISTS idx_payment_proofs_order ON payment_proofs(order_code);
CREATE INDEX IF NOT EXISTS idx_payment_proofs_status ON payment_proofs(status);

-- Storefront identity and support details (migration 0011)
CREATE TABLE IF NOT EXISTS store_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO store_settings (key, value) VALUES
  ('store_name', 'AXVARA'),
  ('tagline', 'Toko akun premium, AI gateway, dan tools pro.'),
  ('whatsapp_number', '089519388264'),
  ('support_hours', '09.00–23.00 WIB'),
  ('footer_text', 'AXVARA adalah third-party independen, tidak terafiliasi dengan brand manapun.'),
  ('logo_url', '');

-- Pencabutan sesi admin lintas instance/restart (migrasi 0020, review R8):
-- sumber kebenaran bersama di D1; Map memori hanya cache.
CREATE TABLE IF NOT EXISTS admin_session_revocations (
  sid TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);
CREATE INDEX IF NOT EXISTS idx_admin_session_revocations_expiry
  ON admin_session_revocations(expires_at);

-- ────────────────────────────────────────────────────────────
-- Warung Rebahan H2H (migrasi 0027 Ralph: state final = 0027 + 0028 + 0029).
-- JANGAN menghidupkan kembali exclusion Canva/Gemini: tabel wr_exclusions
-- dibuat KOSONG di bootstrap baru (0028 menghapus seed 0027).
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wr_products (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  wr_product_id   TEXT NOT NULL UNIQUE,
  wr_product_name TEXT NOT NULL,
  wr_category     TEXT,
  wr_description  TEXT,
  axvara_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  is_excluded     INTEGER NOT NULL DEFAULT 0,
  exclude_reason  TEXT,
  last_synced_at  TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wr_variants (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  wr_variant_id         TEXT NOT NULL UNIQUE,
  wr_product_id         TEXT NOT NULL REFERENCES wr_products(wr_product_id),
  wr_variant_name       TEXT NOT NULL,
  wr_price              INTEGER NOT NULL,
  wr_duration           TEXT,
  wr_type               TEXT,
  wr_warranty           TEXT,
  wr_stock              INTEGER NOT NULL DEFAULT 0,
  wr_terms              TEXT,
  wr_delivery_terms     TEXT,
  axvara_variant_id     INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
  markup_percent        INTEGER NOT NULL DEFAULT 50,
  markup_fixed          INTEGER NOT NULL DEFAULT 0,
  axvara_sell_price     INTEGER NOT NULL DEFAULT 0,
  is_active             INTEGER NOT NULL DEFAULT 1,
  last_synced_at        TEXT,
  -- Kelas pengiriman WR: 'restock' (AUTO) vs 'made_by_order' (MANUAL),
  -- diturunkan sync dari wr_delivery_mode resmi API WR (sumber tunggal
  -- 'api' sejak migrasi 0061; mesin tebakan + kunci admin dihapus).
  wr_delivery_class     TEXT CHECK (wr_delivery_class IN ('restock', 'made_by_order')),
  wr_delivery_source    TEXT CHECK (wr_delivery_source IN ('api')),
  -- Mode kirim resmi API WR (migrasi 0060): auto/manual/mixed (mentah).
  wr_delivery_mode      TEXT,
  -- Batas qty Jaspay per varian (migrasi 0091, WR3): NULL = bukan-Jaspay/
  -- legacy tanpa cap (perilaku lama). Nilai Jaspay valid >= 1; sync
  -- fail-closed (tolak varian) bila max_quantity upstream invalid/missing.
  wr_max_quantity       INTEGER
    CHECK (wr_max_quantity IS NULL OR wr_max_quantity >= 1),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wr_variants_axvara_variant ON wr_variants(axvara_variant_id);
-- State machine exactly-once (0029): pending/claimed/submitted/ordering/
-- processing/completed/failed/retry/blocked_balance.
CREATE TABLE IF NOT EXISTS wr_order_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code      TEXT NOT NULL REFERENCES orders(code),
  wr_order_id     TEXT,
  wr_variant_id   TEXT NOT NULL,
  quantity        INTEGER NOT NULL DEFAULT 1,
  wr_cost         INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN (
                    'pending', 'claimed', 'submitted', 'ordering',
                    'processing', 'completed', 'failed', 'retry',
                    'blocked_balance'
                  )),
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 3,
  next_attempt_at TEXT,
  last_error      TEXT,
  wr_account_details TEXT,
  wr_account_iv   TEXT,
  jaspay_progress TEXT CHECK (jaspay_progress IS NULL OR json_valid(jaspay_progress)),
  jaspay_invoice_total INTEGER CHECK(jaspay_invoice_total >= 0),
  jaspay_refunded_total INTEGER CHECK(jaspay_refunded_total IS NULL OR (jaspay_refunded_total >= 0 AND jaspay_invoice_total IS NOT NULL AND jaspay_refunded_total <= jaspay_invoice_total)),
  completed_at    TEXT,
  idempotency_key TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  last_claim_at TEXT,
  last_event_id TEXT,
  last_event_at TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (delivery_status IN ('not_required','queued','sending','delivered','failed')),
  delivery_channel TEXT,
  delivery_attempt_count INTEGER NOT NULL DEFAULT 0,
  delivery_next_attempt_at TEXT,
  delivery_last_error TEXT,
  delivered_at TEXT,
  fulfillment_item_id INTEGER REFERENCES fulfillment_items(id) ON DELETE SET NULL,
  -- Penanda idempoten peringatan umur antrean (migrasi 0037): diisi sekali saat
  -- admin sudah dikabari bahwa link ini menggantung melewati plafon layanan.
  aging_alerted_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  wr_final_settle_token TEXT DEFAULT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wr_links_idempotency
  ON wr_order_links(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wr_order_links_order_code ON wr_order_links(order_code);
CREATE INDEX IF NOT EXISTS idx_wr_order_links_status ON wr_order_links(status);
CREATE INDEX IF NOT EXISTS idx_wr_order_links_retry ON wr_order_links(status, next_attempt_at)
  WHERE status IN ('pending', 'retry');
CREATE INDEX IF NOT EXISTS idx_wr_links_lease
  ON wr_order_links(status, lease_expires_at)
  WHERE status IN ('claimed','submitted','ordering');
CREATE INDEX IF NOT EXISTS idx_wr_links_delivery
  ON wr_order_links(delivery_status, delivery_next_attempt_at)
  WHERE delivery_status IN ('queued','failed');
CREATE INDEX IF NOT EXISTS idx_wr_links_aging
  ON wr_order_links(status, aging_alerted_at);
CREATE INDEX IF NOT EXISTS idx_wr_links_item
  ON wr_order_links(fulfillment_item_id) WHERE fulfillment_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wr_final_settle_pending
  ON wr_order_links(id) WHERE wr_final_settle_token IS NOT NULL;
CREATE TABLE IF NOT EXISTS wr_sync_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_type         TEXT NOT NULL CHECK (sync_type IN ('products', 'saldo', 'order_status')),
  status            TEXT NOT NULL CHECK (status IN ('success', 'partial', 'failed')),
  products_total    INTEGER,
  products_synced   INTEGER,
  products_excluded INTEGER,
  products_new      INTEGER,
  variants_synced   INTEGER,
  stock_changes     INTEGER,
  price_changes     INTEGER,
  saldo_amount      INTEGER,
  error_message     TEXT,
  duration_ms       INTEGER,
  trigger           TEXT NOT NULL DEFAULT 'manual'
                    CHECK (trigger IN ('manual', 'cron')),
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 0057: "baris terbaru" tanpa scan penuh (darurat kuota rows_read 4 Okt).
CREATE INDEX IF NOT EXISTS idx_wr_sync_log_type_created ON wr_sync_log(sync_type, created_at);
CREATE TABLE IF NOT EXISTS wr_saldo_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  balance     INTEGER NOT NULL,
  source      TEXT NOT NULL DEFAULT 'api_check'
              CHECK (source IN ('api_check', 'order_deduct', 'manual_topup')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wr_saldo_log_source_created ON wr_saldo_log(source, created_at);
-- Kosong di bootstrap baru (0028): Canva/Gemini ikut disync.
CREATE TABLE IF NOT EXISTS wr_exclusions (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern   TEXT NOT NULL UNIQUE,
  reason    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wr_sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO wr_sync_state (key, value) VALUES
  ('products_cursor', '0'),
  ('products_generation', ''),
  ('products_snapshot_complete', '0');
CREATE TABLE IF NOT EXISTS wr_credential_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  buyer_access_version INTEGER NOT NULL DEFAULT 0 CHECK(buyer_access_version >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wr_cred_token_hash ON wr_credential_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_wr_cred_order ON wr_credential_tokens(order_code) WHERE revoked = 0;
CREATE TABLE IF NOT EXISTS wr_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wr_order_id TEXT NOT NULL,
  event TEXT NOT NULL,
  event_id TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied INTEGER NOT NULL DEFAULT 0,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_wr_webhook_order ON wr_webhook_events(wr_order_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wr_webhook_event
  ON wr_webhook_events(wr_order_id, event, event_id) WHERE event_id IS NOT NULL;

-- Bot email WR→buyer (migrasi 0036): log idempoten forward email WR.
-- Forwarder (Apps Script label WR-INGEST) POST ke /api/webhook/wr-email;
-- gmail_message_id UNIQUE mencegah kirim ganda ke buyer saat retry.
CREATE TABLE IF NOT EXISTS wr_email_forward_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gmail_message_id TEXT NOT NULL UNIQUE,
  wr_invoice TEXT,
  axvara_order_code TEXT REFERENCES orders(code),
  kind TEXT NOT NULL DEFAULT 'order_update'
    CHECK (kind IN ('order_update', 'invite_sent', 'unknown', 'unmatched', 'skipped', 'credential_ready')),
  buyer_email TEXT,
  buyer_notified_at TEXT,
  channel TEXT NOT NULL DEFAULT 'email'
    CHECK (channel IN ('email', 'whatsapp', 'none', 'email-credential')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wr_email_forward_invoice
  ON wr_email_forward_log(wr_invoice) WHERE wr_invoice IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wr_email_forward_order
  ON wr_email_forward_log(axvara_order_code) WHERE axvara_order_code IS NOT NULL;

-- Ledger idempoten kabar pembeli (migrasi 0039): kanal web lewat email
-- Resend, Telegram lewat DM. WA tetap memakai whatsapp_outbox.
CREATE TABLE IF NOT EXISTS buyer_notice_log (
  idempotency_key TEXT PRIMARY KEY,
  order_code TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'telegram')),
  status TEXT NOT NULL DEFAULT 'sending' CHECK (
    status IN ('sending', 'sent', 'failed')
    OR (status = 'unknown' AND channel = 'telegram' AND idempotency_key GLOB 'admin-paid:*')
  ),
  provider_id TEXT,
  error TEXT,
  access_attempts INTEGER NOT NULL DEFAULT 0 CHECK (access_attempts >= 0),
  access_retry_at TEXT,
  access_lease TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_buyer_notice_order ON buyer_notice_log(order_code);

-- Automatic Telegram/WhatsApp credential sends (0135); not admin resends.
CREATE TABLE IF NOT EXISTS fulfillment_send_claims (
  item_id INTEGER NOT NULL REFERENCES fulfillment_items(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('telegram', 'whatsapp')),
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  token TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  part_count INTEGER NOT NULL DEFAULT 0 CHECK (part_count >= 0),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  message_id TEXT,
  error TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (item_id, channel)
);

-- Kolom WR di katalog utama (0027) + marker kepemilikan WR (0029).
-- Guard PRAGMA agar schema.sql tetap rerun-aman di fixture/dev.
-- Kolom SK di katalog utama + registry mirror + exactly-once (0049).
-- Inline di schema (bukan ALTER) agar fixture/test langsung jalan.
-- ────────────────────────────────────────────────────────────
-- Sekalipay supplier kedua (migrasi 0049): mirror + exactly-once.
-- Cermin tabel WR. Fase 1 hanya varian order_process=auto yang dibuatkan
-- pasangan katalog; sisanya tercatat di sk_products tanpa pasangan.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sk_products (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sk_variant_id     TEXT NOT NULL UNIQUE,
  sk_product_id     TEXT NOT NULL,
  sk_product_name   TEXT NOT NULL,
  sk_category       TEXT,
  sk_variant_name   TEXT NOT NULL,
  sk_price          INTEGER NOT NULL,
  sk_stock          INTEGER NOT NULL DEFAULT 0,
  sk_order_process  TEXT NOT NULL DEFAULT 'auto',
  sk_seller_note    TEXT,
  -- Fitur panel SK (migrasi 0050): capability live agar panel admin tidak
  -- perlu panggil API lagi. Sync yang menulis; admin tidak menyunting.
  sk_description    TEXT,
  sk_min_order      INTEGER NOT NULL DEFAULT 1,
  sk_status         TEXT,
  sk_required_fields TEXT,
  sk_validation     TEXT,
  axvara_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  axvara_variant_id INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
  markup_percent    INTEGER NOT NULL DEFAULT 50,
  markup_fixed      INTEGER NOT NULL DEFAULT 0,
  axvara_sell_price INTEGER NOT NULL DEFAULT 0,
  is_active         INTEGER NOT NULL DEFAULT 1,
  last_synced_at    TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sk_products_product ON sk_products(sk_product_id);
CREATE INDEX IF NOT EXISTS idx_sk_products_axvara_variant ON sk_products(axvara_variant_id);
CREATE TABLE IF NOT EXISTS sk_order_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code      TEXT NOT NULL REFERENCES orders(code),
  sk_invoice      TEXT,
  sk_variant_id   TEXT NOT NULL,
  quantity        INTEGER NOT NULL DEFAULT 1,
  sk_cost         INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN (
                    'pending',
                    'claimed',
                    'submitted',
                    'ordering',
                    'processing',
                    'completed',
                    'failed',
                    'retry',
                    'blocked_balance'
                  )),
  attempt_count   INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 3,
  next_attempt_at TEXT,
  last_error      TEXT,
  sk_account_details TEXT,
  sk_account_iv   TEXT,
  completed_at    TEXT,
  idempotency_key TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  last_claim_at TEXT,
  last_event_id TEXT,
  last_event_at TEXT,
  fulfillment_item_id INTEGER REFERENCES fulfillment_items(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sk_links_idempotency
  ON sk_order_links(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sk_order_links_order_code ON sk_order_links(order_code);
CREATE INDEX IF NOT EXISTS idx_sk_order_links_invoice ON sk_order_links(sk_invoice) WHERE sk_invoice IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sk_order_links_status ON sk_order_links(status);
CREATE INDEX IF NOT EXISTS idx_sk_order_links_retry ON sk_order_links(status, next_attempt_at)
  WHERE status IN ('pending', 'retry');
CREATE INDEX IF NOT EXISTS idx_sk_links_lease
  ON sk_order_links(status, lease_expires_at)
  WHERE status IN ('claimed','submitted','ordering');
CREATE INDEX IF NOT EXISTS idx_sk_links_item
  ON sk_order_links(fulfillment_item_id) WHERE fulfillment_item_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sk_sync_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_type         TEXT NOT NULL CHECK (sync_type IN ('products', 'saldo', 'order_status')),
  status            TEXT NOT NULL CHECK (status IN ('success', 'partial', 'failed')),
  products_total    INTEGER,
  products_synced   INTEGER,
  products_excluded INTEGER,
  products_new      INTEGER,
  variants_synced   INTEGER,
  stock_changes     INTEGER,
  price_changes     INTEGER,
  saldo_amount      INTEGER,
  error_message     TEXT,
  duration_ms       INTEGER,
  trigger           TEXT NOT NULL DEFAULT 'manual'
                    CHECK (trigger IN ('manual', 'cron')),
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sk_sync_log_type_created ON sk_sync_log(sync_type, created_at);
CREATE TABLE IF NOT EXISTS sk_saldo_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  balance     INTEGER NOT NULL,
  source      TEXT NOT NULL DEFAULT 'api_check'
              CHECK (source IN ('api_check', 'order_deduct', 'manual_topup', 'low_alert')),
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sk_saldo_log_source_created ON sk_saldo_log(source, created_at);
CREATE TABLE IF NOT EXISTS sk_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sk_invoice TEXT NOT NULL,
  event TEXT NOT NULL,
  event_id TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied INTEGER NOT NULL DEFAULT 0,
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_sk_webhook_invoice ON sk_webhook_events(sk_invoice, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sk_webhook_event
  ON sk_webhook_events(sk_invoice, event, event_id) WHERE event_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sk_sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO sk_sync_state (key, value) VALUES
  ('products_cursor', '0'),
  ('products_server_time', ''),
  ('products_snapshot_complete', '0');
-- Exclusion rules SK (migrasi 0050, cermin wr_exclusions). Kosong di
-- bootstrap — owner mengisi manual dari panel (pelajaran seed WR 0027/0028).
CREATE TABLE IF NOT EXISTS sk_exclusions (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern   TEXT NOT NULL UNIQUE,
  reason    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- ============================================================
-- Migration 0053: Pemetaan pasangan WR vs SK + pemenang otomatis.
-- Keputusan owner 2026-09-30: produk yang sama di dua supplier dipilih
-- OTOMATIS mana yang tampil (stok dulu, modal kemudian), bukan manual.
--
-- Desain (cermin ownership WR/SK: sync tidak pernah tulis milik admin):
-- - supplier_pairs: pemetaan SEKALI oleh admin (wr_product_id ↔
--   sk_product_id). Sync TIDAK PERNAH tulis tabel ini.
-- - winner: 'WR' | 'SK' | NULL (NULL = belum diputuskan / dua-duanya habis).
-- - prefer: 'auto' | 'WR' | 'SK' — bobot kualitas admin (garansi/S&K bagus)
--   yang mengalahkan selisih modal kecil (di bawah prefer_margin).
-- - decided_at + reason: audit jejak keputusan tiap sweep.
-- - Katalog publik memfilter pecundang via JOIN (bukan is_active — itu
--   milik admin, jangan ditimpa sync).
-- ============================================================
-- ============================================================
-- Migration 0053: Pemetaan pasangan WR vs SK + pemenang otomatis.
-- Keputusan owner 2026-09-30: produk yang sama di dua supplier dipilih
-- OTOMATIS mana yang tampil (stok dulu, modal kemudian), bukan manual.
--
-- Desain (cermin ownership WR/SK: sync tidak pernah tulis milik admin):
-- - supplier_pairs: pemetaan SEKALI oleh admin (wr_product_id ↔
--   sk_product_id). Sync TIDAK PERNAH tulis tabel ini.
-- - winner: 'WR' | 'SK' | NULL (NULL = belum diputuskan / dua-duanya habis).
-- - prefer: 'auto' | 'WR' | 'SK' — bobot kualitas admin (garansi/S&K bagus)
--   yang mengalahkan selisih modal kecil (di bawah prefer_margin).
-- - decided_at + reason: audit jejak keputusan tiap sweep.
-- - Katalog publik memfilter pecundang via JOIN (bukan is_active — itu
--   milik admin, jangan ditimpa sync).
-- ============================================================

CREATE TABLE IF NOT EXISTS supplier_pairs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  wr_product_id     INTEGER NOT NULL,
  sk_product_id     INTEGER NOT NULL,
  winner            TEXT CHECK (winner IN ('WR', 'SK')),
  prefer            TEXT NOT NULL DEFAULT 'auto' CHECK (prefer IN ('auto', 'WR', 'SK')),
  prefer_margin     INTEGER NOT NULL DEFAULT 2000,
  decided_at        TEXT,
  reason            TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (wr_product_id, sk_product_id)
);
CREATE INDEX IF NOT EXISTS idx_supplier_pairs_wr ON supplier_pairs(wr_product_id);
CREATE INDEX IF NOT EXISTS idx_supplier_pairs_sk ON supplier_pairs(sk_product_id);
-- Tanpa REFERENCES products(id): seed bootstrap (schema.sql) jalan sebelum
-- products ada; dan produk yang dihapus manual tidak boleh blokir migrasi.
-- Pasangan yatim dibersihkan best-effort oleh decideWinner (cermin guard
-- link yatim WR 2026-09-11).

-- Seed 28 pasangan (keputusan owner 2026-09-30, via id produk prod) + 5
-- susulan 2026-10-01 (cermin 0055, agar bootstrap = migrasi = 33).
-- Gemini dipasang (produk sama), MS365 vs Office365 TIDAK (beda: langganan
-- vs lifetime). Prefer default auto semua — admin tuning belakangan.
-- Susulan 2026-10-01 (5 pasangan, SK baru pasca-pemetaan awal): CamScanner,
-- Crunchyroll, Getcontact, Grok AI, Leonardo AI. iQiyi SUDAH ada (pair 11).
INSERT OR IGNORE INTO supplier_pairs (wr_product_id, sk_product_id) VALUES
  (33, 67),   -- Alight Motion
  (11, 63),   -- Apple Music
  (28, 75),   -- Bstation
  (57, 65),   -- Canva Premium vs Canva
  (5, 76),    -- Capcut Pro vs Capcut
  (12, 85),   -- ChatGPT Premium vs ChatGPT
  (34, 89),   -- Disney Hotstar vs Disney+ Hotstar
  (20, 74),   -- Express VPN
  (39, 90),   -- HBO MAX
  (19, 82),   -- HMA VPN vs HideMyAss VPN (kamus khusus)
  (40, 79),   -- iQiyi vs Iqiyi
  (3, 83),    -- Loklok vs LOKLOK
  (26, 95),   -- Meitu Premium vs Meitu
  (4, 72),    -- Netflix Premium vs Netflix
  (24, 68),   -- PicsArt Pro vs Picsart
  (16, 73),   -- Prime Video
  (27, 64),   -- Remini Premium vs Remini Pro
  (18, 69),   -- Scribd
  (9, 80),    -- Spotify Premium
  (36, 86),   -- Surfshark VPN
  (13, 71),   -- Vidio Platinum vs Vidio
  (14, 70),   -- Viu Premium vs Viu
  (29, 78),   -- WeTV VIP vs WeTV
  (25, 84),   -- Wink Premium vs Wink
  (31, 92),   -- Youku Premium vs Youku
  (7, 66),    -- Youtube Premium vs Youtube
  (15, 62),   -- Zoom Premium vs Zoom Meetings Pro
  (58, 96),   -- Gemini AI Antigravity vs Gemini Ai (produk sama per owner)
  (42, 104),  -- CamScanner (susulan 2026-10-01: SK baru pasca-pemetaan awal)
  (30, 106),  -- Crunchyroll (susulan 2026-10-01)
  (10, 109),  -- Getcontact Premium vs Getcontact (susulan 2026-10-01)
  (35, 101),  -- Grok AI vs Grok Ai (susulan 2026-10-01)
  (8, 108);   -- Leonardo AI vs Leonardo Ai (susulan 2026-10-01)

-- ============================================================
-- ============================================================
-- ============================================================
-- supplier_links: shortlink internal axvara.tech/go/:slug (2026-10-03).
-- Pembungkus link supplier + artikel AXVARA yang panjang agar tampil pendek
-- di PDP/email/panel. BUKAN SaaS publik: CRUD hanya admin, pembeli hanya
-- redirect 307 + hitung klik. Cermin migrasi 0056 (bootstrap = migrasi).
-- ============================================================
CREATE TABLE IF NOT EXISTS supplier_links (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  slug            TEXT NOT NULL UNIQUE,
  destination     TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  is_active       INTEGER NOT NULL DEFAULT 1,
  click_count     INTEGER NOT NULL DEFAULT 0,
  last_clicked_at TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_supplier_links_slug ON supplier_links(slug);
CREATE INDEX IF NOT EXISTS idx_supplier_links_active ON supplier_links(is_active);
INSERT OR IGNORE INTO supplier_links (slug, destination, title) VALUES
  ('netflix-login', '/artikel/cara-login-netflix-setelah-order-di-axvara', 'Panduan login Netflix AXVARA'),
  ('alight-login', '/artikel/cara-login-alight-motion-setelah-order-di-axvara', 'Panduan login Alight Motion AXVARA'),
  ('disney-login', '/artikel/cara-login-disney-setelah-order-di-axvara', 'Panduan login Disney+ AXVARA'),
  ('gemini-redeem', '/artikel/cara-redeem-google-ai-pro-setelah-order-di-axvara', 'Panduan redeem Google AI Pro AXVARA'),
  ('otp', 'https://netflix-codes.sekalipay.com/mailbox', 'Mailbox OTP Netflix'),
  ('otp-bot', 'https://bototp.site/', 'Mailbox OTP BotOTP'),
  ('otp-sengare', 'https://sengare.art/check-inbox', 'Mailbox OTP Sengare (Zoom)'),
  ('otp-genjos', 'https://genjos.xoftware.my.id/mailbox', 'Mailbox OTP Genjos (Zoom/Scribd)'),
  ('otp-sekalichat', 'https://tmail.sekalichat.com/', 'Mailbox OTP Sekalichat (Canva/Capcut)'),
  ('otp-waroeng', 'https://waroengmail.com/', 'Mailbox OTP Waroengmail (Wink/Meitu)'),
  ('otp-runcubes', 'https://tmail.runcubesapps.com/mailbox', 'Mailbox OTP Runcubes (Scribd)'),
  ('otp-generator', 'https://generator.email/', 'Mailbox Generator.email (Perplexity)'),
  ('otp-2fa', 'https://2fa.live/', 'Alat kode 2FA (Gemini)'),
  ('mail-olies', 'https://oliesmail.com/', 'Mailbox Oliesmail (Prime Video)'),
  ('mail-fnstore', 'https://fnstore.my.id/', 'Mailbox Fnstore (iQiyi)'),
  ('mail-losantoz', 'https://losantoz.com/', 'Mailbox Losantoz (iQiyi)'),
  ('otp-spotify', 'https://t.me/autoresetpwspotify_bot', 'Bot OTP Spotify'),
  ('bot-viu', 'https://t.me/sekalipayviu_bot', 'Bot Viu Sekalipay'),
  ('bot-alight', 'https://t.me/alightmotion321_bot', 'Bot redeem Alight Motion'),
  ('bot-scribd', 'https://t.me/Scribd_Downloaderbot', 'Bot downloader Scribd'),
  ('tutor-canva', 'https://youtu.be/p_xpw5M1zaU', 'Tutorial Canva Pro'),
  ('tutor-remini', 'https://youtu.be/J07zn3FAJyY', 'Tutorial Remini web'),
  ('tutor-scribd', 'https://youtu.be/8nMzvoauNVk', 'Tutorial Scribd web'),
  ('tutor-arcade', 'https://youtu.be/IbSEx5_pUr8', 'Tutorial redeem Apple Arcade'),
  ('tutor-vision-tv', 'https://www.youtube.com/watch?v=XzMXIty8kr4', 'Cara konek Vision+ ke TV'),
  ('tutor-vision-tv2', 'https://www.youtube.com/watch?v=Ylrroy1fJAE', 'Cara konek Vision+ ke Smart TV'),
  ('office-login', 'https://portal.office.com/', 'Login Office 365'),
  ('office-install', 'https://www.youtube.com/watch?v=fBOfOmj9Uj8', 'Tutorial install Office 365'),
  ('cek-domain', 'https://name.com/', 'Cek domain Name.com'),
  ('github-pack', 'https://education.github.com/pack', 'GitHub Student Pack'),
  ('tv-harga', 'https://tradingview.com/pricing', 'Harga TradingView Premium'),
  ('vidio-web', 'https://m.vidio.com/', 'Nonton Vidio di laptop'),
  ('doc-scribd', 'https://docdownloader.com/', 'Downloader Scribd web'),
  ('netflix-solusi', 'https://pastebin.com/CPYvC5Ku', 'Solusi masalah Netflix'),
  ('grok-error', 'https://drive.google.com/file/d/11Jk3aPT4Jgfw4eWsNiD_BeCN8Xl5_cr0/view?usp=drivesdk', 'Panduan error login Grok'),
  ('ms-family', 'https://support.microsoft.com/id-id/office/berbagi-langganan-microsoft-365-family-b389b9ce-3ae3-4a82-9017-39d79972fcba', 'Berbagi Microsoft 365 Family'),
  ('remini-web', 'https://app.remini.ai/', 'Remini web'),
  ('leonardo-web', 'https://leonardo.ai/', 'Leonardo AI web'),
  ('blackbox-web', 'https://www.blackbox.ai/', 'Blackbox AI web'),
  ('grok-web', 'https://grok.com/', 'Grok web'),
  ('rcti-login', 'https://rctiplus.com/login', 'Login RCTI+ (Vision+)'),
  ('ibis-tutor', 'https://ibispaint.com/lecture/index.jsp?lang=in&no=26', 'Tutorial Ibis Paint'),
  ('wetv-redeem', 'https://film.wetv.vip/wetv/cdkey.html', 'Redeem voucher WeTV'),
  ('dramaku', 'https://dramaku.world/', 'Website Dramaku'),
  ('otp-hypathia', 'https://inbox.hypathia.web.id/', 'Mailbox OTP Hypathia (Muse AI)'),
  ('alight-shorts', 'https://youtube.com/shorts/YKOMcipD3ig', 'Shorts login Alight Motion supplier');

-- Cermin katalog supplier (ditulis diff VPS).
CREATE TABLE IF NOT EXISTS pedia_supplier_services (
  supplier TEXT NOT NULL DEFAULT 'providersmm',
  service_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  rate_idr_per_1k REAL NOT NULL,
  min_qty INTEGER NOT NULL,
  max_qty INTEGER NOT NULL,
  api_refill INTEGER NOT NULL DEFAULT 0,
  api_cancel INTEGER NOT NULL DEFAULT 0,
  api_dripfeed INTEGER NOT NULL DEFAULT 0,
  present INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (supplier, service_id)
);

-- Produk kurasi.
CREATE TABLE IF NOT EXISTS pedia_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  platform TEXT NOT NULL,
  metric TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  name TEXT NOT NULL,
  tagline TEXT,
  description_md TEXT,
  checklist_json TEXT NOT NULL DEFAULT '[]',
  packages_json TEXT NOT NULL DEFAULT '[]',
  step INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  is_featured INTEGER NOT NULL DEFAULT 0,
  sold_count INTEGER NOT NULL DEFAULT 0,
  -- Migrasi 0117: 'auto' = dibangkitkan materializer (boleh di-upsert sync);
  -- 'curated' = kurasi manusia, tidak pernah ditimpa.
  managed TEXT NOT NULL DEFAULT 'curated' CHECK (managed IN ('curated','auto')),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_products_platform ON pedia_products(platform, is_active, sort_order);

CREATE TABLE IF NOT EXISTS pedia_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES pedia_products(id),
  tier TEXT NOT NULL DEFAULT 'standar',
  label_note TEXT,
  supplier TEXT NOT NULL DEFAULT 'providersmm',
  supplier_service_id INTEGER NOT NULL,
  backup_service_id INTEGER,
  price_group TEXT NOT NULL CHECK (price_group IN ('G1','G2','G3')),
  markup_pct REAL NOT NULL,
  min_profit_rp INTEGER NOT NULL,
  refill_days INTEGER NOT NULL DEFAULT 0,
  eta_start TEXT,
  eta_finish TEXT,
  package_prices_json TEXT NOT NULL DEFAULT '{}',
  rate_snapshot REAL,
  is_active INTEGER NOT NULL DEFAULT 0,
  auto_disabled_reason TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  -- Kurasi publik (migrasi 0062): banyak layanan per produk (bukan maks 3
  -- peringkat); nama/deskripsi bahasa manusia + atribut terstruktur.
  public_name TEXT,
  description_md TEXT,
  terms_md TEXT,
  instructions_md TEXT,
  recommendation_note TEXT,
  min_qty_override INTEGER,
  max_qty_override INTEGER,
  quantity_step INTEGER NOT NULL DEFAULT 1,
  target_format TEXT NOT NULL DEFAULT 'url',
  refill_anchor TEXT NOT NULL DEFAULT 'created',
  region TEXT NOT NULL DEFAULT 'global' CHECK (region IN ('indonesia','global','mixed')),
  quality TEXT NOT NULL DEFAULT 'standar' CHECK (quality IN ('ekonomis','standar','hq','real')),
  speed_note TEXT,
  drop_risk TEXT NOT NULL DEFAULT 'sedang' CHECK (drop_risk IN ('rendah','sedang','tinggi')),
  is_recommended INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  -- Migrasi 0085: label drop supplier + speed klaim supplier.
  drop_label TEXT CHECK (drop_label IS NULL OR drop_label IN ('no_drop','less_drop','high_drop','unknown')),
  speed_per_day TEXT,
  -- Migrasi 0087: 'comments' = pembeli menulis komentar custom.
  input_kind TEXT CHECK (input_kind IS NULL OR input_kind IN ('comments')),
  -- Migrasi 0117: 'auto' = dibangkitkan materializer katalog otomatis (boleh
  -- di-upsert sync); 'curated' = kurasi manusia, tidak pernah ditimpa sync.
  -- Inert since 2026-11-13: kolom dipertahankan (prod sudah menerapkan 0117),
  -- tetapi tidak dibaca/ditulis jalur jual lagi.
  managed TEXT NOT NULL DEFAULT 'curated' CHECK (managed IN ('curated','auto')),
  -- Migrasi 0117: versi snapshot deskripsi resmi saat rekonsiliasi terakhir.
  -- Inert since 2026-11-13: dipertahankan untuk kompatibilitas prod (0117
  -- sudah diterapkan), tidak dibaca/ditulis lagi.
  managed_snapshot_at TEXT,
  UNIQUE(product_id, supplier, supplier_service_id)
);
-- Migrasi 0085: kesehatan layanan supplier terukur (7 hari) + avg time.
CREATE TABLE IF NOT EXISTS pedia_service_stats (
  supplier TEXT NOT NULL,
  service_id INTEGER NOT NULL,
  avg_time TEXT,
  orders_7d INTEGER NOT NULL DEFAULT 0,
  success_rate REAL,
  cancel_rate REAL,
  refill_rate REAL,
  ai_score INTEGER,
  period_hours INTEGER,
  analyzed_at TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (supplier, service_id)
);
CREATE INDEX IF NOT EXISTS idx_pedia_tiers_product_active
  ON pedia_tiers(product_id, is_active, is_recommended, sort_order);
CREATE INDEX IF NOT EXISTS idx_pedia_tiers_active_product_v2
  ON pedia_tiers(is_active, product_id, is_recommended, sort_order);
CREATE INDEX IF NOT EXISTS idx_pedia_tiers_supplier_service
  ON pedia_tiers(supplier, supplier_service_id);

-- Item order Pedia (1 order = 1 item di fase 1).
CREATE TABLE IF NOT EXISTS pedia_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE REFERENCES orders(code),
  product_id INTEGER NOT NULL REFERENCES pedia_products(id),
  tier_id INTEGER NOT NULL REFERENCES pedia_tiers(id),
  snapshot_json TEXT NOT NULL,
  target_raw TEXT NOT NULL,
  target_normalized TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  total INTEGER NOT NULL,
  credit_used INTEGER NOT NULL DEFAULT 0,
  supplier TEXT NOT NULL,
  supplier_service_id INTEGER NOT NULL,
  supplier_rate_snapshot REAL NOT NULL,
  supplier_order_id TEXT,
  supplier_charge REAL,
  start_count INTEGER,
  remains INTEGER,
  status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN (
    'awaiting_payment','queued','submitting','submitted','in_progress',
    'completed','partial','canceled','needs_check','expired')),
  submit_attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  last_error TEXT,
  last_polled_at TEXT,
  completed_at TEXT,
  credit_return_token TEXT,
  refund_credit_code TEXT,
  refill_last_at TEXT,
  refill_supplier_id TEXT,
  refill_status TEXT,
  cancel_status TEXT DEFAULT NULL,
  cancel_last_at TEXT DEFAULT NULL,
  notified_paid_at TEXT,
  notified_final_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_items_status ON pedia_order_items(status, last_polled_at);
CREATE INDEX IF NOT EXISTS idx_pedia_items_target ON pedia_order_items(target_normalized, product_id, status);

-- Kode Kredit Pedia (refund tanpa login).
CREATE TABLE IF NOT EXISTS pedia_credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash TEXT UNIQUE NOT NULL,
  code_hint TEXT NOT NULL,
  email TEXT NOT NULL,
  amount INTEGER NOT NULL,
  remaining INTEGER NOT NULL CHECK (remaining >= 0),
  source_order_code TEXT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('partial','canceled','admin')),
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(source_order_code, source_kind)
);
CREATE TABLE IF NOT EXISTS pedia_credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  credit_id INTEGER NOT NULL REFERENCES pedia_credits(id),
  order_code TEXT,
  delta INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Log saldo supplier (berindeks sejak awal, belajar dari insiden 0057).
CREATE TABLE IF NOT EXISTS pedia_supplier_balance_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier TEXT NOT NULL,
  balance REAL NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_balance_log ON pedia_supplier_balance_log(supplier, created_at);

-- Phase 2 read budget / durable supplier pair invalidation (0068).
-- D1 read budget phase 2. Additive indexes + durable, versioned pair invalidation.
CREATE INDEX IF NOT EXISTS idx_inventory_product_variant_status ON fulfillment_inventory(product_id,variant_id,status);
CREATE INDEX IF NOT EXISTS idx_orders_telegram_buyer_status ON orders(sales_channel,telegram_user_id,status,payment_status);
CREATE TABLE IF NOT EXISTS supplier_pair_dirty (
  pair_id INTEGER PRIMARY KEY REFERENCES supplier_pairs(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_supplier_pair_dirty_pending ON supplier_pair_dirty(pending);
-- Trigger pair_dirty_* dan pengisian antrean supplier_pair_dirty dipensiunkan pada migrasi 0134
-- (digantikan grup produk lintas supplier 0129); tabel dipertahankan untuk kompatibilitas/histori.
-- Latest-order pagination must stop after LIMIT, rather than sorting history.
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
-- Used on every KlikQRIS status read and during fulfillment; product-first
-- inventory indexes cannot serve an order_code lookup efficiently.
CREATE INDEX IF NOT EXISTS idx_inventory_order_status ON fulfillment_inventory(order_code,status);
-- Keep historical credit/ledger rows intact. No balance is created or returned.
CREATE TABLE IF NOT EXISTS order_contact_attempts (
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  client_hash TEXT NOT NULL,
  window_id INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(order_code,client_hash)
);
CREATE TABLE IF NOT EXISTS pedia_followups (
  order_code TEXT PRIMARY KEY REFERENCES orders(code) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','handled')),
  note TEXT,
  handled_by TEXT,
  handled_at TEXT,
  notification_claimed_at TEXT,
  notification_attempts INTEGER NOT NULL DEFAULT 0,
  notification_retry_at TEXT,
  buyer_notification_claimed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_followups_state ON pedia_followups(state, created_at);

-- Guard/prechecks seek by chat, without scanning every pending order.
CREATE INDEX IF NOT EXISTS idx_orders_telegram_pending_chat ON orders(telegram_chat_id,status,payment_status,expires_at) WHERE telegram_chat_id IS NOT NULL;

-- Reusable templates; each launch freezes its own content and recipient list.
CREATE TABLE IF NOT EXISTS broadcast_templates (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  cta_label TEXT NOT NULL DEFAULT '', cta_url TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS broadcast_campaigns (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, template_id TEXT NOT NULL REFERENCES broadcast_templates(id),
  template_revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, channels_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('preparing','queued','completed','canceled')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_broadcast_campaigns_status ON broadcast_campaigns(status,created_at);
CREATE TABLE IF NOT EXISTS broadcast_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, campaign_id TEXT NOT NULL REFERENCES broadcast_campaigns(id),
  channel TEXT NOT NULL CHECK(channel IN ('whatsapp','email','telegram','telegram_channel')),
  recipient_id TEXT NOT NULL, destination TEXT NOT NULL, unsubscribe_token TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','unknown','skipped','canceled')),
  attempts INTEGER NOT NULL DEFAULT 0, first_attempt_at TEXT, next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_until TEXT, provider_id TEXT, last_error TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(campaign_id,channel,recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_broadcast_delivery_due ON broadcast_deliveries(status,julianday(next_attempt_at),id);
CREATE INDEX IF NOT EXISTS idx_broadcast_delivery_campaign ON broadcast_deliveries(campaign_id,channel,status);
CREATE TABLE IF NOT EXISTS broadcast_dispatch_control (
  id INTEGER PRIMARY KEY CHECK(id=1), worker_token TEXT, lease_until TEXT,
  email_after TEXT, telegram_after TEXT
);
INSERT OR IGNORE INTO broadcast_dispatch_control(id) VALUES(1);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriber_unsubscribe ON newsletter_subscribers(unsubscribe_token);
CREATE INDEX IF NOT EXISTS idx_subscriber_broadcast ON newsletter_subscribers(status,id);

-- Durable checkout limiter (0079): hashes only, shared Market + Pedia window.
CREATE TABLE IF NOT EXISTS checkout_attempts (
  scope TEXT NOT NULL CHECK(scope IN ('ip','wa','email')),
  subject_hash TEXT NOT NULL,
  window_id INTEGER NOT NULL,
  orders_created INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(scope,subject_hash)
);
CREATE INDEX IF NOT EXISTS idx_checkout_attempts_window ON checkout_attempts(window_id);

CREATE TABLE IF NOT EXISTS security_auth_attempts (
  client_hash TEXT PRIMARY KEY,
  window_id INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 10)
);
CREATE INDEX IF NOT EXISTS idx_security_auth_window ON security_auth_attempts(window_id);
CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL CHECK(event IN ('login_failed','login_succeeded','login_limited','admin_authorized','buyer_access_revealed','buyer_access_rotated')),
  subject_hash TEXT NOT NULL,
  route TEXT NOT NULL,
  method TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at);
CREATE TABLE IF NOT EXISTS checkout_claims (
  quote_id TEXT PRIMARY KEY,
  claim_token TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkout_claims_created ON checkout_claims(created_at_ms);

-- Snapshot pasar crypto (USD/IDR FX otomatis + katalog koin NOWPayments).
-- Satu baris (id=1) ditulis cron lite `cleanup`; lease_until = lease CAS
-- agar isolate cron paralel tidak me-refresh ganda. Tidak ada rahasia di sini.
CREATE TABLE IF NOT EXISTS crypto_market_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fx_rate_text TEXT,
  fx_source TEXT,
  fx_effective_at TEXT,
  coins_json TEXT,
  coins_refreshed_at TEXT,
  last_error TEXT,
  last_attempt_at TEXT,
  lease_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- AXVARA Games (docs/GAMES.md §12.2): katalog SKU Digiflazz, item pesanan, dan
-- percobaan dispatch. `orders.order_kind='games'` (kolom tanpa CHECK).
CREATE TABLE IF NOT EXISTS games_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_sku_code TEXT NOT NULL UNIQUE,
  backup_sku_code TEXT,
  game_brand TEXT NOT NULL DEFAULT '',
  product_type TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL,
  cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
  backup_cost INTEGER CHECK (backup_cost IS NULL OR backup_cost >= 0),
  seller_active INTEGER NOT NULL DEFAULT 0 CHECK (seller_active IN (0,1)),
  backup_seller_active INTEGER NOT NULL DEFAULT 0 CHECK (backup_seller_active IN (0,1)),
  unlimited_stock INTEGER NOT NULL DEFAULT 1 CHECK (unlimited_stock IN (0,1)),
  stock INTEGER NOT NULL DEFAULT 0,
  multi INTEGER NOT NULL DEFAULT 0 CHECK (multi IN (0,1)),
  start_cut_off TEXT NOT NULL DEFAULT '00:00',
  end_cut_off TEXT NOT NULL DEFAULT '00:00',
  description TEXT NOT NULL DEFAULT '',
  reference_price INTEGER CHECK (reference_price IS NULL OR reference_price > 0),
  sell_price INTEGER NOT NULL DEFAULT 0 CHECK (sell_price >= 0),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  display_group TEXT CHECK (display_group IS NULL OR display_group IN (
    'special','bestseller','promo','first_topup','pass','pack','topup','other')),
  display_order INTEGER,
  supplier TEXT NOT NULL DEFAULT 'digiflazz' CHECK (supplier IN ('digiflazz','sekalipay')),
  supplier_active INTEGER NOT NULL DEFAULT 0 CHECK (supplier_active IN (0,1)),
  sk_variant_id INTEGER,
  sk_sku TEXT,
  sk_product_id INTEGER,
  sk_product_name TEXT,
  game_slug TEXT,
  product_type_name TEXT,
  image_url TEXT,
  required_fields_json TEXT,
  validation_json TEXT,
  min_order INTEGER NOT NULL DEFAULT 1 CHECK (min_order >= 1),
  synced_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_games_products_brand ON games_products(game_brand, enabled);

-- Migrasi 0108: sumber kebenaran harga pembanding (Oura) per SKU. Cermin di
-- games_products.reference_price/ sell_price diisi sinkron dan admin.
CREATE TABLE IF NOT EXISTS games_reference_prices (
  buyer_sku_code TEXT PRIMARY KEY,
  price INTEGER NOT NULL CHECK (price > 0),
  source TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_games_products_synced ON games_products(synced_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_games_products_sk_variant ON games_products(sk_variant_id) WHERE supplier='sekalipay';
CREATE INDEX IF NOT EXISTS idx_games_products_sk_product ON games_products(supplier, sk_product_id);

-- Migrasi 0122: metadata game yang dapat diedit admin (nama, ikon, banner,
-- deskripsi, panduan ID, urutan populer, sembunyikan, markup khusus game).
CREATE TABLE IF NOT EXISTS games_meta (
  slug TEXT PRIMARY KEY,
  display_name TEXT,
  publisher TEXT,
  icon_url TEXT,
  banner_url TEXT,
  description TEXT,
  id_guide TEXT,
  featured_rank INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  markup_percent REAL CHECK (markup_percent IS NULL OR (markup_percent >= 0 AND markup_percent <= 100)),
  updated_at TEXT,
  updated_by TEXT
);

-- Migrasi 0122: override markup per VARIAN (NULL = ikut markup game/global).
-- Tabel sendiri agar sinkron katalog tidak pernah menimpa edit admin.
CREATE TABLE IF NOT EXISTS games_variant_markup (
  buyer_sku_code TEXT PRIMARY KEY,
  markup_percent REAL CHECK (markup_percent IS NULL OR (markup_percent >= 0 AND markup_percent <= 100)),
  markup_fixed INTEGER CHECK (markup_fixed IS NULL OR (markup_fixed >= 0 AND markup_fixed <= 1000000)),
  updated_at TEXT
);

-- Default harga Games (OD1): markup 5 %, pembulatan Rp100. Tidak menimpa nilai
-- yang sudah diubah admin.
INSERT OR IGNORE INTO store_settings (key, value) VALUES ('games_markup_percent', '5');
INSERT OR IGNORE INTO store_settings (key, value) VALUES ('games_price_rounding', '100');

CREATE TABLE IF NOT EXISTS games_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL UNIQUE REFERENCES orders(code),
  product_id INTEGER NOT NULL REFERENCES games_products(id),
  buyer_sku_code TEXT NOT NULL,
  customer_no TEXT NOT NULL,
  customer_nickname TEXT,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity = 1),
  unit_price INTEGER NOT NULL CHECK (unit_price > 0),
  total INTEGER NOT NULL CHECK (total > 0),
  cost_snapshot INTEGER NOT NULL CHECK (cost_snapshot > 0),
  max_price INTEGER NOT NULL CHECK (max_price > 0),
  status TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN (
    'awaiting_payment','queued','submitting','pending','success','needs_check','expired')),
  attempt_no INTEGER NOT NULL DEFAULT 1 CHECK (attempt_no IN (1,2)),
  sn TEXT,
  supplier_message TEXT,
  lease_until TEXT,
  submit_attempts INTEGER NOT NULL DEFAULT 0,
  last_polled_at TEXT,
  completed_at TEXT,
  last_error TEXT,
  supplier TEXT NOT NULL DEFAULT 'digiflazz' CHECK (supplier IN ('digiflazz','sekalipay')),
  sk_variant_id INTEGER,
  target_snapshot TEXT,
  fields_snapshot TEXT,
  sk_invoice TEXT,
  supplier_ref TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_games_items_dispatch ON games_order_items(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_games_items_poll ON games_order_items(status, last_polled_at);

CREATE TABLE IF NOT EXISTS games_dispatch_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref_id TEXT NOT NULL UNIQUE,
  order_code TEXT NOT NULL REFERENCES orders(code),
  attempt_no INTEGER NOT NULL CHECK (attempt_no IN (1,2)),
  buyer_sku_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitting' CHECK (status IN (
    'submitting','pending','success','failed','ambiguous')),
  rc TEXT,
  message TEXT,
  sn TEXT,
  price INTEGER,
  supplier TEXT NOT NULL DEFAULT 'digiflazz' CHECK (supplier IN ('digiflazz','sekalipay')),
  sk_invoice TEXT,
  request_sent_at TEXT,
  payload_snapshot TEXT,
  dispatch_status TEXT,
  units_json TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE (order_code, attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_games_attempts_status ON games_dispatch_attempts(status, updated_at);

-- Paid nickname cache + atomic admission/cost history (migration 0109).
CREATE TABLE IF NOT EXISTS games_nickname_cache (
  game_key TEXT NOT NULL,
  customer_no TEXT NOT NULL,
  ref_id TEXT NOT NULL UNIQUE,
  result TEXT NOT NULL CHECK(result IN ('pending','ok','invalid','unavailable','ambiguous')),
  nickname TEXT,
  checked_at INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY(game_key, customer_no)
);
CREATE TABLE IF NOT EXISTS games_nickname_checks (
  ref_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  buyer_sku_code TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK(cost>0),
  status TEXT NOT NULL,
  rc TEXT,
  ip_hash TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_games_nickname_created ON games_nickname_checks(created_at);
CREATE INDEX IF NOT EXISTS idx_games_nickname_ip ON games_nickname_checks(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_games_nickname_device ON games_nickname_checks(device_id, created_at);

-- TUNVN dispatch: only immutable new-order opt-ins, never historical backfill.
CREATE TABLE IF NOT EXISTS tunvn_order_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code), item_index INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id), product_id INTEGER NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL CHECK(kind IN ('account','buff')), source_product_id INTEGER,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100), invite_code TEXT,
  cost_usdt REAL NOT NULL CHECK(cost_usdt>0), currency TEXT NOT NULL DEFAULT 'usdt' CHECK(currency='usdt'),
  fx_idr_per_usdt REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','processing','completed','needs_admin')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')), lease_owner TEXT, lease_expires_at TEXT, request_sent_at TEXT,
  provider_order_group TEXT, provider_batch_id TEXT, provider_order_code TEXT,
  receipt_ciphertext TEXT, receipt_iv TEXT, receipt_http_status INTEGER, receipt_json TEXT, last_error TEXT, completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(order_code,item_index)
);
CREATE INDEX IF NOT EXISTS idx_tunvn_orders_due ON tunvn_order_links(status,next_attempt_at,lease_expires_at);

-- TUNVN hidden catalog (setup awal 2026-11-09): mirror katalog supplier
-- TUNVN PREHUB untuk persiapan integrasi; tidak pernah tampil publik.
-- publish_requested deprecated by 0142; kept for migration compatibility only.
CREATE TABLE IF NOT EXISTS tunvn_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier_product_id INTEGER NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_vnd INTEGER NOT NULL DEFAULT 0 CHECK (price_vnd >= 0),
  price_usdt REAL CHECK (price_usdt IS NULL OR price_usdt > 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  discount_threshold INTEGER NOT NULL DEFAULT 0 CHECK (discount_threshold >= 0),
  discount_price_vnd INTEGER CHECK (discount_price_vnd IS NULL OR discount_price_vnd > 0),
  discount_threshold_usdt INTEGER NOT NULL DEFAULT 0 CHECK (discount_threshold_usdt >= 0),
  discount_price_usdt REAL CHECK (discount_price_usdt IS NULL OR discount_price_usdt > 0),
  -- Migrasi 0112: tautan produk Market terbit + harga jual hasil markup.
  axvara_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  markup_percent INTEGER NOT NULL DEFAULT 35 CHECK (markup_percent >= 0),
  sell_price_idr INTEGER CHECK (sell_price_idr IS NULL OR sell_price_idr >= 0),
  fx_idr_per_usdt REAL CHECK (fx_idr_per_usdt IS NULL OR fx_idr_per_usdt > 0),
  -- Migrasi 0113: kontrol admin (tidak ditimpa sync/publish).
  admin_name TEXT,
  admin_description TEXT,
  publish_requested INTEGER NOT NULL DEFAULT 0 CHECK (publish_requested IN (0,1)),
  visible INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0,1)),
  synced_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tunvn_products_visible ON tunvn_products(visible, supplier_product_id);
CREATE INDEX IF NOT EXISTS idx_tunvn_products_synced ON tunvn_products(synced_at);

-- Kolom migrasi 0112 (di-inline agar schema.sql tetap bootstrap utuh):
-- tunvn_products.axvara_product_id/markup_percent/sell_price_idr/fx_idr_per_usdt
-- dan product_variants.tunvn_* tercantum pada definisi tabel masing-masing.

CREATE TRIGGER IF NOT EXISTS tunvn_retired_bundle_update BEFORE UPDATE OF is_active ON product_variants
WHEN NEW.sku IN ('TUNVN-BUFF-5B','TUNVN-BUFF-10B','TUNVN-BUFF-20B','TUNVN-BUFF-30B') AND NEW.is_active=1 BEGIN
  SELECT RAISE(ABORT,'retired_bundle');
END;
-- AIVault is a separate, opt-in supplier. No products are activated by migration/sync.
CREATE TABLE IF NOT EXISTS aivault_products (
  service_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0),
  unit_price_usd REAL NOT NULL CHECK(unit_price_usd>0),
  pricing_tiers_json TEXT NOT NULL,
  custom_pricing INTEGER NOT NULL DEFAULT 0 CHECK(custom_pricing IN (0,1)),
  markup_percent REAL NOT NULL DEFAULT 35 CHECK(markup_percent BETWEEN 0 AND 1000),
  axvara_product_id INTEGER REFERENCES products(id),
  sell_price_idr INTEGER,
  fx_idr_per_usd REAL,
  bulk_markup_tiers_json TEXT,
  synced_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE products ADD COLUMN aivault_family TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_aivault_family ON products(aivault_family) WHERE aivault_family IS NOT NULL;
ALTER TABLE product_variants ADD COLUMN aivault_service_id TEXT;
ALTER TABLE product_variants ADD COLUMN aivault_admin_price_idr INTEGER CHECK(aivault_admin_price_idr IS NULL OR aivault_admin_price_idr>0);
CREATE UNIQUE INDEX IF NOT EXISTS idx_variants_aivault_service ON product_variants(aivault_service_id) WHERE aivault_service_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS aivault_order_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  service_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
  cost_usd REAL NOT NULL CHECK(cost_usd>0),
  fx_idr_per_usd REAL,
  external_order_id TEXT NOT NULL UNIQUE,
  provider_order_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','processing','completed','needs_admin')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  receipt_ciphertext TEXT,
  receipt_iv TEXT,
  receipt_http_status INTEGER,
  receipt_json TEXT,
  last_error TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(order_code,item_index)
);
CREATE INDEX IF NOT EXISTS idx_aivault_orders_due ON aivault_order_links(status,next_attempt_at,lease_expires_at);
ALTER TABLE fulfillment_items ADD COLUMN aivault_link_id INTEGER REFERENCES aivault_order_links(id);

-- Product archive lifecycle (0126).
CREATE INDEX IF NOT EXISTS idx_products_archived ON products(archived_at) WHERE archived_at IS NOT NULL;

-- Last-line defense for concurrent admin writes and supplier insertions.
CREATE TRIGGER IF NOT EXISTS archived_product_activation BEFORE UPDATE OF is_active,archived_at ON products
WHEN NEW.archived_at IS NOT NULL AND NEW.is_active<>0 BEGIN
  SELECT RAISE(ABORT,'product_archived');
END;
CREATE TRIGGER IF NOT EXISTS archived_variant_activation BEFORE UPDATE OF is_active,product_id ON product_variants
WHEN NEW.is_active<>0 AND EXISTS(SELECT 1 FROM products WHERE id=NEW.product_id AND archived_at IS NOT NULL) BEGIN
  SELECT RAISE(ABORT,'product_archived');
END;
CREATE TRIGGER IF NOT EXISTS archived_variant_insert BEFORE INSERT ON product_variants
WHEN NEW.is_active<>0 AND EXISTS(SELECT 1 FROM products WHERE id=NEW.product_id AND archived_at IS NOT NULL) BEGIN
  SELECT RAISE(ABORT,'product_archived');
END;

-- ============================================================
-- Migration 0129: grup produk lintas supplier (16 November 2026).
-- Menggantikan supplier_pairs (dibiarkan sebagai arsip). Bootstrap hanya DDL;
-- migrasi 0129 menjalankan salinan penuh + langkah Jaspay untuk DB existing.
-- ============================================================
CREATE TABLE IF NOT EXISTS product_groups (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  prefer_product_id INTEGER,
  prefer_margin     INTEGER NOT NULL DEFAULT 2000,
  winner_product_id INTEGER,
  reason            TEXT,
  decided_at        TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  mode              TEXT NOT NULL DEFAULT 'winner' CHECK (mode IN ('winner', 'merge_variants'))
);
CREATE INDEX IF NOT EXISTS idx_product_groups_mode_winner ON product_groups(mode, winner_product_id);
CREATE TABLE IF NOT EXISTS product_group_members (
  group_id   INTEGER NOT NULL REFERENCES product_groups(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL UNIQUE,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_id, product_id)
);
CREATE TABLE IF NOT EXISTS product_group_slots (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id          INTEGER NOT NULL REFERENCES product_groups(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  winner_variant_id INTEGER,
  reason            TEXT,
  decided_at        TEXT,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_product_group_slots_group ON product_group_slots(group_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_product_group_slots_group_name ON product_group_slots(group_id, lower(name));
CREATE TABLE IF NOT EXISTS product_group_slot_members (
  slot_id    INTEGER NOT NULL REFERENCES product_group_slots(id) ON DELETE CASCADE,
  variant_id INTEGER NOT NULL UNIQUE REFERENCES product_variants(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (slot_id, variant_id)
);
CREATE INDEX IF NOT EXISTS idx_pg_slot_members_slot ON product_group_slot_members(slot_id);
CREATE TABLE IF NOT EXISTS product_group_dirty (
  group_id INTEGER PRIMARY KEY REFERENCES product_groups(id) ON DELETE CASCADE,
  version  TEXT NOT NULL,
  pending  INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1))
);
CREATE INDEX IF NOT EXISTS idx_product_group_dirty_pending ON product_group_dirty(pending);

-- Data copy 33 pasangan → grup + langkah Jaspay HANYA di migrasi 0129.
-- Bootstrap sengaja tidak menyalin agar DB fixture tidak memiliki grup hantu.
CREATE TRIGGER IF NOT EXISTS pg_dirty_product_insert AFTER INSERT ON products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m WHERE m.product_id=NEW.id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_product_delete AFTER DELETE ON products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m WHERE m.product_id=OLD.id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_product_update AFTER UPDATE OF is_active,archived_at ON products
WHEN OLD.is_active IS NOT NEW.is_active OR OLD.archived_at IS NOT NEW.archived_at BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m WHERE m.product_id=NEW.id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_variant_insert AFTER INSERT ON product_variants BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m WHERE m.product_id=NEW.product_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_variant_delete AFTER DELETE ON product_variants BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m WHERE m.product_id=OLD.product_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_variant_update AFTER UPDATE OF product_id,stock,price,is_active,min_qty,fulfillment_mode,duration_value,duration_unit,manual_cost,wr_variant_id,sk_variant_id,tunvn_source_product_id,tunvn_buff_quantity_b,tunvn_cost_usdt,tunvn_fx_idr_per_usdt,aivault_service_id ON product_variants
WHEN OLD.product_id IS NOT NEW.product_id OR OLD.stock IS NOT NEW.stock OR OLD.price IS NOT NEW.price OR OLD.is_active IS NOT NEW.is_active
  OR OLD.duration_value IS NOT NEW.duration_value OR OLD.duration_unit IS NOT NEW.duration_unit OR OLD.manual_cost IS NOT NEW.manual_cost
  OR OLD.min_qty IS NOT NEW.min_qty OR OLD.fulfillment_mode IS NOT NEW.fulfillment_mode
  OR OLD.wr_variant_id IS NOT NEW.wr_variant_id OR OLD.sk_variant_id IS NOT NEW.sk_variant_id
  OR OLD.tunvn_source_product_id IS NOT NEW.tunvn_source_product_id OR OLD.tunvn_buff_quantity_b IS NOT NEW.tunvn_buff_quantity_b
  OR OLD.tunvn_cost_usdt IS NOT NEW.tunvn_cost_usdt OR OLD.tunvn_fx_idr_per_usdt IS NOT NEW.tunvn_fx_idr_per_usdt
  OR OLD.aivault_service_id IS NOT NEW.aivault_service_id BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    WHERE m.product_id=OLD.product_id OR m.product_id=NEW.product_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_wr_insert AFTER INSERT ON wr_variants BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.wr_variant_id=NEW.wr_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_wr_delete AFTER DELETE ON wr_variants BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.wr_variant_id=OLD.wr_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_wr_update AFTER UPDATE OF wr_variant_id,wr_price,wr_stock,wr_delivery_class ON wr_variants
WHEN OLD.wr_variant_id IS NOT NEW.wr_variant_id OR OLD.wr_price IS NOT NEW.wr_price OR OLD.wr_stock IS NOT NEW.wr_stock OR OLD.wr_delivery_class IS NOT NEW.wr_delivery_class BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.wr_variant_id=OLD.wr_variant_id OR v.wr_variant_id=NEW.wr_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_sk_insert AFTER INSERT ON sk_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.sk_variant_id=NEW.sk_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_sk_delete AFTER DELETE ON sk_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.sk_variant_id=OLD.sk_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_sk_update AFTER UPDATE OF sk_variant_id,sk_price,sk_stock ON sk_products
WHEN OLD.sk_variant_id IS NOT NEW.sk_variant_id OR OLD.sk_price IS NOT NEW.sk_price OR OLD.sk_stock IS NOT NEW.sk_stock BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.sk_variant_id=OLD.sk_variant_id OR v.sk_variant_id=NEW.sk_variant_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_tunvn_update AFTER UPDATE OF supplier_product_id,price_usdt,fx_idr_per_usdt ON tunvn_products
WHEN OLD.supplier_product_id IS NOT NEW.supplier_product_id OR OLD.price_usdt IS NOT NEW.price_usdt OR OLD.fx_idr_per_usdt IS NOT NEW.fx_idr_per_usdt BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.tunvn_source_product_id IN (OLD.supplier_product_id,NEW.supplier_product_id)
      OR v.sku IN ('TUNVN-'||OLD.supplier_product_id,'TUNVN-'||NEW.supplier_product_id) GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_aivault_update AFTER UPDATE OF service_id,unit_price_usd,fx_idr_per_usd ON aivault_products
WHEN OLD.service_id IS NOT NEW.service_id OR OLD.unit_price_usd IS NOT NEW.unit_price_usd OR OLD.fx_idr_per_usd IS NOT NEW.fx_idr_per_usd BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id, lower(hex(randomblob(16))), 1 FROM product_group_members m
    JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.aivault_service_id IN (OLD.service_id,NEW.service_id) GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_fx_update AFTER UPDATE OF fx_rate_text ON crypto_market_snapshot
WHEN OLD.fx_rate_text IS NOT NEW.fx_rate_text BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT g.id, lower(hex(randomblob(16))), 1 FROM product_groups g WHERE true
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_member_insert AFTER INSERT ON product_group_members BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    VALUES(NEW.group_id, lower(hex(randomblob(16))), 1)
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_member_delete AFTER DELETE ON product_group_members BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT OLD.group_id, lower(hex(randomblob(16))), 1 WHERE EXISTS(SELECT 1 FROM product_groups WHERE id=OLD.group_id)
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
  UPDATE product_groups SET prefer_product_id=NULL WHERE id=OLD.group_id AND prefer_product_id=OLD.product_id;
  UPDATE product_groups SET winner_product_id=NULL WHERE id=OLD.group_id AND winner_product_id=OLD.product_id;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_group_update AFTER UPDATE OF prefer_product_id,prefer_margin ON product_groups BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    VALUES(NEW.id, lower(hex(randomblob(16))), 1)
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;

CREATE TRIGGER IF NOT EXISTS pg_member_valid_insert BEFORE INSERT ON product_group_members BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM products WHERE id=NEW.product_id AND archived_at IS NULL)
    THEN RAISE(ABORT,'invalid_group_product') END;
  SELECT CASE WHEN (SELECT COUNT(*) FROM product_group_members WHERE group_id=NEW.group_id)>=10
    THEN RAISE(ABORT,'group_full') END;
END;
-- 0153: the INSERT guard above left the UPDATE path unguarded (audit AU-G2-3).
CREATE TRIGGER IF NOT EXISTS pg_member_valid_update BEFORE UPDATE OF product_id ON product_group_members
WHEN NEW.product_id IS NOT OLD.product_id BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM products WHERE id=NEW.product_id AND archived_at IS NULL)
    THEN RAISE(ABORT,'invalid_group_product') END;
END;
CREATE TRIGGER IF NOT EXISTS pg_prefer_valid_update BEFORE UPDATE OF prefer_product_id ON product_groups
WHEN NEW.prefer_product_id IS NOT NULL BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM product_group_members WHERE group_id=NEW.id AND product_id=NEW.prefer_product_id)
    THEN RAISE(ABORT,'invalid_group_prefer') END;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_member_update AFTER UPDATE OF group_id,product_id,position ON product_group_members
WHEN OLD.group_id IS NOT NEW.group_id OR OLD.product_id IS NOT NEW.product_id OR OLD.position IS NOT NEW.position BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT id,lower(hex(randomblob(16))),1 FROM product_groups WHERE id IN (OLD.group_id,NEW.group_id)
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_tunvn_insert AFTER INSERT ON tunvn_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.tunvn_source_product_id=NEW.supplier_product_id OR v.sku='TUNVN-'||NEW.supplier_product_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_tunvn_delete AFTER DELETE ON tunvn_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.tunvn_source_product_id=OLD.supplier_product_id OR v.sku='TUNVN-'||OLD.supplier_product_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_aivault_insert AFTER INSERT ON aivault_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.aivault_service_id=NEW.service_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_aivault_delete AFTER DELETE ON aivault_products BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m JOIN product_variants v ON v.product_id=m.product_id
    WHERE v.aivault_service_id=OLD.service_id GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_fx_insert AFTER INSERT ON crypto_market_snapshot WHEN NEW.id=1 BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT id,lower(hex(randomblob(16))),1 FROM product_groups WHERE true
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_fx_delete AFTER DELETE ON crypto_market_snapshot WHEN OLD.id=1 BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT id,lower(hex(randomblob(16))),1 FROM product_groups WHERE true
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_inventory_insert AFTER INSERT ON fulfillment_inventory BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT group_id,lower(hex(randomblob(16))),1 FROM product_group_members WHERE product_id=NEW.product_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_inventory_delete AFTER DELETE ON fulfillment_inventory BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT group_id,lower(hex(randomblob(16))),1 FROM product_group_members WHERE product_id=OLD.product_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;
CREATE TRIGGER IF NOT EXISTS pg_dirty_inventory_update AFTER UPDATE OF product_id,variant_id,status ON fulfillment_inventory
WHEN OLD.product_id IS NOT NEW.product_id OR OLD.variant_id IS NOT NEW.variant_id OR OLD.status IS NOT NEW.status BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT group_id,lower(hex(randomblob(16))),1 FROM product_group_members WHERE product_id IN (OLD.product_id,NEW.product_id)
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version, pending=1;
END;

-- Finance (0130): cash-basis expenses and monthly templates.
CREATE TABLE IF NOT EXISTS expense_recurring (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL CHECK(category IN ('hosting','internet','ai_tools','domain','ads','refund','replace','other')),
  amount INTEGER NOT NULL CHECK(amount>0 AND amount<=1000000000),
  note TEXT CHECK(note IS NULL OR length(note)<=200),
  day_of_month INTEGER NOT NULL CHECK(day_of_month BETWEEN 1 AND 31),
  start_month TEXT NOT NULL CHECK(start_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(start_month,6,2) BETWEEN '01' AND '12'),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  last_generated_month TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS operating_expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spent_on TEXT NOT NULL CHECK(spent_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(spent_on,'+0 days') IS NOT NULL AND date(spent_on,'+0 days')=spent_on),
  category TEXT NOT NULL CHECK(category IN ('hosting','internet','ai_tools','domain','ads','refund','replace','other')),
  amount INTEGER NOT NULL CHECK(amount>0 AND amount<=1000000000),
  note TEXT CHECK(note IS NULL OR length(note)<=200),
  order_code TEXT REFERENCES orders(code),
  recurring_id INTEGER REFERENCES expense_recurring(id) ON DELETE SET NULL,
  recurring_month TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(recurring_id,recurring_month)
);
CREATE INDEX IF NOT EXISTS idx_expenses_spent_on ON operating_expenses(spent_on);
CREATE TRIGGER IF NOT EXISTS expense_insert_revision AFTER INSERT ON operating_expenses BEGIN
  INSERT INTO store_settings(key,value) VALUES('finance_revision',lower(hex(randomblob(16)))) ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS expense_update_revision AFTER UPDATE ON operating_expenses BEGIN
  INSERT INTO store_settings(key,value) VALUES('finance_revision',lower(hex(randomblob(16)))) ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;
CREATE TRIGGER IF NOT EXISTS expense_delete_revision AFTER DELETE ON operating_expenses BEGIN
  INSERT INTO store_settings(key,value) VALUES('finance_revision',lower(hex(randomblob(16)))) ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;

CREATE TRIGGER IF NOT EXISTS jaspay_receipt_finance_revision
AFTER UPDATE OF jaspay_invoice_total, jaspay_refunded_total ON wr_order_links
WHEN OLD.jaspay_invoice_total IS NOT NEW.jaspay_invoice_total
  OR COALESCE(OLD.jaspay_refunded_total,0) != COALESCE(NEW.jaspay_refunded_total,0)
BEGIN
  INSERT INTO store_settings(key,value) VALUES('finance_revision',lower(hex(randomblob(16))))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value;
END;

-- Market warranty estimates are based on terms at checkout and the first handover.
-- No backfill: today's catalog and mutable fulfillment timestamps aren't historical evidence.
CREATE TABLE IF NOT EXISTS market_refund_items (
  order_code TEXT NOT NULL REFERENCES orders(code) ON DELETE CASCADE,
  item_index INTEGER NOT NULL,
  unit_number INTEGER,
  unit_total INTEGER,
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK(price >= 0),
  qty INTEGER NOT NULL CHECK(qty > 0),
  duration_value INTEGER,
  duration_unit TEXT,
  warranty_type TEXT,
  warranty_value INTEGER,
  warranty_unit TEXT,
  rate_bps INTEGER NOT NULL DEFAULT 10000 CHECK(rate_bps BETWEEN 0 AND 10000),
  started_at INTEGER,
  claimed_at INTEGER,
  PRIMARY KEY(order_code, item_index)
);

CREATE TABLE IF NOT EXISTS market_refund_shares (
  order_code TEXT PRIMARY KEY REFERENCES orders(code) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  snapshot TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS market_refund_snapshot_insert
AFTER INSERT ON orders
WHEN NEW.order_kind='apps' AND substr(NEW.code,1,4)='AXV-' AND json_valid(NEW.items)
BEGIN
  INSERT INTO market_refund_items (
    order_code,item_index,unit_number,unit_total,name,price,qty,duration_value,duration_unit,
    warranty_type,warranty_value,warranty_unit
  )
  SELECT NEW.code, line_index, unit_number, unit_total,
         COALESCE(NULLIF(json_extract(item,'$.name'),''),'Produk'), json_extract(item,'$.price'), qty,
         pv.duration_value,pv.duration_unit,pv.warranty_type,pv.warranty_value,pv.warranty_unit
    FROM (
      -- Match expandDeliveryLines(): keep original indexes; append extra unique units.
      WITH lines AS (
        SELECT CAST(key AS INTEGER) AS idx, value AS item, json_extract(value,'$.qty') AS qty,
               CASE WHEN json_extract(value,'$.unique_units')=1 AND json_extract(value,'$.fulfillment_mode')='unique'
                 AND json_type(value,'$.qty')='integer' AND json_extract(value,'$.qty') BETWEEN 1 AND 10
                 THEN json_extract(value,'$.qty') END AS units
        FROM json_each(NEW.items) WHERE type='object' AND json_type(NEW.items)='array'
      ), numbers(n) AS (VALUES (2),(3),(4),(5),(6),(7),(8),(9),(10))
      SELECT idx AS line_index, item, CASE WHEN units IS NOT NULL THEN 1 ELSE qty END AS qty,
             CASE WHEN units IS NOT NULL THEN 1 END AS unit_number, units AS unit_total FROM lines
      UNION ALL
      SELECT json_array_length(NEW.items)-1+ROW_NUMBER() OVER (ORDER BY idx,n), item, 1,n,units
      FROM lines JOIN numbers ON n<=units
    ) AS expanded
    LEFT JOIN product_variants pv ON pv.id=json_extract(item,'$.variant_id') AND pv.product_id=json_extract(item,'$.product_id')
    WHERE typeof(qty)='integer' AND qty>0 AND json_type(item,'$.price')='integer' AND json_extract(item,'$.price')>=0;
END;

CREATE TRIGGER IF NOT EXISTS market_refund_handover_update
AFTER UPDATE OF status ON fulfillment_items
WHEN NEW.status='delivered' AND OLD.status<>'delivered' AND substr(NEW.order_code,1,4)='AXV-'
BEGIN
  UPDATE market_refund_items SET started_at=unixepoch('now')
  WHERE order_code=NEW.order_code AND item_index=NEW.item_index AND started_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS market_refund_handover_insert
AFTER INSERT ON fulfillment_items
WHEN NEW.status='delivered' AND substr(NEW.order_code,1,4)='AXV-'
BEGIN
  UPDATE market_refund_items SET started_at=unixepoch('now')
  WHERE order_code=NEW.order_code AND item_index=NEW.item_index AND started_at IS NULL;
END;

-- StoreBat rows are opt-in; neither migration nor sync activates merchandise.
CREATE TABLE storebat_products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  price_usd REAL NOT NULL CHECK(price_usd>0),
  standard_price_usd REAL,
  pricing_type TEXT NOT NULL,
  price_tiers_json TEXT NOT NULL,
  warranty_days INTEGER NOT NULL DEFAULT 0,
  delivery_type TEXT NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0 CHECK(stock>=0),
  image_url TEXT,
  last_seen_at TEXT NOT NULL,
  disappeared INTEGER NOT NULL DEFAULT 0 CHECK(disappeared IN (0,1)),
  api_test INTEGER NOT NULL DEFAULT 0 CHECK(api_test IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE storebat_services (
  service TEXT PRIMARY KEY CHECK(service='muse_buff'),
  price_per_billion REAL NOT NULL CHECK(price_per_billion>0),
  available INTEGER NOT NULL DEFAULT 1 CHECK(available IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE products ADD COLUMN storebat_family TEXT;
CREATE UNIQUE INDEX idx_products_storebat_family ON products(storebat_family) WHERE storebat_family IS NOT NULL;
ALTER TABLE product_variants ADD COLUMN storebat_product_id INTEGER;
ALTER TABLE product_variants ADD COLUMN storebat_markup_percent REAL CHECK(storebat_markup_percent BETWEEN 0 AND 1000);
ALTER TABLE product_variants ADD COLUMN storebat_admin_price_idr INTEGER CHECK(storebat_admin_price_idr>0);
ALTER TABLE product_variants ADD COLUMN storebat_cost_usd REAL CHECK(storebat_cost_usd>0);
ALTER TABLE product_variants ADD COLUMN storebat_fx_idr_per_usd REAL CHECK(storebat_fx_idr_per_usd>0);
CREATE UNIQUE INDEX idx_variants_storebat_product ON product_variants(storebat_product_id) WHERE storebat_product_id IS NOT NULL;
CREATE TABLE storebat_order_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  storebat_product_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('product','muse_buff')),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100 AND (kind!='muse_buff' OR quantity<=30)),
  cost_usd REAL NOT NULL CHECK(cost_usd>0),
  fx_idr_per_usd REAL NOT NULL CHECK(fx_idr_per_usd>0),
  refunded_usd REAL CHECK(refunded_usd>=0),
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_order_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','processing','completed','needs_admin')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  invite_ciphertext TEXT,
  invite_iv TEXT,
  receipt_ciphertext TEXT,
  receipt_iv TEXT,
  receipt_http_status INTEGER,
  receipt_source TEXT CHECK(receipt_source IN ('purchase','poll','lookup')),
  receipt_retry_after INTEGER,
  receipt_json TEXT,
  last_error TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(order_code,item_index)
);
CREATE INDEX idx_storebat_orders_due ON storebat_order_links(status,next_attempt_at,lease_expires_at);
ALTER TABLE fulfillment_items ADD COLUMN storebat_link_id INTEGER REFERENCES storebat_order_links(id);

-- Stock and price already have generic dirty triggers. Snapshot-only changes also affect ranking.
CREATE TRIGGER pg_dirty_storebat_variant_update AFTER UPDATE OF storebat_product_id,storebat_cost_usd,storebat_fx_idr_per_usd ON product_variants
WHEN OLD.storebat_product_id IS NOT NEW.storebat_product_id OR OLD.storebat_cost_usd IS NOT NEW.storebat_cost_usd OR OLD.storebat_fx_idr_per_usd IS NOT NEW.storebat_fx_idr_per_usd BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m WHERE m.product_id IN (OLD.product_id,NEW.product_id) GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version,pending=1;
END;

-- MiraiAPI is a separate, opt-in supplier. No products are activated by migration/sync.
CREATE TABLE IF NOT EXISTS mirai_packages (
  package_code TEXT PRIMARY KEY,
  group_key TEXT NOT NULL,
  name TEXT NOT NULL,
  quota_tokens INTEGER NOT NULL CHECK(quota_tokens > 0),
  duration_seconds INTEGER NOT NULL CHECK(duration_seconds > 0),
  reseller_price_vnd INTEGER NOT NULL CHECK(reseller_price_vnd > 0),
  cost_usdt REAL NOT NULL CHECK(cost_usdt > 0),
  min_quantity INTEGER NOT NULL DEFAULT 1 CHECK(min_quantity >= 1),
  max_quantity INTEGER NOT NULL DEFAULT 10000 CHECK(max_quantity >= min_quantity),
  preset_quantities_json TEXT NOT NULL DEFAULT '[]',
  models_json TEXT NOT NULL DEFAULT '[]',
  unlimited INTEGER NOT NULL DEFAULT 1 CHECK(unlimited IN (0,1)),
  remaining_today INTEGER NOT NULL DEFAULT 0 CHECK(remaining_today >= 0),
  markup_percent REAL NOT NULL DEFAULT 35 CHECK(markup_percent BETWEEN 0 AND 1000),
  axvara_product_id INTEGER REFERENCES products(id),
  sell_price_idr INTEGER,
  fx_idr_per_usdt REAL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  last_seen_at TEXT,
  synced_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mirai_packages_active ON mirai_packages(is_active, group_key);
ALTER TABLE products ADD COLUMN mirai_family TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_mirai_family ON products(mirai_family) WHERE mirai_family IS NOT NULL;
ALTER TABLE product_variants ADD COLUMN mirai_package_code TEXT;
ALTER TABLE product_variants ADD COLUMN mirai_markup_percent REAL CHECK(mirai_markup_percent IS NULL OR mirai_markup_percent BETWEEN 0 AND 1000);
ALTER TABLE product_variants ADD COLUMN mirai_admin_price_idr INTEGER CHECK(mirai_admin_price_idr IS NULL OR mirai_admin_price_idr > 0);
ALTER TABLE product_variants ADD COLUMN mirai_cost_usdt REAL CHECK(mirai_cost_usdt IS NULL OR mirai_cost_usdt > 0);
ALTER TABLE product_variants ADD COLUMN mirai_fx_idr_per_usdt REAL CHECK(mirai_fx_idr_per_usdt IS NULL OR mirai_fx_idr_per_usdt > 0);
CREATE UNIQUE INDEX IF NOT EXISTS idx_variants_mirai_package ON product_variants(mirai_package_code) WHERE mirai_package_code IS NOT NULL;
CREATE TABLE IF NOT EXISTS mirai_order_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  package_code TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10000),
  cost_usdt REAL NOT NULL CHECK(cost_usdt > 0),
  fx_idr_per_usdt REAL,
  external_order_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_order_code TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','processing','completed','needs_admin')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  receipt_ciphertext TEXT,
  receipt_iv TEXT,
  receipt_http_status INTEGER,
  receipt_json TEXT,
  last_error TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(order_code, item_index)
);
CREATE INDEX IF NOT EXISTS idx_mirai_orders_due ON mirai_order_links(status, next_attempt_at, lease_expires_at);
ALTER TABLE fulfillment_items ADD COLUMN mirai_link_id INTEGER REFERENCES mirai_order_links(id);

CREATE TRIGGER IF NOT EXISTS pg_dirty_mirai_variant_update AFTER UPDATE OF mirai_package_code,mirai_cost_usdt,mirai_fx_idr_per_usdt ON product_variants
WHEN OLD.mirai_package_code IS NOT NEW.mirai_package_code OR OLD.mirai_cost_usdt IS NOT NEW.mirai_cost_usdt OR OLD.mirai_fx_idr_per_usdt IS NOT NEW.mirai_fx_idr_per_usdt BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m WHERE m.product_id IN (OLD.product_id,NEW.product_id) GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version,pending=1;
END;

-- Migration 0150: percobaan preflight AIVault otomatis (20 November 2026).
ALTER TABLE aivault_order_links ADD COLUMN preflight_attempts INTEGER NOT NULL DEFAULT 0;

-- Migration 0151 + 0166: invoice topup saldo supplier dari admin (Sekalipay, TUNVN, StoreBat).
CREATE TABLE IF NOT EXISTS supplier_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier TEXT NOT NULL CHECK(supplier IN ('sekalipay','tunvn','storebat')),
  ref_id TEXT NOT NULL UNIQUE,
  supplier_ref TEXT,
  channel TEXT,
  currency TEXT NOT NULL CHECK(currency IN ('IDR','USDT')),
  requested_amount REAL NOT NULL,
  pay_amount REAL,
  credit_amount REAL,
  fee_amount REAL,
  status TEXT NOT NULL CHECK(status IN ('creating','pending','paid','expired','failed','unknown')),
  payment_json TEXT,
  error TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_supplier_topups_recent ON supplier_topups(supplier, created_at DESC);

-- Pixel Verification is a separate, opt-in supplier. No products are activated by migration/sync.
CREATE TABLE IF NOT EXISTS pixelverif_services (
  service_key TEXT PRIMARY KEY,
  flow_type TEXT NOT NULL CHECK(flow_type IN ('normal','full')),
  validity INTEGER NOT NULL CHECK(validity = 3),
  credit_cost REAL NOT NULL CHECK(credit_cost > 0),
  available INTEGER NOT NULL DEFAULT 1 CHECK(available IN (0,1)),
  pricing_version INTEGER,
  synced_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pixelverif_services_flow ON pixelverif_services(flow_type, validity);

ALTER TABLE products ADD COLUMN pixelverif_family TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_pixelverif_family ON products(pixelverif_family) WHERE pixelverif_family IS NOT NULL;

ALTER TABLE product_variants ADD COLUMN pixelverif_flow_type TEXT CHECK(pixelverif_flow_type IN ('normal','full'));
ALTER TABLE product_variants ADD COLUMN pixelverif_validity INTEGER CHECK(pixelverif_validity IS NULL OR pixelverif_validity = 3);
ALTER TABLE product_variants ADD COLUMN pixelverif_cost_usd REAL CHECK(pixelverif_cost_usd IS NULL OR pixelverif_cost_usd > 0);
ALTER TABLE product_variants ADD COLUMN pixelverif_fx_idr_per_usd REAL CHECK(pixelverif_fx_idr_per_usd IS NULL OR pixelverif_fx_idr_per_usd > 0);
ALTER TABLE product_variants ADD COLUMN pixelverif_markup_percent REAL CHECK(pixelverif_markup_percent IS NULL OR pixelverif_markup_percent BETWEEN 0 AND 1000);
ALTER TABLE product_variants ADD COLUMN pixelverif_admin_price_idr INTEGER CHECK(pixelverif_admin_price_idr IS NULL OR pixelverif_admin_price_idr > 0);
CREATE UNIQUE INDEX IF NOT EXISTS idx_variants_pixelverif_flow ON product_variants(pixelverif_flow_type, pixelverif_validity) WHERE pixelverif_flow_type IS NOT NULL AND pixelverif_validity IS NOT NULL;

CREATE TABLE IF NOT EXISTS pixelverif_order_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  flow_type TEXT NOT NULL CHECK(flow_type IN ('normal','full')),
  validity INTEGER NOT NULL CHECK(validity = 3),
  credit_cost REAL NOT NULL CHECK(credit_cost > 0),
  fx_idr_per_usd REAL,
  provider_order_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_order_code TEXT,
  submit_seq INTEGER NOT NULL DEFAULT 0 CHECK(submit_seq >= 0),
  last_error_code TEXT,
  activation_status TEXT,
  queue_position INTEGER,
  progress_step INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','processing','completed','needs_admin')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  lease_owner TEXT,
  lease_expires_at TEXT,
  request_sent_at TEXT,
  receipt_ciphertext TEXT,
  receipt_iv TEXT,
  receipt_http_status INTEGER,
  receipt_json TEXT,
  last_error TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(order_code, item_index)
);
CREATE INDEX IF NOT EXISTS idx_pixelverif_orders_due ON pixelverif_order_links(status, next_attempt_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_pixelverif_orders_provider ON pixelverif_order_links(provider_order_id) WHERE provider_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pixelverif_buyer_inputs (
  order_code TEXT NOT NULL REFERENCES orders(code),
  item_index INTEGER NOT NULL,
  input_ciphertext TEXT,
  input_iv TEXT,
  email_masked TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  purged_at TEXT,
  PRIMARY KEY (order_code, item_index)
);
CREATE INDEX IF NOT EXISTS idx_pixelverif_buyer_inputs_order ON pixelverif_buyer_inputs(order_code);

ALTER TABLE fulfillment_items ADD COLUMN pixelverif_link_id INTEGER REFERENCES pixelverif_order_links(id);
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_pixelverif_link ON fulfillment_items(pixelverif_link_id) WHERE pixelverif_link_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS pg_dirty_pixelverif_variant_update AFTER UPDATE OF pixelverif_flow_type,pixelverif_cost_usd,pixelverif_fx_idr_per_usd ON product_variants
WHEN OLD.pixelverif_flow_type IS NOT NEW.pixelverif_flow_type OR OLD.pixelverif_cost_usd IS NOT NEW.pixelverif_cost_usd OR OLD.pixelverif_fx_idr_per_usd IS NOT NEW.pixelverif_fx_idr_per_usd BEGIN
  INSERT INTO product_group_dirty(group_id,version,pending)
    SELECT m.group_id,lower(hex(randomblob(16))),1 FROM product_group_members m WHERE m.product_id IN (OLD.product_id,NEW.product_id) GROUP BY m.group_id
    ON CONFLICT(group_id) DO UPDATE SET version=excluded.version,pending=1;
END;

-- 0156_pixelverif_blocked_emails
CREATE TABLE IF NOT EXISTS pixelverif_blocked_emails (
  email_hash TEXT NOT NULL,
  validity INTEGER NOT NULL CHECK(validity > 0),
  error_code TEXT NOT NULL,
  order_code TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (email_hash, validity)
);

-- 0165_variant_custom_buyer_field
ALTER TABLE product_variants
  ADD COLUMN custom_buyer_field TEXT
  CHECK (
    custom_buyer_field IS NULL
    OR (length(custom_buyer_field) BETWEEN 1 AND 64 AND custom_buyer_field NOT GLOB '*[^a-z0-9_]*')
  );
ALTER TABLE product_variants
  ADD COLUMN custom_buyer_fields_json TEXT
  CHECK (
    custom_buyer_fields_json IS NULL
    OR (length(custom_buyer_fields_json) <= 4096 AND json_valid(custom_buyer_fields_json))
  );

-- Migration 0170: snapshot teks supplier terakhir untuk alert diff tinjauan S&K.
CREATE TABLE IF NOT EXISTS supplier_copy_seen (
  variant_id INTEGER PRIMARY KEY,
  supplier_key TEXT NOT NULL,
  terms TEXT,
  delivery_terms TEXT,
  copy_status TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Migration 0172: snapshot stok per varian untuk kartu restok DM Telegram.
CREATE TABLE IF NOT EXISTS restock_card_state (
  variant_id INTEGER PRIMARY KEY,
  level INTEGER NOT NULL DEFAULT 0,
  inv_max_id INTEGER NOT NULL DEFAULT 0,
  pending_added INTEGER NOT NULL DEFAULT 0 CHECK (pending_added >= 0),
  pending_since TEXT,
  last_card_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Migration 0174: Telegram group promo (grup tujuan, sumber per slot, antrean kirim).
-- Migration 0175: telegram_promo_groups.paid_stars (Stars per pesan untuk grup berbayar).
-- Migration 0176: telegram_promo_groups.cta_channel + custom_emoji + sources.staging_extra (varian teks per grup).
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
  updated_at TEXT NOT NULL,
  paid_stars INTEGER NOT NULL DEFAULT 0 CHECK (paid_stars BETWEEN 0 AND 10),
  cta_channel INTEGER NOT NULL DEFAULT 1 CHECK (cta_channel IN (0,1)),
  custom_emoji INTEGER NOT NULL DEFAULT 1 CHECK (custom_emoji IN (0,1))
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
  staging_extra TEXT,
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

INSERT OR IGNORE INTO store_settings (key, value) VALUES
  ('telegram_group_promo_config', '{"enabled":true,"slots":{"morning":true,"games":true,"pedia":true,"evening":true},"minGapSec":60}');

CREATE TABLE IF NOT EXISTS buyer_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  referral_code TEXT NOT NULL UNIQUE,
  referred_by_code TEXT,
  pin_hash TEXT,
  pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
  pin_locked_until TEXT,
  notif_prefs_json TEXT NOT NULL DEFAULT '{"orders":true,"topup":true,"affiliate":true}',
  account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active','suspended','deactivated','banned')),
  suspended_until TEXT DEFAULT NULL,
  status_reason TEXT DEFAULT NULL,
  status_updated_at TEXT DEFAULT NULL,
  admin_notes TEXT DEFAULT NULL,
  session_epoch INTEGER NOT NULL DEFAULT 1,
  payout_bank_code TEXT DEFAULT NULL,
  payout_account_number TEXT DEFAULT NULL,
  payout_account_name TEXT DEFAULT NULL,
  payout_bank_locked_at TEXT DEFAULT NULL,
  deleted_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_buyer_users_email ON buyer_users(email);
CREATE INDEX IF NOT EXISTS idx_buyer_users_referral ON buyer_users(referral_code);
CREATE INDEX IF NOT EXISTS idx_buyer_users_referred_by ON buyer_users(referred_by_code);
CREATE INDEX IF NOT EXISTS idx_buyer_users_status ON buyer_users(account_status, created_at DESC);

-- Durable buyer wallet. D1 is the sole balance source of truth.
-- Buyer and Telegram identities are separate until an explicit link challenge
-- is consumed from a private Telegram chat.
CREATE TABLE IF NOT EXISTS wallet_accounts (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  buyer_id TEXT UNIQUE REFERENCES buyer_users(id) ON DELETE RESTRICT,
  telegram_user_id TEXT UNIQUE REFERENCES telegram_users(user_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (buyer_id IS NOT NULL OR telegram_user_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
  wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id),
  wallet_kind TEXT NOT NULL CHECK (wallet_kind IN ('shopping','affiliate')),
  amount INTEGER NOT NULL CHECK (typeof(amount)='integer' AND amount != 0 AND amount BETWEEN -9007199254740991 AND 9007199254740991),
  balance_after INTEGER NOT NULL CHECK (typeof(balance_after)='integer' AND balance_after BETWEEN 0 AND 9007199254740991),
  reason TEXT NOT NULL,
  reference TEXT,
  note TEXT DEFAULT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_account_id ON wallet_ledger(wallet_account_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_pocket_id ON wallet_ledger(wallet_account_id, wallet_kind, id DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_reference
  ON wallet_ledger(reference);

-- Abort the entire posting on duplicate, even if retried after the funds were
-- spent. The caller can then compare the committed receipt, not re-run effects.
CREATE TRIGGER IF NOT EXISTS wallet_ledger_before_insert BEFORE INSERT ON wallet_ledger BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM wallet_ledger WHERE idempotency_key=NEW.idempotency_key)
      THEN RAISE(ABORT, 'wallet_duplicate_key')
    WHEN NEW.id != -1 AND NEW.id <= COALESCE((SELECT MAX(id) FROM wallet_ledger), 0)
      THEN RAISE(ABORT, 'wallet_ledger_immutable')
    WHEN NEW.balance_after != NEW.amount + COALESCE((SELECT balance_after FROM wallet_ledger
      WHERE wallet_account_id=NEW.wallet_account_id AND wallet_kind=NEW.wallet_kind ORDER BY id DESC LIMIT 1), 0)
      THEN RAISE(ABORT, 'wallet_balance_mismatch')
    WHEN NEW.balance_after < 0 THEN RAISE(ABORT, 'wallet_insufficient_funds')
  END;
END;
CREATE TRIGGER IF NOT EXISTS wallet_ledger_no_update BEFORE UPDATE ON wallet_ledger BEGIN
  SELECT RAISE(ABORT, 'wallet_ledger_immutable');
END;
CREATE TRIGGER IF NOT EXISTS wallet_ledger_no_delete BEFORE DELETE ON wallet_ledger BEGIN
  SELECT RAISE(ABORT, 'wallet_ledger_immutable');
END;

-- One invitation per private Telegram identity; a replacement invalidates the old one.
CREATE TABLE IF NOT EXISTS wallet_link_requests (
  telegram_user_id TEXT PRIMARY KEY NOT NULL REFERENCES telegram_users(user_id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_link_requests_expires ON wallet_link_requests(expires_at);

CREATE TABLE IF NOT EXISTS wallet_link_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyer_users(id) ON DELETE CASCADE,
  telegram_user_id TEXT NOT NULL REFERENCES telegram_users(user_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_link_challenge_active
  ON wallet_link_challenges(buyer_id, telegram_user_id, expires_at, used_at);
CREATE INDEX IF NOT EXISTS idx_wallet_challenges_telegram ON wallet_link_challenges(telegram_user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_challenges_expires ON wallet_link_challenges(expires_at);

-- Link and consume together. Never replace a linked identity or merge two
-- existing wallets, even if both currently show zero funds.
CREATE TRIGGER IF NOT EXISTS wallet_link_complete AFTER UPDATE OF used_at ON wallet_link_challenges
WHEN OLD.used_at IS NULL AND NEW.used_at IS NOT NULL BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM wallet_accounts WHERE
    (buyer_id=NEW.buyer_id AND telegram_user_id IS NOT NULL) OR
    (telegram_user_id=NEW.telegram_user_id AND buyer_id IS NOT NULL)) OR
    (SELECT COUNT(*) FROM wallet_accounts WHERE buyer_id=NEW.buyer_id OR telegram_user_id=NEW.telegram_user_id)>1
    THEN RAISE(ABORT,'wallet_link_conflict') END;
  UPDATE wallet_accounts SET buyer_id=NEW.buyer_id,telegram_user_id=NEW.telegram_user_id
    WHERE buyer_id=NEW.buyer_id OR telegram_user_id=NEW.telegram_user_id;
  INSERT INTO wallet_accounts (buyer_id,telegram_user_id) SELECT NEW.buyer_id,NEW.telegram_user_id
    WHERE NOT EXISTS (SELECT 1 FROM wallet_accounts WHERE buyer_id=NEW.buyer_id);
END;

CREATE TABLE IF NOT EXISTS wallet_withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  channel TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','paid','rejected','cancelled')),
  admin_note TEXT DEFAULT NULL,
  processed_by TEXT DEFAULT NULL,
  processed_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_withdrawals_account
  ON wallet_withdrawals(wallet_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_withdrawals_status
  ON wallet_withdrawals(status, created_at DESC);
-- A pending top-up is a payment order, not merchandise. Bind its owner and
-- face value before calling a provider. Reused callbacks keep the same intent.
CREATE TABLE IF NOT EXISTS wallet_topups (
  order_code TEXT PRIMARY KEY NOT NULL REFERENCES orders(code) ON DELETE RESTRICT,
  wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount >= 10000 AND amount <= 10000000),
  method TEXT NOT NULL CHECK (method IN ('qris','crypto','gateway')),
  intent TEXT NOT NULL,
  UNIQUE(wallet_account_id,intent)
);
CREATE TRIGGER IF NOT EXISTS wallet_topup_no_rebind BEFORE UPDATE ON wallet_topups BEGIN
  SELECT RAISE(ABORT,'wallet_topup_immutable');
END;
CREATE TRIGGER IF NOT EXISTS wallet_topup_no_delete BEFORE DELETE ON wallet_topups BEGIN
  SELECT RAISE(ABORT,'wallet_topup_immutable');
END;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_one_pending_topup ON orders(telegram_user_id)
  WHERE order_kind='wallet_topup' AND status='pending' AND telegram_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_one_pending_web_topup ON orders(buyer_user_id)
  WHERE order_kind='wallet_topup' AND status='pending' AND buyer_user_id IS NOT NULL;

-- Runs within the existing verified payment batch. A manual flip with no paid
-- provider transaction or missing owner aborts rather than creating funds.
CREATE TRIGGER IF NOT EXISTS wallet_settle_topup AFTER UPDATE OF payment_status ON orders
WHEN NEW.order_kind='wallet_topup' AND NEW.payment_status='paid' AND OLD.payment_status!='paid' BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM operation_guards WHERE operation_id GLOB NEW.code||':payment:paid:*:event')
    THEN RAISE(ABORT,'wallet_topup_not_verified') END;
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM wallet_topups w
    JOIN wallet_accounts a ON a.id=w.wallet_account_id
    JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
    JOIN payment_transactions p ON p.order_code=w.order_code
    WHERE w.order_code=NEW.code AND a.buyer_id IS NOT NULL
      AND (
        (NEW.sales_channel='telegram' AND NEW.telegram_user_id IS NOT NULL AND (a.telegram_user_id=NEW.telegram_user_id OR a.telegram_user_id IS NULL))
        OR (NEW.sales_channel='web' AND a.buyer_id=NEW.buyer_user_id)
      )
      AND w.amount=NEW.subtotal AND w.amount=p.requested_amount AND p.status='paid'
      AND (
        (w.method='qris' AND p.provider IN ('gopay','klikqris'))
        OR (w.method='crypto' AND p.provider IN ('nowpayments','binance_pay'))
        OR (w.method='gateway' AND p.provider='sekalipay_gateway')
      ))
    THEN RAISE(ABORT,'wallet_topup_not_verified') END;
  INSERT INTO wallet_ledger(wallet_account_id,wallet_kind,amount,balance_after,reason,reference,idempotency_key)
    SELECT w.wallet_account_id,'shopping',w.amount, w.amount+COALESCE((SELECT balance_after FROM wallet_ledger
      WHERE wallet_account_id=w.wallet_account_id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1),0),
      'topup_'||w.method,w.order_code,'wallet:topup:'||w.order_code FROM wallet_topups w WHERE w.order_code=NEW.code;
END;

-- Also covers recovery/repair jobs that look for paid orders without jobs.
CREATE TRIGGER IF NOT EXISTS wallet_skip_merch_fulfillment BEFORE INSERT ON fulfillment_jobs
WHEN EXISTS (SELECT 1 FROM wallet_topups WHERE order_code=NEW.order_code) BEGIN
  SELECT RAISE(IGNORE);
END;

-- Migrasi 0188: Tiket bantuan Pedia otomatis hybrid & log update layanan AXVARA Pedia.
CREATE TABLE IF NOT EXISTS pedia_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  buyer_user_id TEXT NOT NULL REFERENCES buyer_users(id),
  order_code TEXT DEFAULT NULL,
  category TEXT NOT NULL CHECK (category IN ('refill','cancel','speed_up','other')),
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','forwarded','waiting_admin','answered','closed')),
  forward_status TEXT NOT NULL DEFAULT 'pending' CHECK (forward_status IN ('pending','forwarded','fallback_admin','not_applicable')),
  supplier_ticket_ref TEXT DEFAULT NULL,
  admin_reply TEXT DEFAULT NULL,
  replied_by TEXT DEFAULT NULL,
  replied_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_tickets_buyer ON pedia_tickets(buyer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pedia_tickets_status ON pedia_tickets(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pedia_tickets_order ON pedia_tickets(order_code);

CREATE TABLE IF NOT EXISTS pedia_service_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tier_id INTEGER REFERENCES pedia_tiers(id) ON DELETE SET NULL,
  product_slug TEXT NOT NULL,
  platform TEXT NOT NULL,
  service_name TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('service_added','price_down','price_up','service_disabled','service_reenabled')),
  old_price_per_1k INTEGER DEFAULT NULL,
  new_price_per_1k INTEGER DEFAULT NULL,
  detail_note TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pedia_service_updates_created
  ON pedia_service_updates(created_at DESC, id DESC);
