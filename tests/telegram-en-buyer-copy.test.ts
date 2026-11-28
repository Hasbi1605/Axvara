// Telegram bot: English buyers get English end-to-end (credential DM, S&K,
// /garansi, buyer notices, invoice errors, buyer-input prompts, sold-out alert).
// Indonesian output stays byte-identical (each EN case has an ID twin).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";

const api = vi.hoisted(() => ({ send: vi.fn(), edit: vi.fn(), photo: vi.fn(), answer: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: api.send,
  safeEditOrSend: api.edit,
  sendPhoto: api.photo,
  sendChatAction: vi.fn(async () => ({ ok: true })),
  answerCallbackQuery: api.answer,
  deleteMessage: api.del,
  withLoadingIndicator: vi.fn(async (_c: number, _l: string, work: (b: () => Promise<void>) => Promise<void>) => work(async () => {})),
}));
vi.mock("@/lib/telegram/payment-maintenance", () => ({ notifyPaymentMaintenance: async () => false }));

let fx: ReturnType<typeof createD1Fixture>;
const BUYER = 880011;
const buyer = { id: BUYER, first_name: "Eli" };
const CODE = "AXV-20261128-ENCOPY01";

const sent = () => api.send.mock.calls.map(call => call[0] as { chat_id: unknown; text?: string; reply_markup?: unknown });
const sentText = () => sent().map(call => String(call.text ?? "")).join("\n---\n");
const callbacksOf = (markup: unknown) => JSON.stringify(markup ?? {});

