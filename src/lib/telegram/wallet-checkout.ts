import { execRun, getD1, isD1Mode, queryFirst, StockReservationError, WalletInsufficientFundsError } from "@/lib/db";
import { createDatabaseAccess } from "@/lib/db-access";
import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { activeBuyerSqlCondition } from "@/lib/buyer-account/store";
import { checkoutSubjects, consumeCheckoutSlot } from "@/lib/checkout-guard";
import { notifyPaymentMaintenance } from "@/lib/telegram/payment-maintenance";
import { answerCallbackQuery, safeEditOrSend } from "@/lib/telegram/api";
import {
  gamesPaidKeyboard,
  minimalMenuKeyboard,
  otherMethodsEntryKeyboard,
  paidOrderStatusKeyboard,
  pediaPaidKeyboard,
  type Payq1OfferSource,
} from "@/lib/telegram/keyboards";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { paymentMethodNoticeMessage } from "@/lib/telegram/messages/purchase";
import { outOfStockMessage } from "@/lib/telegram/messages/status";
import { tgCtxFor } from "@/lib/telegram/render-prefs";
import {
  PAYQ1_CALLBACK_MAX_BYTES,
  payq1Expired,
  readPayq1State,
  type Payq1State,
} from "@/lib/telegram/payment-quote";
import { orderLinesFromSource, sanitizeCustomerName } from "@/lib/telegram/payment-create";
import { createChannelOrderAtomic } from "@/lib/commerce";
import { createGamesTelegramOrderAtomic } from "@/lib/telegram/games-checkout";
import { createPediaTelegramOrderAtomic } from "@/lib/telegram/pedia-checkout";
import { readCheckoutEmail } from "@/lib/telegram/checkout-email";
import { generateOrderCode } from "@/lib/security";
import { schedulePaidFulfillment } from "@/lib/payments/paid-fulfillment";
import { notifyTelegramPaidAdmin } from "@/lib/telegram/order-notifications";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import { walletAmount } from "@/lib/i18n/wallet";
import type { Locale } from "@/lib/i18n/locale";

export type TelegramOfferWalletView =
  | { status: "unlinked" }
  | { status: "insufficient"; balance: number }
  | { status: "ready"; balance: number };

export type LinkedTelegramBuyerWallet = {
  buyerId: string;
  shopping: number;
  email: string | null;
  name: string | null;
};

export async function readLinkedTelegramBuyerWallet(
  telegramUserId: string,
): Promise<LinkedTelegramBuyerWallet | null> {
  if (!isBuyerAccountEnabled() || !isD1Mode()) return null;
  const d1 = getD1();
  if (!d1) return null;
  try {
    const row = (await d1
      .prepare(
        `SELECT a.buyer_id,
                b.email,
                b.name,
                COALESCE((SELECT balance_after FROM wallet_ledger
                  WHERE wallet_account_id=a.id AND wallet_kind='shopping'
                  ORDER BY id DESC LIMIT 1), 0) AS shopping
           FROM wallet_accounts a
           JOIN buyer_users b ON b.id=a.buyer_id AND ${activeBuyerSqlCondition("b")}
          WHERE a.telegram_user_id=? AND a.buyer_id IS NOT NULL
          LIMIT 1`,
      )
      .bind(telegramUserId)
      .first()) as {
      buyer_id?: string | null;
      email?: string | null;
      name?: string | null;
      shopping?: number | null;
    } | null;
    if (!row?.buyer_id) return null;
    const shopping = Number(row.shopping ?? 0);
    if (!Number.isSafeInteger(shopping) || shopping < 0) return null;
    return {
      buyerId: String(row.buyer_id),
      shopping,
      email: typeof row.email === "string" && row.email.trim() ? row.email.trim() : null,
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : null,
    };
  } catch {
    return null;
  }
}

