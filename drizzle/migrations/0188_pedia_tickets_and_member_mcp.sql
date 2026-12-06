-- Migrasi 0188: Tiket bantuan Pedia otomatis hybrid (supplier proxy + fallback admin)
-- dan Personal Token MCP khusus member aktif (`buyer_mcp_tokens`).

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

CREATE TABLE IF NOT EXISTS buyer_mcp_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_user_id TEXT NOT NULL REFERENCES buyer_users(id),
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_used_at TEXT DEFAULT NULL,
  revoked_at TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_buyer_mcp_tokens_buyer ON buyer_mcp_tokens(buyer_user_id, revoked_at, created_at DESC);
