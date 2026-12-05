import { notifyPaymentMaintenance } from "@/lib/telegram/payment-maintenance";
// src/lib/telegram/handlers/callback.ts — Router callback + GUARD KEAMANAN.
//
// MENGAPA dipisah: handleCallback adalah SATU-SATUNYA pintu masuk callback
// button. Ia memuat kontrol keamanan `ownerBound` (issue #5): sebelum handler
// sensitif apa pun dipanggil (bayar, keranjang, batal, refresh, status,
// wainput, qrenew), guard WAJIB memverifikasi bahwa penekan tombol (from.id)
// adalah pemilik order dan bukan dari chat grup. Karena guard ini berjalan di
// dalam switch SEBELUM setiap case, memindahkan router utuh (bukan memecah per
// case) menjaga jaminan bahwa TIDAK ADA handler yang bisa dicapai tanpa melewati
// guard. Pemindahan murni dari route.ts — set ownerBound, SQL, teks identik.

import { queryFirst, execRun } from "@/lib/db";
import { sendMessage, safeEditOrSend, answerCallbackQuery } from "@/lib/telegram/api";
import {
  homeKeyboard, warrantyKeyboard, orderStatusKeyboard, parseCallback, cancelConfirmationKeyboard,
  languageChooserKeyboard, settingsKeyboard, helpKeyboard, minimalMenuKeyboard,
} from "@/lib/telegram/keyboards";
import {
  helpMessage, warrantyFullMessage, alreadyPendingMessage,
  languageChooserMessage, tgPrefText, settingsMessage, resumePayloadMessage,
} from "@/lib/telegram/messages";
import {
  readTgPreferences, saveTgLocaleChoice, saveTgLocaleOnly, isValidTgLocale,
} from "@/lib/telegram/preferences";
import { tgCtxFor } from "@/lib/telegram/render-prefs";
import { clearPendingAction, replaceWithText, sendTgHome, setPendingActionUnlessCreating, type ScreenSourceMeta } from "./shared";
import {
  handleShowCatalogEdit, handleShowCategoriesEdit, handleShowProducts,
  handleShowProduct, handleShowVariants, handleVariantConfirm, handleShowQty,
  handleShowReview, handleQtyInputPrompt, handleProductTerms,
} from "./catalog";
import {
  handleMyOrders, handleSearchPrompt, handleBuyConfirm, handleConfirmPurchase,
  handleWaInput,
} from "./discovery";
import {
  handleOrderStatus, handleOrderRefresh, handleOrderCancel, handleQrisRenew,
} from "./orders";
import { handlePayWithQris } from "./invoice";
import { checkoutApprovalTag } from "@/lib/telegram/checkout-approval";
import { readCheckoutEmail, checkoutEmailFingerprint } from "@/lib/telegram/checkout-email";
import {
  checkUserChannelMembership,
  forceSubGateKeyboard,
  forceSubGateMessage,
  forceSubNotJoinedAlert,
} from "@/lib/telegram/force-sub";

// Hanya aksi masuk belanja/katalog yang dicek Smart Force-Join (memakai cache D1 6 jam).
// Aksi pasca-bayar (order, cred, refresh, qrenew, cancel, claim, pdrf, wainput),
// pengaturan (lang/settings), dan pembayaran aktif (pm/pgo/pay/epay/qty) tidak pernah diblokir.
const FORCE_SUB_GATED_CALLBACKS = new Set([
  "home", "catalog", "cats", "cat", "prd", "buy", "vars", "var", "search", "reorder",
  "gmh", "gma", "gmg", "gmq", "gmo", "gmr", "gms", "gmt",
  "pdh", "pda", "pdsrc", "pdp", "pdt",
]);

/** Saved Telegram language for this user (read lazily, only on the rare branches that need it). */
async function savedLocaleOf(userId: number): Promise<"id" | "en"> {
  return (await readTgPreferences(String(userId)).catch(() => ({ locale: null as "id" | "en" | null }))).locale === "en" ? "en" : "id";
}

