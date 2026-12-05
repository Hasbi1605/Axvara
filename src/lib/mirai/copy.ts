// Curated buyer-facing ID & EN copy for MiraiAPI packages (simplified 2026-12-05).

export type CuratedVariantCopyFields = {
  admin_terms: string;
  admin_terms_en: string;
  admin_activation: string;
  admin_activation_en: string;
};

export type CuratedFamilyCopy = {
  category_id: number;
  description: string;
  description_en: string;
  variants: Record<string, CuratedVariantCopyFields>;
};

const ACTIVATION_ID = [
  "1. Buka axvara.tech/go/mirai-usage lalu tukar kode redeem dari pesanan untuk mendapatkan API Key (sk-...).",
  "2. Di Cursor, Claude Code, Codex, VS Code, atau aplikasi OpenAI-compatible lainnya, atur Base URL ke https://api.miraiapi.com/v1 dan tempel API Key tersebut.",
  "3. Pantau sisa kuota dan masa aktif kapan saja di axvara.tech/go/mirai-usage.",
].join("\n");

const ACTIVATION_EN = [
  "1. Open axvara.tech/go/mirai-usage and redeem your order code to get your API Key (sk-...).",
  "2. In Cursor, Claude Code, Codex, VS Code, or any OpenAI-compatible client, set Base URL to https://api.miraiapi.com/v1 and paste your API Key.",
  "3. Track remaining quota and expiry anytime at axvara.tech/go/mirai-usage.",
].join("\n");

function buildVariantCopy(opts: {
  packId: string;
  packEn: string;
  durationId: string;
  durationEn: string;
  modelsId: string;
  modelsEn: string;
}): CuratedVariantCopyFields {
  return {
    admin_terms: [
      "Detail paket:",
      `- ${opts.packId}.`,
      `- Masa aktif ${opts.durationId} dihitung sejak kode ditukar.`,
      `- Model tersedia: ${opts.modelsId}.`,
      "- Base URL: https://api.miraiapi.com/v1",
      "",
      "Proses & pengiriman:",
      "- Kode redeem dikirim otomatis setelah pembayaran terkonfirmasi; beli jumlah N menghasilkan N kode terpisah.",
      "",
      "Aturan pakai:",
      "- 1 kode berlaku untuk 1 kali redeem (bisa untuk API Key baru atau tambah kuota ke key lama di tipe paket yang sama).",
      "- Kode yang belum ditukar berlaku maksimal 30 hari sejak diterima.",
      "",
      "Garansi:",
      "- Garansi kode valid saat diterima (belum terpakai).",
    ].join("\n"),
    admin_terms_en: [
      "Package details:",
      `- ${opts.packEn}.`,
      `- Valid for ${opts.durationEn} starting when redeemed.`,
      `- Available models: ${opts.modelsEn}.`,
      "- Base URL: https://api.miraiapi.com/v1",
      "",
      "Process & delivery:",
      "- Redeem codes are delivered automatically after payment confirmation; ordering quantity N delivers N separate codes.",
      "",
      "Usage rules:",
      "- Each code can be redeemed once (for a new API Key or to top up an existing key of the same plan type).",
      "- Unredeemed codes stay valid for 30 days from delivery.",
      "",
      "Warranty:",
      "- Covers code validity upon delivery (unused).",
    ].join("\n"),
    admin_activation: ACTIVATION_ID,
    admin_activation_en: ACTIVATION_EN,
  };
}

const MODELS = {
  full: {
    id: "semua model GPT, Claude (Opus, Sonnet, Fable), Gemini Argon, dan SWE-2",
    en: "all GPT and Claude models (Opus, Sonnet, Fable), Gemini Argon, and SWE-2",
  },
  gpt: {
    id: "seluruh seri GPT / Codex (5.6 hingga 6.2) dan SWE-2",
    en: "all GPT / Codex models (5.6 through 6.2) and SWE-2",
  },
  claude: {
    id: "seluruh seri Claude (Opus, Sonnet, Fable) dan SWE-2",
    en: "all Claude models (Opus, Sonnet, Fable) and SWE-2",
  },
  tau: {
    id: "model AI China terbaik (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)",
    en: "top Chinese AI models (DeepSeek V4, Qwen 3.8 Max, Kimi K3, GLM 5.3)",
  },
  claudesub: {
    id: "seluruh seri Claude (Opus 4.6–5.5, Sonnet 5–5.5, dan Fable 5–5.2)",
    en: "all Claude models (Opus 4.6–5.5, Sonnet 5–5.5, and Fable 5–5.2)",
  },
  gptsub: {
    id: "seluruh seri GPT / Codex (5.6, 6, 6.1, dan 6.2)",
    en: "all GPT / Codex models (5.6, 6, 6.1, and 6.2)",
  },
} as const;

