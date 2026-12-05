-- Migrasi 0185 (idempoten): Remediasi audit keamanan & integritas D1 (5 Desember 2026).
-- 1) Perbarui trigger wallet_settle_topup agar:
--    - Memastikan pemilik akun (buyer_users) belum dihapus (deleted_at IS NULL).
--    - Tetap mengizinkan settlement top-up Telegram sah pada wallet_accounts yang sudah
--      terikat immutable di wallet_topups meskipun telegram_user_id sempat di-unlink.
-- 2) Hentikan loop cron job fulfillment AXV-20261203-467D9BE4 yang semua itemnya sudah terminal failed.
-- 3) Perbaiki typo copy produk 'Reedem kode' -> 'Redeem kode' secara bersyarat aman.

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
      AND ((w.method='qris' AND p.provider IN ('gopay','klikqris')) OR (w.method='crypto' AND p.provider='nowpayments')))
    THEN RAISE(ABORT,'wallet_topup_not_verified') END;
  INSERT INTO wallet_ledger(wallet_account_id,wallet_kind,amount,balance_after,reason,reference,idempotency_key)
    SELECT w.wallet_account_id,'shopping',w.amount, w.amount+COALESCE((SELECT balance_after FROM wallet_ledger
      WHERE wallet_account_id=w.wallet_account_id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1),0),
      'topup_'||w.method,w.order_code,'wallet:topup:'||w.order_code FROM wallet_topups w WHERE w.order_code=NEW.code;
END;

UPDATE fulfillment_jobs
SET
  status = 'failed',
  next_attempt_at = NULL,
  locked_until = NULL,
  item_cursor = NULL,
  last_error = COALESCE(NULLIF(last_error, ''), 'delegated_supplier_failed_remediated_0184'),
  updated_at = datetime('now')
WHERE order_code = 'AXV-20261203-467D9BE4'
  AND status IN ('queued', 'retry')
  AND EXISTS (
    SELECT 1 FROM fulfillment_items fi
    WHERE fi.order_code = fulfillment_jobs.order_code AND fi.status = 'failed'
  )
  AND NOT EXISTS (
    SELECT 1 FROM fulfillment_items fi
    WHERE fi.order_code = fulfillment_jobs.order_code AND fi.status IN ('queued', 'sending', 'retry')
  );

UPDATE products
SET
  description = CASE
    WHEN description LIKE '%Reedem kode%' THEN REPLACE(description, 'Reedem kode', 'Redeem kode')
    ELSE description
  END,
  admin_description_override = CASE
    WHEN admin_description_override LIKE '%Reedem kode%' THEN REPLACE(admin_description_override, 'Reedem kode', 'Redeem kode')
    ELSE admin_description_override
  END,
  updated_at = datetime('now')
WHERE description LIKE '%Reedem kode%'
   OR admin_description_override LIKE '%Reedem kode%';

UPDATE product_variants
SET
  admin_activation = CASE
    WHEN admin_activation LIKE '%Reedem kode%' THEN REPLACE(admin_activation, 'Reedem kode', 'Redeem kode')
    ELSE admin_activation
  END,
  handover_template = CASE
    WHEN handover_template LIKE '%Reedem kode%' THEN REPLACE(handover_template, 'Reedem kode', 'Redeem kode')
    ELSE handover_template
  END,
  updated_at = datetime('now')
WHERE admin_activation LIKE '%Reedem kode%'
   OR handover_template LIKE '%Reedem kode%';
