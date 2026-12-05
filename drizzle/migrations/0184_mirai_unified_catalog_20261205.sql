-- Migrasi data 0184 (tanpa DDL, idempoten):
-- Penyederhanaan katalog MiraiAPI menjadi 1 kartu produk gabungan via product_groups
-- (mode = 'merge_variants', prefer_product_id = 455) atas keputusan owner 5 Desember 2026:
-- 1) Nama kartu publik: 'AI API Key (Claude, GPT & DeepSeek)', slug '#455' -> 'ai-api-key',
--    ikon lokal baru '/brand/catalog/products/ai-api-key.jpg', deskripsi ID+EN ringkas.
-- 2) Gabungkan seluruh 6 produk Mirai (#455 full, #457 tau, #51998 gptsub, #51995 claudesub,
--    #456 gpt nonaktif, #454 claude nonaktif) dalam 1 grup merge_variants tanpa mengubah
--    mirai_family di belakang layar agar sync & dispatch Mirai tetap 100% aman.
-- 3) Kurasi tepat 9 varian aktif dengan label jelas, urutan rapi (sort_order 10..90), dan
--    S&K + Cara Aktivasi ID/EN ringkas bebas jargon internal; nonaktifkan 12 varian
--    redundan/jumbo (#454/#456 + 4 varian jumbo) sambil ikut merapikan salinannya.
-- 4) Nonaktifkan produk & varian aktif berharga > Rp500.000 yang niche-nya terlalu jauh:
--    #429 OpenRouter (SB-138), #400 ElevenLabs 12M (SB-2, kartu grup #40 tetap #126),
--    #418 Lovable Pro (SB-4), #440 Runway Pro (SB-77), #420 Manus Pro (SB-86), dan
--    varian Zoom Pro 12 Bulan SB-49 pada #453 (induk #453 & varian <=500rb tetap aktif).

-- ============================================================================
-- 1. PERBARUI KARTU UTAMA #455 (mirai_family = 'full')
-- ============================================================================

UPDATE products
SET
  name = 'AI API Key (Claude, GPT & DeepSeek)',
  slug = CASE
    WHEN slug <> 'ai-api-key'
      AND NOT EXISTS (SELECT 1 FROM products other WHERE other.id <> 455 AND other.slug = 'ai-api-key')
      THEN 'ai-api-key'
    ELSE slug
  END,
  category_id = 1,
  image_url = '/brand/catalog/products/ai-api-key.jpg',
  images = '["/brand/catalog/products/ai-api-key.jpg"]',
  description = 'Akses API AI hemat untuk coding dan aplikasi (Cursor, Claude Code, Codex, VS Code, dan klien OpenAI-compatible) dalam satu produk. Pilih paket harian All-in-One (GPT + Claude), AI China (DeepSeek, Qwen, Kimi), atau paket 30 hari khusus Claude / GPT Codex.
- Kompatibel dengan Cursor, Claude Code, Codex, VS Code, dan berbagai klien OpenAI
- Kode redeem dikirim otomatis — tukar langsung menjadi API Key siap pakai
- Masa aktif baru berjalan saat kode ditukar (kode belum dipakai berlaku 30 hari)
- Bisa untuk membuat API Key baru atau menambah kuota ke key lama di tipe paket yang sama',
  description_en = 'Affordable OpenAI-compatible AI API access for coding and apps (Cursor, Claude Code, Codex, VS Code, and more) in one unified product. Choose daily All-in-One (GPT + Claude), Chinese AI (DeepSeek, Qwen, Kimi), or 30-day Claude / GPT Codex plans.
- Compatible with Cursor, Claude Code, Codex, VS Code, and any OpenAI-compatible client
- Redeem codes delivered automatically — exchange instantly for a ready-to-use API Key
- Validity starts only when redeemed (unredeemed codes stay valid for 30 days)
- Use for a new API Key or top up an existing key of the same plan type',
  is_active = 1,
  updated_at = datetime('now')