export async function buildTelegramOfferWalletView(
  telegramUserId: string,
  idrSubtotal: number,
): Promise<TelegramOfferWalletView | undefined> {
  if (!isBuyerAccountEnabled() || !isD1Mode()) return undefined;
  const linked = await readLinkedTelegramBuyerWallet(telegramUserId);
  if (!linked) return { status: "unlinked" };
  if (linked.shopping < idrSubtotal) {
    return { status: "insufficient", balance: linked.shopping };
  }
  return { status: "ready", balance: linked.shopping };
}

export function parsePayWalletCallback(
  data: string,
): { nonce: string; op: "link" | "low" | "pay" | "confirm" } | null {
  const match = /^pmw:([0-9a-f]{16}):(link|low|pay|confirm)$/.exec(data);
  if (!match || match[0] !== data) return null;
  if (new TextEncoder().encode(data).length > PAYQ1_CALLBACK_MAX_BYTES) return null;
  return { nonce: match[1], op: match[2] as "link" | "low" | "pay" | "confirm" };
}

async function offerSourceForKeyboard(source: Payq1State["source"]): Promise<Payq1OfferSource> {
  if (source.kind === "games") {
    const { gameCallbackRef } = await import("./handlers/games");
    return {
      kind: "games",
      productId: source.productId,
      slug: await gameCallbackRef(source.slug),
    };
  }
  return source;
}

async function hasDeactivatedLinkedAccount(telegramUserId: string): Promise<boolean> {
  if (!isBuyerAccountEnabled() || !isD1Mode()) return false;
  const d1 = getD1();
  if (!d1) return false;
  try {
    const row = (await d1
      .prepare(
        `SELECT a.buyer_id, b.id AS active_buyer_id
           FROM wallet_accounts a
           LEFT JOIN buyer_users b ON b.id=a.buyer_id AND ${activeBuyerSqlCondition("b")}
          WHERE a.telegram_user_id=?
          LIMIT 1`,
      )
      .bind(telegramUserId)
      .first()) as { buyer_id?: string | null; active_buyer_id?: string | null } | null;
    return Boolean(row?.buyer_id && !row.active_buyer_id);
  } catch {
    return false;
  }
}

async function clearPayq1Exact(userId: string, raw: string): Promise<void> {
  await execRun(
    `UPDATE telegram_users SET pending_action=NULL, updated_at=datetime('now') WHERE user_id=? AND pending_action=?`,
    userId,
    raw,
  ).catch(() => undefined);
}

function paidReceiptText(params: {
  code: string;
  subtotal: number;
  remainingBalance: number;
  locale: Locale;
  kind: "single" | "games" | "pedia";
}): string {
  const en = params.locale === "en";
  const rp = (n: number) => walletAmount(Math.max(0, n), params.locale);
  const progress =
    params.kind === "games"
      ? en
        ? "Your game top-up is now being processed automatically."
        : "Top up game kamu sedang diproses otomatis."
      : params.kind === "pedia"
        ? en
          ? "Your social media order is now queued for automatic processing."
          : "Pesanan sosmed kamu masuk antrean proses otomatis."
        : en
          ? "Your order is confirmed and being delivered automatically."
          : "Pesanan kamu sudah terkonfirmasi dan sedang diproses otomatis.";
  return en
    ? [
        `✅ <b>Paid with AXVARA Balance</b>`,
        ``,
        `Order   : <code>${escapeHtml(params.code)}</code>`,
        `Total   : <b>${rp(params.subtotal)}</b> (zero fee)`,
        `Balance : ${rp(params.remainingBalance)}`,
        ``,
        progress,
      ].join("\n")
    : [
        `✅ <b>Pembayaran Saldo AXVARA Berhasil</b>`,
        ``,
        `Pesanan : <code>${escapeHtml(params.code)}</code>`,
        `Total   : <b>${rp(params.subtotal)}</b> (tanpa biaya admin)`,
        `Sisa    : ${rp(params.remainingBalance)}`,
        ``,
        progress,
      ].join("\n");
}

