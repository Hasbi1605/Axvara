-- Migrasi 0190: Rekening bank penarikan komisi permanen di buyer_users + metadata pemrosesan wallet_withdrawals.
ALTER TABLE buyer_users ADD COLUMN payout_bank_code TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN payout_account_number TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN payout_account_name TEXT DEFAULT NULL;
ALTER TABLE buyer_users ADD COLUMN payout_bank_locked_at TEXT DEFAULT NULL;

ALTER TABLE wallet_withdrawals ADD COLUMN admin_note TEXT DEFAULT NULL;
ALTER TABLE wallet_withdrawals ADD COLUMN processed_by TEXT DEFAULT NULL;
ALTER TABLE wallet_withdrawals ADD COLUMN processed_at TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_wallet_withdrawals_status
  ON wallet_withdrawals(status, created_at DESC);