WHERE id = 455
  AND mirai_family = 'full'
  AND archived_at IS NULL
  AND EXISTS (SELECT 1 FROM categories WHERE id = 1)
  AND (
    name IS NOT 'AI API Key (Claude, GPT & DeepSeek)'
    OR (slug IS NOT 'ai-api-key' AND NOT EXISTS (SELECT 1 FROM products other WHERE other.id <> 455 AND other.slug = 'ai-api-key'))
    OR category_id IS NOT 1
    OR image_url IS NOT '/brand/catalog/products/ai-api-key.jpg'
    OR images IS NOT '["/brand/catalog/products/ai-api-key.jpg"]'
    OR description IS NOT 'Akses API AI hemat untuk coding dan aplikasi (Cursor, Claude Code, Codex, VS Code, dan klien OpenAI-compatible) dalam satu produk. Pilih paket harian All-in-One (GPT + Claude), AI China (DeepSeek, Qwen, Kimi), atau paket 30 hari khusus Claude / GPT Codex.
- Kompatibel dengan Cursor, Claude Code, Codex, VS Code, dan berbagai klien OpenAI
- Kode redeem dikirim otomatis — tukar langsung menjadi API Key siap pakai
- Masa aktif baru berjalan saat kode ditukar (kode belum dipakai berlaku 30 hari)
- Bisa untuk membuat API Key baru atau menambah kuota ke key lama di tipe paket yang sama'
    OR description_en IS NOT 'Affordable OpenAI-compatible AI API access for coding and apps (Cursor, Claude Code, Codex, VS Code, and more) in one unified product. Choose daily All-in-One (GPT + Claude), Chinese AI (DeepSeek, Qwen, Kimi), or 30-day Claude / GPT Codex plans.
- Compatible with Cursor, Claude Code, Codex, VS Code, and any OpenAI-compatible client
- Redeem codes delivered automatically — exchange instantly for a ready-to-use API Key
- Validity starts only when redeemed (unredeemed codes stay valid for 30 days)
- Use for a new API Key or top up an existing key of the same plan type'
    OR is_active IS NOT 1
  );

