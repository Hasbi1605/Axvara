// src/lib/telegram/handlers/payment-status.ts — R2 provider-aware views.
// Narrow: pending/confirming/paid/manual_review/expired/failed renderers.
// Crypto shows ACTUAL provider payAmount TEXT + explicit network + copyable
// address + deadline (USD product amount separate; unknown itemization never
// zero/sender-gas extra). Gateway link/VA only via consented safe view.
// Actual rail charge currency independent of display locale (saved ORDER
// locale drives copy). Expired/review/unconsented conceal ALL payment
// details; underpaid manual-review never fulfills. No webhook leaks.
import { queryFirst } from "@/lib/db";
import type { DatabaseAccess } from "@/lib/db-access";
import { isFutureIso } from "@/lib/expiry";
import { sendMessage, safeEditOrSend as rawSafeEditOrSend } from "@/lib/telegram/api";
import {
  cb, minimalMenuKeyboard, orderTerminalKeyboard, paidOrderStatusKeyboard, paymentExpiredKeyboard,
  gamesOrderDetailKeyboard, pediaOrderDetailKeyboard,
} from "@/lib/telegram/keyboards";
import { tgCtxFor } from "@/lib/telegram/render-prefs";
import { escapeHtml, truncate } from "@/lib/telegram/messages/format";
import { pendingInvoiceMessage } from "@/lib/telegram/messages/purchase";
import { sendCachedPhoto } from "./shared";
import { orderExpiredMessage } from "@/lib/telegram/messages/status";
import { gamesOrderDetailMessage } from "@/lib/telegram/messages/games";
import { pediaOrderDetailMessage } from "@/lib/telegram/messages/pedia";
import { readTelegramOrderDetail, telegramOrderKindOf } from "@/lib/telegram/order-summary";
import { formatIdr } from "@/lib/i18n/format";
import type { Locale } from "@/lib/i18n/locale";
import { displayCryptoAmount } from "@/lib/payments/crypto-display";

function copyableAddr(address: string): string {
  return `<code>${escapeHtml(truncate(address, 220))}</code>`;
}

function failedView(code: string, locale: Locale): string {
  return locale === "en"
    ? `<b>Payment failed</b>\n<code>${escapeHtml(code)}</code>\nReorder via /katalog.`
    : `<b>Pembayaran gagal</b>\n<code>${escapeHtml(code)}</code>\nOrder ulang di /katalog.`;
}

function reviewView(code: string, locale: Locale): string {
  // Review-sticky: NO payment details, NO consent, NO re-POST entry.
  return locale === "en"
    ? `<b>Under manual review</b>\n<code>${escapeHtml(code)}</code>\nChecking payment — do not pay again.`
    : `<b>Dalam pemeriksaan manual</b>\n<code>${escapeHtml(code)}</code>\nPembayaran dicek — jangan bayar ulang.`;
}

/** R3 delivery outcome of the LAST view message. `live` = an actionable invoice
 * view (crypto details / gateway consent prompt / gateway details); every
 * other view (expired, failed, review, paid) is `terminal` and never counts as
 * an invoice delivery. `ambiguous` = Telegram gave no error_code (timeout/
 * transport): the message MAY have landed, so callers must not blindly resend. */
export type ProviderViewDelivery = { kind: "live" | "terminal" | "none"; ok: boolean; ambiguous: boolean };

type TrackedEdit = Parameters<typeof rawSafeEditOrSend>[0];

/** Provider-aware status render. Returns what the buyer-visible delivery was;
 * a live view acknowledged with ok:true marks the order's invoice delivered
 * (existing orders.telegram_invoice_sent_at marker). `savedOnly` renders from
 * the saved invoice only (no provider GET/claim) — used by the bounded retry. Reads owned order + saved TX only (fresh
 * re-read per view). Direct forged qrenew on crypto/gateway MUST NOT issue
 * QRIS or a new TX — this module never creates. */
