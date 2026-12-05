// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PaymentMethodPicker } from "@/components/storefront/PaymentMethodPicker";
import { GatewayPaymentPanel } from "@/components/storefront/GatewayPaymentPanel";
import type { PayOption, BinancePayView } from "@/lib/payment-ui";

afterEach(cleanup);

const OPTIONS: PayOption[] = [
  { id: "qris", kind: "qris", label: "QRIS", available: true },
  {
    id: "binance_pay",
    kind: "binance_pay",
    label: "Binance Pay",
    sublabel: "USDT",
    available: true,
    usdText: "1.63",
    payCurrency: "usdt",
    network: "binance_pay",
    rateText: "16000",
    baseText: "1.57",
    surchargeText: "0.06",
    surchargeBps: 0,
    feePayer: "merchant",
    senderGasExtra: false,
    fixedRate: false,
  },
  {
    id: "nowpayments:usdtbsc",
    kind: "crypto",
    label: "USDT",
    sublabel: "BNB Smart Chain",
    available: true,
    group: "stable",
    usdText: "1.69",
    payCurrency: "usdtbsc",
    network: "bsc",
    rateText: "16000",
    baseText: "1.57",
    surchargeText: "0.12",
    surchargeBps: 100,
    feePayer: "merchant",
    senderGasExtra: true,
    fixedRate: false,
    unavailableReason: null,
    minTotalText: null,
    minIdr: null,
  },
];

describe("Binance Pay storefront UI", () => {
  it("renders Binance Pay as a 1-click direct card in PaymentMethodPicker with 0% Gas badge", () => {
    const onSelect = vi.fn();
    render(
      <PaymentMethodPicker
        options={OPTIONS}
        selectedId="qris"
        onSelect={onSelect}
        locale="id"
      />,
    );

    const radio = document.querySelector('input[type="radio"][value="binance_pay"]') as HTMLInputElement;
    expect(radio).not.toBeNull();
    const card = radio.closest("label")!;
    expect(card.textContent).toContain("Binance Pay");
    expect(card.textContent).toContain("0% Gas");
    expect(card.textContent).toContain("US$1,63");

    fireEvent.click(radio);
    expect(onSelect).toHaveBeenCalledWith("binance_pay");
  });

  it("renders BinancePayPanel QR, exact 4dp amount, Binance ID, and interactive Order ID verification form", async () => {
    const verify = vi.fn(async (id: string) => ({ ok: true, message: `Verified ${id}` }));
    const payment: BinancePayView = {
      kind: "binance_pay",
      state: "pending",
      label: "Binance Pay",
      sublabel: "USDT",
      usdText: "1.63",
      payAmountText: "1.6347",
      payCurrency: "usdt",
      recipientId: "465516220",
      recipientName: "AXVARA",
      qrImageUrl: "/payments/binance-pay-qr.png",
      logo: "/payments/binance-pay.svg",
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      baseText: "1.57",
      surchargeText: "0.06",
      uniqueCode: 47,
    };

    render(
      <GatewayPaymentPanel
        payment={payment}
        locale="id"
        now={Date.now()}
        checking={false}
        onCheck={vi.fn()}
        contactKnown
        consent={{ busy: false, error: null, stale: false, onApprove: vi.fn() }}
        onVerifyBinanceOrderId={verify}
      />,
    );

    expect(screen.getByTestId("binance-pay-amount").textContent?.replace(/\s+/g, " ").trim()).toBe("1.6347 USDT");
    expect(screen.getByTestId("binance-pay-recipient").textContent?.trim()).toBe("465516220");
    const qrImg = screen.getByAltText("QR penerima Binance Pay");
    expect(qrImg.getAttribute("src")).toBe("/payments/binance-pay-qr.png");

    // Expand "Sudah bayar? Masukkan Order ID" form and submit
    fireEvent.click(screen.getByRole("button", { name: "Sudah bayar? Masukkan Order ID" }));
    const input = screen.getByPlaceholderText(/Order ID/i);
    fireEvent.change(input, { target: { value: "382194712345678901" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifikasi Order ID" }));

    await waitFor(() => expect(verify).toHaveBeenCalledWith("382194712345678901"));
    await waitFor(() => expect(document.body.textContent).toContain("Verified 382194712345678901"));
  });
});
