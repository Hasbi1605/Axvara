// src/lib/telegram/handlers/binance-pay-verify.ts — Fallback verifikasi Order ID Binance Pay di Bot Telegram.
// Mendukung pesanan Market/Games/Pedia (`bnpid:<code>`) dan Top-Up Wallet (`wlbnpid:<code>`).
// Memakai CAS exact pada telegram_users.pending_action agar tidak menimpa anchor `payq1:..."st":"creating"`.
import { execRun, queryFirst } from "@/lib/db";
import { createDatabaseAccess } from "@/lib/db-access";
import { sendMessage, safeEditOrSend } from "@/lib/telegram/api";
import { minimalMenuKeyboard } from "@/lib/telegram/keyboards";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { tgCtxFor } from "@/lib/telegram/render-prefs";
import { verifyBinancePayByOrderId } from "@/lib/payments/binance-pay";
import { verifyTelegramWalletTopupBinanceOrderId } from "@/lib/wallet/topups";
import type { Locale } from "@/lib/i18n/locale";

const PENDING_RE = /^(bnpid|wlbnpid):(AX[VGP]-\d{8}-[A-Z0-9]{8})$/;

function binanceVerifyErrorText(status: string, locale: Locale, extra?: { received?: string; minimum?: string }): string {
  const en = locale === "en";
  switch (status) {
    case "invalid_order_id":
      return en
        ? "❌ Invalid Binance Order ID format.\n\nCopy the 18-digit Order ID from your Binance Pay transfer receipt and send it again."
        : "❌ Format Order ID Binance tidak valid.\n\nSalin Order ID (18 digit) dari struk transfer Binance Pay lalu kirim ulang.";
    case "already_used":
      return en
        ? "❌ This Binance Order ID has already been used for another order."
        : "❌ Order ID Binance ini sudah pernah dipakai untuk transaksi lain.";
    case "underpaid":
      return en
        ? `❌ Transfer amount (${escapeHtml(extra?.received ?? "?")} USDT) is below the required minimum (${escapeHtml(extra?.minimum ?? "?")} USDT). Contact admin if you need help.`
        : `❌ Nominal transfer (${escapeHtml(extra?.received ?? "?")} USDT) lebih kecil dari total minimum (${escapeHtml(extra?.minimum ?? "?")} USDT). Hubungi admin bila perlu bantuan.`;
    case "not_found":
      return en
        ? "⏳ Order ID not found in recent incoming USDT transfers yet.\n\nMake sure the transfer is completed in <b>USDT</b>, wait a few seconds, then reply again with the Order ID."
        : "⏳ Order ID belum ditemukan pada transfer USDT masuk.\n\nPastikan transfer sudah selesai dalam mata uang <b>USDT</b>, tunggu beberapa detik, lalu kirim ulang Order ID-nya.";
    case "expired":
      return en
        ? "⏰ This invoice has expired. Please do not send funds again and create a new order."
        : "⏰ Tagihan ini sudah kedaluwarsa. Jangan kirim dana lagi; silakan buat pesanan baru.";
    case "manual_review":
      return en
        ? "🔎 This payment is under manual review. Please contact admin with your order code and Binance Order ID."
        : "🔎 Pembayaran ini sedang dalam pemeriksaan manual. Hubungi admin dengan kode pesanan dan Order ID Binance kamu.";
    case "rate_limited":
      return en
        ? "⏳ Please wait a few seconds before checking again."
        : "⏳ Tunggu beberapa detik sebelum mengecek ulang.";
    default:
      return en
        ? "⚠️ Verification service is temporarily busy. Please reply with your Order ID again shortly."
        : "⚠️ Layanan verifikasi sedang sibuk. Kirim ulang Order ID beberapa saat lagi.";
  }
}

