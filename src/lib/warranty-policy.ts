// src/lib/warranty-policy.ts — Canonical warranty policy for all channels
// Single source of truth. Telegram and WhatsApp formatters produce
// channel-appropriate markup from the same content.
import type { Locale } from "@/lib/i18n/locale";

export const warrantyTerms = {
  intro: "AXVARA adalah third-party store, BUKAN official store dan tidak terafiliasi dengan brand manapun.",
  priceNote: "Harga di sini jauh lebih murah, tapi tidak ada garansi 100% permanen. Jika pihak official mengubah sistem/kebijakan, produk bisa terdampak kapan saja.",
  warrantyNote: "Garansi AXVARA tetap ada, tapi bervariasi: 1×24 Jam s/d 30 Hari tergantung produk yang kamu pilih. Beda garansi = beda harga.",
  advice: "Pilih produk sesuai kemampuan & kebutuhan garansimu. DYOR, DWYOR.",
  consent: "Lanjut membeli = kamu PAHAM & SETUJU ketentuan ini. Terima kasih 🙏",
};

export const marketRefundNotice = {
  id: "Refund garansi dihitung dari nilai masa aktif yang belum terpakai saat laporan yang memenuhi syarat diterima.",
  en: "Warranty refunds are based on the unused time when an eligible report is received.",
} as const;

export const marketWarrantyClaim = {
  eligibility: "pengajuan garansi hanya untuk produk bergaransi",
  requirements: [
    "Mengirimkan invoice atau bukti pemesanan.",
    "Mengirimkan screenshot kendala yang terjadi.",
  ],
  notes: [
    "Proses garansi 1–3 hari tergantung antrean, stok akun pengganti, atau gangguan dari pihak terkait.",
    "Jika setelah maksimal 3 hari gangguan masih terjadi, kami akan memberikan solusi refund uang.",
    marketRefundNotice.id,
  ],
  closing: "Terima kasih atas kesabarannya!",
} as const;

/** Buyer-facing EN copy for the Market order panel (ID remains canonical). */
export const marketWarrantyClaimEn = {
  eligibility: "warranty claims are only available for products with warranty",
  requirements: [
    "Send the invoice or order proof.",
    "Send a screenshot of the issue.",
  ],
  notes: [
    "Warranty processing takes 1–3 days depending on the queue, replacement account stock, or issues from the provider.",
    "If the issue persists after a maximum of 3 days, we will offer a refund.",
    marketRefundNotice.en,
  ],
  closing: "Thank you for your patience!",
} as const;

export const warrantyClaimRules = [
  {
    title: "Garansi berupa penggantian / perbaikan.",
    detail: `${marketWarrantyClaim.notes[1]} ${marketRefundNotice.id}`,
  },
  {
    title: "Wajib sertakan invoice atau bukti pemesanan dan screenshot kendala.",
    detail: "Tanpa bukti = klaim ditolak.",
  },
  {
    title: "Klaim hanya selama masa garansi aktif sesuai deskripsi produk,",
    detail: "terhitung sejak produk dikirim.",
  },
  {
    title: "Garansi HANGUS jika:",
    detail: "password/email diganti tanpa izin, login banyak device/IP bersamaan, melanggar aturan pakai di deskripsi, akun suspend karena pelanggaran user, atau order sudah confirm selesai.",
  },
  {
    title: marketWarrantyClaim.notes[0],
    detail: "Harap antre.",
  },
  {
    title: "Satu order = satu kali klaim,",
    detail: "kecuali produk 30 hari (maks 2–3× ganti, lihat deskripsi).",
  },
];

/** Buyer-facing EN copy of `warrantyClaimRules` (same six rules, same limits). */
export const warrantyClaimRulesEn = [
  {
    title: "Warranty is provided as a replacement / repair.",
    detail: `${marketWarrantyClaimEn.notes[1]} ${marketRefundNotice.en}`,
  },
  {
    title: "You must include the invoice or order proof and a screenshot of the issue.",
    detail: "No proof = claim rejected.",
  },
  {
    title: "Claims are only valid during the active warranty period stated in the product description,",
    detail: "counted from the time the product was delivered.",
  },
  {
    title: "Warranty is VOID if:",
    detail: "the password/email is changed without permission, multiple devices/IPs log in at the same time, the usage rules in the description are violated, the account is suspended because of a user violation, or the order has already been confirmed as completed.",
  },
  {
    title: marketWarrantyClaimEn.notes[0],
    detail: "Please wait in the queue.",
  },
  {
    title: "One order = one claim,",
    detail: "except 30-day products (max 2–3 replacements, see the description).",
  },
];

// ---- Telegram HTML formatter ----

export function formatWarrantyTelegram(locale: Locale = "id"): string {
  return [formatWarrantyTermsTelegram(locale), "", formatWarrantyClaimsTelegram(locale)].join("\n");
}