export const MIRAI_UNIFIED_DESCRIPTION_ID = [
  "Akses API AI hemat untuk coding dan aplikasi (Cursor, Claude Code, Codex, VS Code, dan klien OpenAI-compatible) dalam satu produk. Pilih paket harian All-in-One (GPT + Claude), AI China (DeepSeek, Qwen, Kimi), atau paket 30 hari khusus Claude / GPT Codex.",
  "- Kompatibel dengan Cursor, Claude Code, Codex, VS Code, dan berbagai klien OpenAI",
  "- Kode redeem dikirim otomatis — tukar langsung menjadi API Key siap pakai",
  "- Masa aktif baru berjalan saat kode ditukar (kode belum dipakai berlaku 30 hari)",
  "- Bisa untuk membuat API Key baru atau menambah kuota ke key lama di tipe paket yang sama",
].join("\n");

export const MIRAI_UNIFIED_DESCRIPTION_EN = [
  "Affordable OpenAI-compatible AI API access for coding and apps (Cursor, Claude Code, Codex, VS Code, and more) in one unified product. Choose daily All-in-One (GPT + Claude), Chinese AI (DeepSeek, Qwen, Kimi), or 30-day Claude / GPT Codex plans.",
  "- Compatible with Cursor, Claude Code, Codex, VS Code, and any OpenAI-compatible client",
  "- Redeem codes delivered automatically — exchange instantly for a ready-to-use API Key",
  "- Validity starts only when redeemed (unredeemed codes stay valid for 30 days)",
  "- Use for a new API Key or top up an existing key of the same plan type",
].join("\n");

