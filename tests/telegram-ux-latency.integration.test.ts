// W-A verification: latency (D1 + Telegram call reduction on setQty, waitUntil,
// isolate ensure debounce, file_id photo cache), single active screen transitions,
// 3x2 persistent menu routing, button format/colors, qty presets, typo search,
// and CONTRACT.md extras/photo/deep-link wiring.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture, insertTestProduct } from "./helpers/d1-fixture";
import type { EditMessageMediaParams, SendMessageParams, SendPhotoParams } from "@/lib/telegram/types";

const tg = vi.hoisted(() => ({
  sendMessage: vi.fn(async (_p?: SendMessageParams) => ({ ok: true, result: { message_id: 101 } })),
  sendPhoto: vi.fn(async (_p?: SendPhotoParams) => ({
    ok: true,
    result: { message_id: 102, photo: [{ file_id: "AgAC-mock-file-id-1", width: 1280, height: 853 }] },
  })),
  editMessageText: vi.fn(async (_p?: Record<string, unknown>) => ({ ok: true, result: { message_id: 101 } })),
  editMessageMedia: vi.fn(async (_p?: EditMessageMediaParams) => ({
    ok: true,
    result: { message_id: 102, photo: [{ file_id: "AgAC-mock-edited-id", width: 1280, height: 853 }] },
  })),
  editMessageCaption: vi.fn(async (_p?: Record<string, unknown>) => ({
    ok: true,
    result: { message_id: 102, photo: [{ file_id: "AgAC-mock-cat-id", width: 1536, height: 1024 }] },
  })),
  deleteMessage: vi.fn(async (_chatId?: number | string, _msgId?: number) => ({ ok: true })),
  safeEditOrSend: vi.fn(async (params: { message_id?: number; text: string; reply_markup?: unknown }) => {
    if (!params.message_id) return tg.sendMessage();
    return tg.editMessageText();
  }),
  answerCallbackQuery: vi.fn(async (_id?: string, _text?: string, _alert?: boolean) => ({ ok: true })),
  sendChatAction: vi.fn(async (_chatId?: number | string, _action?: string) => ({ ok: true })),
  withLoadingIndicator: vi.fn(async (_c: number, _l: string, work: (b: () => Promise<void>) => Promise<void>) => work(async () => {})),
  showLoadingBar: vi.fn(async () => {}),
}));

vi.mock("@/lib/telegram/api", () => tg);

import { POST } from "@/app/api/telegram/webhook/route";
import { handleCallback } from "@/lib/telegram/handlers/callback";
import { handleCommand } from "@/lib/telegram/handlers/command";
import { handleShowProduct } from "@/lib/telegram/handlers/catalog";
import { replaceWithPhoto, replaceWithText, sendCachedPhoto } from "@/lib/telegram/handlers/shared";
import { scoreTelegramProduct, searchTelegramCatalog, type TelegramCatalogProduct } from "@/lib/telegram/catalog-snapshot";
import {
  buttonPrice, homeKeyboard, mainReplyMenu,
  qrisInvoiceKeyboard, qtyKeyboard, searchNoResultsKeyboard, variantsKeyboard,
} from "@/lib/telegram/keyboards";
import { paymentMethodOfferDetails } from "@/lib/telegram/messages/purchase";
import { helpMessage } from "@/lib/telegram/messages/help";

let fx: ReturnType<typeof createD1Fixture>;
const buyer = { id: 881001, first_name: "Tester" };
const CF_CTX_SYM = Symbol.for("__cloudflare-request-context__");

function req(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/telegram/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": "secret-wa",
    },
    body: JSON.stringify(body),
  });
}

async function flushWaitUntil(tasks: Promise<unknown>[]) {
  await Promise.allSettled(tasks);
}

