// src/lib/telegram/messages/channel-welcome.ts — Welcome untuk pembeli yang
// bergabung ke channel AXVARA (draf owner 28 Nov 2026).
//
// - Varian "dm": dikirim pribadi ke orang yang meminta bergabung (sapaan nama).
// - Varian "pin": satu posting di channel, tanpa nama dan tanpa tombol Menu Bot.
// Emoji standar dihias menjadi emoji animasi oleh pipeline custom emoji di DM.
import type { Locale } from "@/lib/i18n/locale";
import { SITE, WA_GROUP_HREF } from "@/lib/site";
import type { InlineKeyboardMarkup } from "../types";
import { cb, TG_SUPPORT_URL } from "../keyboards";
import { escapeHtml, truncate } from "./format";

const SEP = "━━━━━━━━━━━━━━━━";

export type ChannelWelcomeVariant = "dm" | "pin";

export function channelWelcomeMessage(params: {
  variant: ChannelWelcomeVariant;
  locale?: Locale;
  firstName?: string | null;
  channelUsername?: string;
  whatsappGroupUrl?: string;
}): string {
  const en = params.locale === "en";
  const channel = escapeHtml(`@${(params.channelUsername ?? "axvaratech").replace(/^@/, "")}`);
  const waUrl = escapeHtml(params.whatsappGroupUrl || WA_GROUP_HREF);
  const name = escapeHtml(truncate(String(params.firstName ?? "").trim(), 40));
  const greeting = params.variant === "dm"
    ? (en ? `👋 <b>Hi${name ? `, ${name}` : ""}! Welcome to AXVARA</b> ✨` : `👋 <b>Halo${name ? `, ${name}` : ""}! Selamat datang di AXVARA</b> ✨`)
    : (en ? "👋 <b>Hi, welcome to AXVARA</b> ✨" : "👋 <b>Halo, selamat datang di AXVARA</b> ✨");
  const lines = en
    ? [
        greeting,
        "Your gateway to premium tools, social media growth and game top ups — with warranty, automatic 24/7.",
        SEP,
        "⚡ Delivered automatically after payment",
        "🛡 Warranty according to the terms",
        "💳 QRIS, VA, e-wallet, crypto",
        "💯 Complete, easy, affordable, trusted",
        SEP,
        `📢 Daily restocks & promos on ${channel}`,
        `📱 Also join the <a href="${waUrl}">AXVARA WhatsApp group</a>`,
        "",
        "📌 <b>Important before ordering</b>",
        "› Read the product details, terms and activation steps of each variant",
        "› Keep your invoice/order code for warranty claims",
        "› Need help? Contact the admin anytime",
        "",
        "🛒 Ready to shop? Tap a button below 👇",
      ]
    : [
        greeting,
        "Gerbang semua tools premium, optimasi medsos, dan top up games — bergaransi, otomatis 24/7.",
        SEP,
        "⚡ Kirim otomatis setelah bayar",
        "🛡 Bergaransi sesuai ketentuan",
        "💳 QRIS, VA, e-wallet, crypto",
        "💯 Lengkap, mudah, murah, terpercaya",
        SEP,
        `📢 Info restok & promo harian di channel ${channel}`,
        `📱 Gabung juga <a href="${waUrl}">grup WhatsApp AXVARA</a>`,
        "",
        "📌 <b>Penting sebelum order</b>",
        "› Baca detail produk, S&amp;K, dan cara aktivasi di tiap varian",
        "› Simpan invoice/kode pesanan untuk klaim garansi",
        "› Butuh bantuan? Hubungi admin, jangan ragu",
        "",
        "🛒 Mau langsung belanja? Ketuk tombol di bawah 👇",
      ];
  return lines.join("\n");
}

/**
 * DM: Katalog + Menu Bot memakai callback bot; pin (channel): semua tombol URL
 * karena callback dari posting channel tidak membuka chat bot.
 */
export function channelWelcomeKeyboard(params: { variant: ChannelWelcomeVariant; locale?: Locale; botUsername?: string }): InlineKeyboardMarkup {
  const en = params.locale === "en";
  const bot = (params.botUsername ?? "Axvara_bot").replace(/^@/, "");
  const catalog = en ? "🛍 Catalog" : "🛍 Katalog";
  const website = "🌐 Website";
  const admin = "💬 Admin";
  if (params.variant === "pin") {
    return {
      inline_keyboard: [
        [{ text: catalog, url: `https://t.me/${bot}` }, { text: website, url: SITE.webUrl }],
        [{ text: admin, url: TG_SUPPORT_URL }],
      ],
    };
  }
  return {
    inline_keyboard: [
      [{ text: catalog, callback_data: cb.catalog(), style: "success" }, { text: website, url: SITE.webUrl }],
      [{ text: admin, url: TG_SUPPORT_URL }, { text: en ? "🏠 Bot Menu" : "🏠 Menu Bot", callback_data: cb.home() }],
    ],
  };
}
