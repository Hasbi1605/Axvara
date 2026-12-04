import { describe, expect, it } from "vitest";
import {
  buildTopupQuote,
  estimateCryptoAmount,
  formatCryptoAddress,
  formatVaNumber,
  methodAvailable,
  parseTopupAmount,
  selectedMethod,
  TOPUP_METHODS,
  validTopupAmount,
} from "@/lib/console/topup";
import {
  cancelLocalInvoice,
  createLocalInvoice,
  markLocalInvoiceChecking,
  markLocalInvoicePaid,
  restoreLocalInvoice,
} from "@/lib/console/topup-invoice";

describe("console top-up quotes & methods", () => {
  it("uses storefront logos and the curated crypto asset list", () => {
    expect(new Set(TOPUP_METHODS.filter((method) => method.group === "crypto").map((method) => method.label)).size).toBe(10);
    expect(TOPUP_METHODS.filter((method) => method.group === "va")).toHaveLength(10);
    expect(TOPUP_METHODS.filter((method) => method.group === "ewallet")).toHaveLength(5);
    expect(TOPUP_METHODS.every((method) => method.logo.startsWith("/"))).toBe(true);
    expect(TOPUP_METHODS.find((method) => method.label === "QRIS Dinamis")?.logo).toBe("/brand/qris.svg");
    expect(TOPUP_METHODS.find((method) => method.label === "BRI Virtual Account")?.logo).toBe("/payments/bri.svg");
  });

  it("rejects hidden and out-of-range selections", () => {
    const bri = TOPUP_METHODS.find((item) => item.label === "BRI Virtual Account")!;
    const trx = TOPUP_METHODS.find((item) => item.id === "crypto:usdttrc20")!;
    expect(selectedMethod(bri.id, "crypto", null)).toBeNull();
    expect(selectedMethod(trx.id, "crypto", "USDC")).toBeNull();
    expect(selectedMethod(trx.id, "crypto", "USDT")).toEqual(trx);
    expect(methodAvailable(27_700, trx)).toBe(false);
    expect(buildTopupQuote(27_700, trx)).toBeNull();
    expect(methodAvailable(50_000, trx)).toBe(true);
    expect(buildTopupQuote(50_000, trx)).toMatchObject({ amount: 50_000, fee: 500, total: 50_500 });
    expect(methodAvailable(2_000_001, TOPUP_METHODS.find((item) => item.label === "GoPay")!)).toBe(false);
  });

  it("calculates fees across all valid amounts for qris, va, ewallet, and crypto", () => {
    expect(parseTopupAmount("100.000")).toBe(100_000);
    for (const invalid of ["", "12x000", "-10000", "100.50"]) expect(parseTopupAmount(invalid)).toBe(0);
    expect(validTopupAmount(9_999)).toBe(false);
    expect(validTopupAmount(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(buildTopupQuote(100_000_001, TOPUP_METHODS[0])).toBeNull();

    const qris = TOPUP_METHODS.find((item) => item.group === "qris")!;
    const bri = TOPUP_METHODS.find((item) => item.label === "BRI Virtual Account")!;
    const gopay = TOPUP_METHODS.find((item) => item.label === "GoPay")!;
    const shopeepay = TOPUP_METHODS.find((item) => item.label === "ShopeePay")!;

    expect(buildTopupQuote(100_000, qris)).toMatchObject({ fee: 0, total: 100_000 });
    expect(buildTopupQuote(27_700, bri)).toMatchObject({ fee: 3_500, total: 31_200 });
    expect(buildTopupQuote(100_000, bri)).toMatchObject({ fee: 3_500, total: 103_500 });
    expect(buildTopupQuote(27_700, gopay)).toMatchObject({ fee: 970, total: 28_670 });
    expect(buildTopupQuote(27_700, shopeepay)).toMatchObject({ fee: 831, total: 28_531 });

    expect(formatVaNumber("BCA Virtual Account", "1700000000000")).toMatch(/^39012\d{11}$/);
    expect(formatCryptoAddress("usdttrc20", "TOP-20261203-ABCDEF")).toMatch(/^T/);
    expect(formatCryptoAddress("btc", "TOP-20261203-ABCDEF")).toMatch(/^bc1q/);
    expect(Number(estimateCryptoAmount(160_000, "USDT"))).toBeCloseTo(10, 2);
  });

  it("manages invoice lifecycle, checking, paid, expiry, and terminal immutability", () => {
    const qris = TOPUP_METHODS.find((item) => item.group === "qris")!;
    const invoice = createLocalInvoice(100_000, qris, 1_700_000_000_000)!;
    expect(invoice.code).toMatch(/^TOP-\d{8}-/);
    expect(invoice.uniqueCode).toBeGreaterThanOrEqual(101);
    expect(invoice.payableTotal).toBe(100_000 + (invoice.uniqueCode ?? 0));
    expect(invoice.payPayload).toContain("AXVARA");

    expect(restoreLocalInvoice(JSON.stringify(invoice), 1_700_000_000_500)?.status).toBe("pending");
    const checking = markLocalInvoiceChecking(invoice, 1_700_000_000_500);
    expect(checking.status).toBe("checking");
    const paid = markLocalInvoicePaid(checking);
    expect(paid.status).toBe("paid");
    expect(cancelLocalInvoice(paid, 1_700_000_000_500).status).toBe("paid");

    const expired = restoreLocalInvoice(JSON.stringify(invoice), invoice.expiresAt)!;
    expect(expired.status).toBe("expired");
    expect(cancelLocalInvoice(expired).status).toBe("expired");
    expect(markLocalInvoicePaid(expired).status).toBe("expired");
    expect(cancelLocalInvoice(invoice, 1_700_000_000_500).status).toBe("cancelled");
  });
});