beforeEach(async () => {
  vi.clearAllMocks();
  fx = createD1Fixture();
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "secret-wa");
  vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  vi.stubEnv("PRODUCT_VARIANTS_WRITE", "true");
  vi.stubEnv("ADMIN_JWT_SECRET", "fixture-admin-secret-123456");
  vi.stubEnv("BUYER_ORDER_ACCESS_SECRET", "fixture-buyer-secret-123456");
  await insertTestProduct(fx.sql, "manual");
  fx.sql.prepare("UPDATE products SET name='Netflix Private', telegram_enabled=1, sold_count=25, image_url='https://axvara.tech/img/nf.jpg' WHERE id=1").run();
  fx.sql.prepare("UPDATE product_variants SET stock=40, price=25000, label='Private 1 Bulan' WHERE product_id=1").run();
  fx.sql.prepare("INSERT INTO telegram_users(user_id,chat_id,first_name,locale,display_currency) VALUES(?,?,?,?,?)")
    .run(String(buyer.id), String(buyer.id), buyer.first_name, "id", "IDR");
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[CF_CTX_SYM];
  fx.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("W-A latency & waitUntil", () => {
  it("uses the sender's language for private-chat Wallet redirects without exposing the action or confirmation token",async()=>{
    fx.sql.prepare("UPDATE telegram_users SET locale=NULL WHERE user_id=?").run(String(buyer.id));
    const from={...buyer,language_code:"en-GB"};
    const group={id:-100123,type:"supergroup"};
    const secret="a".repeat(48);
    const update=async(id:number,fields:Record<string,unknown>)=>{
      const response=await POST(req({update_id:id,...fields}));
      expect(await response.json()).toMatchObject({status:"group_redirected"});
      return tg.sendMessage.mock.calls.at(-1)?.[0]?.text;
    };
    expect(await update(9200,{message:{message_id:1,chat:group,from,date:1,text:`/start wallet_${secret}`}}))
      .toBe("Open a private chat with the bot and send /wallet.");
    expect(await update(9201,{callback_query:{id:"wg",message:{message_id:1,chat:group},from,data:`wl:ok:${secret}`}}))
      .toBe("Open a private chat with the bot and send /wallet.");
    fx.sql.prepare("UPDATE telegram_users SET locale='id' WHERE user_id=?").run(String(buyer.id));
    expect(await update(9202,{message:{message_id:2,chat:group,from,date:1,text:"/wallet"}})).toBe("Buka Wallet di chat pribadi bot dengan /saldo.");
    expect(fx.sql.prepare("SELECT * FROM wallet_accounts").all()).toEqual([]);
    expect(fx.sql.prepare("SELECT * FROM wallet_link_requests").all()).toEqual([]);
  });

  it("keeps English through private linking, the IDR amount picker, invalid invites and the disabled gate",async()=>{
    fx.sql.prepare("UPDATE telegram_users SET locale='en' WHERE user_id=?").run(String(buyer.id));
    const from={...buyer,language_code:"id"},last=()=>tg.safeEditOrSend.mock.calls.at(-1)?.[0];
    const click=(data:string)=>handleCallback(data,buyer.id,44,from,undefined,{chatType:"private"});
    await handleCommand("/wallet",buyer.id,"private",from);
    expect(last()?.text).toContain("You can still shop as a guest.");
    await click("wl:link");
    const url = new URL(last()!.text.split("\n").at(-1)!);
    expect(url.searchParams.get("lang")).toBe("en");
    fx.sql.exec(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at) VALUES('buyer','qa@example.test','QA','qa',datetime('now'),datetime('now'))`);
    const {authorizeWalletLink}=await import("@/lib/wallet/link");
    const confirm=await authorizeWalletLink({d1:fx.db},url.searchParams.get("request")!,"buyer");
    await handleCommand(`/start wallet_${confirm}`,buyer.id,"private",from);
    expect(last()?.text).toContain("Confirm only if both accounts are yours.");
    await click(`wl:ok:${confirm}`);expect(last()?.text).toContain("Shopping Balance: IDR 0");
    await click("wl:history");expect(last()?.text).toContain("No transactions yet.");
    await click("wl:amounts");expect(JSON.stringify(last()?.reply_markup)).toContain("IDR 25,000");
    await click("wl:method:25000");expect(last()?.text).toContain("Choose a payment method.");
    await handleCommand(`/start wallet_${confirm}`,buyer.id,"private",from);expect(last()?.text).toContain("Invalid or expired link");
    vi.stubEnv("BUYER_ACCOUNT_ENABLED","false");await click("wl:amounts");
    expect(last()?.text).toBe("Wallet is unavailable. Send /start to return to the menu.");
    expect(fx.sql.prepare("SELECT * FROM wallet_topups").all()).toEqual([]);
  });
  it("keeps wallet actions private, requires two confirmations, then offers only QRIS or Crypto in chat", async()=>{
    const last=()=>tg.safeEditOrSend.mock.calls.at(-1)?.[0];
    const click=(data:string)=>handleCallback(data,buyer.id,44,buyer,undefined,{chatType:"private"});
    await handleCommand("/saldo",buyer.id,"private",buyer);
    expect(last()?.text).toContain("Hubungkan akun");expect(last()?.text).not.toContain("Rp0");
    await handleCallback("wl:link",buyer.id,44,buyer,undefined,{chatType:"group"});
    expect(last()?.text).not.toContain("?request=");
    await click("wl:link");
    const request=/localhost:\d+\/akun\/telegram\?request=([0-9a-f]{48})/.exec(last()?.text || "")?.[1];expect(request).toBeTruthy();
    fx.sql.exec(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at) VALUES('buyer','qa@example.test','QA','qa',datetime('now'),datetime('now'))`);
    const {authorizeWalletLink}=await import("@/lib/wallet/link");
    const confirm=await authorizeWalletLink({d1:fx.db},request!,"buyer");
    await handleCommand(`/start wallet_${confirm}`,buyer.id,"private",buyer);expect(last()?.text).toContain("qa•••@example.test");
    expect(fx.sql.prepare("SELECT * FROM wallet_accounts").all()).toEqual([]);
    await click(`wl:ok:${confirm}`);expect(last()?.text).toContain("Saldo Belanja: Rp0");
    await handleCommand("/start wallet",buyer.id,"private",buyer);expect(last()?.text).toContain("Saldo Affiliate: Rp0");
    await click("wl:history");expect(last()?.text).toContain("Belum ada transaksi");
    await click("wl:amounts");expect(JSON.stringify(last()?.reply_markup)).toContain("wl:method:25000");
    await click("wl:method:25000");const kb=last()?.reply_markup as {inline_keyboard:{text:string;callback_data:string}[][]};
    expect(kb.inline_keyboard[0].map(b=>b.text)).toEqual(["QRIS","Crypto · USDT (BSC)"]);
    vi.stubEnv("BUYER_ACCOUNT_ENABLED","false");await click(kb.inline_keyboard[0][0].callback_data);
    expect(last()?.text).toContain("belum tersedia");expect(homeKeyboard().inline_keyboard.flat().some(b=>b.callback_data==="wl:home")).toBe(false);
    expect(fx.sql.prepare("SELECT * FROM wallet_topups").all()).toEqual([]);
  });
  it("reduces D1 statements and awaits only 1 screen edit on setQty callback (measures before/after)", async () => {
    const waitUntilTasks: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[CF_CTX_SYM] = {
      ctx: { waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p) },
    };

    // First tap: seeds isolate 10-min ensurePrivateRecipient timestamp in background waitUntil.
    await POST(req({
      update_id: 9001,
      callback_query: { id: "cq-warmup", from: buyer, message: { message_id: 50, chat: { id: buyer.id } }, data: "q:1:1:2" },
    }));
    await flushWaitUntil(waitUntilTasks.splice(0));

    // Measured steady-state setQty tap within the same isolate (<10 min ensure debounce, IDR skips FX D1).
    const executedSql: string[] = [];
    const origPrepare = fx.db.prepare.bind(fx.db);
    vi.spyOn(fx.db, "prepare").mockImplementation((sql: string) => {
      executedSql.push(sql);
      return origPrepare(sql);
    });
    tg.answerCallbackQuery.mockClear();
    tg.safeEditOrSend.mockClear();
    tg.editMessageText.mockClear();
    tg.sendMessage.mockClear();

    const res = await POST(req({
      update_id: 9002,
      callback_query: { id: "cq-qty", from: buyer, message: { message_id: 50, chat: { id: buyer.id } }, data: "q:1:1:5" },
    }));
    expect(res.status).toBe(200);
    await flushWaitUntil(waitUntilTasks);

    const totalTgCalls = tg.answerCallbackQuery.mock.calls.length + tg.safeEditOrSend.mock.calls.length + tg.sendMessage.mock.calls.length;
    // Before overhaul: 15 D1 statements & 2 sequential Telegram calls (answerCallbackQuery awaited + safeEditOrSend).
    // After: 7 D1 statements (INSERT ON CONFLICT dedup, user upsert, readTgPrefs, getActiveVariant, merged product query, setPendingAction, markDone) + 1 awaited TG screen edit (answerCallbackQuery in waitUntil).
    expect(executedSql.length).toBeLessThanOrEqual(8);
    expect(executedSql.some((s) => /FROM store_settings.*fx|usd_idr/i.test(s))).toBe(false);
    expect(executedSql.some((s) => /fulfillment_items|wr_order_links|buyer_notice_log/i.test(s))).toBe(false);
    expect(tg.answerCallbackQuery).toHaveBeenCalledTimes(1);
    expect(tg.safeEditOrSend).toHaveBeenCalledTimes(1);
    expect(totalTgCalls).toBe(2);
    expect(tg.withLoadingIndicator).not.toHaveBeenCalled();
  });

  it("skips FX snapshot load for ID locale even when stored display_currency is USD", async () => {
    fx.sql.prepare("UPDATE telegram_users SET locale='id', display_currency='USD' WHERE user_id=?").run(String(buyer.id));
    const executedSql: string[] = [];
    const origPrepare = fx.db.prepare.bind(fx.db);
    vi.spyOn(fx.db, "prepare").mockImplementation((sql: string) => {
      executedSql.push(sql);
      return origPrepare(sql);
    });
    const { tgCtxFor } = await import("@/lib/telegram/render-prefs");
    const ctx = await tgCtxFor(buyer.id);
    expect(ctx).toEqual({ locale: "id", displayCurrency: "IDR", fx: null });
    expect(executedSql.some((s) => /crypto_market_snapshot/i.test(s))).toBe(false);
  });

  it("/start always forces ensurePrivateRecipient in waitUntil even within 10-min debounce window", async () => {
    const waitUntilTasks: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[CF_CTX_SYM] = {
      ctx: { waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p) },
    };
    await POST(req({
      update_id: 9010,
      callback_query: { id: "cq-1", from: buyer, message: { message_id: 1, chat: { id: buyer.id } }, data: "home" },
    }));
    await flushWaitUntil(waitUntilTasks.splice(0));

    // Paid order with missing private chat_id should inherit chat_id once /start forces ensure.
    fx.sql.prepare("INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,sales_channel,telegram_user_id,telegram_chat_id) VALUES('AXV-20261119-ENSURE1','T','','[]',1000,'qris','lunas','paid','telegram',?,'-100999')")
      .run(String(buyer.id));

    await POST(req({
      update_id: 9011,
      message: { message_id: 2, from: buyer, chat: { id: buyer.id, type: "private" }, text: "/start", date: 1 },
    }));
    expect(waitUntilTasks.length).toBeGreaterThan(0);
    await flushWaitUntil(waitUntilTasks);
    const updated = fx.sql.prepare("SELECT telegram_chat_id FROM orders WHERE code='AXV-20261119-ENSURE1'").get() as { telegram_chat_id: string };
    expect(updated.telegram_chat_id).toBe(String(buyer.id));
  });

  it("caches Telegram file_id in isolate + store_settings, evicts on 400, and never retries URL 4xx", async () => {
    const waitUntilTasks: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[CF_CTX_SYM] = {
      ctx: { waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p) },
    };
    const url = "https://axvara.tech/banners/tg-welcome.jpg?v=1";

    // 1. Cold send uploads URL and stores file_id.
    await sendCachedPhoto({ chat_id: buyer.id, photo: url, caption: "Hi" });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    expect(tg.sendPhoto.mock.calls[0]?.[0]?.photo).toBe(url);

    const row = fx.sql.prepare("SELECT value FROM store_settings WHERE key='tg_photo_file_ids'").get() as { value: string };
    expect(JSON.parse(row.value)[url]).toBe("AgAC-mock-file-id-1");

    // 2. Warm send reuses file_id directly.
    await sendCachedPhoto({ chat_id: buyer.id, photo: url, caption: "Hi2" });
    expect(tg.sendPhoto).toHaveBeenCalledTimes(2);
    expect(tg.sendPhoto.mock.calls[1]?.[0]?.photo).toBe("AgAC-mock-file-id-1");

    // 3. Stale file_id returning 400 evicts and retries ONCE with URL.
    tg.sendPhoto
      .mockResolvedValueOnce({ ok: false, error_code: 400, description: "wrong file identifier" } as never)
      .mockResolvedValueOnce({ ok: true, result: { message_id: 109, photo: [{ file_id: "AgAC-fresh-2" }] } } as never);
    await sendCachedPhoto({ chat_id: buyer.id, photo: url, caption: "Hi3" });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendPhoto).toHaveBeenCalledTimes(4);
    expect(tg.sendPhoto.mock.calls[3]?.[0]?.photo).toBe(url);

    // 4. Direct URL 404/400 is NEVER retried.
    tg.sendPhoto.mockResolvedValueOnce({ ok: false, error_code: 400, description: "failed to get HTTP URL" } as never);
    const badRes = await sendCachedPhoto({ chat_id: buyer.id, photo: "https://axvara.tech/missing.jpg", caption: "x" });
    expect(badRes.ok).toBe(false);
    expect(tg.sendPhoto).toHaveBeenCalledTimes(5);
  });
});

