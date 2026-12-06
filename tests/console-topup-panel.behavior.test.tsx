// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BuyerTopupPanel } from "@/components/console/BuyerTopupPanel";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  document.cookie = "axv_locale=; Max-Age=0; Path=/";
});

function buildPaymentMethods(amount: number) {
  return [
    {
      id: "qris",
      kind: "qris",
      label: "QRIS",
      sublabel: null,
      account_number: "",
      account_name: "",
      qris_url: null,
      currency: "IDR",
      available: true,
    },
    {
      id: "sekalipay_gateway:BCA",
      kind: "gateway",
      label: "BCA Virtual Account",
      sublabel: "Estimasi biaya pembayaran",
      account_number: "",
      currency: "IDR",
      available: amount >= 10_000,
      group: "va",
      limits: { min: 10_000, max: 10_000_000 },
      gateway: { channel: "BCA", estimated_fee: 4_000, estimated_total: amount + 4_000, idr_subtotal: amount },
    },
    {
      id: "sekalipay_gateway:SHOPEEPAY",
      kind: "gateway",
      label: "ShopeePay",
      sublabel: "Estimasi biaya pembayaran",
      account_number: "",
      currency: "IDR",
      available: amount >= 10_000,
      group: "ewallet",
      limits: { min: 10_000, max: 2_000_000 },
      gateway: {
        channel: "SHOPEEPAY",
        estimated_fee: Math.round(amount * 0.03),
        estimated_total: amount + Math.round(amount * 0.03),
        idr_subtotal: amount,
      },
    },
    {
      id: "binance_pay",
      kind: "binance_pay",
      label: "Binance Pay",
      sublabel: "USDT",
      currency: "USD",
      available: true,
      pay_currency: "usdt",
      network: "binance_pay",
      amount_text: (amount / 16_000 + 0.06).toFixed(2),
      base_cents: Math.round((amount / 16_000) * 100),
      surcharge_cents: 6,
      total_cents: Math.round((amount / 16_000) * 100) + 6,
      usd: { rate_text: "16000.00" },
    },
    {
      id: "nowpayments:usdtbsc",
      kind: "crypto",
      label: "USDT",
      sublabel: "BNB Smart Chain",
      group: "stable",
      currency: "USD",
      available: true,
      pay_currency: "usdtbsc",
      network: "bsc",
      amount_text: (amount / 16_000 + 0.12).toFixed(2),
      base_cents: Math.round((amount / 16_000) * 100),
      surcharge_cents: 12,
      surcharge_bps: 100,
      fee_payer: "merchant",
      sender_gas_extra: true,
      fixed_rate: false,
      usd: { rate_text: "16000.00" },
    },
    {
      id: "nowpayments:usdttrc20",
      kind: "crypto",
      label: "USDT",
      sublabel: "TRON (TRC20)",
      group: "stable",
      currency: "USD",
      available: false,
      pay_currency: "usdttrc20",
      network: "trx",
      unavailable_reason: "below_min",
      min_total_cents: 500,
      min_idr_subtotal: 80_000,
    },
  ];
}

const SAMPLE_RECENT = [
  {
    code: "AXV-20261206-PAID0001",
    amount: 100_000,
    payable_amount: 100_123,
    pay_amount_text: null,
    pay_currency: null,
    method: "qris",
    payment_method: "qris",
    provider: "gopay",
    method_label: "QRIS",
    status: "lunas",
    created_at: "2026-12-06 03:00:00",
    paid_at: "2026-12-06 03:01:00",
    expires_at: "2026-12-06 03:15:00",
  },
  {
    code: "AXV-20261206-CANC0002",
    amount: 50_000,
    payable_amount: 54_000,
    pay_amount_text: null,
    pay_currency: null,
    method: "gateway",
    payment_method: "sekalipay_gateway:BCA",
    provider: "sekalipay_gateway",
    method_label: "BCA Virtual Account",
    status: "dibatalkan",
    created_at: "2026-12-05 14:00:00",
    paid_at: null,
    expires_at: "2026-12-05 14:30:00",
  },
  {
    code: "AXV-20261206-EXPI0003",
    amount: 25_000,
    payable_amount: null,
    pay_amount_text: "1.6234",
    pay_currency: "usdt",
    method: "crypto",
    payment_method: "binance_pay",
    provider: "binance_pay",
    method_label: "Binance Pay · USDT",
    status: "kadaluarsa",
    created_at: "2026-12-04 10:00:00",
    paid_at: null,
    expires_at: "2026-12-04 10:15:00",
  },
];

