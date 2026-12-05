-- Migrasi 0186 (idempoten): Rail pembayaran Binance Pay Hybrid (USDT direct C2C/PAY).
-- 1) Unik nominal aktif (pay_amount_text) untuk auto-detect desimal unik tanpa tabrakan antar order pending.
-- 2) Unik Order ID Binance Pay (disimpan di provider_signature) selain transactionId (provider_payment_id)
--    agar 1 transfer tidak pernah bisa diklaim dua kali via jalur auto-detect maupun input Order ID.
-- 3) Perbarui trigger wallet_settle_topup agar mengizinkan settlement top-up crypto melalui provider 'binance_pay'.

CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_active_binance_pay_amount
  ON payment_transactions(pay_amount_text)
  WHERE provider='binance_pay' AND status IN ('initializing','pending') AND pay_amount_text IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_binance_order_id
  ON payment_transactions(provider, provider_signature)
  WHERE provider='binance_pay' AND provider_signature IS NOT NULL;

DROP TRIGGER IF EXISTS wallet_settle_topup;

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
      AND ((w.method='qris' AND p.provider IN ('gopay','klikqris')) OR (w.method='crypto' AND p.provider IN ('nowpayments','binance_pay'))))
    THEN RAISE(ABORT,'wallet_topup_not_verified') END;
  INSERT INTO wallet_ledger(wallet_account_id,wallet_kind,amount,balance_after,reason,reference,idempotency_key)
    SELECT w.wallet_account_id,'shopping',w.amount, w.amount+COALESCE((SELECT balance_after FROM wallet_ledger
      WHERE wallet_account_id=w.wallet_account_id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1),0),
      'topup_'||w.method,w.order_code,'wallet:topup:'||w.order_code FROM wallet_topups w WHERE w.order_code=NEW.code;
END;
