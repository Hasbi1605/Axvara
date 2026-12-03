-- 0177_cleanup_stale_fulfillment_and_dlq.sql
-- Bersihkan antrean fulfillment yang sudah selesai secara administratif / tidak relevan
-- serta penanda broadcast_dlq:* yang kampanyenya telah tuntas (idempoten).

-- 1) Selesaikan item & job pada order `not_required` yang link WR/SK-nya dibatalkan admin
--    (menghentikan spin 1-menit berulang di D1, mis. fulfillment_jobs.id=1590).
UPDATE fulfillment_items
   SET status='failed',
       last_error='cancelled_by_admin',
       locked_until=NULL,
       next_attempt_at=NULL,
       updated_at=datetime('now')
 WHERE status IN ('queued','retry')
   AND order_code IN (
     SELECT o.code FROM orders o
     WHERE o.fulfillment_status='not_required'
   )
   AND (
     EXISTS (
       SELECT 1 FROM wr_order_links w
       WHERE w.id=fulfillment_items.wr_link_id
         AND w.status='failed' AND w.last_error='cancelled_by_admin'
     )
     OR EXISTS (
       SELECT 1 FROM sk_order_links s
       WHERE s.id=fulfillment_items.sk_link_id
         AND s.status='failed' AND s.last_error='cancelled_by_admin'
     )
   );

UPDATE fulfillment_jobs
   SET status='failed',
       last_error='order_not_required_cleanup',
       locked_until=NULL,
       next_attempt_at=NULL,
       updated_at=datetime('now')
 WHERE status IN ('queued','retry')
   AND order_code IN (
     SELECT o.code FROM orders o
     WHERE o.fulfillment_status='not_required'
   )
   AND NOT EXISTS (
     SELECT 1 FROM fulfillment_items i
     WHERE i.order_code=fulfillment_jobs.order_code
       AND i.status IN ('queued','sending','retry')
   );

-- 2) Tutup zombie fulfillment_jobs yang order-nya sudah kadaluarsa/dibatalkan.
UPDATE fulfillment_jobs
   SET status='failed',
       last_error='order_not_paid_cleanup',
       locked_until=NULL,
       next_attempt_at=NULL,
       updated_at=datetime('now')
 WHERE status IN ('queued','retry')
   AND order_code IN (
     SELECT o.code FROM orders o
     WHERE o.status IN ('kadaluarsa','dibatalkan')
   );

-- 3) Bersihkan penanda broadcast_dlq:* yang kampanyenya sudah selesai/dibatalkan.
DELETE FROM store_settings
 WHERE key GLOB 'broadcast_dlq:*'
   AND (
     NOT json_valid(value)
     OR json_extract(value, '$.campaignId') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM broadcast_campaigns c
       WHERE c.id=json_extract(value, '$.campaignId')
         AND c.status NOT IN ('completed','canceled')
     )
   );
