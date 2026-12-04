import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ send: vi.fn(async (_payload?: unknown) => ({ ok: true })) }));
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: mocks.send,
  sendPhoto: vi.fn(),
  sendChatAction: vi.fn(),
  showLoadingBar: vi.fn(),
  safeEditOrSend: vi.fn(),
}));

import { isValidContactPhone } from "@/lib/telegram/handlers/payment-contact";
import { isValidWaNumber, normalizeWa, parseBuyerContact } from "@/lib/order-contact";
import { normalizeWhatsAppTarget } from "@/lib/whatsapp/gateway";
import { webPaidAdminKeyboard } from "@/lib/telegram/keyboards";
import { orderPaidMessage } from "@/lib/telegram/messages/status";
import { WR_QUEUED_MAX_HOURS } from "@/lib/warung-rebahan/delivery-class";
import { notifyPaymentMaintenance } from "@/lib/telegram/payment-maintenance";
import { PAYMENT_MANUAL_ORDER_URL } from "@/lib/payment-maintenance";

describe("FX-13 X4-3 — Telegram phone validator shares the web rule", () => {
  it("rejects numbers the web checkout rejects", () => {
    expect(isValidWaNumber("12345678")).toBe(false);
    expect(isValidContactPhone("12345678")).toBe(false);
    expect(isValidContactPhone("12345678901234567890")).toBe(false);
  });

  it("accepts web-format Indonesian and international (Malaysia, SG, BN, US, UK) WhatsApp numbers", () => {
    for (const ok of [
      "081234567890",
      "+6281234567890",
      "6281234567890",
      "0812-3456-7890",
      "+60123456789",
      "+60 11-1234 5678",
      "60123456789",
      "0060123456789",
      "+65 9123 4567",
      "+673 812 3456",
      "+1 (415) 555-2671",
      "+44 7700 900077",
    ]) {
      expect(isValidWaNumber(ok)).toBe(true);
      expect(isValidContactPhone(ok)).toBe(true);
    }
    expect(normalizeWa("+60 12-345 6789")).toBe("60123456789");
    expect(normalizeWa("0060123456789")).toBe("60123456789");
    expect(parseBuyerContact("+60 12-345 6789")).toEqual({ kind: "wa", value: "60123456789" });
    expect(normalizeWhatsAppTarget("+60 12-345 6789")).toBe("60123456789@s.whatsapp.net");
    expect(normalizeWhatsAppTarget("120363024823948293")).toBe("120363024823948293");
    const adminKb = webPaidAdminKeyboard({ customerWa: "60123456789", orderCode: "AXV-20261204-ABCDEF12", siteUrl: "https://axvara.tech" });
    expect(adminKb.inline_keyboard[0][0].url).toBe("https://wa.me/60123456789");
    expect(isValidWaNumber("+6208123456789")).toBe(false);
    expect(isValidWaNumber("0712345678")).toBe(false);
  });
});

describe("FX-13 X4-5 — paid message uses the shared manual-wait ETA", () => {
  it("manual delivery cites the canonical queue ceiling", () => {
    const id = orderPaidMessage("AXV-20260101-ABCDEF12", "Produk", "manual");
    expect(id).toContain(`maksimal ${WR_QUEUED_MAX_HOURS} jam`);
    expect(id).toContain("umumnya kurang dari 1 jam");
    const en = orderPaidMessage("AXV-20260101-ABCDEF12", "Produk", "manual", { locale: "en" });
    expect(en).toContain(`up to ${WR_QUEUED_MAX_HOURS} hours`);
  });

  it("queued delivery cites the same ceiling", () => {
    const id = orderPaidMessage("AXV-20260101-ABCDEF12", "Produk", "queued");
    expect(id).toContain(`${WR_QUEUED_MAX_HOURS} jam`);
  });
});

describe("FX-13 X4-8 — maintenance notice points to admin contact in ID+EN", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MAINTENANCE", "true");
    mocks.send.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("offers a bilingual admin-contact CTA, not 'order manual via WhatsApp'", async () => {
    expect(await notifyPaymentMaintenance(123)).toBe(true);
    const payload = mocks.send.mock.calls[0]?.[0] as { text: string; reply_markup: unknown };
    expect(payload.text).toContain("hubungi admin");
    expect(payload.text).toContain("the admin for help");
    expect(payload.text).toContain("website or Telegram bot");
    expect(payload.text).not.toMatch(/manual order/i);
    expect(payload.text).not.toContain("order manual lewat WhatsApp");
    const kb = JSON.stringify(payload.reply_markup);
    expect(kb).toContain(PAYMENT_MANUAL_ORDER_URL);
    expect(kb).not.toContain("Order manual via WhatsApp");
  });
});