function seed(locale: "id" | "en") {
  fx.sql.exec(`INSERT INTO products(id,name,slug,price,stock,source,telegram_enabled) VALUES (3,'Canva Pro','canva-pro',3000,10,'manual',1)`);
  fx.sql.prepare(`INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,warranty_type,admin_terms,admin_activation,admin_terms_en,admin_activation_en)
    VALUES(30,3,'CANVA','1 Bulan',3000,10,'manual','none',?,?,?,?)`)
    .run("Jangan mengubah password.", "Buka aplikasi Canva.", "Do not change the password.", "Open the Canva app.");
  fx.sql.prepare("INSERT INTO telegram_users(user_id,chat_id,first_name,locale) VALUES(?,?,?,?)").run(String(BUYER), String(BUYER), "Eli", locale);
  fx.sql.prepare(`INSERT INTO orders
    (code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,status,payment_status,sales_channel,telegram_chat_id,telegram_user_id,locale,variant_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(CODE, "Eli", "", "", JSON.stringify([{ product_id: 3, variant_id: 30, name: "Canva Pro — 1 Bulan", price: 3000, qty: 1 }]),
      3000, "qris", "lunas", "paid", "telegram", String(BUYER), String(BUYER), locale, 30);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.send.mockResolvedValue({ ok: true, result: { message_id: 1 } });
  api.edit.mockResolvedValue({ ok: true });
  api.photo.mockResolvedValue({ ok: true });
  api.answer.mockResolvedValue({ ok: true });
  api.del.mockResolvedValue({ ok: true });
  vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:abc");
  vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
  fx = createD1Fixture();
});
afterEach(() => { fx.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("credential DM follows order locale (send.ts path)", () => {
  it.each([
    ["en", "Product ready", "Do not change the password.", "Open the Canva app.", "Warranty claim terms"],
    ["id", "Produk siap", "Jangan mengubah password.", "Buka aplikasi Canva.", "Syarat klaim garansi"],
  ] as const)("locale %s", async (locale, ready, terms, activation, claim) => {
    seed(locale);
    const { sendToRecipient } = await import("@/lib/fulfillment/delivery/send");
    await sendToRecipient("telegram", String(BUYER), CODE, "mail@x.test|secret", 1, createDatabaseAccess(fx.db), 30, "Canva Pro");
    const text = sentText();
    expect(text).toContain(ready);
    expect(text).toContain(terms);
    expect(text).toContain(activation);
    expect(text).toContain(claim);
    if (locale === "en") {
      expect(text).not.toContain("Produk siap");
      expect(text).not.toContain("Syarat klaim garansi");
      expect(text).not.toContain("Jangan mengubah password.");
    } else {
      expect(text).not.toContain("Product ready");
      expect(text).not.toContain("Do not change the password.");
    }
  });
});

describe("resolveCredentialTerms* uses admin EN columns", () => {
  it("returns EN admin copy for en and ID admin copy for id", async () => {
    seed("en");
    const { resolveCredentialTermsForVariants, resolveCredentialTermsByItem } = await import("@/lib/orders/credential-terms");
    const db = createDatabaseAccess(fx.db);
    const en = (await resolveCredentialTermsForVariants([30], db, "en")).get(30);
    expect(JSON.stringify(en)).toContain("Do not change the password.");
    expect(JSON.stringify(en)).toContain("Open the Canva app.");
    const id = (await resolveCredentialTermsForVariants([30], db)).get(30);
    expect(JSON.stringify(id)).toContain("Jangan mengubah password.");
    expect(JSON.stringify(id)).not.toContain("Do not change");
    const byItem = (await resolveCredentialTermsByItem(CODE, db, "en")).get(0);
    expect(JSON.stringify(byItem)).toContain("Open the Canva app.");
  });
});

describe("/garansi and warranty button", () => {
  it("messages: EN is faithful, ID unchanged", async () => {
    const { warrantyFullMessage, warrantyTermsMessage, warrantyClaimMessage } = await import("@/lib/telegram/messages");
    const id = warrantyFullMessage();
    expect(id).toContain("WAJIB BACA SEBELUM BELI");
    expect(id).toBe(warrantyFullMessage({ locale: "id" }));
    expect(id).toBe([warrantyTermsMessage(), "", warrantyClaimMessage()].join("\n"));
    const en = warrantyFullMessage({ locale: "en" });
    expect(en).toContain("READ BEFORE BUYING");
    expect(en).toContain("1×24 hours to 30 days");
    expect(en).toContain("WARRANTY CLAIM TERMS");
    expect(en).toContain("max 2–3 replacements");
    expect(en).toContain("maximum of 3 days");
    expect(en).toContain("<b>Warranty is VOID if:</b>");
    expect(en).not.toMatch(/GARANSI|garansi|Harga di sini/);
    // Same six rules in both languages.
    expect((en.match(/[1-6]️⃣/g) ?? []).length).toBe((id.match(/[1-6]️⃣/g) ?? []).length);
  });

  it("keyboard follows locale", async () => {
    const { warrantyKeyboard } = await import("@/lib/telegram/keyboards");
    expect(JSON.stringify(warrantyKeyboard())).toContain("Lanjut Belanja");
    const en = JSON.stringify(warrantyKeyboard({ locale: "en" }));
    expect(en).toContain("Continue Shopping");
    expect(en).toContain("Main Menu");
  });

  it("/garansi and the warranty callback answer in the saved locale", async () => {
    seed("en");
    const { handleCommand } = await import("@/lib/telegram/handlers/command");
    const { handleCallback } = await import("@/lib/telegram/handlers/callback");
    await handleCommand("/garansi", BUYER, "private", buyer);
    expect(String(sent().at(-1)?.text)).toContain("READ BEFORE BUYING");
    expect(callbacksOf(sent().at(-1)?.reply_markup)).toContain("Continue Shopping");
    api.send.mockClear();
    await handleCallback("warranty", BUYER, 5, buyer, "cb1");
    expect(String(sent().at(-1)?.text)).toContain("WARRANTY CLAIM TERMS");
    fx.sql.prepare("UPDATE telegram_users SET locale='id' WHERE user_id=?").run(String(BUYER));
    api.send.mockClear();
    await handleCommand("/garansi", BUYER, "private", buyer);
    expect(String(sent().at(-1)?.text)).toContain("WAJIB BACA SEBELUM BELI");
  });
});

describe("notify-buyer Telegram chat text", () => {
  it.each([
    ["en", "Payment proof rejected", "Reason: blur", "Your order is not paid yet"],
    ["id", "Bukti pembayaran ditolak", "Alasan: blur", "Pesananmu belum lunas"],
  ] as const)("proof rejected (%s)", async (locale, title, reason, tail) => {
    seed(locale);
    const { notifyBuyerProofRejected } = await import("@/lib/notify-buyer");
    await notifyBuyerProofRejected(CODE, "blur", createDatabaseAccess(fx.db));
    const text = sentText();
    expect(text).toContain(title);
    expect(text).toContain(reason);
    expect(text).toContain(tail);
  });

  it("every Telegram notice is English for an EN order", async () => {
    seed("en");
    const db = createDatabaseAccess(fx.db);
    const n = await import("@/lib/notify-buyer");
    await n.notifyBuyerProofPendingHook(CODE, db);
    await n.notifyBuyerDeliveryFailed(CODE, db);
    await n.notifyBuyerWrBlocked(CODE, db);
    await n.notifyBuyerSkBlocked(CODE, db);
    await n.notifyBuyerPaymentReceived(CODE, db);
    const text = sentText();
    for (const expected of [
      "Proof received", "Product delivery problem", "Order temporarily delayed", "Payment received",
      "Reply to this message if you have not heard back.",
    ]) expect(text).toContain(expected);
    for (const forbidden of ["Bukti diterima", "Pengiriman produk bermasalah", "Pesanan tertunda sementara", "Pembayaran diterima", "Balas pesan ini"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("ID notices stay byte-identical", async () => {
    seed("id");
    const { notifyBuyerWrBlocked } = await import("@/lib/notify-buyer");
    await notifyBuyerWrBlocked(CODE, createDatabaseAccess(fx.db));
    expect(String(sent().at(-1)?.text)).toBe(
      `⏳ <b>Pesanan tertunda sementara</b>\nOrder: <code>${CODE}</code>\n\n`
      + "Pembayaranmu sudah kami terima, tetapi stok produk sedang disiapkan ulang "
      + "sehingga pengiriman tertunda. Pesananmu tetap antre dan diproses otomatis "
      + "begitu stok siap — tidak perlu bayar ulang.\n\nBalas pesan ini bila belum ada kabar.",
    );
  });
});

describe("invoice entry errors are English for EN buyers", () => {
  it.each([
    ["en", "Something went wrong", "Home"],
    ["id", "Terjadi kesalahan", "Menu"],
  ] as const)("unknown variant (%s)", async (locale, text, home) => {
    seed(locale);
    vi.stubEnv("PAYMENTS_ACTIVE_QRIS_PROVIDER", "gopay");
    const { handlePayWithQris } = await import("@/lib/telegram/handlers/invoice");
    await handlePayWithQris(BUYER, 1, 3, 999, 1, buyer, false, "tag");
    const last = sent().at(-1)!;
    // Either the QRIS-not-configured gate or the variant error; both are localized.
    const body = String(last.text);
    if (locale === "en") {
      expect(body).toMatch(/Something went wrong|not available yet/);
      expect(body).not.toMatch(/Terjadi kesalahan|belum tersedia/);
    } else {
      expect(body).toMatch(/Terjadi kesalahan|belum tersedia/);
      void text;
    }
    expect(callbacksOf(last.reply_markup)).toContain(home);
  });
});

describe("buyer-input prompts follow the saved locale", () => {
  function seedMuse(locale: "id" | "en") {
    fx.sql.exec(`INSERT INTO products(id,name,slug,price,stock,source,telegram_enabled) VALUES (7,'Muse Buff','muse-buff',5000,-1,'manual',1)`);
    fx.sql.exec(`INSERT INTO product_variants(id,product_id,sku,label,price,stock,fulfillment_mode,warranty_type,buyer_field_key,max_qty)
      VALUES(70,7,'MUSE','1B',5000,-1,'manual','none','muse_invite_code',30)`);
    fx.sql.prepare("INSERT INTO telegram_users(user_id,chat_id,first_name,locale) VALUES(?,?,?,?)").run(String(BUYER), String(BUYER), "Eli", locale);
  }

  it.each([
    ["en", "Send your Muse Invite Code", "Invalid quantity. Choose 1–30 for Muse Buff."],
    ["id", "Kirim Kode Invite Muse", "Jumlah tidak valid. Pilih 1–30 untuk Buff Muse."],
  ] as const)("Muse prompt + qty error (%s)", async (locale, prompt, qtyError) => {
    seedMuse(locale);
    const { requestBuyerInput } = await import("@/lib/telegram/handlers/buyer-input");
    expect(await requestBuyerInput(BUYER, { id: BUYER }, 7, 70, 5)).toBe(true);
    expect(sentText()).toContain(prompt);
    api.send.mockClear();
    expect(await requestBuyerInput(BUYER, { id: BUYER }, 7, 70, 99)).toBe(true);
    expect(sentText()).toContain(qtyError);
  });

  it("invalid Muse code reply is English for EN buyers", async () => {
    seedMuse("en");
    const { requestBuyerInput, handleBuyerInput } = await import("@/lib/telegram/handlers/buyer-input");
    await requestBuyerInput(BUYER, { id: BUYER }, 7, 70, 1);
    api.send.mockClear();
    expect(await handleBuyerInput("!!", BUYER, buyer)).toBe(true);
    expect(sentText()).toContain("Invalid code or the variant changed.");
  });
});

describe("sold-out alert and group redirect", () => {
  async function webhook(update: Record<string, unknown>) {
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "fixture-secret");
    vi.stubEnv("ADMIN_JWT_SECRET", "fixture-admin-secret");
    vi.stubEnv("BUYER_ORDER_ACCESS_SECRET", "fixture-buyer-secret");
    const { POST } = await import("@/app/api/telegram/webhook/route");
    return POST(new NextRequest("http://localhost/api/telegram/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "fixture-secret" },
      body: JSON.stringify(update),
    }));
  }
  const soldout = (id: number) => ({
    update_id: id,
    callback_query: { id: `cq${id}`, from: { id: BUYER, first_name: "Eli" }, data: "soldout", message: { message_id: 3, chat: { id: BUYER, type: "private" } } },
  });

  it.each([
    ["en", "This variant is sold out."],
    ["id", "Varian ini sedang habis."],
  ] as const)("soldout alert (%s)", async (locale, text) => {
    seed(locale);
    const res = await webhook(soldout(locale === "en" ? 9101 : 9102));
    expect(res.status).toBe(200);
    expect(api.answer).toHaveBeenCalledWith(expect.stringMatching(/^cq/), text, true);
  });

  it("group redirect message has an EN twin with the same deep link", async () => {
    const { groupCheckoutRedirectMessage } = await import("@/lib/telegram/messages/group");
    const id = groupCheckoutRedirectMessage("axvara_bot");
    const en = groupCheckoutRedirectMessage("axvara_bot", { locale: "en" });
    expect(id).toContain("Lanjut di chat pribadi");
    expect(en).toContain("Continue in the private chat");
    expect(en).toContain("https://t.me/axvara_bot?start=beli");
    expect(en).toContain("Product credentials are never sent to groups.");
  });
});

describe("orders screens", () => {
  it("variantButtonDuration translates the stored duration label for EN", async () => {
    const { variantButtonDuration } = await import("@/lib/telegram/keyboards");
    expect(variantButtonDuration({ label: "Premium", duration_label: "1 Bulan" }, "en")).toBe("1 Month");
    expect(variantButtonDuration({ label: "Premium", duration_label: "1 Bulan" }, "id")).toBe("1 Bulan");
  });

  it("order status shows translated item names for EN and original for ID", async () => {
    seed("en");
    const { handleOrderStatus } = await import("@/lib/telegram/handlers/orders");
    await handleOrderStatus(BUYER, CODE, BUYER);
    expect(sentText()).toContain("Canva Pro — 1 Month");
    api.send.mockClear();
    fx.sql.prepare("UPDATE orders SET locale='id' WHERE code=?").run(CODE);
    await handleOrderStatus(BUYER, CODE, BUYER);
    expect(sentText()).toContain("Canva Pro — 1 Bulan");
  });

  it("order not found and cancel confirmation are English for EN buyers", async () => {
    seed("en");
    const { handleOrderStatus } = await import("@/lib/telegram/handlers/orders");
    await handleOrderStatus(BUYER, "AXV-20261128-MISSING1", BUYER);
    expect(String(sent().at(-1)?.text)).toContain("Order not found");
    api.send.mockClear();
    const { handleCallback } = await import("@/lib/telegram/handlers/callback");
    await handleCallback(`cancel:${CODE}`, BUYER, 4, buyer);
    expect(String(sent().at(-1)?.text)).toBe(`Cancel order ${CODE}?`);
    expect(callbacksOf(sent().at(-1)?.reply_markup)).toContain("Yes, Cancel");
    api.send.mockClear();
    await handleCallback("order:AXV-20261128-OTHER001", BUYER, 4, buyer);
    expect(String(sent().at(-1)?.text)).toContain("This order is not yours");
  });

  it("warranty claim screen uses EN rules for an EN order", async () => {
    seed("en");
    const { handleWarrantyClaim } = await import("@/lib/telegram/handlers/orders");
    await handleWarrantyClaim(BUYER, 5, CODE, buyer);
    const text = String(api.edit.mock.calls.at(-1)?.[0]?.text ?? "");
    expect(text).toContain("Warranty Claim");
    expect(text).toContain("1. Warranty is provided as a replacement / repair.");
    expect(text).not.toContain("Garansi berupa penggantian");
  });
});