describe("W-A single active screen & protected messages", () => {
  it("handles text->photo, photo->photo, photo->text and NEVER edits/deletes protected invoice/paid messages", async () => {
    const waitUntilTasks: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[CF_CTX_SYM] = {
      ctx: { waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p) },
    };

    // text -> photo sends new photo then deletes old message in waitUntil
    await replaceWithPhoto({ chat_id: buyer.id, message_id: 20, photo: "https://axvara.tech/img/nf.jpg", caption: "Card" }, { isPhoto: false });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    expect(tg.deleteMessage).toHaveBeenCalledWith(buyer.id, 20);

    // photo -> photo uses editMessageMedia in place (no delete)
    tg.deleteMessage.mockClear();
    await replaceWithPhoto({ chat_id: buyer.id, message_id: 21, photo: "https://axvara.tech/img/nf2.jpg", caption: "Card2" }, { isPhoto: true });
    expect(tg.editMessageMedia).toHaveBeenCalledTimes(1);
    expect(tg.deleteMessage).not.toHaveBeenCalled();

    // photo -> text sends new text message then deletes old photo in waitUntil
    await replaceWithText({ chat_id: buyer.id, message_id: 22, text: "Catalog" }, { isPhoto: true });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendMessage).toHaveBeenCalledTimes(1);
    expect(tg.deleteMessage).toHaveBeenCalledWith(buyer.id, 22);

    // Protected invoice message tapped via callback -> keeps invoice intact (sends new catalog photo, never edits/deletes)
    tg.deleteMessage.mockClear();
    tg.editMessageText.mockClear();
    tg.editMessageMedia.mockClear();
    tg.editMessageCaption.mockClear();
    tg.safeEditOrSend.mockClear();
    tg.sendMessage.mockClear();
    tg.sendPhoto.mockClear();
    const res = await POST(req({
      update_id: 9020,
      callback_query: {
        id: "cq-protected",
        from: buyer,
        message: {
          message_id: 99,
          chat: { id: buyer.id },
          photo: [{ file_id: "inv-photo" }],
          caption: "⏳ Menunggu pembayaran\nTotal bayar: Rp25.123",
        },
        data: "catalog:0",
      },
    }));
    expect(res.status).toBe(200);
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.deleteMessage).not.toHaveBeenCalled();
    expect(tg.editMessageText).not.toHaveBeenCalled();
    expect(tg.editMessageMedia).not.toHaveBeenCalled();
    expect(tg.editMessageCaption).not.toHaveBeenCalled();
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    expect(tg.sendPhoto.mock.calls[0]?.[0]?.photo).toContain("/banners/tg-catalog.jpg?v=");
    expect(tg.sendPhoto.mock.calls[0]?.[0]?.caption).toBe("🛍 <b>Katalog AXVARA</b> · 1 produk");

    // Welcome photo -> catalog:0 uses editMessageMedia with tg-catalog.jpg; catalog photo -> catalog:1 / cats:0 / cat:1:0 edits ONLY caption+markup
    tg.editMessageMedia.mockClear();
    tg.editMessageCaption.mockClear();
    tg.sendPhoto.mockClear();
    await POST(req({
      update_id: 9021,
      callback_query: {
        id: "cq-from-welcome",
        from: buyer,
        message: {
          message_id: 100,
          chat: { id: buyer.id },
          photo: [{ file_id: "welcome-photo" }],
          caption: "Halo, Tester 👋\nSelamat datang di AXVARA",
        },
        data: "catalog:0",
      },
    }));
    expect(tg.editMessageMedia).toHaveBeenCalledTimes(1);
    expect(tg.editMessageCaption).not.toHaveBeenCalled();

    tg.editMessageMedia.mockClear();
    tg.editMessageCaption.mockClear();
    await POST(req({
      update_id: 9022,
      callback_query: {
        id: "cq-cat-page",
        from: buyer,
        message: {
          message_id: 100,
          chat: { id: buyer.id },
          photo: [{ file_id: "catalog-photo" }],
          caption: "🛍 Katalog AXVARA · 1 produk",
        },
        data: "cats:0",
      },
    }));
    expect(tg.editMessageCaption).toHaveBeenCalledTimes(1);
    expect(tg.editMessageMedia).not.toHaveBeenCalled();
    expect(tg.sendPhoto).not.toHaveBeenCalled();
    expect(tg.deleteMessage).not.toHaveBeenCalled();
  });
});