async function markWalletPaidNotifications(orderCode: string, sendAdmin: boolean): Promise<void> {
  await execRun(
    `UPDATE orders SET telegram_paid_notified_at=datetime('now'), updated_at=datetime('now')
       WHERE code=? AND telegram_paid_notified_at IS NULL`,
    orderCode,
  ).catch(() => undefined);
  if (sendAdmin) {
    await notifyTelegramPaidAdmin(orderCode).catch(() => undefined);
  }
}

async function executeWalletPayment(params: {
  chatId: number;
  messageId: number;
  from: { id: number; first_name: string; username?: string };
  state: Payq1State;
  raw: string;
  locale: Locale;
  linked: LinkedTelegramBuyerWallet;
}): Promise<void> {
  const { chatId, messageId, from, state, raw, locale, linked } = params;
  const en = locale === "en";
  const ownerId = String(from.id);
  const idempotencyKey = `tgw:${ownerId}:${state.nonce}`;
  const rp = (n: number) => walletAmount(Math.max(0, n), locale);
  const kbSource = await offerSourceForKeyboard(state.source);

  const failOffer = async (text: string) => {
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: "HTML",
      reply_markup: otherMethodsEntryKeyboard({ locale, source: kbSource, tag: state.tag }),
    });
  };

  const db = createDatabaseAccess();
  const subjects = await checkoutSubjects({
    ip: `tg:${ownerId}`,
    wa: "",
    email: linked.email ?? state.contact.email ?? "",
  });
  const slot = await consumeCheckoutSlot(db, subjects, idempotencyKey);
  if (!slot.allowed) {
    await failOffer(
      slot.reason === "unavailable"
        ? en
          ? "Checkout is temporarily busy. Please try again in a moment."
          : "Layanan checkout sedang sibuk. Silakan coba sesaat lagi."
        : en
          ? "Too many new order attempts in a short time. Please wait a few minutes and try again."
          : "Terlalu banyak pembuatan pesanan dalam waktu singkat. Tunggu beberapa menit lalu coba lagi.",
    );
    return;
  }

  if (state.source.kind === "games") {
    const code = generateOrderCode().replace(/^AXV-/, "AXG-");
    const created = await createGamesTelegramOrderAtomic({
      orderCode: code,
      idempotencyKey,
      source: state.source,
      expectedSubtotal: state.idrSubtotal,
      expectedTag: state.tag,
      locale,
      ownerUserId: ownerId,
      chatId: String(chatId),
      customerName: linked.name || sanitizeCustomerName(from.first_name),
      paymentMethod: "wallet",
      paymentAccount: "Saldo Belanja",
      orderWindowMinutes: 15,
      buyerUserId: linked.buyerId,
      payWithWalletBuyerId: linked.buyerId,
    });
    if (!created.ok) {
      if (created.reason === "insufficient_funds") {
        await failOffer(
          en
            ? "Insufficient Shopping Balance. Top up your balance or choose another payment method."
            : "Saldo Belanja tidak mencukupi. Isi saldo terlebih dahulu atau pilih metode lain.",
        );
        return;
      }
      if (created.reason === "duplicate_active_order") {
        await failOffer(
          en
            ? "This game ID still has an order in progress. Wait for it to finish before ordering again."
            : "ID game ini masih memiliki pesanan yang diproses. Tunggu selesai terlebih dahulu.",
        );
        return;
      }
      if (created.reason === "pending_order_exists") {
        await failOffer(
          en
            ? "You still have an unpaid pending order. Finish or cancel it first."
            : "Kamu masih punya pesanan pending yang belum dibayar. Selesaikan atau batalkan dulu.",
        );
        return;
      }
      await failOffer(paymentMethodNoticeMessage("catalog_changed", { locale }));
      return;
    }

    await clearPayq1Exact(ownerId, raw);
    const after = await readLinkedTelegramBuyerWallet(ownerId);
    const sentReceipt = await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: paidReceiptText({
        code: created.code,
        subtotal: created.subtotal,
        remainingBalance: after?.shopping ?? Math.max(0, linked.shopping - created.subtotal),
        locale,
        kind: "games",
      }),
      parse_mode: "HTML",
      reply_markup: gamesPaidKeyboard(created.code, { locale }),
    });
    if (sentReceipt.ok) {
      await markWalletPaidNotifications(created.code, !created.isExisting);
    } else if (!created.isExisting) {
      await notifyTelegramPaidAdmin(created.code).catch(() => undefined);
    }
    if (!created.isExisting) {
      await schedulePaidFulfillment(created.code, "games", "wallet").catch(() => undefined);
      trackFunnelEvent({
        stage: "order",
        orderKind: "games",
        productId: state.source.productId,
        productSlug: state.source.slug,
        variantId: state.source.skVariantId,
        subtotal: created.subtotal,
        quantity: 1,
        locale,
        method: "wallet",
      });
    }
    return;
  }

  if (state.source.kind === "pedia") {
    const code = generateOrderCode().replace(/^AXV-/, "AXP-");
    const created = await createPediaTelegramOrderAtomic({
      orderCode: code,
      idempotencyKey,
      source: state.source,
      expectedSubtotal: state.idrSubtotal,
      expectedTag: state.tag,
      locale,
      ownerUserId: ownerId,
      chatId: String(chatId),
      customerName: linked.name || sanitizeCustomerName(from.first_name),
      paymentMethod: "wallet",
      paymentAccount: "Saldo Belanja",
      orderWindowMinutes: 60,
      buyerUserId: linked.buyerId,
      payWithWalletBuyerId: linked.buyerId,
    });
    if (!created.ok) {
      if (created.reason === "insufficient_funds") {
        await failOffer(
          en
            ? "Insufficient Shopping Balance. Top up your balance or choose another payment method."
            : "Saldo Belanja tidak mencukupi. Isi saldo terlebih dahulu atau pilih metode lain.",
        );
        return;
      }
      if (created.reason === "duplicate_active_order") {
        await failOffer(
          en
            ? "This link still has an order in progress. Wait for it to finish before ordering again."
            : "Link ini masih memiliki pesanan yang diproses. Tunggu selesai terlebih dahulu.",
        );
        return;
      }
      if (created.reason === "pending_order_exists") {
        await failOffer(
          en
            ? "You still have an unpaid pending order. Finish or cancel it first."
            : "Kamu masih punya pesanan pending yang belum dibayar. Selesaikan atau batalkan dulu.",
        );
        return;
      }
      await failOffer(paymentMethodNoticeMessage("catalog_changed", { locale }));
      return;
    }

    await clearPayq1Exact(ownerId, raw);
    const after = await readLinkedTelegramBuyerWallet(ownerId);
    const sentReceipt = await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: paidReceiptText({
        code: created.code,
        subtotal: created.subtotal,
        remainingBalance: after?.shopping ?? Math.max(0, linked.shopping - created.subtotal),
        locale,
        kind: "pedia",
      }),
      parse_mode: "HTML",
      reply_markup: pediaPaidKeyboard(created.code, { locale }),
    });
    if (sentReceipt.ok) {
      await markWalletPaidNotifications(created.code, !created.isExisting);
    } else if (!created.isExisting) {
      await notifyTelegramPaidAdmin(created.code).catch(() => undefined);
    }
    if (!created.isExisting) {
      await schedulePaidFulfillment(created.code, "pedia", "wallet").catch(() => undefined);
      trackFunnelEvent({
        stage: "order",
        orderKind: "pedia",
        productId: state.source.productId,
        variantId: state.source.tierId,
        subtotal: created.subtotal,
        quantity: state.source.qty,
        locale,
        method: "wallet",
      });
    }
    return;
  }

  // Market single-item product
  const { resolveCurrentPayq1Lines } = await import("./handlers/payment-lines");
  const resolved = await resolveCurrentPayq1Lines(ownerId, state).catch(() => null);
  if (!resolved || !resolved.ok) {
    const reason = resolved?.reason ?? "catalog_read_failed";
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text:
        reason === "stock"
          ? outOfStockMessage({ locale })
          : paymentMethodNoticeMessage("catalog_changed", { locale }),
      parse_mode: "HTML",
      reply_markup:
        reason === "stock"
          ? minimalMenuKeyboard({ locale })
          : otherMethodsEntryKeyboard({ locale, source: kbSource, tag: state.tag }),
    });
    return;
  }

  const checkedEmail = await readCheckoutEmail(ownerId, resolved.cartLinesForEmail).catch(() => null);
  const buyerEmail = state.contact.email || checkedEmail?.email || linked.email || null;
  if (checkedEmail?.required && !buyerEmail) {
    await failOffer(paymentMethodNoticeMessage("contact_needed", { locale }));
    return;
  }

  const built = orderLinesFromSource(state, resolved.cartLines);
  if (!built) {
    await failOffer(paymentMethodNoticeMessage("catalog_changed", { locale }));
    return;
  }

  const existing = await queryFirst(
    `SELECT code, subtotal, order_kind, status, payment_status, buyer_user_id
       FROM orders
      WHERE quote_id=? AND COALESCE(order_kind,'apps')!='wallet_topup'`,
    idempotencyKey,
  ).catch(() => null);
  if (existing) {
    if (
      String(existing.status ?? "") !== "lunas" ||
      String(existing.payment_status ?? "") !== "paid" ||
      String(existing.buyer_user_id ?? "") !== linked.buyerId
    ) {
      await failOffer(paymentMethodNoticeMessage("create_failed", { locale }));
      return;
    }
    await clearPayq1Exact(ownerId, raw);
    const after = await readLinkedTelegramBuyerWallet(ownerId);
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: paidReceiptText({
        code: String(existing.code),
        subtotal: Number(existing.subtotal ?? built.subtotal),
        remainingBalance: after?.shopping ?? linked.shopping,
        locale,
        kind: "single",
      }),
      parse_mode: "HTML",
      reply_markup: paidOrderStatusKeyboard(String(existing.code), { locale }),
    });
    return;
  }

  const orderCode = generateOrderCode();
  try {
    const created = await createChannelOrderAtomic({
      orderCode,
      idempotencyKey,
      lines: built.lines,
      items: built.items,
      variantSnapshot: built.variantSnapshot,
      subtotal: built.subtotal,
      locale,
      primaryVariantId: built.primaryVariantId,
      customerName: linked.name || sanitizeCustomerName(from.first_name),
      customerEmail: buyerEmail,
      salesChannel: "telegram",
      telegramChatId: String(chatId),
      telegramUserId: ownerId,
      paymentMethod: "wallet",
      paymentAccount: "Saldo Belanja",
      fulfillmentStatus: "queued",
      buyerUserId: linked.buyerId,
      payWithWalletBuyerId: linked.buyerId,
    });

    await clearPayq1Exact(ownerId, raw);
    if (state.source.pvFlowId || state.source.customFlowId) {
      const { clearPixelverifStash } = await import("./handlers/buyer-input");
      await clearPixelverifStash(ownerId).catch(() => undefined);
    }
    const after = await readLinkedTelegramBuyerWallet(ownerId);
    const sentReceipt = await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: paidReceiptText({
        code: created.code,
        subtotal: created.subtotal,
        remainingBalance: after?.shopping ?? Math.max(0, linked.shopping - created.subtotal),
        locale,
        kind: "single",
      }),
      parse_mode: "HTML",
      reply_markup: paidOrderStatusKeyboard(created.code, { locale }),
    });
    if (sentReceipt.ok) {
      await markWalletPaidNotifications(created.code, !created.isExisting);
    } else if (!created.isExisting) {
      await notifyTelegramPaidAdmin(created.code).catch(() => undefined);
    }
    if (!created.isExisting) {
      await schedulePaidFulfillment(created.code, "apps", "wallet").catch(() => undefined);
      trackFunnelEvent({
        stage: "order",
        method: "wallet",
        subtotal: created.subtotal,
        locale,
        productId: state.source.productId,
        variantId: state.source.variantId,
        quantity: state.source.qty,
      });
    }
  } catch (error) {
    if (error instanceof WalletInsufficientFundsError) {
      await failOffer(
        en
          ? `Insufficient Shopping Balance (${rp(linked.shopping)}). Top up or choose another payment method.`
          : `Saldo Belanja tidak mencukupi (${rp(linked.shopping)}). Isi saldo atau pilih metode lain.`,
      );
      return;
    }
    if (error instanceof StockReservationError) {
      if (error.reason === "pending_order_exists") {
        await failOffer(
          en
            ? "You still have an unpaid pending order. Finish or cancel it first."
            : "Kamu masih punya pesanan pending yang belum dibayar. Selesaikan atau batalkan dulu.",
        );
        return;
      }
      if (error.reason && error.reason !== "stock") {
        await failOffer(paymentMethodNoticeMessage("catalog_changed", { locale }));
        return;
      }
      await safeEditOrSend({
        chat_id: chatId,
        message_id: messageId,
        text: outOfStockMessage({ locale }),
        parse_mode: "HTML",
        reply_markup: minimalMenuKeyboard({ locale }),
      });
      return;
    }
    await failOffer(paymentMethodNoticeMessage("create_failed", { locale }));
  }
}