-- ============================================================================
-- 2. SELARASKAN 5 ANGGOTA MIRAI LAINNYA (AKTIF: #457, #51995, #51998; NONAKTIF: #454, #456)
-- ============================================================================

WITH sibling_meta(id, fam, target_active) AS (VALUES
  (457, 'tau', 1),
  (51998, 'gptsub', 1),
  (51995, 'claudesub', 1),
  (456, 'gpt', 0),
  (454, 'claude', 0)
)
UPDATE products AS p
SET
  category_id = 1,
  sort_order = COALESCE(
    (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 455 AND anchor.archived_at IS NULL),
    p.sort_order
  ),
  image_url = '/brand/catalog/products/ai-api-key.jpg',
  images = '["/brand/catalog/products/ai-api-key.jpg"]',
  description = 'Akses API AI hemat untuk coding dan aplikasi (Cursor, Claude Code, Codex, VS Code, dan klien OpenAI-compatible) dalam satu produk. Pilih paket harian All-in-One (GPT + Claude), AI China (DeepSeek, Qwen, Kimi), atau paket 30 hari khusus Claude / GPT Codex.
- Kompatibel dengan Cursor, Claude Code, Codex, VS Code, dan berbagai klien OpenAI
- Kode redeem dikirim otomatis — tukar langsung menjadi API Key siap pakai
- Masa aktif baru berjalan saat kode ditukar (kode belum dipakai berlaku 30 hari)
- Bisa untuk membuat API Key baru atau menambah kuota ke key lama di tipe paket yang sama',
  description_en = 'Affordable OpenAI-compatible AI API access for coding and apps (Cursor, Claude Code, Codex, VS Code, and more) in one unified product. Choose daily All-in-One (GPT + Claude), Chinese AI (DeepSeek, Qwen, Kimi), or 30-day Claude / GPT Codex plans.
- Compatible with Cursor, Claude Code, Codex, VS Code, and any OpenAI-compatible client
- Redeem codes delivered automatically — exchange instantly for a ready-to-use API Key
- Validity starts only when redeemed (unredeemed codes stay valid for 30 days)
- Use for a new API Key or top up an existing key of the same plan type',
  is_active = m.target_active,
  updated_at = datetime('now')
FROM sibling_meta m
WHERE p.id = m.id
  AND p.mirai_family = m.fam
  AND p.archived_at IS NULL
  AND EXISTS (SELECT 1 FROM products anchor WHERE anchor.id = 455 AND anchor.mirai_family = 'full' AND anchor.archived_at IS NULL)
  AND (
    p.category_id IS NOT 1
    OR p.sort_order IS NOT COALESCE(
      (SELECT anchor.sort_order FROM products anchor WHERE anchor.id = 455 AND anchor.archived_at IS NULL),
      p.sort_order
    )
    OR p.image_url IS NOT '/brand/catalog/products/ai-api-key.jpg'
    OR p.images IS NOT '["/brand/catalog/products/ai-api-key.jpg"]'
    OR p.description IS NOT 'Akses API AI hemat untuk coding dan aplikasi (Cursor, Claude Code, Codex, VS Code, dan klien OpenAI-compatible) dalam satu produk. Pilih paket harian All-in-One (GPT + Claude), AI China (DeepSeek, Qwen, Kimi), atau paket 30 hari khusus Claude / GPT Codex.
- Kompatibel dengan Cursor, Claude Code, Codex, VS Code, dan berbagai klien OpenAI
- Kode redeem dikirim otomatis — tukar langsung menjadi API Key siap pakai
- Masa aktif baru berjalan saat kode ditukar (kode belum dipakai berlaku 30 hari)
- Bisa untuk membuat API Key baru atau menambah kuota ke key lama di tipe paket yang sama'
    OR p.description_en IS NOT 'Affordable OpenAI-compatible AI API access for coding and apps (Cursor, Claude Code, Codex, VS Code, and more) in one unified product. Choose daily All-in-One (GPT + Claude), Chinese AI (DeepSeek, Qwen, Kimi), or 30-day Claude / GPT Codex plans.
- Compatible with Cursor, Claude Code, Codex, VS Code, and any OpenAI-compatible client
- Redeem codes delivered automatically — exchange instantly for a ready-to-use API Key
- Validity starts only when redeemed (unredeemed codes stay valid for 30 days)
- Use for a new API Key or top up an existing key of the same plan type'
    OR p.is_active IS NOT m.target_active
  );

-- ============================================================================
-- 3. KURASI 9 VARIAN AKTIF + 12 VARIAN NONAKTIF (LABEL, URUTAN, S&K/AKTIVASI RINGKAS)
-- ============================================================================

WITH mirai_variants_meta(
  product_id, sku, code, label, is_active, sort_order, dur_val,
  pack_id, pack_en, dur_id, dur_en, models_id, models_en
) AS (VALUES
  -- 9 varian aktif pilihan
  (455, 'MR-FULL_10M', 'FULL_10M', 'All Models (GPT + Claude) · 10M (1 Hari)', 1, 10, 1,
    'Paket All Models (GPT + Claude) kuota 10 juta (10M) token',
    'All Models (GPT + Claude) plan with 10 million (10M) tokens',
    '1 hari (24 jam)', '1 day (24 hours)',
    'semua model GPT, Claude (Opus, Sonnet, Fable), Gemini Argon, dan SWE-2',
    'all GPT and Claude models (Opus, Sonnet, Fable), Gemini Argon, and SWE-2'),
  (455, 'MR-FULL_50M', 'FULL_50M', 'All Models (GPT + Claude) · 50M (2 Hari)', 1, 20, 2,
    'Paket All Models (GPT + Claude) kuota 50 juta (50M) token',
    'All Models (GPT + Claude) plan with 50 million (50M) tokens',
    '2 hari (48 jam)', '2 days (48 hours)',
    'semua model GPT, Claude (Opus, Sonnet, Fable), Gemini Argon, dan SWE-2',
    'all GPT and Claude models (Opus, Sonnet, Fable), Gemini Argon, and SWE-2'),
  (455, 'MR-FULL_100M', 'FULL_100M', 'All Models (GPT + Claude) · 100M (3 Hari)', 1, 30, 3,
    'Paket All Models (GPT + Claude) kuota 100 juta (100M) token',
    'All Models (GPT + Claude) plan with 100 million (100M) tokens',
    '3 hari (72 jam)', '3 days (72 hours)',
    'semua model GPT, Claude (Opus, Sonnet, Fable), Gemini Argon, dan SWE-2',
    'all GPT and Claude models (Opus, Sonnet, Fable), Gemini Argon, and SWE-2'),
  (457, 'MR-TAU_50M', 'TAU_50M', 'AI China (DeepSeek/Qwen/Kimi) · 50M (2 Hari)', 1, 40, 2,
    'Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 50 juta (50M) token',
    'Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 50 million (50M) tokens',
    '2 hari (48 jam)', '2 days (48 hours)',
    'model AI China terbaik (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)',
    'top Chinese AI models (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)'),
  (457, 'MR-TAU_100M', 'TAU_100M', 'AI China (DeepSeek/Qwen/Kimi) · 100M (4 Hari)', 1, 50, 4,
    'Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 100 juta (100M) token',
    'Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 100 million (100M) tokens',
    '4 hari', '4 days',
    'model AI China terbaik (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)',
    'top Chinese AI models (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)'),
  (51998, 'MR-GPTSUB_100', 'GPTSUB_100', 'GPT / Codex · 100M (30 Hari)', 1, 60, 30,
    'Paket Bulanan GPT / Codex kuota 100 juta (100M) token',
    '30-day GPT / Codex plan with 100 million (100M) tokens',
    '30 hari', '30 days',
    'seluruh seri GPT / Codex (5.6, 6, 6.1, dan 6.2)',
    'all GPT / Codex models (5.6, 6, 6.1, and 6.2)'),
  (51995, 'MR-CLAUDESUB_100', 'CLAUDESUB_100', 'Claude · 100M (30 Hari)', 1, 70, 30,
    'Paket Bulanan Claude kuota 100 juta (100M) token',
    '30-day Claude plan with 100 million (100M) tokens',
    '30 hari', '30 days',
    'seluruh seri Claude (Opus 4.6–5.5, Sonnet 5–5.5, dan Fable 5–5.2)',
    'all Claude models (Opus 4.6–5.5, Sonnet 5–5.5, and Fable 5–5.2)'),
  (51998, 'MR-GPTSUB_500', 'GPTSUB_500', 'GPT / Codex · 500M (30 Hari)', 1, 80, 30,
    'Paket Bulanan GPT / Codex kuota 500 juta (500M) token',
    '30-day GPT / Codex plan with 500 million (500M) tokens',
    '30 hari', '30 days',
    'seluruh seri GPT / Codex (5.6, 6, 6.1, dan 6.2)',
    'all GPT / Codex models (5.6, 6, 6.1, and 6.2)'),
  (51995, 'MR-CLAUDESUB_500', 'CLAUDESUB_500', 'Claude · 500M (30 Hari)', 1, 90, 30,
    'Paket Bulanan Claude kuota 500 juta (500M) token',
    '30-day Claude plan with 500 million (500M) tokens',
    '30 hari', '30 days',
    'seluruh seri Claude (Opus 4.6–5.5, Sonnet 5–5.5, dan Fable 5–5.2)',
    'all Claude models (Opus 4.6–5.5, Sonnet 5–5.5, and Fable 5–5.2)'),

  -- 12 varian nonaktif (redundan/jumbo; copy tetap dirapikan agar siap jika diaktifkan nanti)
  (455, 'MR-FULL_500M', 'FULL_500M', 'All Models (GPT + Claude) · 500M (6 Hari)', 0, 100, 6,
    'Paket All Models (GPT + Claude) kuota 500 juta (500M) token',
    'All Models (GPT + Claude) plan with 500 million (500M) tokens',
    '6 hari', '6 days',
    'semua model GPT, Claude (Opus, Sonnet, Fable), Gemini Argon, dan SWE-2',
    'all GPT and Claude models (Opus, Sonnet, Fable), Gemini Argon, and SWE-2'),
  (457, 'MR-TAU_500M', 'TAU_500M', 'AI China (DeepSeek/Qwen/Kimi) · 500M (7 Hari)', 0, 110, 7,
    'Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 500 juta (500M) token',
    'Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 500 million (500M) tokens',
    '7 hari', '7 days',
    'model AI China terbaik (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)',
    'top Chinese AI models (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)'),
  (51998, 'MR-GPTSUB_1000', 'GPTSUB_1000', 'GPT / Codex · 1B (30 Hari)', 0, 120, 30,
    'Paket Bulanan GPT / Codex kuota 1 miliar (1B) token',
    '30-day GPT / Codex plan with 1 billion (1B) tokens',
    '30 hari', '30 days',
    'seluruh seri GPT / Codex (5.6, 6, 6.1, dan 6.2)',
    'all GPT / Codex models (5.6, 6, 6.1, and 6.2)'),
  (51995, 'MR-CLAUDESUB_1000', 'CLAUDESUB_1000', 'Claude · 1B (30 Hari)', 0, 130, 30,
    'Paket Bulanan Claude kuota 1 miliar (1B) token',
    '30-day Claude plan with 1 billion (1B) tokens',
    '30 hari', '30 days',
    'seluruh seri Claude (Opus 4.6–5.5, Sonnet 5–5.5, dan Fable 5–5.2)',
    'all Claude models (Opus 4.6–5.5, Sonnet 5–5.5, and Fable 5–5.2)'),
  (456, 'MR-GPT_10M', 'GPT_10M', 'GPT / Codex · 10M (1 Hari)', 0, 140, 1,
    'Paket GPT / Codex kuota 10 juta (10M) token',
    'GPT / Codex plan with 10 million (10M) tokens',
    '1 hari (24 jam)', '1 day (24 hours)',
    'seluruh seri GPT / Codex (5.6 hingga 6.2) dan SWE-2',
    'all GPT / Codex models (5.6 through 6.2) and SWE-2'),
  (456, 'MR-GPT_50M', 'GPT_50M', 'GPT / Codex · 50M (2 Hari)', 0, 150, 2,
    'Paket GPT / Codex kuota 50 juta (50M) token',
    'GPT / Codex plan with 50 million (50M) tokens',
    '2 hari (48 jam)', '2 days (48 hours)',
    'seluruh seri GPT / Codex (5.6 hingga 6.2) dan SWE-2',
    'all GPT / Codex models (5.6 through 6.2) and SWE-2'),
  (456, 'MR-GPT_100M', 'GPT_100M', 'GPT / Codex · 100M (3 Hari)', 0, 160, 3,
    'Paket GPT / Codex kuota 100 juta (100M) token',
    'GPT / Codex plan with 100 million (100M) tokens',
    '3 hari (72 jam)', '3 days (72 hours)',
    'seluruh seri GPT / Codex (5.6 hingga 6.2) dan SWE-2',
    'all GPT / Codex models (5.6 through 6.2) and SWE-2'),
  (456, 'MR-GPT_500M', 'GPT_500M', 'GPT / Codex · 500M (6 Hari)', 0, 170, 6,
    'Paket GPT / Codex kuota 500 juta (500M) token',
    'GPT / Codex plan with 500 million (500M) tokens',
    '6 hari', '6 days',
    'seluruh seri GPT / Codex (5.6 hingga 6.2) dan SWE-2',
    'all GPT / Codex models (5.6 through 6.2) and SWE-2'),
  (454, 'MR-CLAUDE_10M', 'CLAUDE_10M', 'Claude · 10M (1 Hari)', 0, 180, 1,
    'Paket Claude kuota 10 juta (10M) token',
    'Claude plan with 10 million (10M) tokens',
    '1 hari (24 jam)', '1 day (24 hours)',
    'seluruh seri Claude (Opus, Sonnet, Fable) dan SWE-2',
    'all Claude models (Opus, Sonnet, Fable) and SWE-2'),
  (454, 'MR-CLAUDE_50M', 'CLAUDE_50M', 'Claude · 50M (2 Hari)', 0, 190, 2,
    'Paket Claude kuota 50 juta (50M) token',
    'Claude plan with 50 million (50M) tokens',
    '2 hari (48 jam)', '2 days (48 hours)',
    'seluruh seri Claude (Opus, Sonnet, Fable) dan SWE-2',
    'all Claude models (Opus, Sonnet, Fable) and SWE-2'),
  (454, 'MR-CLAUDE_100M', 'CLAUDE_100M', 'Claude · 100M (3 Hari)', 0, 200, 3,
    'Paket Claude kuota 100 juta (100M) token',
    'Claude plan with 100 million (100M) tokens',
    '3 hari (72 jam)', '3 days (72 hours)',
    'seluruh seri Claude (Opus, Sonnet, Fable) dan SWE-2',
    'all Claude models (Opus, Sonnet, Fable) and SWE-2'),
  (454, 'MR-CLAUDE_500M', 'CLAUDE_500M', 'Claude · 500M (6 Hari)', 0, 210, 6,
    'Paket Claude kuota 500 juta (500M) token',
    'Claude plan with 500 million (500M) tokens',
    '6 hari', '6 days',
    'seluruh seri Claude (Opus, Sonnet, Fable) dan SWE-2',
    'all Claude models (Opus, Sonnet, Fable) and SWE-2')
),
built AS (
  SELECT
    product_id, sku, code, label, is_active, sort_order, dur_val,
    'Detail paket:' || char(10) ||
    '- ' || pack_id || '.' || char(10) ||
    '- Masa aktif ' || dur_id || ' dihitung sejak kode ditukar.' || char(10) ||
    '- Model tersedia: ' || models_id || '.' || char(10) ||
    '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
    'Proses & pengiriman:' || char(10) ||
    '- Kode redeem dikirim otomatis setelah pembayaran terkonfirmasi; beli jumlah N menghasilkan N kode terpisah.' || char(10) || char(10) ||
    'Aturan pakai:' || char(10) ||
    '- 1 kode berlaku untuk 1 kali redeem (bisa untuk API Key baru atau tambah kuota ke key lama di tipe paket yang sama).' || char(10) ||
    '- Kode yang belum ditukar berlaku maksimal 30 hari sejak diterima.' || char(10) || char(10) ||
    'Garansi:' || char(10) ||
    '- Garansi kode valid saat diterima (belum terpakai).' AS new_terms,
    'Package details:' || char(10) ||
    '- ' || pack_en || '.' || char(10) ||
    '- Valid for ' || dur_en || ' starting when redeemed.' || char(10) ||
    '- Available models: ' || models_en || '.' || char(10) ||
    '- Base URL: https://api.miraiapi.com/v1' || char(10) || char(10) ||
    'Process & delivery:' || char(10) ||
    '- Redeem codes are delivered automatically after payment confirmation; ordering quantity N delivers N separate codes.' || char(10) || char(10) ||
    'Usage rules:' || char(10) ||
    '- Each code can be redeemed once (for a new API Key or to top up an existing key of the same plan type).' || char(10) ||
    '- Unredeemed codes stay valid for 30 days from delivery.' || char(10) || char(10) ||
    'Warranty:' || char(10) ||
    '- Covers code validity upon delivery (unused).' AS new_terms_en,
    '1. Buka axvara.tech/go/mirai-usage lalu tukar kode redeem dari pesanan untuk mendapatkan API Key (sk-...).' || char(10) ||
    '2. Di Cursor, Claude Code, Codex, VS Code, atau aplikasi OpenAI-compatible lainnya, atur Base URL ke https://api.miraiapi.com/v1 dan tempel API Key tersebut.' || char(10) ||
    '3. Pantau sisa kuota dan masa aktif kapan saja di axvara.tech/go/mirai-usage.' AS new_act,
    '1. Open axvara.tech/go/mirai-usage and redeem your order code to get your API Key (sk-...).' || char(10) ||
    '2. In Cursor, Claude Code, Codex, VS Code, or any OpenAI-compatible client, set Base URL to https://api.miraiapi.com/v1 and paste your API Key.' || char(10) ||
    '3. Track remaining quota and expiry anytime at axvara.tech/go/mirai-usage.' AS new_act_en
  FROM mirai_variants_meta
)
UPDATE product_variants AS v
SET
  label = b.label,
  is_active = b.is_active,
  sort_order = b.sort_order,
  duration_value = b.dur_val,
  duration_unit = 'day',
  admin_terms = b.new_terms,
  admin_terms_en = b.new_terms_en,
  admin_activation = b.new_act,
  admin_activation_en = b.new_act_en,
  updated_at = datetime('now')
FROM built b
WHERE v.product_id = b.product_id
  AND v.sku = b.sku
  AND v.mirai_package_code = b.code
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = b.product_id AND p.archived_at IS NULL)
  AND (
    v.label IS NOT b.label
    OR v.is_active IS NOT b.is_active
    OR v.sort_order IS NOT b.sort_order
    OR v.duration_value IS NOT b.dur_val
    OR v.duration_unit IS NOT 'day'
    OR v.admin_terms IS NOT b.new_terms
    OR v.admin_terms_en IS NOT b.new_terms_en
    OR v.admin_activation IS NOT b.new_act
    OR v.admin_activation_en IS NOT b.new_act_en
  );

