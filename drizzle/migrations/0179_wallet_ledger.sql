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
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_withdrawals_account
  ON wallet_withdrawals(wallet_account_id, created_at DESC);
