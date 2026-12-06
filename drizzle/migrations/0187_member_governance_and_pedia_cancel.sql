-- Migrasi 0187: Tata kelola status member (suspend/nonaktif/banned, session_epoch, admin_notes),
-- catatan mutasi wallet admin (`wallet_ledger.note`), dan pelacakan pembatalan Pedia (`cancel_status`).

ALTER TABLE buyer_users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active','suspended','deactivated','banned'));
ALTER TABLE buyer_users ADD COLUMN suspended_until TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN status_reason TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN status_updated_at TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN admin_notes TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_buyer_users_status ON buyer_users(account_status, created_at DESC);

ALTER TABLE wallet_ledger ADD COLUMN note TEXT DEFAULT NULL;

ALTER TABLE pedia_order_items ADD COLUMN cancel_status TEXT DEFAULT NULL;
ALTER TABLE pedia_order_items ADD COLUMN cancel_last_at TEXT DEFAULT NULL;