-- ============================================================================
-- 4. BUAT GRUP MERGE_VARIANTS TUNGGAL 'AI API Key (Claude, GPT & DeepSeek)'
-- ============================================================================

INSERT INTO product_groups (name, mode, prefer_product_id, prefer_margin, winner_product_id, reason, decided_at)
SELECT
  'AI API Key (Claude, GPT & DeepSeek)',
  'merge_variants',
  455,
  0,
  455,
  'kartu tetap (prefer AI API Key (Claude, GPT & DeepSeek) #455)',
  datetime('now')
WHERE EXISTS (SELECT 1 FROM products WHERE id = 455 AND mirai_family = 'full' AND is_active = 1 AND archived_at IS NULL)
  AND EXISTS (SELECT 1 FROM products WHERE id = 457 AND mirai_family = 'tau' AND archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_groups WHERE lower(name) = lower('AI API Key (Claude, GPT & DeepSeek)'))
  AND NOT EXISTS (SELECT 1 FROM product_group_members WHERE product_id IN (454, 455, 456, 457, 51995, 51998));

WITH mirai_members(product_id, fam, position) AS (VALUES
  (455, 'full', 0),
  (457, 'tau', 1),
  (51998, 'gptsub', 2),
  (51995, 'claudesub', 3),
  (456, 'gpt', 4),
  (454, 'claude', 5)
)
INSERT OR IGNORE INTO product_group_members (group_id, product_id, position)
SELECT g.id, m.product_id, m.position
FROM product_groups g
JOIN mirai_members m
WHERE lower(g.name) = lower('AI API Key (Claude, GPT & DeepSeek)')
  AND g.mode = 'merge_variants'
  AND g.prefer_product_id = 455
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = m.product_id AND p.mirai_family = m.fam AND p.archived_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM product_group_members existing WHERE existing.product_id = m.product_id);