export const MIRAI_COPY: Record<string, CuratedFamilyCopy> = {
  full: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-FULL_10M": buildVariantCopy({
        packId: "Paket All Models (GPT + Claude) kuota 10 juta (10M) token",
        packEn: "All Models (GPT + Claude) plan with 10 million (10M) tokens",
        durationId: "1 hari (24 jam)",
        durationEn: "1 day (24 hours)",
        modelsId: MODELS.full.id,
        modelsEn: MODELS.full.en,
      }),
      "MR-FULL_50M": buildVariantCopy({
        packId: "Paket All Models (GPT + Claude) kuota 50 juta (50M) token",
        packEn: "All Models (GPT + Claude) plan with 50 million (50M) tokens",
        durationId: "2 hari (48 jam)",
        durationEn: "2 days (48 hours)",
        modelsId: MODELS.full.id,
        modelsEn: MODELS.full.en,
      }),
      "MR-FULL_100M": buildVariantCopy({
        packId: "Paket All Models (GPT + Claude) kuota 100 juta (100M) token",
        packEn: "All Models (GPT + Claude) plan with 100 million (100M) tokens",
        durationId: "3 hari (72 jam)",
        durationEn: "3 days (72 hours)",
        modelsId: MODELS.full.id,
        modelsEn: MODELS.full.en,
      }),
      "MR-FULL_500M": buildVariantCopy({
        packId: "Paket All Models (GPT + Claude) kuota 500 juta (500M) token",
        packEn: "All Models (GPT + Claude) plan with 500 million (500M) tokens",
        durationId: "6 hari",
        durationEn: "6 days",
        modelsId: MODELS.full.id,
        modelsEn: MODELS.full.en,
      }),
    },
  },
  tau: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-TAU_50M": buildVariantCopy({
        packId: "Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 50 juta (50M) token",
        packEn: "Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 50 million (50M) tokens",
        durationId: "2 hari (48 jam)",
        durationEn: "2 days (48 hours)",
        modelsId: MODELS.tau.id,
        modelsEn: MODELS.tau.en,
      }),
      "MR-TAU_100M": buildVariantCopy({
        packId: "Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 100 juta (100M) token",
        packEn: "Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 100 million (100M) tokens",
        durationId: "4 hari",
        durationEn: "4 days",
        modelsId: MODELS.tau.id,
        modelsEn: MODELS.tau.en,
      }),
      "MR-TAU_500M": buildVariantCopy({
        packId: "Paket AI China (DeepSeek, Qwen, Kimi, GLM) kuota 500 juta (500M) token",
        packEn: "Chinese AI (DeepSeek, Qwen, Kimi, GLM) plan with 500 million (500M) tokens",
        durationId: "7 hari",
        durationEn: "7 days",
        modelsId: MODELS.tau.id,
        modelsEn: MODELS.tau.en,
      }),
    },
  },
  gptsub: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-GPTSUB_100": buildVariantCopy({
        packId: "Paket Bulanan GPT / Codex kuota 100 juta (100M) token",
        packEn: "30-day GPT / Codex plan with 100 million (100M) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.gptsub.id,
        modelsEn: MODELS.gptsub.en,
      }),
      "MR-GPTSUB_500": buildVariantCopy({
        packId: "Paket Bulanan GPT / Codex kuota 500 juta (500M) token",
        packEn: "30-day GPT / Codex plan with 500 million (500M) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.gptsub.id,
        modelsEn: MODELS.gptsub.en,
      }),
      "MR-GPTSUB_1000": buildVariantCopy({
        packId: "Paket Bulanan GPT / Codex kuota 1 miliar (1B) token",
        packEn: "30-day GPT / Codex plan with 1 billion (1B) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.gptsub.id,
        modelsEn: MODELS.gptsub.en,
      }),
    },
  },
  claudesub: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-CLAUDESUB_100": buildVariantCopy({
        packId: "Paket Bulanan Claude kuota 100 juta (100M) token",
        packEn: "30-day Claude plan with 100 million (100M) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.claudesub.id,
        modelsEn: MODELS.claudesub.en,
      }),
      "MR-CLAUDESUB_500": buildVariantCopy({
        packId: "Paket Bulanan Claude kuota 500 juta (500M) token",
        packEn: "30-day Claude plan with 500 million (500M) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.claudesub.id,
        modelsEn: MODELS.claudesub.en,
      }),
      "MR-CLAUDESUB_1000": buildVariantCopy({
        packId: "Paket Bulanan Claude kuota 1 miliar (1B) token",
        packEn: "30-day Claude plan with 1 billion (1B) tokens",
        durationId: "30 hari",
        durationEn: "30 days",
        modelsId: MODELS.claudesub.id,
        modelsEn: MODELS.claudesub.en,
      }),
    },
  },
  gpt: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-GPT_10M": buildVariantCopy({
        packId: "Paket GPT / Codex kuota 10 juta (10M) token",
        packEn: "GPT / Codex plan with 10 million (10M) tokens",
        durationId: "1 hari (24 jam)",
        durationEn: "1 day (24 hours)",
        modelsId: MODELS.gpt.id,
        modelsEn: MODELS.gpt.en,
      }),
      "MR-GPT_50M": buildVariantCopy({
        packId: "Paket GPT / Codex kuota 50 juta (50M) token",
        packEn: "GPT / Codex plan with 50 million (50M) tokens",
        durationId: "2 hari (48 jam)",
        durationEn: "2 days (48 hours)",
        modelsId: MODELS.gpt.id,
        modelsEn: MODELS.gpt.en,
      }),
      "MR-GPT_100M": buildVariantCopy({
        packId: "Paket GPT / Codex kuota 100 juta (100M) token",
        packEn: "GPT / Codex plan with 100 million (100M) tokens",
        durationId: "3 hari (72 jam)",
        durationEn: "3 days (72 hours)",
        modelsId: MODELS.gpt.id,
        modelsEn: MODELS.gpt.en,
      }),
      "MR-GPT_500M": buildVariantCopy({
        packId: "Paket GPT / Codex kuota 500 juta (500M) token",
        packEn: "GPT / Codex plan with 500 million (500M) tokens",
        durationId: "6 hari",
        durationEn: "6 days",
        modelsId: MODELS.gpt.id,
        modelsEn: MODELS.gpt.en,
      }),
    },
  },
  claude: {
    category_id: 1,
    description: MIRAI_UNIFIED_DESCRIPTION_ID,
    description_en: MIRAI_UNIFIED_DESCRIPTION_EN,
    variants: {
      "MR-CLAUDE_10M": buildVariantCopy({
        packId: "Paket Claude kuota 10 juta (10M) token",
        packEn: "Claude plan with 10 million (10M) tokens",
        durationId: "1 hari (24 jam)",
        durationEn: "1 day (24 hours)",
        modelsId: MODELS.claude.id,
        modelsEn: MODELS.claude.en,
      }),
      "MR-CLAUDE_50M": buildVariantCopy({
        packId: "Paket Claude kuota 50 juta (50M) token",
        packEn: "Claude plan with 50 million (50M) tokens",
        durationId: "2 hari (48 jam)",
        durationEn: "2 days (48 hours)",
        modelsId: MODELS.claude.id,
        modelsEn: MODELS.claude.en,
      }),
      "MR-CLAUDE_100M": buildVariantCopy({
        packId: "Paket Claude kuota 100 juta (100M) token",
        packEn: "Claude plan with 100 million (100M) tokens",
        durationId: "3 hari (72 jam)",
        durationEn: "3 days (72 hours)",
        modelsId: MODELS.claude.id,
        modelsEn: MODELS.claude.en,
      }),
      "MR-CLAUDE_500M": buildVariantCopy({
        packId: "Paket Claude kuota 500 juta (500M) token",
        packEn: "Claude plan with 500 million (500M) tokens",
        durationId: "6 hari",
        durationEn: "6 days",
        modelsId: MODELS.claude.id,
        modelsEn: MODELS.claude.en,
      }),
    },
  },
};