describe("W-A UX: persistent 2x2 menu, typo search, qty presets, colors, copy, wiring", () => {
  it("sends ONE /start banner photo + simplified inline homeKeyboard and installs 2x2 reply menu via deleted carrier, with text fallback", async () => {
    const waitUntilTasks: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[CF_CTX_SYM] = {
      ctx: { waitUntil: (p: Promise<unknown>) => waitUntilTasks.push(p) },
    };

    const idMenu = mainReplyMenu("id");
    expect(idMenu.keyboard).toHaveLength(2);
    expect(idMenu.keyboard.map((r) => r.map((b) => b.text))).toEqual([
      ["🛍 Katalog", "📈 Sosmed", "🎮 Games"],
      ["📦 Pesanan", "💬 Bantuan", "🇮🇩 Bahasa"],
    ]);
    expect(idMenu.is_persistent).toBe(false);
    expect(idMenu.resize_keyboard).toBe(true);

    const enMenu = mainReplyMenu("en");
    expect(enMenu.keyboard.map((r) => r.map((b) => b.text))).toEqual([
      ["🛍 Catalog", "📈 Social", "🎮 Games"],
      ["📦 Orders", "💬 Help", "🇬🇧 Language"],
    ]);

    await handleCommand("/start", buyer.id, "private", buyer);
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.withLoadingIndicator).not.toHaveBeenCalled();
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    const photoCall = tg.sendPhoto.mock.calls[0]?.[0];
    expect(photoCall?.photo).toContain("/banners/tg-welcome.jpg");
    expect(photoCall?.caption).toBe(
      "🙂 <b>Halo, Tester!</b>\n<i>Aplikasi &amp; tools premium — dikirim otomatis 24 jam.</i>\n\n⚡ Kirim instan · ✅ Stok real-time · 💬 Support 24/7\n🛡 Bergaransi · 🔐 Pembayaran aman · 💳 QRIS, VA, e-wallet, crypto\n\n<i>Pilih menu di bawah atau ketik nama produk</i> ⬇️",
    );
    expect(photoCall?.caption).not.toContain("Paling laris");
    const welcomeKb = photoCall?.reply_markup as { inline_keyboard: { text: string; callback_data?: string; url?: string; style?: string }[][] };
    expect(welcomeKb.inline_keyboard).toEqual([
      [{ text: "🛍 Apps & Tools Premium", callback_data: "cats:0", style: "success" }],
      [
        { text: "📈 Sosmed Pedia", callback_data: "pdh", style: "success" },
        { text: "🎮 Top Up Games", callback_data: "gmh", style: "success" },
      ],
      [
        { text: "📦 Pesanan Saya", callback_data: "myorders", style: "primary" },
        { text: "💬 Bantuan", url: "https://t.me/axvara_support", style: "primary" },
      ],
      [{ text: "👛 Wallet", callback_data: "wl:home" }],
      [
        { text: "🇮🇩 Bahasa", callback_data: "settings" },
        { text: "🌐 Web", url: "https://axvara.tech" },
      ],
    ]);

    // Keyboard bawah dipensiunkan (28 Nov 2026): tidak ada pesan carrier "⌨️".
    expect(tg.sendMessage).not.toHaveBeenCalled();
    expect(tg.deleteMessage).not.toHaveBeenCalled();

    // Fallback: when sendPhoto fails, sends ONE text message with the same caption + inline keyboard.
    vi.clearAllMocks();
    tg.sendPhoto.mockResolvedValueOnce({ ok: false, error_code: 500, description: "photo failed" } as never);
    await handleCommand("/start", buyer.id, "private", buyer);
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendMessage).toHaveBeenCalledTimes(1);
    expect(tg.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      chat_id: buyer.id,
      text: expect.stringContaining("Halo, Tester"),
      parse_mode: "HTML",
      reply_markup: expect.objectContaining({ inline_keyboard: expect.any(Array) }),
    });
    expect(tg.sendMessage.mock.calls.some((c) => c?.[0]?.text === "⌨️")).toBe(false);

    // Menu tap overrides non-creating pending_action
    fx.sql.prepare("UPDATE telegram_users SET pending_action='email_for:1:1:1' WHERE user_id=?").run(String(buyer.id));
    await handleCommand("🛡 Garansi", buyer.id, "private", buyer);
    const pendingRow = fx.sql.prepare("SELECT pending_action FROM telegram_users WHERE user_id=?").get(String(buyer.id)) as { pending_action: string | null };
    expect(pendingRow.pending_action).toBeNull();

    // /batal tidak lagi memasang keyboard bawah
    await handleCommand("/batal", buyer.id, "private", buyer);
    expect(tg.sendMessage.mock.calls.at(-1)?.[0]?.text).toBe("Dibatalkan.");
    expect(tg.sendMessage.mock.calls.at(-1)?.[0]?.reply_markup).toBeUndefined();

    // Onboarding completion (locale was null) sends ONE home banner photo + deletes old chooser + installs reply menu via deleted carrier
    fx.sql.prepare("UPDATE telegram_users SET locale=NULL WHERE user_id=?").run(String(buyer.id));
    vi.clearAllMocks();
    await handleCallback("lang:en", buyer.id, 77, buyer, "cb-onboard");
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    expect(tg.sendPhoto.mock.calls[0]?.[0]?.caption).toBe(
      "🙂 <b>Hi, Tester!</b>\n<i>Premium apps &amp; tools — delivered automatically, 24/7.</i>\n\n⚡ Instant delivery · ✅ Live stock · 💬 24/7 support\n🛡 Warranty · 🔐 Secure payment · 💳 QRIS, VA, e-wallet, crypto\n\n<i>Pick a menu below or type a product name</i> ⬇️",
    );
    expect(tg.deleteMessage).toHaveBeenCalledWith(buyer.id, 77);
    expect(tg.sendMessage).not.toHaveBeenCalled();

    // Home callback from a text message edits in place without installing reply menu; from protected message sends new banner photo without carrier
    vi.clearAllMocks();
    await handleCallback("home", buyer.id, 88, buyer, "cb-home-edit", { isPhoto: false, isProtected: false });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.safeEditOrSend).toHaveBeenCalledTimes(1);
    expect(tg.sendPhoto).not.toHaveBeenCalled();
    expect(tg.sendMessage).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await handleCallback("home", buyer.id, 89, buyer, "cb-home-prot", { isPhoto: true, isProtected: true });
    await flushWaitUntil(waitUntilTasks.splice(0));
    expect(tg.sendPhoto).toHaveBeenCalledTimes(1);
    expect(tg.deleteMessage).not.toHaveBeenCalled();
    expect(tg.sendMessage).not.toHaveBeenCalled();
  });

  it("scores exact > prefix > substring > typo tolerance (netflik, chatgtp, canfa) across name/aliases", async () => {
    const catalog: TelegramCatalogProduct[] = [
      { id: 1, name: "Netflix Private", name_en: "Netflix Private", category_id: 1, sort_order: 1, sold_count: 30, whatsapp_alias: "nf", aliases: '["netflex"]', price: 25000, stock: 12 },
      { id: 2, name: "ChatGPT Plus", name_en: "ChatGPT Plus", category_id: 1, sort_order: 2, sold_count: 50, whatsapp_alias: "gpt", aliases: null, price: 89000, stock: -1 },
      { id: 3, name: "Canva Pro", name_en: "Canva Pro", category_id: 2, sort_order: 3, sold_count: 20, whatsapp_alias: null, aliases: "canva edu", price: 15000, stock: 5 },
      { id: 4, name: "Netflix Profile", name_en: null, category_id: 1, sort_order: 4, sold_count: 40, whatsapp_alias: null, aliases: null, price: 12000, stock: 8 },
    ];
    expect(scoreTelegramProduct(catalog[0], "netflix private")).toBeGreaterThan(scoreTelegramProduct(catalog[3], "netflix"));
    expect(scoreTelegramProduct(catalog[0], "netflik")).toBeGreaterThan(0);
    expect(searchTelegramCatalog(catalog, "netflik").map((p) => p.name)).toContain("Netflix Private");
    expect(searchTelegramCatalog(catalog, "chatgtp")[0]?.name).toBe("ChatGPT Plus");
    expect(searchTelegramCatalog(catalog, "canfa")[0]?.name).toBe("Canva Pro");

    // Free text search directly without pending state, and /cari with keyword directly (stays text, not photo)
    tg.sendPhoto.mockClear();
    await handleCommand("netflik", buyer.id, "private", buyer);
    expect(tg.sendMessage.mock.calls.at(-1)?.[0]?.text).toContain("Hasil untuk “netflik”");
    expect(tg.sendPhoto).not.toHaveBeenCalled();

    await handleCommand("/cari doesnotexistxyz", buyer.id, "private", buyer);
    expect(tg.sendMessage.mock.calls.at(-1)?.[0]?.reply_markup).toEqual(searchNoResultsKeyboard({ locale: "id" }));

    // /start prd_1 opens product card directly + extras callback/photo routing compile safely
    await handleCommand("/start prd_1", buyer.id, "private", buyer);
    expect(tg.sendPhoto.mock.calls.at(-1)?.[0]?.caption).toContain("Netflix Private");
    await handleCallback("rst:1", buyer.id, 1, buyer);
    await handleShowProduct(buyer.id, 0, 1, buyer);
    expect(helpMessage({ locale: "id" })).toContain("Ketik nama produk untuk mencari.");
  });

  it("renders dot-thousands prices, qty presets, styles, OOS collapse, and QRIS display copy", () => {
    expect(buttonPrice(19500)).toBe("Rp19.500");
    expect(buttonPrice(50000)).toBe("Rp50.000");

    const qk = qtyKeyboard({ productId: 1, variantId: 2, stock: 48, qty: 5, price: 19500, minQty: 1 });
    const presetRow = qk.inline_keyboard[0];
    expect(presetRow.map((b) => [b.text, b.callback_data])).toEqual([
      ["1", "q:1:2:1"],
      ["5", "q:1:2:5"],
      ["10", "q:1:2:10"],
    ]);
    for (const b of presetRow) expect(b.style).toBe("success");
    const flatQty = qk.inline_keyboard.flat();
    expect(flatQty.find((b) => b.callback_data === "qinput:1:2")?.style).toBe("primary");
    expect(flatQty.some((b) => b.callback_data?.startsWith("pay:"))).toBe(false);
    expect(flatQty.some((b) => b.callback_data?.startsWith("cadd:"))).toBe(false);

    const ik = qrisInvoiceKeyboard("AXV-1");
    expect(ik.inline_keyboard.flat().find((b) => b.callback_data === "refresh:AXV-1")?.style).toBe("primary");
    expect(ik.inline_keyboard.flat().find((b) => b.callback_data === "cancel:AXV-1")?.style).toBe("danger");

    const hk = homeKeyboard("id");
    expect(hk.inline_keyboard[0][0]).toMatchObject({ text: "🛍 Apps & Tools Premium", callback_data: "cats:0", style: "success" });
    expect(hk.inline_keyboard[1]).toEqual([
      { text: "📈 Sosmed Pedia", callback_data: "pdh", style: "success" },
      { text: "🎮 Top Up Games", callback_data: "gmh", style: "success" },
    ]);
    expect(hk.inline_keyboard[2][0]?.style).toBe("primary");

    const vk = variantsKeyboard(9, [
      { id: 1, label: "Head", price: 19500, stock: 48 },
      { id: 2, label: "Sol", price: 29500, stock: 0 },
    ]);
    // Owner 2026-11-25: sold-out variants stay visible as red ❌ buttons, while restock alert button stays retired.
    expect(vk.inline_keyboard.flat().some((b) => b.callback_data === "rst:9")).toBe(false);
    expect(vk.inline_keyboard.flat().some((b) => b.callback_data === "soldout" && b.style === "danger" && b.text.startsWith("❌ "))).toBe(true);

    const methodDetails = paymentMethodOfferDetails([{ kind: "qris", label: "QRIS Dinamis" }]);
    expect(methodDetails).toEqual(["QRIS: semua e-wallet &amp; m-banking."]);
  });

  it("moves the five non-empty categories behind Apps & Tools Premium and preserves translated navigation", async () => {
    // Seed purchasable Telegram products in 5 categories (leave id=4 Bundle Hemat empty).
    fx.sql.prepare("UPDATE products SET category_id=1 WHERE id=1").run();
    const extraProducts: [number, number, string, string][] = [
      [2, 2, "Spotify Premium", "spotify-premium"],
      [3, 3, "Notion Plus", "notion-plus"],
      [4, 5, "Canva Pro", "canva-pro"],
      [5, 6, "Surfshark VPN", "surfshark-vpn"],
    ];
    for (const [id, catId, name, slug] of extraProducts) {
      fx.sql.prepare(
        "INSERT INTO products(id,category_id,name,slug,price,stock,is_active,telegram_enabled) VALUES(?,?,?,?,20000,10,1,1)",
      ).run(id, catId, name, slug);
      fx.sql.prepare(
        "INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,is_active) VALUES(?,?,?,?,20000,10,'manual',1)",
      ).run(id + 10, id, `SKU-CAT-${id}`, "1 Bulan");
    }

    // 1. Indonesian /start: 5 non-empty categories (3 rows) -> Lihat Semua Katalog -> Pesanan/Bantuan -> 🇮🇩 Bahasa/Web.
    tg.sendPhoto.mockClear();
    await handleCommand("/start", buyer.id, "private", buyer);
    const idKb = tg.sendPhoto.mock.calls.at(-1)?.[0]?.reply_markup as {
      inline_keyboard: { text: string; callback_data?: string; url?: string; style?: string }[][];
    };
    expect(idKb.inline_keyboard[0]).toEqual([{text:"🛍 Apps & Tools Premium",callback_data:"cats:0",style:"success"}]);
    expect(idKb.inline_keyboard.flat().some(b=>b.callback_data?.startsWith("cat:"))).toBe(false);

    // 2. Switch to English via callback: home keyboard updates with translated categories & 🇬🇧 Language.
    tg.safeEditOrSend.mockClear();
    tg.editMessageText.mockClear();
    await handleCallback("lang:en", buyer.id, 55, buyer, "cb-switch-en");
    const enEditKb = tg.safeEditOrSend.mock.calls.at(-1)?.[0]?.reply_markup as {
      inline_keyboard: { text: string; callback_data?: string; url?: string; style?: string }[][];
    };
    expect(enEditKb.inline_keyboard.at(-1)?.[0].text).toBe("🇬🇧 Language");
    await handleCallback("cats:0", buyer.id, 55, buyer, undefined, {isPhoto:true});
    const catKb = tg.editMessageMedia.mock.calls.at(-1)?.[0]?.reply_markup;
    expect(catKb?.inline_keyboard.flat().filter(b=>b.callback_data?.startsWith("cat:")).map(b=>b.text))
      .toEqual(["🤖 AI & Chatbot", "🎬 Streaming & Entertainment", "💼 Productivity & Office", "🎨 Design & Video", "🛠️ Developer & Tools"]);

    // 3. Tapping a category directly from the welcome photo uses editMessageMedia to swap to catalog photo with localized EN category heading.
    tg.editMessageMedia.mockClear();
    tg.editMessageCaption.mockClear();
    await POST(req({
      update_id: 9099,
      callback_query: {
        id: "cq-home-cat-en",
        from: buyer,
        message: {
          message_id: 200,
          chat: { id: buyer.id },
          photo: [{ file_id: "welcome-photo" }],
          caption: "Hi, Tester 👋\nWelcome to AXVARA",
        },
        data: "cat:2:0",
      },
    }));
    expect(tg.editMessageMedia).toHaveBeenCalledTimes(1);
    expect(tg.editMessageCaption).not.toHaveBeenCalled();
    const mediaCall = tg.editMessageMedia.mock.calls[0]?.[0];
    expect(mediaCall?.media.media).toBe("AgAC-mock-edited-id"); // cached by the Apps & Tools category screen
    expect(mediaCall?.media.caption).toContain("<b>Streaming &amp; Entertainment</b>");
  });
});