-- ============================================================================
-- 5. NONAKTIFKAN PRODUK & VARIAN AKTIF BERHARGA > Rp500.000
-- ============================================================================

-- 5 produk StoreBat mandiri / anggota non-kartu (#400, #418, #420, #429, #440)
UPDATE product_variants
SET is_active = 0, updated_at = datetime('now')
WHERE sku IN ('SB-2', 'SB-4', 'SB-77', 'SB-86', 'SB-138', 'SB-49')
  AND is_active IS NOT 0
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.archived_at IS NULL);

UPDATE products
SET is_active = 0, updated_at = datetime('now')
WHERE id IN (400, 418, 420, 429, 440)
  AND storebat_family IN ('elevenlabs', 'lovable', 'manus', 'openrouter', 'runway')
  AND archived_at IS NULL
  AND is_active IS NOT 0
  AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = products.id AND v.is_active = 1);

-- ============================================================================
-- 6. AGREGAT HARGA/STOK INDUK, GROUP DIRTY, DAN REVISI KATALOG
-- ============================================================================

UPDATE products
SET
  price = COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price),
  stock = CASE
    WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
    ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
  END,
  updated_at = datetime('now')
WHERE id IN (400, 418, 420, 429, 440, 453, 454, 455, 456, 457, 51995, 51998)
  AND archived_at IS NULL
  AND (
    price IS NOT COALESCE((SELECT MIN(price) FROM product_variants WHERE product_id = products.id AND is_active = 1), price)
    OR stock IS NOT CASE
      WHEN EXISTS (SELECT 1 FROM product_variants WHERE product_id = products.id AND is_active = 1 AND stock = -1) THEN -1
      ELSE COALESCE((SELECT SUM(MAX(stock, 0)) FROM product_variants WHERE product_id = products.id AND is_active = 1), 0)
    END
  );

INSERT INTO product_group_dirty (group_id, version, pending)
SELECT g.id, lower(hex(randomblob(16))), 1
FROM product_groups g
WHERE (
  lower(g.name) = lower('AI API Key (Claude, GPT & DeepSeek)')
  OR g.id IN (27, 40)
)
  AND NOT EXISTS (SELECT 1 FROM product_group_dirty d WHERE d.group_id = g.id AND d.pending = 1)
ON CONFLICT(group_id) DO UPDATE SET version = excluded.version, pending = 1;

INSERT INTO store_settings (key, value, updated_at)
VALUES ('catalog_revision_market', '0184-mirai-unified-catalog-20261205', datetime('now'))
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE store_settings.value != excluded.value;
