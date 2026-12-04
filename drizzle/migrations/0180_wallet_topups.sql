-- Link web/member orders and web wallet top-ups to Clerk buyer accounts.
ALTER TABLE orders ADD COLUMN buyer_user_id TEXT DEFAULT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_buyer_user_created ON orders(buyer_user_id, created_at DESC);

-- A pending top-up is a payment order, not merchandise. Bind its owner and
-- face value before calling a provider. Reused callbacks keep the same intent.
CREATE TABLE IF NOT EXISTS wallet_topups (
  order_code TEXT PRIMARY KEY NOT NULL REFERENCES orders(code) ON DELETE RESTRICT,
  wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount IN (10000,25000,50000,100000,250000,500000)),
  method TEXT NOT NULL CHECK (method IN ('qris','crypto')),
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
    JOIN wallet_accounts a ON a.id=w.wallet_account_id JOIN payment_transactions p ON p.order_code=w.order_code
    WHERE w.order_code=NEW.code AND a.buyer_id IS NOT NULL
      AND (
        (NEW.sales_channel='telegram' AND a.telegram_user_id IS NOT NULL AND a.telegram_user_id=NEW.telegram_user_id)
        OR (NEW.sales_channel='web' AND a.buyer_id=NEW.buyer_user_id)
      )
      AND w.amount=NEW.subtotal AND w.amount=p.requested_amount AND p.status='paid'
      AND ((w.method='qris' AND p.provider IN ('gopay','klikqris')) OR (w.method='crypto' AND p.provider='nowpayments')))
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
