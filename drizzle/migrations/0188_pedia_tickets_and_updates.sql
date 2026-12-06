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
