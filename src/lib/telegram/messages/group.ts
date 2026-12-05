// src/lib/telegram/messages/group.ts — Copy keamanan grup (issue #5).
//
// MENGAPA dipisah: pesan-pesan ini adalah KONTROL KEAMANAN — memastikan
// kredensial/checkout tidak pernah bocor ke chat grup dan mengarahkan pembeli
// ke chat pribadi. Mengisolasinya menegaskan bahwa teks ini bagian dari
// batas kepercayaan, bukan sekadar UX. Pemindahan murni — teks identik.

import { escapeHtml } from "./format";

/**
 * Deep-link to continue a purchase in the bot's private chat. Group chats
 * must never carry checkout state: invoices, QR codes, and credentials are
 * private-only. `botUsername` is the bot's username without '@'.
 */
export function privateChatDeepLink(botUsername: string, payload = "beli"): string {
  const clean = botUsername.replace(/^@/, "");
  return `https://t.me/${encodeURIComponent(clean)}?start=${encodeURIComponent(payload)}`;
}

export function groupCheckoutRedirectMessage(botUsername: string, opts?: { locale?: "id" | "en" }): string {
  const href = escapeHtml(privateChatDeepLink(botUsername));
  if (opts?.locale === "en") {
    return [
      "<b>Continue in the private chat</b>",
      "",
      "For your security, purchases and payments are only handled in a private chat with the bot.",
      "",
      `<a href="${href}">Open the bot's private chat</a>, tap <b>START</b>, then pick a product in /katalog.`,
      "",
      "Product credentials are never sent to groups.",
    ].join("\n");
  }
  return [
    "<b>Lanjut di chat pribadi</b>",
    "",
    "Demi keamanan, pembelian dan pembayaran hanya dilayani di chat pribadi dengan bot.",
    "",
    `<a href="${href}">Buka chat pribadi bot</a>, tekan <b>START</b>, lalu pilih produk di /katalog.`,
    "",
    "Kredensial produk tidak pernah dikirim ke grup.",
  ].join("\n");
}