export function formatWarrantyTermsTelegram(locale: Locale = "id"): string {
  if (locale === "en") {
    return [
      "📜 <b>AXVARA TERMS — READ BEFORE BUYING</b>",
      "━━━━━━━━━━━━━━━━━━━━━",
      "",
      `AXVARA is a <b>third-party store, NOT an official store</b>, and is not affiliated with any brand.`,
      "",
      `Prices here are much cheaper, but there is <b>no 100% permanent warranty.</b> If the official party changes its system/policy, the product may be affected at any time.`,
      "",
      `AXVARA warranty <b>still applies, but varies: 1×24 hours to 30 days</b> depending on the product you choose. Different warranty = different price.`,
      "",
      `Choose a product that fits your needs &amp; warranty expectations. <b>DYOR, DWYOR.</b>`,
      "",
      `By continuing to buy = you <b>UNDERSTAND &amp; AGREE</b> to these terms. Thank you 🙏`,
    ].join("\n");
  }
  return [
    "📜 <b>KETENTUAN AXVARA — WAJIB BACA SEBELUM BELI</b>",
    "━━━━━━━━━━━━━━━━━━━━━",
    "",
    `AXVARA adalah <b>third-party store, BUKAN official store</b> dan tidak terafiliasi dengan brand manapun.`,
    "",
    `Harga di sini jauh lebih murah, tapi <b>tidak ada garansi 100% permanen.</b> Jika pihak official mengubah sistem/kebijakan, produk bisa terdampak kapan saja.`,
    "",
    `Garansi AXVARA <b>tetap ada, tapi bervariasi: 1×24 Jam s/d 30 Hari</b> tergantung produk yang kamu pilih. Beda garansi = beda harga.`,
    "",
    `Pilih produk sesuai kemampuan &amp; kebutuhan garansimu. <b>DYOR, DWYOR.</b>`,
    "",
    `Lanjut membeli = kamu <b>PAHAM &amp; SETUJU</b> ketentuan ini. Terima kasih 🙏`,
  ].join("\n");
}

export function formatWarrantyClaimsTelegram(locale: Locale = "id"): string {
  const en = locale === "en";
  const rules = en ? warrantyClaimRulesEn : warrantyClaimRules;
  const lines = [
    en ? "🛡 <b>WARRANTY CLAIM TERMS</b>" : "🛡 <b>SYARAT KLAIM GARANSI</b>",
    "━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];
  const emojis = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣"];
  rules.forEach((rule, i) => {
    const bold = en ? rule.title.includes("VOID") : rule.title.includes("BUKAN") || rule.title.includes("HANGUS");
    lines.push(`${emojis[i]} ${bold ? `<b>${rule.title}</b>` : rule.title} ${rule.detail}`);
    if (i < rules.length - 1) lines.push("");
  });
  return lines.join("\n");
}

// ---- WhatsApp plain text formatter ----

export function formatWarrantyWhatsApp(): string {
  return [formatWarrantyTermsWhatsApp(), "", formatWarrantyClaimsWhatsApp()].join("\n");
}

export function formatWarrantyTermsWhatsApp(): string {
  return [
    "*KETENTUAN AXVARA — WAJIB BACA SEBELUM BELI*",
    "━━━━━━━━━━━━━━━━━━━━━",
    "",
    "AXVARA adalah *third-party store, BUKAN official store* dan tidak terafiliasi dengan brand manapun.",
    "",
    "Harga di sini jauh lebih murah, tapi *tidak ada garansi 100% permanen.* Jika pihak official mengubah sistem/kebijakan, produk bisa terdampak kapan saja.",
    "",
    "Garansi AXVARA *tetap ada, tapi bervariasi: 1×24 Jam s/d 30 Hari* tergantung produk yang kamu pilih. Beda garansi = beda harga.",
    "",
    "Pilih produk sesuai kemampuan & kebutuhan garansimu. *DYOR, DWYOR.*",
    "",
    "Lanjut membeli = kamu *PAHAM & SETUJU* ketentuan ini. Terima kasih 🙏",
  ].join("\n");
}

export function formatWarrantyClaimsWhatsApp(): string {
  const lines = [
    "*SYARAT KLAIM GARANSI*",
    "━━━━━━━━━━━━━━━━━━━━━",
    "",
  ];
  warrantyClaimRules.forEach((rule, i) => {
    const num = `${i + 1}.`;
    const title = rule.title.includes("BUKAN") || rule.title.includes("HANGUS") ? `*${rule.title}*` : rule.title;
    lines.push(`${num} ${title} ${rule.detail}`);
    if (i < warrantyClaimRules.length - 1) lines.push("");
  });
  return lines.join("\n");
}