export async function showProviderInvoiceStatus(
  chatId: number,
  messageId: number,
  orderCode: string,
  from: { id: number; first_name: string; username?: string },
  opts?: { locale?: Locale; savedOnly?: boolean; database?: DatabaseAccess },
): Promise<ProviderViewDelivery> {
  const track: { last: ProviderViewDelivery } = { last: { kind: "none", ok: false, ambiguous: false } };
  await renderProviderInvoiceStatus(chatId, messageId, orderCode, from, opts, track);
  if (track.last.kind === "live" && track.last.ok) {
    const { markInvoiceSent } = await import("@/lib/telegram/invoice-retry");
    await markInvoiceSent(orderCode.toUpperCase(), opts?.database);
  }
  return track.last;
}

async function renderProviderInvoiceStatus(
  chatId: number,
  messageId: number,
  orderCode: string,
  from: { id: number; first_name: string; username?: string },
  opts: { locale?: Locale; savedOnly?: boolean; database?: DatabaseAccess } | undefined,
  track: { last: ProviderViewDelivery },
): Promise<void> {
  const safeEditOrSend = async (params: TrackedEdit, kind: "live" | "terminal" = "terminal") => {
    const result = await rawSafeEditOrSend(params).catch(() => ({ ok: false }) as { ok: boolean; error_code?: number });
    track.last = { kind, ok: result.ok === true, ambiguous: result.ok !== true && (result as { error_code?: number }).error_code == null };
    return result;
  };
  const locale: Locale = opts?.locale ?? (await tgCtxFor(from.id).catch(() => ({ locale: "id" as Locale }))).locale;
  const order = await (opts?.database?.queryFirst ?? queryFirst)(
    `SELECT o.code, o.order_kind, o.locale, o.status, o.payment_status, o.subtotal, o.items, o.created_at, o.paid_at,
            o.telegram_invoice_sent_at,
            pt.provider, pt.status AS transaction_status, pt.pay_currency, pt.pay_network,
            pt.pay_amount_text, pt.pay_address, pt.price_amount_text, pt.price_currency,
            pt.expires_at, pt.provider_status_text, pt.direct_url, pt.gateway_virtual_account,
            pt.gateway_checkout_url, pt.gateway_label, pt.gateway_estimated_fee, pt.gateway_fee,
            pt.payable_amount, pt.gateway_fee_consent_required, pt.gateway_fee_consented_at,
            pt.provider_payment_id, pt.last_error
     FROM orders o LEFT JOIN payment_transactions pt ON pt.order_code=o.code
     WHERE o.code=? AND o.sales_channel='telegram' AND o.telegram_user_id=? AND COALESCE(o.order_kind,'apps')!='wallet_topup'`,
    orderCode.toUpperCase(), String(from.id),
  ).catch(() => null);
  if (!order) {
    await sendMessage({ chat_id: chatId, text: locale === "en" ? "❌ Order not found." : "❌ Pesanan tidak ditemukan.", parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale }) });
    return;
  }
  const savedLocale: Locale = order.locale === "en" ? "en" : order.locale === "id" ? "id" : locale;
  const code = String(order.code);
  const provider = String(order.provider ?? "");
  const en = savedLocale === "en";
  const orderKind = telegramOrderKindOf(order);
  const orderDetail = await readTelegramOrderDetail(order, savedLocale, opts?.database);
  const productName = orderDetail.summary;
  const gameRef = orderDetail.kind === "games" && orderDetail.gameSlug
    ? await (await import("./games")).gameCallbackRef(orderDetail.gameSlug)
    : undefined;
  const reorderCallback = gameRef
    ? cb.gamesOpen(gameRef)
    : orderDetail.kind === "pedia" && orderDetail.productId && orderDetail.tierId
      ? cb.pediaSelect(orderDetail.productId, orderDetail.tierId)
      : undefined;
  const expired = () => safeEditOrSend({ chat_id: chatId, message_id: messageId,
    text: orderExpiredMessage(code, { locale: savedLocale, productName }), parse_mode: "HTML",
    reply_markup: paymentExpiredKeyboard(order.items, { locale: savedLocale, orderKind, reorderCallback }) });
  if (order.payment_status === "paid" || order.status === "lunas") {
    if (orderDetail.kind === "games") {
      await safeEditOrSend({
        chat_id: chatId,
        message_id: messageId,
        text: gamesOrderDetailMessage({
          orderCode: code,
          gameName: orderDetail.gameName,
          packageName: orderDetail.packageName,
          customerNo: orderDetail.customerNo,
          nickname: orderDetail.customerNickname,
          payableAmount: Number(order.payable_amount ?? order.subtotal),
          paymentStatus: "paid",
          buyerStatus: orderDetail.buyerStatus,
          manualRefundRequired: orderDetail.manualRefundRequired,
          sn: orderDetail.sn,
          locale: savedLocale,
        }),
        parse_mode: "HTML",
        reply_markup: gamesOrderDetailKeyboard({
          orderCode: code,
          paid: true,
          pending: false,
          succeeded: orderDetail.buyerStatus === "success",
          gameSlug: gameRef,
          locale: savedLocale,
        }),
      });
      return;
    }
    if (orderDetail.kind === "pedia") {
      await safeEditOrSend({
        chat_id: chatId,
        message_id: messageId,
        text: pediaOrderDetailMessage({
          orderCode: code,
          productName: orderDetail.productName,
          serviceName: orderDetail.serviceName,
          quantity: orderDetail.quantity,
          target: orderDetail.target,
          payableAmount: Number(order.payable_amount ?? order.subtotal),
          paymentStatus: "paid",
          itemStatus: orderDetail.itemStatus,
          startCount: orderDetail.startCount,
          remains: orderDetail.remains,
          done: orderDetail.done,
          refill: orderDetail.refill,
          locale: savedLocale,
        }),
        parse_mode: "HTML",
        reply_markup: pediaOrderDetailKeyboard({
          orderCode: code,
          paid: true,
          pending: false,
          completed: orderDetail.itemStatus === "completed",
          refillEligible: orderDetail.refill.eligible,
          productId: orderDetail.productId,
          tierId: orderDetail.tierId,
          locale: savedLocale,
        }),
      });
      return;
    }
    const { orderPaidMessage } = await import("@/lib/telegram/messages/status");
    await safeEditOrSend({
      chat_id: chatId, message_id: messageId,
      text: orderPaidMessage(code, "", "manual", { locale: savedLocale }),
      parse_mode: "HTML",
      reply_markup: paidOrderStatusKeyboard(code, { locale: savedLocale }),
    });
    return;
  }
  if (order.status === "dibatalkan") {
    await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
    return;
  }
  const liveOrder = order.status === "pending" && ["pending", "unpaid"].includes(String(order.payment_status));
  const reviewSticky = /manual_review/i.test(String(order.last_error ?? ""));
  if (!liveOrder || reviewSticky) {
    if (reviewSticky) await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
    else await expired();
    return;
  }

  if (provider === "binance_pay") {
    if (!order.transaction_status) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    const { claimBinancePayPollReconcile, reconcileBinancePayOrder } = await import("@/lib/payments/binance-pay");
    const { buildBinancePayPaymentView } = await import("@/lib/payments/payment-view");
    const claimed = opts?.savedOnly ? false : await claimBinancePayPollReconcile(code).catch(() => false);
    if (claimed) {
      await reconcileBinancePayOrder(code).catch(() => null);
    }
    const view = await buildBinancePayPaymentView(code, opts?.database);
    if (!view) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "paid") {
      // Just reconciled to paid during this poll: re-render with savedOnly to display paid view without infinite recursion.
      if (!opts?.savedOnly) {
        await renderProviderInvoiceStatus(chatId, messageId, code, from, { ...opts, savedOnly: true }, track);
        return;
      }
      const { orderPaidMessage } = await import("@/lib/telegram/messages/status");
      await safeEditOrSend({
        chat_id: chatId, message_id: messageId,
        text: orderPaidMessage(code, "", "manual", { locale: savedLocale }),
        parse_mode: "HTML",
        reply_markup: paidOrderStatusKeyboard(code, { locale: savedLocale }),
      });
      return;
    }
    if (view.state === "expired") {
      await expired();
      return;
    }
    if (view.state === "failed") {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "manual_review") {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }

    const payAmount = escapeHtml(String(view.pay_amount_text || order.pay_amount_text || ""));
    const recipientId = escapeHtml(String(view.recipient_id || ""));
    const recipientName = escapeHtml(String(view.recipient_name || "AXVARA"));
    const expStr = escapeHtml(String(view.expires_at || order.expires_at || ""));
    const text = [
      `<b>💛 BINANCE PAY · USDT</b>`,
      `${en ? "Order" : "Pesanan"}: <code>${escapeHtml(code)}</code>`,
      `${en ? "Item" : "Produk"}: ${escapeHtml(truncate(productName, 160))}`,
      ``,
      `<b>Binance ID:</b> <code>${recipientId}</code>`,
      `<b>${en ? "EXACT Amount" : "Nominal PERSIS"}:</b> <code>${payAmount}</code> USDT`,
      `<b>${en ? "Recipient" : "Penerima"}:</b> ${recipientName}`,
      `<i>${en ? "(No memo/note · 0% network fee)" : "(Tanpa memo/catatan · 0% biaya jaringan)"}</i>`,
      ``,
      en
        ? "💡 Transfer the <b>EXACT amount</b> (including 4 decimals) in <b>USDT</b> for automatic verification in 20–60s.\nIf you rounded the decimals, tap <b>Already paid? Enter Order ID</b> below."
        : "💡 Transfer <b>nominal PERSIS</b> (termasuk 4 angka desimal) dalam <b>USDT</b> agar otomatis terdeteksi dalam 20–60 detik.\nJika terlanjur membulatkan nominal, tekan tombol <b>Sudah bayar? Masukkan Order ID</b> di bawah.",
      `⏱ ${en ? "Valid until" : "Berlaku sampai"}: ${expStr}`,
    ].join("\n");

    const replyMarkup = {
      inline_keyboard: [
        [
          { text: en ? "🔄 Check payment" : "🔄 Cek Pembayaran", callback_data: `refresh:${code}` },
          { text: en ? "❌ Cancel" : "❌ Batalkan", callback_data: `cancel:${code}`, style: "danger" as const },
        ],
        [
          {
            text: en ? "🔎 Already paid? Enter Order ID" : "🔎 Sudah bayar? Masukkan Order ID",
            callback_data: `bnpid:${code}`,
            style: "primary" as const,
          },
        ],
      ],
    };

    const isFirstSend = !order.telegram_invoice_sent_at;
    if (isFirstSend && view.qr_image_url && process.env.NODE_ENV === "production") {
      const rawSite = (process.env.SITE_URL ?? "").trim().replace(/\/$/, "");
      const siteOrigin = /^https?:\/\//i.test(rawSite) ? rawSite : "https://axvara.tech";
      const photoRes = await sendCachedPhoto({
        chat_id: chatId,
        photo: `${siteOrigin}${view.qr_image_url}`,
        caption: text,
        parse_mode: "HTML",
        reply_markup: replyMarkup,
      }).catch(() => ({ ok: false as const, error_code: undefined as number | undefined }));
      if (photoRes.ok) {
        track.last = { kind: "live", ok: true, ambiguous: false };
        if (messageId > 0) {
          const { deleteMessage } = await import("@/lib/telegram/api");
          await deleteMessage(chatId, messageId).catch(() => {});
        }
        return;
      }
      if (photoRes.error_code == null) {
        track.last = { kind: "live", ok: false, ambiguous: true };
        return;
      }
    }

    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    }, "live");
    return;
  }

  if (provider === "nowpayments") {
    // Saved flag-off / missing FX: GET recovery still renders from the SAVED
    // invoice row (never newly created here). Missing saved TX => fail-closed.
    if (!order.transaction_status) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    // Refresh: claim CAS + reconcile, then fresh re-read (single claimer).
    const { claimNowpaymentsPollReconcile, reconcileNowpaymentsPayment } = await import("@/lib/payments/nowpayments");
    const { buildNowpaymentsPaymentView } = await import("@/lib/payments/payment-view");
    const claimed = opts?.savedOnly ? false : await claimNowpaymentsPollReconcile(code).catch(() => false);
    if (claimed) {
      await reconcileNowpaymentsPayment(code).catch(() => null);
    }
    const view = await buildNowpaymentsPaymentView(code, opts?.database);
    if (!view) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "expired") {
      await expired();
      return;
    }
    if (view.state === "failed") {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "manual_review") {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    // Label dari katalog kurasi (simbol + jaringan); instruksi: kirim tepat nominal koin di jaringan itu SAJA.
    const symbol = escapeHtml(view.symbol || String(order.pay_currency ?? "").toUpperCase());
    const networkLabel = escapeHtml(view.network_label || String(order.pay_network ?? "").toUpperCase());
    // Tampilan dibulatkan ke atas; pay_amount_text tersimpan/provider tidak berubah.
    const payAmount = escapeHtml(displayCryptoAmount(String(order.pay_amount_text ?? ""), String(view.amount_text ?? "") || null));
    const amountLine = en
      ? `Send exactly <b>${payAmount} ${symbol}</b> on the <b>${networkLabel}</b> network only.`
      : `Kirim tepat <b>${payAmount} ${symbol}</b> lewat jaringan <b>${networkLabel}</b> saja.`;
    const address = String(order.pay_address ?? "");
    const warning = savedLocale === "en"
      ? "Wrong coin/network may lose funds. Gas paid by sender."
      : "Koin/jaringan salah berisiko dana hilang. Gas ditanggung pengirim.";
    const to = address ? copyableAddr(address) : en ? "(preparing — refresh in a moment)" : "(disiapkan — refresh sebentar lagi)";
    const currency = escapeHtml(String(order.price_currency ?? "").toUpperCase());
    const safeAmountText = escapeHtml(String(view.amount_text ?? ""));
    const safeSurchargeText = view.surcharge_amount_text ? escapeHtml(String(view.surcharge_amount_text)) : "";
    const fee = safeSurchargeText && view.surcharge_bps !== null
      ? (en ? ` (incl. crypto service fee US$${safeSurchargeText})` : ` (termasuk biaya layanan crypto US$${safeSurchargeText})`) : "";
    const total = (currency === "USD" ? `US$${safeAmountText}` : `${safeAmountText} ${currency}`) + fee;
    const text = pendingInvoiceMessage({ orderCode: code, productName, total,
      expiresAt: String(order.expires_at ?? ""),
      bullets: [`${amountLine}\n${en ? "To" : "Ke"}: ${to}`, warning] }, { locale: savedLocale });
    await safeEditOrSend({
      chat_id: chatId, message_id: messageId,
      text,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: savedLocale === "en" ? "🔄 Refresh status" : "🔄 Refresh status", callback_data: `refresh:${code}` }]] },
    }, "live");
    return;
  }

  if (provider === "sekalipay_gateway") {
    if (!order.transaction_status) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    const { buildSekalipayGatewayPaymentView, claimSekalipayGatewayPoll } = await import("@/lib/payments/payment-view");
    const claimed = opts?.savedOnly ? false : await claimSekalipayGatewayPoll(code).catch(() => false);
    if (claimed) {
      const { reconcileSekalipayGatewayPayment } = await import("@/lib/payments/sekalipay-gateway");
      await reconcileSekalipayGatewayPayment(code).catch(() => null);
    }
    const view = await buildSekalipayGatewayPaymentView(code, opts?.database);
    if (!view) {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: failedView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "expired") {
      await expired();
      return;
    }
    if (view.state === "manual_review" || view.state === "initializing") {
      await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
      return;
    }
    if (view.state === "fee_consent_required" || !view.payment_link && !view.virtual_account) {
      // Consent view: localized price/estimated fee/actual fee/TOTAL offer in
      // actual IDR; payment link/VA/deeplink HIDDEN until exact consent.
      const total = Number(view.total ?? 0);
      const fee = Number(view.fee ?? view.estimated_fee ?? 0);
      const { payq1ConsentTag } = await import("./payment-consent");
      const invoiceId = String(order.provider_payment_id ?? "");
      const tag = await payq1ConsentTag(code, String(from.id), invoiceId, total);
      const label = escapeHtml(truncate(String(view.label ?? "Gateway"), 80));
      const text = savedLocale === "en"
        ? `<b>Confirm gateway fee</b>\n\n<code>${escapeHtml(code)}</code>\n\n${label}\nSubtotal: ${formatIdr(Number(view.subtotal ?? 0), savedLocale)}\nEstimated fee: ${formatIdr(Number(view.estimated_fee ?? fee), savedLocale)}\nActual fee: ${formatIdr(fee, savedLocale)}\n<b>Total: ${formatIdr(total, savedLocale)}</b>`
        : `<b>Konfirmasi biaya gateway</b>\n\n<code>${escapeHtml(code)}</code>\n\n${label}\nSubtotal: ${formatIdr(Number(view.subtotal ?? 0), savedLocale)}\nEstimasi biaya: ${formatIdr(Number(view.estimated_fee ?? fee), savedLocale)}\nBiaya aktual: ${formatIdr(fee, savedLocale)}\n<b>Total: ${formatIdr(total, savedLocale)}</b>`;
      if (!tag || !invoiceId || !Number.isSafeInteger(total) || total <= 0) {
        await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
        return;
      }
      await safeEditOrSend({
        chat_id: chatId, message_id: messageId,
        text,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: savedLocale === "en" ? "✅ Confirm total" : "✅ Konfirmasi total", callback_data: `gconsent:${code}:${total}:${tag}` }]] },
      }, "live");
      return;
    }
    const label = escapeHtml(truncate(String(view.label ?? "Gateway"), 80));
    const text = pendingInvoiceMessage({ orderCode: code, productName,
      total: formatIdr(Number(view.total ?? 0), savedLocale), expiresAt: String(view.expires_at ?? ""),
      bullets: [label] }, { locale: savedLocale });
    const buttons: { text: string; url?: string; callback_data?: string }[] = [];
    if (view.payment_link) buttons.push({ text: savedLocale === "en" ? "Open payment page" : "Buka halaman bayar", url: String(view.payment_link) });
    if (view.virtual_account) buttons.push({ text: `VA ${escapeHtml(String(view.virtual_account)).slice(0, 24)}`, callback_data: `noop:${code}` });
    await safeEditOrSend({
      chat_id: chatId, message_id: messageId,
      text,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [buttons.length ? buttons : [{ text: savedLocale === "en" ? "🔄 Refresh status" : "🔄 Refresh status", callback_data: `refresh:${code}` }], [{ text: savedLocale === "en" ? "🔄 Refresh status" : "🔄 Refresh status", callback_data: `refresh:${code}` }]] },
    }, "live");
    return;
  }

  // Unknown provider => fail closed, never QRIS fallback.
  await safeEditOrSend({ chat_id: chatId, message_id: messageId, text: reviewView(code, savedLocale), parse_mode: "HTML", reply_markup: orderTerminalKeyboard({ locale: savedLocale }) });
}

export async function handleRefreshProviderStatus(
  chatId: number, orderCode: string, from: { id: number; first_name: string; username?: string },
): Promise<void> {
  const normalized = String(orderCode || "").toUpperCase();
  const owned = await queryFirst(
    `SELECT code FROM orders WHERE code=? AND sales_channel='telegram' AND telegram_user_id=? AND COALESCE(order_kind,'apps')!='wallet_topup'`,
    normalized, String(from.id),
  ).catch(() => null);
  if (!owned) {
    const ownerLocale: Locale = (await tgCtxFor(from.id).catch(() => ({ locale: "id" as Locale }))).locale;
    await sendMessage({ chat_id: chatId, text: ownerLocale === "en" ? "❌ This order is not yours." : "❌ Pesanan ini bukan milikmu.", parse_mode: "HTML" });
    return;
  }
  await showProviderInvoiceStatus(chatId, 0, normalized, from);
}

export function isProviderRail(order: { payment_method?: unknown } | null): boolean {
  const method = String(order?.payment_method ?? "");
  return method.startsWith("sekalipay_gateway:") || method.startsWith("nowpayments:") || method === "binance_pay";
}

void isFutureIso;
void 0;
