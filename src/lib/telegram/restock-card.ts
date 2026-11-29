// src/lib/telegram/restock-card.ts — Kartu restok DM Telegram (N6, keputusan
// owner 29 Nov 2026, gaya TUNVN/StoreBat). Modul murni (tanpa D1): teks kartu,
// tombol, jam senyap dan id kampanye deterministik. Deteksi + antrean ada di
// `restock-card-detector.ts`; pengiriman lewat infrastruktur siaran
// (`src/lib/broadcasts/sender.ts`).

import type { InlineKeyboardMarkup } from "@/lib/telegram/types";
import type { DisplayCurrency } from "@/lib/i18n/locale";
import { idrToUsdCents, type FxSnapshot } from "@/lib/payments/fx";
import { formatUsdCents } from "@/lib/i18n/format";
import { appLogoHtml } from "@/lib/telegram/app-logo-emoji";
import { escapeHtml, formatRupiah } from "@/lib/telegram/messages/format";

export type RestockCardLocale = "id" | "en";

export type RestockCardInput = {
  productName: string;
  variantLabel?: string | null;
  price: number;
  added: number;
  total: number;
  locale: RestockCardLocale;
  /** Snapshot kurs USD/IDR segar dari `loadCurrentFxSnapshot`; dipakai saat `locale === "en"`. */
  fx?: FxSnapshot | null;
};

/**
 * Format harga kartu restok mengikuti aturan bahasa→mata uang bot
 * (`render-prefs.ts`: ID selalu IDR; EN memakai USD bila kurs segar tersedia,
 * fallback jujur ke IDR bila kurs hilang/basi/gagal konversi).
 */
export function restockCardPrice(
  price: number,
  locale: RestockCardLocale,
  fx?: FxSnapshot | null,
): { text: string; currency: DisplayCurrency } {
  const raw = Number(price);
  const amount = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (locale === "en" && fx) {
    try {
      return { text: formatUsdCents(idrToUsdCents(amount, fx), "en"), currency: "USD" };
    } catch { /* fallback ke IDR jujur */ }
  }
  return { text: formatRupiah(amount), currency: "IDR" };
}

const NAME_MAX = 120;

function clip(text: string, max: number): string {
  const value = text.trim();
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatCount(value: number, locale: RestockCardLocale): string {
  return Math.max(0, Math.floor(value)).toLocaleString(locale === "en" ? "en-US" : "id-ID");
}

/** "Produk — Varian"; varian kosong/sama dengan nama produk cukup nama produk. */
export function restockCardTitle(productName: string, variantLabel?: string | null): string {
  const name = clip(String(productName ?? ""), NAME_MAX) || "Produk";
  const label = clip(String(variantLabel ?? ""), NAME_MAX);
  if (!label || label.toLowerCase() === name.toLowerCase()) return name;
  return `${name} — ${label}`;
}

export function restockCardHtml(input: RestockCardInput): string {
  const en = input.locale === "en";
  const logo = appLogoHtml(input.productName, "✅");
  const title = escapeHtml(restockCardTitle(input.productName, input.variantLabel));
  const added = formatCount(input.added, input.locale);
  const total = formatCount(input.total, input.locale);
  const price = restockCardPrice(input.price, input.locale, input.fx).text;
  return en
    ? [
        "🔔 <b>NEW STOCK ADDED!</b>",
        `${logo} <b>${title}</b>`,
        `💰 Price: ${price}`,
        `➕ Added: +${added} stock`,
        `📊 Total available: ${total}`,
      ].join("\n")
    : [
        "🔔 <b>RESTOK!</b>",
        `${logo} <b>${title}</b>`,
        `💰 Harga: ${price}`,
        `➕ Ditambah: +${added} stok`,
        `📊 Total tersedia: ${total}`,
      ].join("\n");
}

/**
 * Tombol beli langsung ke varian: `var:<id>` = `cb.variant(id)` di keyboards.ts
 * (alur yang sama dengan katalog bot). Ditulis literal agar sender siaran tidak
 * memuat keyboards.ts; kesetaraannya dikunci test.
 */
export function restockCardKeyboard(variantId: number, locale: RestockCardLocale): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[
      { text: locale === "en" ? "🛒 Buy now" : "🛒 Beli sekarang", callback_data: `var:${variantId}`, style: "success" },
    ]],
  };
}

/** 22.00–07.00 WIB: kirim senyap (`disable_notification`), tidak ditahan. */
export function isRestockQuietHours(now = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(now));
  return hour >= 22 || hour < 7;
}

/**
 * Id kampanye UUID-v4-berbentuk yang deterministik per (varian, awal jendela,
 * locale): tick ganda/ulang tidak pernah membuat kampanye kedua. Wajib lolos
 * regex `UUID` antrean siaran (mcp-worker + route internal).
 */
export async function restockCampaignId(variantId: number, windowStart: string, locale: RestockCardLocale): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`restock-card:${variantId}:${windowStart}:${locale}`),
  ));
  const hex = Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
