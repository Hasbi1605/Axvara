// src/lib/telegram/handlers/payment-contact.ts — R2 contact stage (CAS).
// Narrow: gateway-only phone collection into payq1 contact.phone via CAS.
// No payphone overwrite, no draft discard, no order writes. Crypto never
// reaches here (email-only rules). Phone bounded + validated.
import { execRun } from "@/lib/db";
import { isValidWaNumber } from "@/lib/order-contact";
import { sendMessage } from "@/lib/telegram/api";
import { minimalMenuKeyboard } from "@/lib/telegram/keyboards";
import { tgCtxFor } from "@/lib/telegram/render-prefs";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { paymentMethodNoticeMessage } from "@/lib/telegram/messages/purchase";
import type { Payq1State } from "@/lib/telegram/payment-quote";
import type { Locale } from "@/lib/i18n/locale";

export function isValidContactPhone(raw: string): boolean {
  // Kanonis = validator checkout web: WA internasional E.164 semua negara (+62/+60/…) atau lokal ID 08….
  return isValidWaNumber(raw);
}

export async function requestPayq1Contact(
  chatId: number,
  messageId: number,
  from: { id: number; first_name: string; username?: string },
  locale: Locale,
  currentRaw: string,
  current: Payq1State,
  email: string,
): Promise<void> {
  if (current.st !== "quoted") return;
  const next: Payq1State = {
    ...current,
    st: "contact",
    contact: { email, phone: null },
  };
  const nextRaw = `payq1:${JSON.stringify(next)}`;
  await execRun(
    `UPDATE telegram_users SET pending_action=?, updated_at=datetime('now') WHERE user_id=? AND pending_action=?`,
    nextRaw, String(from.id), currentRaw,
  ).catch(() => ({ changes: 0 }));
  const ctx = await tgCtxFor(from.id).catch(() => ({ locale }));
  await sendMessage({
    chat_id: chatId,
    text: locale === "en"
      ? `Reply with an active WhatsApp number (international format e.g. <code>+60123456789</code> / <code>+6281234567890</code> or <code>081234567890</code>). Email: <code>${escapeHtml(email)}</code>.`
      : `Balas nomor WhatsApp aktif (format internasional mis. <code>+6281234567890</code> / <code>+60123456789</code> atau <code>081234567890</code>). Email: <code>${escapeHtml(email)}</code>.`,
    parse_mode: "HTML",
  });
  void messageId;
  void ctx;
}

export async function handlePayq1PhoneInput(
  text: string,
  chatId: number,
  from: { id: number; first_name: string; username?: string },
): Promise<boolean> {
  const { readPayq1State } = await import("@/lib/telegram/payment-quote");
  const stored = await readPayq1State(String(from.id)).catch(() => null);
  if (!stored?.state || stored.state.st !== "contact") return false;
  const phone = text.trim();
  const ctx = await tgCtxFor(from.id);
  if (!isValidContactPhone(phone)) {
    await sendMessage({
      chat_id: chatId,
      text: ctx.locale === "en"
        ? "Invalid number format. Reply with an international WhatsApp number (e.g. +60… / +62…) or 08…, or type /batal to cancel."
        : "Format nomor tidak valid. Balas dengan nomor WhatsApp internasional (mis. +62… / +60…) atau 08…, atau ketik /batal untuk batal.",
      parse_mode: "HTML",
    });
    return true;
  }
  const next: Payq1State = {
    ...stored.state,
    contact: { email: stored.state.contact.email, phone },
  };
  const nextRaw = `payq1:${JSON.stringify(next)}`;
  const claimed = await execRun(
    `UPDATE telegram_users SET pending_action=?, updated_at=datetime('now') WHERE user_id=? AND pending_action=?`,
    nextRaw, String(from.id), stored.raw,
  ).catch(() => ({ changes: 0 }));
  if ((claimed.changes ?? 0) < 1) {
    await sendMessage({
      chat_id: chatId,
      text: paymentMethodNoticeMessage("not_ready", { locale: ctx.locale }),
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale: ctx.locale }),
    });
    return true;
  }
  await sendMessage({
    chat_id: chatId,
    text: ctx.locale === "en"
      ? "Number saved. Tap Continue to pay."
      : "Nomor tersimpan. Tekan Lanjut untuk bayar.",
    parse_mode: "HTML",
  });
  return true;
}