export async function promptBinancePayOrderId(
  chatId: number,
  messageId: number,
  rawOrderCode: string,
  from: { id: number; first_name: string; username?: string },
  kind: "order" | "wallet",
  localeOverride?: Locale,
): Promise<void> {
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) return;
  const code = String(rawOrderCode || "").trim().toUpperCase();
  const locale: Locale = localeOverride ?? (await tgCtxFor(from.id).catch(() => ({ locale: "id" as Locale }))).locale;
  const en = locale === "en";

  const row = await queryFirst(
    kind === "wallet"
      ? `SELECT o.code, o.status, o.payment_status, o.created_at, pt.provider, pt.last_error
           FROM wallet_accounts a
           JOIN wallet_topups w ON w.wallet_account_id=a.id
           JOIN orders o ON o.code=w.order_code
           LEFT JOIN payment_transactions pt ON pt.order_code=o.code
          WHERE a.telegram_user_id=? AND o.code=? AND o.order_kind='wallet_topup' LIMIT 1`
      : `SELECT o.code, o.status, o.payment_status, o.created_at, pt.provider, pt.last_error
           FROM orders o LEFT JOIN payment_transactions pt ON pt.order_code=o.code
          WHERE o.code=? AND o.sales_channel='telegram' AND o.telegram_user_id=? AND COALESCE(o.order_kind,'apps')!='wallet_topup' LIMIT 1`,
    ...(kind === "wallet" ? [String(from.id), code] : [code, String(from.id)]),
  ).catch(() => null);

  if (!row || String(row.provider ?? "") !== "binance_pay") {
    await sendMessage({
      chat_id: chatId,
      text: en ? "❌ Binance Pay invoice not found." : "❌ Tagihan Binance Pay tidak ditemukan.",
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale }),
    });
    return;
  }
  if (String(row.payment_status) === "paid" || String(row.status) === "lunas") {
    await sendMessage({
      chat_id: chatId,
      text: en ? `✅ Order <code>${escapeHtml(code)}</code> is already paid.` : `✅ Pesanan <code>${escapeHtml(code)}</code> sudah lunas.`,
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale }),
    });
    return;
  }
  if (row.last_error) {
    await sendMessage({
      chat_id: chatId,
      text: en
        ? `⏳ Payment for <code>${escapeHtml(code)}</code> is already under manual admin review. Please wait — do not transfer again.`
        : `⏳ Pembayaran <code>${escapeHtml(code)}</code> sudah masuk pemeriksaan manual admin. Mohon tunggu dan jangan transfer ulang.`,
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale }),
    });
    return;
  }
  const createdRaw = String(row.created_at ?? "");
  const createdMs = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(createdRaw) ? `${createdRaw.replace(" ", "T")}Z` : createdRaw);
  const withinLateWindow =
    String(row.status) === "kadaluarsa" &&
    Number.isFinite(createdMs) &&
    Date.now() <= createdMs + 24 * 60 * 60_000;
  if (String(row.status) !== "pending" && !withinLateWindow) {
    await sendMessage({
      chat_id: chatId,
      text: en ? "⏰ This invoice is no longer active." : "⏰ Tagihan ini sudah tidak aktif.",
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale }),
    });
    return;
  }

  const nextAction = `${kind === "wallet" ? "wlbnpid" : "bnpid"}:${code}`;
  const updated = await execRun(
    `UPDATE telegram_users SET pending_action=?, updated_at=datetime('now')
     WHERE user_id=? AND (pending_action IS NULL OR pending_action NOT LIKE 'payq1:%"st":"creating"%')`,
    nextAction,
    String(from.id),
  ).catch(() => ({ changes: 0 }));

  if ((updated.changes ?? 0) < 1) {
    await sendMessage({
      chat_id: chatId,
      text: en
        ? "⏳ Another checkout action is currently in progress. Please try again shortly."
        : "⏳ Ada proses checkout lain yang sedang berjalan. Coba lagi sebentar.",
      parse_mode: "HTML",
    });
    return;
  }

  const cancelCb = kind === "wallet" ? `wl:bnpid_cancel:${code}` : `bnpid_cancel:${code}`;
  const text = en
    ? [
        `🔎 <b>Verify Binance Pay Order ID</b>`,
        `Invoice: <code>${escapeHtml(code)}</code>`,
        ``,
        `Reply to this chat with your <b>Binance Pay Order ID</b> (18 digits shown on your Binance Pay transfer receipt).`,
        ``,
        `<i>Make sure your transfer was sent in USDT.</i>`,
      ].join("\n")
    : [
        `🔎 <b>Verifikasi Order ID Binance Pay</b>`,
        `Tagihan: <code>${escapeHtml(code)}</code>`,
        ``,
        `Balas chat ini dengan <b>Order ID Binance Pay</b> (18 digit yang tertera di struk transfer Binance Pay kamu).`,
        ``,
        `<i>Pastikan transfer dilakukan dalam mata uang USDT.</i>`,
      ].join("\n");

  await sendMessage({
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: en ? "◀️ Cancel" : "◀️ Batal", callback_data: cancelCb }]],
    },
  });
  void messageId;
}