describe("BuyerTopupPanel 2-panel hierarchy, accordions, custom amounts, VA/E-Wallet, and history", () => {
  it("supports custom amount input, exclusive accordions (VA/E-Wallet/Crypto+Binance Pay), automatic profile phone (no phone field), gateway invoice & fee consent, and consistent status badges", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    const futureIso = new Date(Date.now() + 25 * 60_000).toISOString();

    const fetcher = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = (init?.method ?? "GET").toUpperCase();
      if (u.includes("/api/account/session")) {
        return Response.json({
          user: {
            id: "u_topup_1",
            email: "hasbi@example.com",
            name: "Hasbi",
            whatsapp: "6281234567890",
            referralCode: "HASBI001",
            hasGoogle: true,
            hasPassword: false,
            hasPin: false,
            totpEnabled: false,
            notifPrefs: { orders: true, topup: true, affiliate: true },
          },
          currentSessionId: "s1",
        });
      }
      if (u.includes("/api/account/wallet/topup")) {
        if (method === "POST") {
          createdPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return Response.json(
            {
              ok: true,
              bill: {
                code: "AXV-20261206-GWVA0001",
                amount: createdPayload.amount,
                method: "gateway",
                payment_method: "sekalipay_gateway:BCA",
                status: "pending",
                payment_status: "pending",
                expires_at: futureIso,
                payable_amount: Number(createdPayload.amount) + 4_500,
                tx_status: "pending",
                pay_currency: null,
                pay_network: null,
                pay_address: null,
                pay_amount_text: null,
                qris_url: null,
                gateway_channel: "BCA",
                gateway_label: "BCA Virtual Account",
                gateway_fee: 4_500,
                gateway_estimated_fee: 4_000,
                fee_consent_required: true,
                gateway_virtual_account: null,
                gateway_checkout_url: null,
                direct_url: null,
                expired: 0,
                last_error: null,
                provider: "sekalipay_gateway",
              },
              recent_topups: [
                {
                  code: "AXV-20261206-GWVA0001",
                  amount: Number(createdPayload.amount),
                  payable_amount: Number(createdPayload.amount) + 4_500,
                  pay_amount_text: null,
                  pay_currency: null,
                  method: "gateway",
                  payment_method: "sekalipay_gateway:BCA",
                  provider: "sekalipay_gateway",
                  method_label: "BCA Virtual Account",
                  status: "pending",
                  created_at: "2026-12-06 04:00:00",
                  paid_at: null,
                  expires_at: futureIso,
                },
                ...SAMPLE_RECENT,
              ],
            },
            { status: 201 },
          );
        }
        if (method === "PATCH") {
          return Response.json({
            ok: true,
            bill: {
              code: "AXV-20261206-GWVA0001",
              amount: 75_000,
              method: "gateway",
              payment_method: "sekalipay_gateway:BCA",
              status: "pending",
              payment_status: "pending",
              expires_at: futureIso,
              payable_amount: 79_500,
              tx_status: "pending",
              pay_currency: null,
              pay_network: null,
              pay_address: null,
              pay_amount_text: null,
              qris_url: null,
              gateway_channel: "BCA",
              gateway_label: "BCA Virtual Account",
              gateway_fee: 4_500,
              gateway_estimated_fee: 4_000,
              fee_consent_required: false,
              gateway_virtual_account: "8077081234567890",
              gateway_checkout_url: "https://sekalipay.com/checkout/INV-1",
              direct_url: "https://sekalipay.com/pay/INV-1",
              expired: 0,
              last_error: null,
              provider: "sekalipay_gateway",
            },
          });
        }
        if (method === "DELETE") {
          return Response.json({
            ok: true,
            recent_topups: [
              {
                code: "AXV-20261206-GWVA0001",
                amount: 75_000,
                payable_amount: 79_500,
                pay_amount_text: null,
                pay_currency: null,
                method: "gateway",
                payment_method: "sekalipay_gateway:BCA",
                provider: "sekalipay_gateway",
                method_label: "BCA Virtual Account",
                status: "dibatalkan",
                created_at: "2026-12-06 04:00:00",
                paid_at: null,
                expires_at: futureIso,
              },
              ...SAMPLE_RECENT,
            ],
          });
        }
        const parsedUrl = new URL(u, "https://axvara.tech");
        const amt = Number(parsedUrl.searchParams.get("amount") || 50_000);
        return Response.json({
          ok: true,
          bill: null,
          quote_amount: amt,
          presets: [10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000],
          limits: { min: 10_000, max: 10_000_000, step: 1_000 },
          payment_methods: buildPaymentMethods(amt),
          recent_topups: SAMPLE_RECENT,
        });
      }
      if (u.includes("/api/account/wallet")) {
        return Response.json({ shopping: 15_000, affiliate: 0, linked: true, history: [] });
      }
      return new Response(null, { status: 404 });
    });

    vi.stubGlobal("fetch", fetcher);

    const view = render(
      <ConsolePreferences>
        <BuyerTopupPanel />
      </ConsolePreferences>,
    );

    // Heading is Top Up Saldo, NO Telegram linked panel, NO giant WalletCard
    expect(await screen.findByRole("heading", { name: "Top Up Saldo" })).toBeDefined();
    expect(screen.queryByText(/Telegram terhubung|Buka Wallet di Telegram/)).toBeNull();
    expect(screen.getByText("Ringkasan top up")).toBeDefined();

    // QRIS method card keeps clean copy without Instan badge or "Tanpa biaya admin" suffix
    const qrisLabel = screen.getByRole("radio", { name: /QRIS/ }).closest("label");
    expect(qrisLabel?.textContent).toContain("Semua e-wallet & m-banking");
    expect(qrisLabel?.textContent).not.toContain("Instan");
    expect(qrisLabel?.textContent).not.toContain("Tanpa biaya admin");

    // History table shows Completed (success), Cancelled (danger), and Expired (neutral) badges consistently
    expect(screen.getAllByText("Berhasil")[0].getAttribute("data-tone")).toBe("success");
    expect(screen.getAllByText("Dibatalkan")[0].getAttribute("data-tone")).toBe("danger");
    expect(screen.getAllByText("Kedaluwarsa")[0].getAttribute("data-tone")).toBe("neutral");

    // Open Crypto accordion -> Binance Pay is grouped inside Crypto below USDT
    const cryptoBtn = await screen.findByRole("button", { name: /Crypto/ });
    fireEvent.click(cryptoBtn);
    const cryptoPanel = view.container.querySelector("#topup-group-crypto");
    expect(cryptoPanel?.getAttribute("data-collapse")).toBe("open");
    expect(within(cryptoPanel as HTMLElement).getByText("BNB Smart Chain")).toBeDefined();
    expect(within(cryptoPanel as HTMLElement).getByText("Binance Pay")).toBeDefined();

    // Opening Virtual Account accordion smoothly closes Crypto (exclusive-open)
    const vaBtn = screen.getByRole("button", { name: /^Virtual Account/ });
    fireEvent.click(vaBtn);
    expect(cryptoPanel?.getAttribute("data-collapse")).toBe("closed");
    const vaPanel = view.container.querySelector("#topup-group-va");
    expect(vaPanel?.getAttribute("data-collapse")).toBe("open");

    // Enter custom amount Rp75.000 -> debounced server quote updates fees
    const amountInput = screen.getByLabelText("Nominal top up (Rupiah)");
    fireEvent.change(amountInput, { target: { value: "75000" } });
    expect((amountInput as HTMLInputElement).value).toBe("75.000");

    await waitFor(
      () => {
        expect(
          fetcher.mock.calls.some(([url]) => String(url).includes("/api/account/wallet/topup?amount=75000")),
        ).toBe(true);
      },
      { timeout: 1500 },
    );

    // Select BCA VA inside Virtual Account accordion -> NO phone input field (member WhatsApp already saved via onboarding gate)
    const bcaRadio = within(vaPanel as HTMLElement).getByRole("radio", { name: /BCA/ });
    fireEvent.click(bcaRadio);
    expect(view.container.querySelector("#topup-gateway-phone")).toBeNull();
    expect(screen.queryByLabelText("Nomor HP / WhatsApp")).toBeNull();

    // Create gateway invoice directly without filling any phone field
    const createBtn = await screen.findByRole("button", { name: /Buat tagihan.*Rp79\.000/ });
    fireEvent.click(createBtn);

    // Right panel switches to active Invoice top up with fee consent gate before showing VA number
    expect(await screen.findByText("Invoice top up")).toBeDefined();
    expect(screen.getByText("Konfirmasi total pembayaran akhir")).toBeDefined();
    expect(screen.queryByText("8077081234567890")).toBeNull();
    expect(createdPayload).toMatchObject({ amount: 75_000, method: "sekalipay_gateway:BCA" });
    expect((createdPayload as Record<string, unknown> | null)?.phone).toBeUndefined();

    // Approve final fee -> VA number + payment link appear immediately in right panel
    fireEvent.click(screen.getByRole("button", { name: /Setujui Rp79\.500 & lanjut bayar/ }));
    expect(await screen.findByText("8077081234567890")).toBeDefined();
    expect(screen.getByRole("link", { name: /Bayar via BCA Virtual Account/ }).getAttribute("href")).toBe(
      "https://sekalipay.com/checkout/INV-1",
    );

    // Clicking Detail on a historical row opens the receipt sheet
    const detailBtn = screen.getByRole("button", { name: /Rincian top up AXV-20261206-CANC0002/ });
    fireEvent.click(detailBtn);
    const sheet = screen.getByRole("dialog", { name: "Rincian top up" });
    expect(within(sheet).getByText("AXV-20261206-CANC0002")).toBeDefined();
    fireEvent.click(within(sheet).getByRole("button", { name: "Tutup" }));

    // Clicking "Batalkan tagihan" opens confirmation popup rather than cancelling immediately
    fireEvent.click(screen.getByRole("button", { name: /Batalkan tagihan/ }));
    const cancelDialog = screen.getByRole("dialog", { name: "Batalkan tagihan top up?" });
    expect(fetcher.mock.calls.some(([, init]) => (init?.method ?? "GET") === "DELETE")).toBe(false);

    // Clicking "Kembali" dismisses confirmation without cancelling
    fireEvent.click(within(cancelDialog).getByRole("button", { name: "Kembali" }));
    expect(screen.queryByRole("dialog", { name: "Batalkan tagihan top up?" })).toBeNull();
    expect(screen.getByText("Invoice top up")).toBeDefined();

    // Confirming cancellation calls DELETE and returns to Ringkasan top up
    fireEvent.click(screen.getByRole("button", { name: /Batalkan tagihan/ }));
    const cancelDialog2 = screen.getByRole("dialog", { name: "Batalkan tagihan top up?" });
    fireEvent.click(within(cancelDialog2).getByRole("button", { name: "Ya, batalkan tagihan" }));
    await waitFor(() => {
      expect(screen.getByText("Ringkasan top up")).toBeDefined();
    });
    expect(fetcher.mock.calls.some(([, init]) => (init?.method ?? "GET") === "DELETE")).toBe(true);
  });
});
