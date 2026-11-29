-- Migrasi 0175: grup promo berbayar (Telegram Stars per pesan).
-- paid_stars = Stars maksimum yang boleh dibayar userbot per pesan ke grup ini (0 = grup gratis).
-- Forward-only. Grup tetap nonaktif sampai jalur berbayar VPS siap (sesi kedua); grup "Gemini GPT Upgrade" berbayar 2 Stars/pesan (owner topup 100 Stars 30 Nov 2026).
ALTER TABLE telegram_promo_groups ADD COLUMN paid_stars INTEGER NOT NULL DEFAULT 0 CHECK (paid_stars BETWEEN 0 AND 10);

UPDATE telegram_promo_groups
   SET paid_stars=2, consecutive_failures=0,
       notes='Grup berbayar 2 Stars/pesan (owner topup 100 Stars 30 Nov 2026); diaktifkan manual setelah sesi kedua userbot siap'
 WHERE chat_id='-1003812308476';