export async function handleCallback(
  data: string,
  chatId: number,
  messageId: number,
  from: { id: number; first_name: string; username?: string; language_code?: string },
  callbackId?: string,
  sourceMeta?: ScreenSourceMeta,
) {
  const { action, params } = parseCallback(data);
  if (action === "wl") {
    const { handleWalletScreen } = await import("./wallet");
    await handleWalletScreen(params,chatId,from,sourceMeta?.chatType,messageId,sourceMeta);
    return;
  }
  const answer = async (text?: string, alert = false) => {
    if (callbackId) await answerCallbackQuery(callbackId, text, alert);
  };

  // Smart Force-Join verification button (`fsub:check`): selalu cek live ke Telegram API.
  if (action === "fsub") {
    if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) {
      await answer();
      return;
    }
    const [check, prefs] = await Promise.all([
      checkUserChannelMembership({ userId: from.id, bypassCache: true }),
      readTgPreferences(String(from.id)),
    ]);
    if (!check.allowed) {
      await answer(forceSubNotJoinedAlert(check.config, prefs.locale), true);
      return;
    }
    await answer(prefs.locale === "en" ? "✅ Verified! Welcome to AXVARA." : "✅ Terverifikasi! Selamat berbelanja.");
    if (!prefs.locale) {
      await replaceWithText({
        chat_id: chatId,
        message_id: messageId,
        text: languageChooserMessage(),
        parse_mode: "HTML",
        reply_markup: languageChooserKeyboard(),
      }, sourceMeta);
      return;
    }
    const { consumeOnboardingPayload } = await import("@/lib/telegram/preferences");
    const payload = await consumeOnboardingPayload(String(from.id));
    if (payload) {
      const prdMatch = /^prd_(\d+)$/i.exec(payload);
      if (prdMatch) {
        await handleShowProduct(chatId, messageId, Number(prdMatch[1]), from, sourceMeta);
        return;
      }
      const { handleExtraStartPayload } = await import("./extras");
      if (await handleExtraStartPayload(payload, chatId, from)) return;
    }
    await sendTgHome({
      chatId,
      firstName: from.first_name,
      locale: prefs.locale,
      userId: from.id,
      replaceMessageId: messageId,
      sourceMeta,
    });
    if (payload) {
      await sendMessage({
        chat_id: chatId,
        text: resumePayloadMessage(prefs.locale, payload),
        parse_mode: "HTML",
      });
    }
    return;
  }

  // Ownership guard (issue #5): callback sensitif order (bayar, batal, refresh,
  // status, wainput, qrenew) hanya boleh dieksekusi pemilik order.
  // from.id adalah identitas penekan tombol terverifikasi Telegram — chat_id
  // grup tidak boleh dipakai untuk mengambil alih order orang lain.
  // R2 note: pm/pgo/gconsent/pmentry handlers each enforce chatId===from.id
  // + owned telegram_user_id before any DB read/write (private only).
  const ownerBound = new Set([
    "pay", "pm", "pmc", "pmb", "pmw", "pgo", "gconsent", "pmentry", "qinput", "epay", "eedit",
    "cancel", "cancelok", "refresh", "order", "cred", "wainput", "qrenew", "myorders", "mo",
    "gmv", "gmu", "gme", "pds", "pdl", "pdn", "pdni", "pdrf", "bnpid", "bnpid_cancel",
  ]);
  if (ownerBound.has(action)) {
    const targetCode = action === "cancel" || action === "cancelok" || action === "refresh" || action === "order" || action === "cred" || action === "wainput" || action === "qrenew" || action === "pdrf" || action === "bnpid" || action === "bnpid_cancel"
      ? String(params[0] || "").toUpperCase()
      : null;
    if (targetCode) {
      const owned = await queryFirst(
        `SELECT code FROM orders WHERE code=? AND telegram_user_id=? AND sales_channel='telegram'`,
        targetCode, String(from.id),
      );
      if (!owned) {
        const ownerLocale = await savedLocaleOf(from.id);
        await sendMessage({
          chat_id: chatId,
          text: ownerLocale === "en"
            ? "❌ This order is not yours. Open the bot's private chat and place your own order."
            : "❌ Pesanan ini bukan milikmu. Buka chat pribadi bot dan buat pesanan sendiri.",
          parse_mode: "HTML",
        });
        return;
      }
    }
    // verifyPrivateChat: callback dari grup untuk aksi sensitif ditolak
    // (grup sudah di-redirect di POST; ini lapis kedua bila pesan lama
    // diteruskan). Chat pribadi selalu lolos (chatId positif = from.id).
    if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) {
      const { SITE } = await import("@/lib/site");
      const { groupCheckoutRedirectMessage } = await import("@/lib/telegram/messages");
      const groupLocale = await savedLocaleOf(from.id);
      await sendMessage({ chat_id: chatId, text: groupCheckoutRedirectMessage(SITE.adminTelegram, { locale: groupLocale }), parse_mode: "HTML" });
      return;
    }
  }

  // Extras router (orders tabs, warranty claim, restock alerts) — CONTRACT.md.
  if (["mo", "claim", "claimstart", "rst"].includes(action)) {
    const { handleExtraCallback } = await import("./extras");
    if (await handleExtraCallback(action, params, chatId, messageId, from)) return;
  }
  // Legacy currency picker callback: currency now follows language, so open
  // the language screen with a one-line notice without clearing pending state.
  if (action === "curmenu") {
    if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) return;
    const menuPrefs = await readTgPreferences(String(from.id));
    if (!menuPrefs.locale) {
      await safeEditOrSend({
        chat_id: chatId, message_id: messageId,
        text: languageChooserMessage(),
        parse_mode: "HTML",
        reply_markup: languageChooserKeyboard(),
      });
      return;
    }
    await safeEditOrSend({
      chat_id: chatId, message_id: messageId,
      text: settingsMessage(menuPrefs.locale, null, { currencyNote: true }),
      parse_mode: "HTML",
      reply_markup: settingsKeyboard(menuPrefs.locale),
    });
    return;
  }
  // Preference callbacks answer exactly once here; route skips pre-answer.
  // TG2a: home is answered in the SAVED locale after a language change.
  // NOTE: `params` is preserved for order-bound cases below; pm:/pgo: do not
  // consume legacy ephemeral params (frozen payq1 binds everything).
  if (action === "lang" || action === "cur") {
    if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) {
      await answer();
      return;
    }
    if (action === "lang") {
      const want = String(params[0] || "").toLowerCase();
      if (!isValidTgLocale(want)) {
        await answer(tgPrefText("id", "invalid_choice"), true);
        return;
      }
      const before = await readTgPreferences(String(from.id));
      const { consumeOnboardingPayload } = await import("@/lib/telegram/preferences");
      const savedNow = before.locale == null
        ? await saveTgLocaleChoice(String(from.id), want)
        : await saveTgLocaleOnly(String(from.id), want);
      if (!savedNow) {
        await answer();
        return;
      }
      await answer();
      const payload = before.locale == null ? await consumeOnboardingPayload(String(from.id)) : null;
      const after = await readTgPreferences(String(from.id));
      const savedLocale = after.locale ?? want;
      if (before.locale == null) {
        await sendTgHome({
          chatId,
          firstName: from.first_name,
          locale: savedLocale,
          userId: from.id,
          replaceMessageId: messageId,
          sourceMeta,
        });
      } else {
        const { welcomeMessageLocalized } = await import("@/lib/telegram/messages/preferences");
        await safeEditOrSend({
          chat_id: chatId, message_id: messageId,
          text: welcomeMessageLocalized(savedLocale, from.first_name),
          parse_mode: "HTML",
          reply_markup: homeKeyboard(savedLocale),
        });
      }
      if (payload) {
        const prdMatch = /^prd_(\d+)$/i.exec(payload);
        if (prdMatch) {
          await handleShowProduct(chatId, 0, Number(prdMatch[1]), from);
        } else {
          const { handleExtraStartPayload } = await import("./extras");
          if (!(await handleExtraStartPayload(payload, chatId, from))) {
            await sendMessage({
              chat_id: chatId,
              text: resumePayloadMessage(want, payload),
              parse_mode: "HTML",
            });
          }
        }
      }
      return;
    }
    // Legacy cur:* callbacks keep working without error: open language screen
    // with one line explaining currency follows language (no DB write).
    const prefs = await readTgPreferences(String(from.id));
    await answer();
    if (prefs.locale == null) {
      await sendMessage({
        chat_id: chatId,
        text: languageChooserMessage(),
        parse_mode: "HTML",
        reply_markup: languageChooserKeyboard(),
      });
      return;
    }
    await safeEditOrSend({
      chat_id: chatId, message_id: messageId,
      text: settingsMessage(prefs.locale, null, { currencyNote: true }),
      parse_mode: "HTML",
      reply_markup: settingsKeyboard(prefs.locale),
    });
    return;
  }
  if (action === "home" && (await notifyPaymentMaintenance(chatId))) return;

  if (FORCE_SUB_GATED_CALLBACKS.has(action) && Number.isSafeInteger(chatId) && chatId > 0 && chatId === from.id) {
    const check = await checkUserChannelMembership({ userId: from.id, bypassCache: false });
    if (!check.allowed) {
      if ((action === "prd" || action === "buy" || action === "reorder") && Number(params[0]) > 0) {
        const { saveOnboardingPayload } = await import("@/lib/telegram/preferences");
        await saveOnboardingPayload(String(from.id), `prd_${Number(params[0])}`);
      }
      const prefs = await readTgPreferences(String(from.id)).catch(() => ({ locale: null as "id" | "en" | null }));
      await replaceWithText({
        chat_id: chatId,
        message_id: messageId,
        text: forceSubGateMessage(check.config, prefs.locale),
        parse_mode: "HTML",
        reply_markup: forceSubGateKeyboard(check.config, prefs.locale),
        disable_web_page_preview: true,
      }, sourceMeta);
      return;
    }
  }

  if (["cats", "cat", "prd", "vars", "buy", "myorders", "help", "warranty", "gmh", "gma", "gmg", "gmo", "gmr", "pdh", "pda", "pdp"].includes(action)) {
    // Guard COMMON clear: preserve a durable creating intent (quoted stays
    // clearable); navigation away never silently discards the anchor.
    const { readPayq1State } = await import("@/lib/telegram/payment-quote");
    const storedNav = await readPayq1State(String(from.id)).catch(() => null);
    if (!storedNav?.state || storedNav.state.st !== "creating") {
      if (
        storedNav?.raw?.startsWith("pvinput:")
        || storedNav?.raw?.startsWith("custominput:")
        || (storedNav?.state?.source.kind === "single" && (storedNav.state.source.pvFlowId || storedNav.state.source.customFlowId))
      ) {
        const { clearPixelverifStash } = await import("./buyer-input");
        await clearPixelverifStash(String(from.id));
      }
      await clearPendingAction(from);
    }
  }

  // Delegate AXVARA Games (`gm*`) & AXVARA Pedia (`pd*` / `pdrf`) callbacks.
  if (action.startsWith("gm")) {
    const { handleGamesCallback } = await import("./games");
    if (await handleGamesCallback(action, params, chatId, messageId, from, sourceMeta)) return;
  }
  if (action.startsWith("pd")) {
    const { handlePediaCallback } = await import("./pedia");
    if (await handlePediaCallback(action, params, chatId, messageId, from, sourceMeta)) return;
  }

  switch (action) {
    case "langmenu": {
      // Tombol bahasa di menu utama: buka pemilih yang sama tanpa menyentuh
      // pending action/order. Locale baru disimpan lewat callback lang:.
      await safeEditOrSend({
        chat_id: chatId,
        message_id: messageId,
        text: languageChooserMessage(),
        parse_mode: "HTML",
        reply_markup: languageChooserKeyboard(),
      });
      break;
    }

    case "settings": {
      if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId !== from.id) break;
      const menuPrefs = await readTgPreferences(String(from.id));
      if (!menuPrefs.locale) {
        await replaceWithText({
          chat_id: chatId,
          message_id: messageId,
          text: languageChooserMessage(),
          parse_mode: "HTML",
          reply_markup: languageChooserKeyboard(),
        }, sourceMeta);
        break;
      }
      await replaceWithText({
        chat_id: chatId,
        message_id: messageId,
        text: settingsMessage(menuPrefs.locale),
        parse_mode: "HTML",
        reply_markup: settingsKeyboard(menuPrefs.locale),
      }, sourceMeta);
      break;
    }

    case "home": {
      if (await notifyPaymentMaintenance(chatId)) return;
      // Guard COMMON clear (same creating-preserve rule as navigation).
      {
        const { readPayq1State } = await import("@/lib/telegram/payment-quote");
        const storedHome = await readPayq1State(String(from.id)).catch(() => null);
        if (!storedHome?.state || storedHome.state.st !== "creating") {
          if (
            storedHome?.raw?.startsWith("pvinput:")
            || storedHome?.raw?.startsWith("custominput:")
            || (storedHome?.state?.source.kind === "single" && (storedHome.state.source.pvFlowId || storedHome.state.source.customFlowId))
          ) {
            const { clearPixelverifStash } = await import("./buyer-input");
            await clearPixelverifStash(String(from.id));
          }
          await clearPendingAction(from);
        }
      }
      const [{ welcomeMessageLocalized: homeWelcome }, homeCtx] = await Promise.all([
        import("@/lib/telegram/messages/preferences"),
        tgCtxFor(from.id),
      ]);
      if (sourceMeta?.isPhoto || sourceMeta?.isProtected || !messageId) {
        await sendTgHome({
          chatId,
          firstName: from.first_name,
          locale: homeCtx.locale,
          userId: from.id,
          replaceMessageId: messageId,
          sourceMeta,
          ctx: homeCtx,
        });
        break;
      }
      const isPrivateOwner =
        Number.isSafeInteger(chatId) &&
        chatId > 0 &&
        chatId === from.id &&
        (!sourceMeta?.chatType || sourceMeta.chatType === "private");
      const linkedWallet = isPrivateOwner
        ? await (await import("@/lib/telegram/wallet-checkout"))
            .readLinkedTelegramBuyerWallet(String(from.id))
            .catch(() => null)
        : null;
      await replaceWithText({
        chat_id: chatId, message_id: messageId,
        text: homeWelcome(homeCtx.locale, from.first_name),
        parse_mode: "HTML",
        reply_markup: homeKeyboard(homeCtx.locale, { walletBalance: linkedWallet?.shopping ?? null }),
      }, sourceMeta);
      break;
    }

    case "catalog":
      // Guard COMMON clear (same creating-preserve rule as navigation).
      {
        const { readPayq1State } = await import("@/lib/telegram/payment-quote");
        const storedCatalog = await readPayq1State(String(from.id)).catch(() => null);
        if (!storedCatalog?.state || storedCatalog.state.st !== "creating") {
          if (
            storedCatalog?.raw?.startsWith("pvinput:")
            || storedCatalog?.raw?.startsWith("custominput:")
            || (storedCatalog?.state?.source.kind === "single" && (storedCatalog.state.source.pvFlowId || storedCatalog.state.source.customFlowId))
          ) {
            const { clearPixelverifStash } = await import("./buyer-input");
            await clearPixelverifStash(String(from.id));
          }
          await clearPendingAction(from);
        }
      }
      await handleShowCatalogEdit(chatId, messageId, Number(params[0] || 0), from, sourceMeta);
      break;

    case "cats":
      await handleShowCategoriesEdit(chatId, messageId, Number(params[0] || 0), from, sourceMeta);
      break;

    case "cat":
      await handleShowProducts(chatId, messageId, Number(params[0]), Number(params[1] || 0), from, sourceMeta);
      break;

    case "prd":
      await handleShowProduct(chatId, messageId, Number(params[0]), from, sourceMeta);
      break;

    case "buy":
      // Always use variant flow — stock synced with web/WA via product_variants
      await handleShowVariants(chatId, messageId, Number(params[0]), from, sourceMeta);
      break;

    case "vars":
      await handleShowVariants(chatId, messageId, Number(params[0]), from, sourceMeta);
      break;

    case "var":
      await handleVariantConfirm(chatId, messageId, Number(params[0]), from, sourceMeta);
      break;

    case "terms":
      await handleProductTerms(chatId, Number(params[0]), Number(params[1] || 0), Number(params[2] || 0), from, messageId, sourceMeta);
      break;

    case "qty":
      await handleShowQty(chatId, messageId, Number(params[0]), Number(params[1]), 1, from, sourceMeta);
      break;

    case "q":
      await handleShowReview(chatId, messageId, Number(params[0]), Number(params[1]), Number(params[2]), from, sourceMeta);
      break;

    case "qinput":
      await handleQtyInputPrompt(chatId, Number(params[0]), Number(params[1]), from);
      break;

    case "pay":
      await handlePayWithQris(chatId, messageId, Number(params[0]), Number(params[1]), Number(params[2]), from, false, params[3]);
      break;

    case "pm": {
      // R2 frozen offer selection: index into the FROZEN payq1 array only
      // (nonce-bound). Legacy ephemeral `pm:a:b:c` buttons no longer exist;
      // treat unparseable legacy data as a no-op (never QRIS fallback).
      const { handlePayMethodSelect } = await import("./payment-methods");
      await handlePayMethodSelect(chatId, messageId, String(data), from, callbackId);
      break;
    }

    case "pmc":
    case "pmb": {
      // Sub-menu koin crypto (buka / kembali): render dari array beku, tanpa mutasi.
      const { handlePayCryptoMenu } = await import("./payment-methods");
      await handlePayCryptoMenu(chatId, messageId, String(data), from, callbackId);
      break;
    }

    case "pmw": {
      const { handlePayWalletAction } = await import("@/lib/telegram/wallet-checkout");
      await handlePayWalletAction(chatId, messageId, String(data), from, callbackId, sourceMeta?.chatType);
      break;
    }

    case "pgo": {
      // R2 create entry: quoted->creating CAS + provider dispatch. New
      // protocol confirm — legacy pay/epay ALWAYS explicit QRIS, never
      // borrow new-method state.
      const { handlePayMethodConfirm } = await import("./payment-methods");
      await handlePayMethodConfirm(chatId, messageId, String(data), from, callbackId);
      break;
    }

    case "gconsent": {
      const { handleGatewayConsent } = await import("./payment-consent");
      await handleGatewayConsent(chatId, messageId, String(data), from, callbackId);
      break;
    }

    case "pmentry": {
      if (params.length > 0) {
        if (await notifyPaymentMaintenance(chatId)) return;
        const { tgCtxFor } = await import("@/lib/telegram/render-prefs");
        const ctx = await tgCtxFor(from.id);
        const en = ctx.locale === "en";
        const productId = Number(params[0]);
        const variantId = Number(params[1]);
        const rawQty = Number(params[2]);
        const approvalTag = params[3] ? String(params[3]) : undefined;
        if (
          params.length > 4 ||
          !Number.isSafeInteger(productId) || productId <= 0 ||
          !Number.isSafeInteger(variantId) || variantId <= 0 ||
          !Number.isSafeInteger(rawQty) || rawQty <= 0
        ) {
          const { errorMessage } = await import("@/lib/telegram/messages");
          await sendMessage({ chat_id: chatId, text: errorMessage({ locale: ctx.locale }), parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale: ctx.locale }) });
          break;
        }
        const { getActiveVariant, effectiveVariantStock, formatVariantLabel } = await import("@/lib/catalog");
        const { TELEGRAM_MAX_QTY } = await import("@/lib/telegram/keyboards");
        const { MAX_UNIQUE_UNITS_PER_ORDER } = await import("@/lib/fulfillment/units");
        const { errorMessage, outOfStockMessage, alreadyPendingMessage } = await import("@/lib/telegram/messages");
        const [existingOrder, variant] = await Promise.all([
          queryFirst(
            `SELECT code FROM orders WHERE telegram_chat_id=? AND status='pending' AND COALESCE(order_kind,'apps')!='wallet_topup' AND payment_status IN ('unpaid','pending') AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))
             ORDER BY CASE WHEN variant_id=? THEN 0 ELSE 1 END, id DESC LIMIT 1`,
            String(chatId), variantId,
          ),
          getActiveVariant(variantId),
        ]);
        if (existingOrder) {
          try {
            const { retryTelegramInvoiceDelivery } = await import("@/lib/telegram/invoice-retry");
            await retryTelegramInvoiceDelivery(String(existingOrder.code)).catch(() => false);
          } catch { /* sapuan cron berikutnya */ }
          await sendMessage({
            chat_id: chatId,
            text: alreadyPendingMessage(String(existingOrder.code), { locale: ctx.locale }),
            parse_mode: "HTML",
            reply_markup: orderStatusKeyboard(String(existingOrder.code), { locale: ctx.locale }),
          });
          break;
        }
        const product = variant && variant.product_id === productId
          ? await queryFirst(`SELECT id, name, name_en, telegram_enabled FROM products WHERE id=? AND is_active=1`, productId)
          : null;
        if (!variant || variant.product_id !== productId || !product || Number(product.telegram_enabled) !== 1) {
          await sendMessage({ chat_id: chatId, text: errorMessage({ locale: ctx.locale }), parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale: ctx.locale }) });
          break;
        }
        variant.stock = effectiveVariantStock(variant);
        const stockMax = variant.stock === -1 ? TELEGRAM_MAX_QTY : Math.max(1, Math.min(variant.stock, TELEGRAM_MAX_QTY));
        const uniqueMax = variant.fulfillment_mode === "unique" ? Math.min(MAX_UNIQUE_UNITS_PER_ORDER, stockMax) : stockMax;
        const minQty = Math.max(1, Number(variant.min_qty ?? 1) || 1);
        const maxQty = Math.min(variant.max_qty ?? TELEGRAM_MAX_QTY, uniqueMax);
        if (variant.stock === 0 || minQty > maxQty) {
          await sendMessage({ chat_id: chatId, text: outOfStockMessage({ locale: ctx.locale }), parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale: ctx.locale }) });
          break;
        }
        if (rawQty < minQty) {
          await sendMessage({
            chat_id: chatId,
            text: en
              ? `Minimum purchase is ${minQty}. Adjust quantity to at least ${minQty} before paying.`
              : `Minimal pembelian ${minQty}. Ubah jumlah ke minimal ${minQty} sebelum membayar.`,
            parse_mode: "HTML",
            reply_markup: minimalMenuKeyboard({ locale: ctx.locale }),
          });
          await handleShowQty(chatId, messageId, productId, variantId, minQty, from, sourceMeta);
          break;
        }
        if (variant.stock !== -1 && rawQty > variant.stock) {
          await sendMessage({ chat_id: chatId, text: outOfStockMessage({ locale: ctx.locale }), parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale: ctx.locale }) });
          break;
        }
        if (rawQty > maxQty || rawQty > TELEGRAM_MAX_QTY) {
          await handleShowQty(chatId, messageId, productId, variantId, maxQty, from, sourceMeta);
          break;
        }
        let effectivePrice = Number(variant.price);
        try {
          const { resolveBulkPrice } = await import("@/lib/bulk-pricing");
          effectivePrice = resolveBulkPrice(Number(variant.price), rawQty, variant.bulk_pricing_enabled ? 1 : 0, JSON.stringify(variant.bulk_pricing_tiers ?? [])).price;
        } catch {
          await sendMessage({ chat_id: chatId, text: errorMessage({ locale: ctx.locale }), parse_mode: "HTML", reply_markup: minimalMenuKeyboard({ locale: ctx.locale }) });
          break;
        }
        const currentTag = await checkoutApprovalTag([{ productId, variantId, qty: rawQty, price: effectivePrice }]);
        if (!approvalTag || approvalTag !== currentTag) {
          await handleShowReview(chatId, messageId, productId, variantId, rawQty, from, sourceMeta);
          break;
        }
        let checked: { required: boolean; email: string | null };
        try {
          checked = await readCheckoutEmail(String(from.id), [{ productId, variantId }]);
        } catch {
          await sendMessage({
            chat_id: chatId,
            text: en ? "Email could not be verified. Try again before choosing a method." : "Email belum bisa diperiksa. Coba lagi sebelum memilih metode.",
            parse_mode: "HTML",
            reply_markup: minimalMenuKeyboard({ locale: ctx.locale }),
          });
          break;
        }
        const buyer = await queryFirst("SELECT pending_action FROM telegram_users WHERE user_id=?", String(from.id)).catch(() => null);
        const currentPending = buyer?.pending_action == null ? null : String(buyer.pending_action);
        const { parsePayq1State } = await import("@/lib/telegram/payment-quote");
        const { paymentMethodNoticeMessage } = await import("@/lib/telegram/messages/purchase");
        const fp = checked.email ? await checkoutEmailFingerprint(checked.email) : "";
        const isConfirmedEmail = Boolean(
          checked.required && checked.email && currentPending &&
          new RegExp(`^email_confirm:${productId}:${variantId}:${rawQty}:[a-f0-9]{8}:${fp}$`).test(currentPending),
        );
        if (checked.required && !isConfirmedEmail) {
          const canTransition = currentPending == null
            || currentPending === `qty_for:${productId}:${variantId}`
            || currentPending.startsWith(`email_confirm:${productId}:${variantId}:`)
            || parsePayq1State(currentPending)?.st === "quoted";
          if (!canTransition) {
            await sendMessage({
              chat_id: chatId,
              text: paymentMethodNoticeMessage("deferred", { locale: ctx.locale }),
              parse_mode: "HTML",
              reply_markup: minimalMenuKeyboard({ locale: ctx.locale }),
            });
            break;
          }
          if (!checked.email) {
            if (!(await setPendingActionUnlessCreating(String(from.id), chatId, `email_for:${productId}:${variantId}:${rawQty}`))) break;
            await sendMessage({
              chat_id: chatId,
              text: en
                ? "An active email is required to receive this product.\nReply with an active email, e.g. <code>name@email.com</code>.\nType /batal to cancel."
                : "Email dibutuhkan untuk mengirim produk ini.\nBalas dengan email aktif, contoh: <code>nama@email.com</code>.\nKetik /batal untuk membatalkan.",
              parse_mode: "HTML",
              reply_markup: { force_reply: true, selective: true, input_field_placeholder: "nama@email.com" },
            });
            break;
          }
          const { showEmailConfirmation } = await import("./discovery");
          await showEmailConfirmation(chatId, productId, variantId, rawQty, checked.email, currentPending, messageId, from);
          break;
        }
        const { requestBuyerInput } = await import("./buyer-input");
        if (await requestBuyerInput(chatId, from, productId, variantId, rawQty)) break;
        const allowPendingAction = currentPending === `qty_for:${productId}:${variantId}` || isConfirmedEmail
          ? currentPending ?? undefined
          : undefined;
        const { productDisplayName } = await import("@/lib/i18n/product-name");
        const productName = productDisplayName({ name: String(product.name), nameEn: product.name_en == null ? null : String(product.name_en) }, ctx.locale);
        const label = formatVariantLabel(variant, ctx.locale);
        const displayName = rawQty > 1 ? `${productName} · ${label} ×${rawQty}` : `${productName} · ${label}`;
        const { showPaymentMethodOffer } = await import("./payment-methods");
        await showPaymentMethodOffer(chatId, messageId, from, {
          mode: "single",
          productId,
          variantId,
          qty: rawQty,
          tag: currentTag,
          productName: displayName,
          subtotal: effectivePrice * rawQty,
          identity: { kind: "single", productId, variantId, qty: rawQty },
          contactEmail: checked.email,
          allowPendingAction,
        });
        break;
      }

      // Telegram uses single-item direct checkout only (cart exists on web only).
      // Legacy bare `pmentry` buttons from old messages route safely back to catalog/home.
      const legacyCtx = await tgCtxFor(from.id);
      await sendMessage({
        chat_id: chatId,
        text: legacyCtx.locale === "en"
          ? "Please select a product directly from /katalog."
          : "Silakan pilih produk langsung dari /katalog.",
        parse_mode: "HTML",
        reply_markup: minimalMenuKeyboard({ locale: legacyCtx.locale }),
      });
      break;
    }

    case "epay": {
      const buyer = await queryFirst("SELECT buyer_email,pending_action FROM telegram_users WHERE user_id=?", String(from.id));
      const email = String(buyer?.buyer_email ?? "");
      // Legacy QRIS-only rail: epay NEVER reads a new-method payq1 draft.
      // Quoted payq1 rows keep the email_confirm namespace untouched; the
      // legacy pending winner below preserves the existing rail.
      if (buyer?.pending_action != null && String(buyer.pending_action).startsWith("payq1:")) break;
      const state = `email_confirm:${params[0]}:${params[1]}:${params[2]}:${params[4]}:${await checkoutEmailFingerprint(email)}`;
      if (!params[4] || buyer?.pending_action !== state) {
        await handlePayWithQris(chatId, messageId, Number(params[0]), Number(params[1]), Number(params[2]), from);
        break;
      }
      const claim = await execRun("UPDATE telegram_users SET pending_action=NULL WHERE user_id=? AND pending_action=? AND buyer_email=?", String(from.id), state, email);
      if (claim.changes) await handlePayWithQris(chatId, messageId, Number(params[0]), Number(params[1]), Number(params[2]), from, true, params[3], email);
      break;
    }

    case "eedit": {
      const productId = Number(params[0]);
      const variantId = Number(params[1]);
      const qty = Number(params[2]);
      const { readTgPreferences: readEmailPrefs } = await import("@/lib/telegram/preferences");
      const emailPrefs = await readEmailPrefs(String(from.id)).catch(() => ({ locale: null as null }));
      const enEmail = (emailPrefs.locale ?? "id") === "en";
      const { isD1Mode } = await import("@/lib/db");
      if (isD1Mode() && !(await setPendingActionUnlessCreating(String(from.id), chatId, `email_for:${productId}:${variantId}:${qty}`))) break;
      await sendMessage({
        chat_id: chatId,
        text: enEmail ? "Send an active email. /batal to cancel." : "Kirim email aktif. /batal untuk batal.",
        parse_mode: "HTML",
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: "nama@email.com" },
      });
      break;
    }

    case "wainput":
      await handleWaInput(chatId, String(params[0] || ""), from);
      break;

    case "cfv":
      // Legacy "Saya Paham, Lanjut Bayar" buttons route into the qty step now.
      await handleShowQty(chatId, messageId, Number(params[0]), Number(params[1]), 1, from);
      break;

    case "confirm":
      await handleConfirmPurchase(chatId, messageId, Number(params[0]), from);
      break;

    case "order":
      await handleOrderStatus(chatId, params[0], from.id);
      break;

    case "cred": {
      // Guard ownerBound di atas sudah memastikan pemilik + chat pribadi.
      const { resendTelegramCredentials } = await import("@/lib/telegram/credential-delivery");
      await resendTelegramCredentials(String(params[0] || ""), chatId);
      break;
    }

    case "refresh":
      await handleOrderRefresh(chatId, messageId, params[0], from.id);
      break;

    case "bnpid": {
      const { promptBinancePayOrderId } = await import("./binance-pay-verify");
      await promptBinancePayOrderId(chatId, messageId, params[0], from, "order");
      break;
    }

    case "bnpid_cancel": {
      const { cancelBinancePayOrderIdPrompt } = await import("./binance-pay-verify");
      await cancelBinancePayOrderIdPrompt(chatId, messageId, params[0], from, "order");
      break;
    }

    case "cancel": {
      const cancelLocale = await savedLocaleOf(from.id);
      await sendMessage({
        chat_id: chatId,
        text: cancelLocale === "en" ? `Cancel order ${String(params[0]).toUpperCase()}?` : `Batalkan pesanan ${String(params[0]).toUpperCase()}?`,
        reply_markup: cancelConfirmationKeyboard(params[0], { locale: cancelLocale }),
      });
      break;
    }

    case "cancelok":
      await handleOrderCancel(chatId, messageId, params[0], from);
      break;

    case "qrenew":
      await handleQrisRenew(chatId, params[0]);
      break;

    case "myorders":
      await handleMyOrders(chatId, from, messageId, sourceMeta);
      break;

    case "search":
      await handleSearchPrompt(chatId, from);
      break;

    case "reorder": {
      const productId = Number(params[0] || 0);
      if (productId > 0) {
        await handleBuyConfirm(chatId, messageId, productId, from);
      }
      break;
    }

    case "warranty": {
      const warrantyLocale = await savedLocaleOf(from.id);
      await sendMessage({
        chat_id: chatId,
        text: warrantyFullMessage({ locale: warrantyLocale }),
        parse_mode: "HTML",
        reply_markup: warrantyKeyboard({ locale: warrantyLocale }),
      });
      break;
    }

    case "help": {
      const { readTgPreferences: readHelpPrefs } = await import("@/lib/telegram/preferences");
      const helpPrefs = await readHelpPrefs(String(from.id)).catch(() => ({ locale: null }));
      const helpLocale = helpPrefs.locale ?? "id";
      await sendMessage({ chat_id: chatId, text: helpMessage({ locale: helpLocale }), parse_mode: "HTML", reply_markup: helpKeyboard({ locale: helpLocale }) });
      break;
    }

    default:
      break;
  }
}