export async function handlePayWalletAction(
  chatId: number,
  messageId: number,
  data: string,
  from: { id: number; first_name: string; username?: string },
  callbackId?: string,
  chatType?: string,
): Promise<void> {
  const ctx = await tgCtxFor(from.id);
  const locale = ctx.locale;
  const en = locale === "en";
  const answer = async (text?: string, alert = false) => {
    if (callbackId) await answerCallbackQuery(callbackId, text, alert);
  };

  const parsed = parsePayWalletCallback(data);
  if (
    !parsed ||
    (chatType !== undefined && chatType !== "private") ||
    !Number.isSafeInteger(chatId) ||
    chatId <= 0 ||
    chatId !== from.id
  ) {
    await answer();
    return;
  }
  if (!isBuyerAccountEnabled()) {
    await answer(en ? "AXVARA Balance is not available yet." : "Saldo AXVARA belum tersedia.", true);
    return;
  }
  if (await notifyPaymentMaintenance(chatId)) {
    await answer();
    return;
  }

  const stored = await readPayq1State(String(from.id));
  if (!stored || !stored.state || stored.state.nonce !== parsed.nonce || payq1Expired(stored.state)) {
    await answer();
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: paymentMethodNoticeMessage("expired", { locale }),
      parse_mode: "HTML",
      reply_markup: minimalMenuKeyboard({ locale }),
    });
    return;
  }

  const { raw, state } = stored;
  if (state.st !== "quoted") {
    await answer();
    return;
  }

  const ownerId = String(from.id);
  const rp = (n: number) => walletAmount(Math.max(0, n), locale);
  const backRow = [
    {
      text: en ? "◀️ Back to payment" : "◀️ Kembali ke pembayaran",
      callback_data: `pmb:${state.nonce}`,
      style: "primary" as const,
    },
  ];
  const linked = await readLinkedTelegramBuyerWallet(ownerId);

  if (!linked) {
    const deactivated = await hasDeactivatedLinkedAccount(ownerId);
    await answer();
    if (deactivated) {
      await safeEditOrSend({
        chat_id: chatId,
        message_id: messageId,
        text: en
          ? [
              `⚠️ <b>AXVARA Account Inactive</b>`,
              ``,
              `The AXVARA web account linked to this Telegram is no longer active. Please pay directly via QRIS or Crypto below.`,
            ].join("\n")
          : [
              `⚠️ <b>Akun AXVARA Tidak Aktif</b>`,
              ``,
              `Akun web AXVARA yang tertaut ke Telegram ini sudah dihapus atau tidak aktif. Silakan lanjutkan pembayaran lewat QRIS atau Crypto di bawah.`,
            ].join("\n"),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [backRow] },
      });
      return;
    }
  }

  if (parsed.op === "link" || !linked) {
    await answer();
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: en
        ? [
            `🔒 <b>AXVARA Balance</b>`,
            ``,
            `Link your AXVARA account once to pay orders instantly with zero fee. You can still pay now via QRIS or Crypto without linking.`,
          ].join("\n")
        : [
            `🔒 <b>Saldo AXVARA</b>`,
            ``,
            `Hubungkan akun AXVARA sekali saja untuk bayar pesanan instan tanpa biaya admin. Kamu tetap bisa bayar langsung lewat QRIS atau Crypto tanpa menautkan akun.`,
          ].join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: en ? "🔗 Link account" : "🔗 Hubungkan akun", callback_data: "wl:link", style: "success" }],
          backRow,
        ],
      },
    });
    return;
  }

  if (parsed.op === "low" || linked.shopping < state.idrSubtotal) {
    const shortfall = Math.max(0, state.idrSubtotal - linked.shopping);
    await answer();
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: en
        ? [
            `👛 <b>AXVARA Balance</b>`,
            ``,
            `Available : <b>${rp(linked.shopping)}</b>`,
            `Order     : <b>${rp(state.idrSubtotal)}</b>`,
            `Short     : <b>${rp(shortfall)}</b>`,
            ``,
            `Top up your balance or choose QRIS / Crypto to continue right away.`,
          ].join("\n")
        : [
            `👛 <b>Saldo AXVARA</b>`,
            ``,
            `Tersedia  : <b>${rp(linked.shopping)}</b>`,
            `Total     : <b>${rp(state.idrSubtotal)}</b>`,
            `Kurang    : <b>${rp(shortfall)}</b>`,
            ``,
            `Isi saldo dulu atau pilih QRIS / Crypto untuk langsung lanjut bayar.`,
          ].join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [{ text: en ? "➕ Top up balance" : "➕ Isi Saldo", callback_data: "wl:amounts", style: "success" }],
          backRow,
        ],
      },
    });
    return;
  }

  if (parsed.op === "pay") {
    const remaining = Math.max(0, linked.shopping - state.idrSubtotal);
    await answer();
    await safeEditOrSend({
      chat_id: chatId,
      message_id: messageId,
      text: en
        ? [
            `⚡ <b>Confirm AXVARA Balance Payment</b>`,
            ``,
            `Total     : <b>${rp(state.idrSubtotal)}</b>`,
            `Fee       : <b>${rp(0)}</b>`,
            `Balance   : ${rp(linked.shopping)}`,
            `After pay : ${rp(remaining)}`,
            ``,
            `Tap confirm to deduct your balance and process the order immediately.`,
          ].join("\n")
        : [
            `⚡ <b>Konfirmasi Bayar Saldo AXVARA</b>`,
            ``,
            `Total     : <b>${rp(state.idrSubtotal)}</b>`,
            `Biaya     : <b>${rp(0)}</b>`,
            `Saldo     : ${rp(linked.shopping)}`,
            `Sisa      : ${rp(remaining)}`,
            ``,
            `Tekan konfirmasi untuk memotong saldo dan memproses pesanan otomatis.`,
          ].join("\n"),
      parse_mode: "HTML",
      reply_markup: {
        inline_keyboard: [
          [
            {
              text: en ? `✅ Pay ${rp(state.idrSubtotal)} Now` : `✅ Bayar ${rp(state.idrSubtotal)} Sekarang`,
              callback_data: `pmw:${state.nonce}:confirm`,
              style: "success",
            },
          ],
          backRow,
        ],
      },
    });
    return;
  }

  await answer();
  await executeWalletPayment({ chatId, messageId, from, state, raw, locale, linked });
}
