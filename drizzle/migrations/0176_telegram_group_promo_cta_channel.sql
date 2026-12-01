-- Migrasi 0176: opsi per grup untuk varian teks (text/en_text).
-- cta_channel=0 -> baris ajakan hanya mention bot (tanpa kata "Channel"/mention channel): grup yang bot
-- moderasinya menghapus teks promo channel. custom_emoji=0 -> <tg-emoji> diganti emoji biasa: grup yang
-- bot moderasinya menghapus pesan ber-custom emoji.
-- staging_extra = peta JSON kombinasi -> message_id staging (mis. {"text:nc":"123","text:nc:pe":"124"});
-- kombinasi bawaan tetap di staging_text_id/staging_en_text_id. Forward-only.
ALTER TABLE telegram_promo_groups ADD COLUMN cta_channel INTEGER NOT NULL DEFAULT 1 CHECK (cta_channel IN (0,1));
ALTER TABLE telegram_promo_groups ADD COLUMN custom_emoji INTEGER NOT NULL DEFAULT 1 CHECK (custom_emoji IN (0,1));
ALTER TABLE telegram_promo_group_sources ADD COLUMN staging_extra TEXT;

UPDATE telegram_promo_groups SET cta_channel=0 WHERE username IN ('harmegiddo1');
UPDATE telegram_promo_groups SET custom_emoji=0 WHERE username IN ('lpmshinobu');
