-- Migrasi 0189: Buka nominal top-up fleksibel (Rp10.000–Rp10.000.000) dan rail gateway
-- Sekalipay (Virtual Account & E-Wallet) untuk top-up web AXVARA.
-- 1) Rebuild tabel wallet_topups dengan CHECK nominal 10.000..10.000.000 & method ('qris','crypto','gateway')
--    sambil menyalin seluruh baris historis tanpa hilang.
-- 2) Pasang ulang trigger immutability (wallet_topup_no_rebind, wallet_topup_no_delete),
--    wallet_skip_merch_fulfillment, serta perbarui wallet_settle_topup agar menyetujui
--    settlement atomik provider 'sekalipay_gateway' untuk method='gateway' (reason 'topup_gateway').

DROP TRIGGER IF EXISTS wallet_topup_no_rebind;
DROP TRIGGER IF EXISTS wallet_topup_no_delete;
DROP TRIGGER IF EXISTS wallet_settle_topup;
DROP TRIGGER IF EXISTS wallet_skip_merch_fulfillment;

CREATE TABLE wallet_topups_v0189 (
  order_code TEXT PRIMARY KEY NOT NULL REFERENCES orders(code) ON DELETE RESTRICT,
  wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id) ON DELETE RESTRICT,
  amount INTEGER NOT NULL CHECK (amount >= 10000 AND amount <= 10000000),
  method TEXT NOT NULL CHECK (method IN ('qris','crypto','gateway')),
  intent TEXT NOT NULL,
  UNIQUE(wallet_account_id,intent)
);

INSERT INTO wallet_topups_v0189(order_code,wallet_account_id,amount,method,intent)
SELECT order_code,wallet_account_id,amount,method,intent FROM wallet_topups;

DROP TABLE wallet_topups;
ALTER TABLE wallet_topups_v0189 RENAME TO wallet_topups;

CREATE TRIGGER IF NOT EXISTS wallet_topup_no_rebind BEFORE UPDATE ON wallet_topups BEGIN
  SELECT RAISE(ABORT,'wallet_topup_immutable');
END;

CREATE TRIGGER IF NOT EXISTS wallet_topup_no_delete BEFORE DELETE ON wallet_topups BEGIN
  SELECT RAISE(ABORT,'wallet_topup_immutable');
END;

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

CREATE TRIGGER IF NOT EXISTS wallet_skip_merch_fulfillment BEFORE INSERT ON fulfillment_jobs
WHEN EXISTS (SELECT 1 FROM wallet_topups WHERE order_code=NEW.order_code) BEGIN
  SELECT RAISE(IGNORE);
END;