export async function cancelBinancePayOrderIdPrompt(
  chatId: number,
  messageId: number,
  rawOrderCode: string,
  from: { id: number; first_name: string; username?: string },
  kind: "order" | "wallet",
  localeOverride?: Locale,
): Promise<void> {
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) return;
  const code = String(rawOrderCode || "").trim().toUpperCase();
  const locale: Locale = localeOverride ?? (await tgCtxFor(from.id).catch(() => ({ locale: "id" as Locale }))).locale;
  const en = locale === "en";
  const expectedAction = `${kind === "wallet" ? "wlbnpid" : "bnpid"}:${code}`;
  await execRun(
    `UPDATE telegram_users SET pending_action=NULL, updated_at=datetime('now') WHERE user_id=? AND pending_action=?`,
    String(from.id),
    expectedAction,
  ).catch(() => undefined);

  await safeEditOrSend({
    chat_id: chatId,
    message_id: messageId,
    text: en
      ? `Cancelled Order ID entry for <code>${escapeHtml(code)}</code>.`
      : `Input Order ID untuk <code>${escapeHtml(code)}</code> dibatalkan.`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: en ? "🔄 Check status" : "🔄 Cek status",
            callback_data: kind === "wallet" ? `wl:refresh:${code}` : `refresh:${code}`,
          },
        ],
      ],
    },
  });
}

export async function handleBinancePayOrderIdInput(
  text: string,
  chatId: number,
  from: { id: number; first_name: string; username?: string },
): Promise<boolean> {
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) return false;
  const row = await queryFirst(
    `SELECT pending_action FROM telegram_users WHERE user_id=?`,
    String(from.id),
  ).catch(() => null);
  const rawAction = row?.pending_action == null ? "" : String(row.pending_action);
  const match = PENDING_RE.exec(rawAction);
  if (!match) return false;

  const isWallet = match[1] === "wlbnpid";
  const orderCode = match[2];
  const locale: Locale = (await tgCtxFor(from.id).catch(() => ({ locale: "id" as Locale }))).locale;
  const en = locale === "en";

  const clearPending = async () => {
    await execRun(
      `UPDATE telegram_users SET pending_action=NULL, updated_at=datetime('now') WHERE user_id=? AND pending_action=?`,
      String(from.id),
      rawAction,
    ).catch(() => undefined);
  };

  let verifyResult: Awaited<ReturnType<typeof verifyBinancePayByOrderId>>;
  if (isWallet) {
    const db = createDatabaseAccess();
    const out = await verifyTelegramWalletTopupBinanceOrderId(
      db,
      { kind: "telegram", id: String(from.id), chatId: String(chatId) },
      orderCode,
      text.trim(),
    ).catch(() => ({ result: { ok: false as const, status: "unavailable" as const }, bill: null }));
    verifyResult = out.result;
  } else {
    const owned = await queryFirst(
      `SELECT code FROM orders WHERE code=? AND sales_channel='telegram' AND telegram_user_id=? AND COALESCE(order_kind,'apps')!='wallet_topup'`,
      orderCode,
      String(from.id),
    ).catch(() => null);
    if (!owned) {
      await clearPending();
      await sendMessage({
        chat_id: chatId,
        text: en ? "❌ Order not found." : "❌ Pesanan tidak ditemukan.",
        parse_mode: "HTML",
        reply_markup: minimalMenuKeyboard({ locale }),
      });
      return true;
    }
    verifyResult = await verifyBinancePayByOrderId(orderCode, text.trim()).catch(() => ({
      ok: false as const,
      status: "unavailable" as const,
    }));
  }

  if (verifyResult.ok) {
    await clearPending();
    if (isWallet) {
      await sendMessage({
        chat_id: chatId,
        text: en
          ? `✅ <b>Binance Pay Verified!</b>\nTop-up <code>${escapeHtml(orderCode)}</code> is confirmed and credited to your Shopping Balance.`
          : `✅ <b>Pembayaran Binance Pay Terverifikasi!</b>\nIsi saldo <code>${escapeHtml(orderCode)}</code> telah masuk ke Saldo Belanja kamu.`,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "👛 Wallet", callback_data: "wl:home" }]] },
      });
      return true;
    }
    const { showProviderInvoiceStatus } = await import("./payment-status");
    await showProviderInvoiceStatus(chatId, 0, orderCode, from, { locale });
    return true;
  }

  const terminal = ["expired", "manual_review", "order_not_found"].includes(verifyResult.status);
  if (terminal) await clearPending();

  const errText = binanceVerifyErrorText(
    verifyResult.status,
    locale,
    { received: verifyResult.received, minimum: verifyResult.minimum },
  );
  const cancelCb = isWallet ? `wl:bnpid_cancel:${orderCode}` : `bnpid_cancel:${orderCode}`;
  await sendMessage({
    chat_id: chatId,
    text: errText,
    parse_mode: "HTML",
    reply_markup: terminal
      ? minimalMenuKeyboard({ locale })
      : { inline_keyboard: [[{ text: en ? "◀️ Cancel" : "◀️ Batal", callback_data: cancelCb }]] },
  });
  return true;
}
