// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import { TelegramLinkPanel } from "@/components/console/TelegramLinkPanel";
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

it("renders English wallet tags, IDR history and local instructions without exposing raw reason codes", async () => {
  document.cookie = "axv_locale=en; Path=/";
  const entry = {
    id: 1,
    amount: 25000,
    balance_after: 25000,
    wallet_kind: "shopping",
    reason: "topup_qris",
    reference: "AXV-TEST",
    created_at: "2026-12-04 12:00:00",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string) => {
      if (String(url).includes("/api/account/session")) {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return Promise.resolve(
        Response.json({
          shopping: 25000,
          affiliate: 0,
          linked: true,
          history: [entry, { ...entry, id: 2, reason: "kode_internal", amount: -10 }],
        }),
      );
    }),
  );
  render(
    <ConsolePreferences>
      <BuyerWalletPanel botUrl={null} />
    </ConsolePreferences>,
  );
  expect(await screen.findByText("SHOPPING")).toBeDefined();
  for (const text of ["Top up", "IDR 25,000", "+IDR 25,000", "−IDR 10", "Wallet transaction", "/wallet"]) {
    expect(screen.getByText(text)).toBeDefined();
  }
  expect(screen.queryByText(/BELANJA|kode_internal|topup_qris/)).toBeNull();
});

it("shows English for both identity labels, the approval step, and an expired invitation", async () => {
  document.cookie = "axv_locale=en; Path=/";
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ telegram: { id: "123" }, buyerEmail: "a@example.test" }))
      .mockResolvedValueOnce(Response.json({ command: "/start wallet_fixture", url: null })),
  );
  const view = render(
    <ConsolePreferences>
      <TelegramLinkPanel request={"b".repeat(48)} />
    </ConsolePreferences>,
  );
  expect(await screen.findByText("AXVARA account")).toBeDefined();
  expect(screen.getByText("ID 123")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Yes, both are mine" }));
  expect(await screen.findByText(/Your accounts are not linked until then/)).toBeDefined();
  view.rerender(
    <ConsolePreferences>
      <TelegramLinkPanel request="invalid" />
    </ConsolePreferences>,
  );
  expect(await screen.findByText(/Invalid invitation/)).toBeDefined();
});

it("uses only the server balance, never cached demo values; refresh failure keeps stale balance with alert and never shows Rp0", async () => {
  sessionStorage.setItem("axvara-console-wallet", JSON.stringify({ shopping: 999999, affiliate: 2, transfers: [] }));
  let walletCalls = 0;
  const fetcher = vi.fn().mockImplementation((url: string) => {
    if (String(url).includes("/api/account/session")) {
      return Promise.resolve(new Response(null, { status: 401 }));
    }
    walletCalls += 1;
    if (walletCalls === 1) {
      return Promise.resolve(Response.json({ shopping: 10000, affiliate: 0, history: [], linked: true }));
    }
    return Promise.resolve(new Response(null, { status: 503 }));
  });
  vi.stubGlobal("fetch", fetcher);
  render(
    <ConsolePreferences>
      <BuyerWalletPanel botUrl={null} />
    </ConsolePreferences>,
  );
  expect(await screen.findByText("Rp10.000")).toBeDefined();
  expect(screen.getByText("Belum ada transaksi.")).toBeDefined();
  expect(screen.queryByText("Rp999.999")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Perbarui saldo" }));
  expect(await screen.findByText(/Saldo belum bisa diperbarui/)).toBeDefined();
  expect(screen.getByText("Rp10.000")).toBeDefined();
});

it("reviews the two identities before approval, then hands control to Telegram rather than claiming success", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ telegram: { id: "123", username: "uji" }, buyerEmail: "a@example.test" }))
    .mockResolvedValueOnce(Response.json({ command: "/start wallet_fixture", url: null }));
  vi.stubGlobal("fetch", fetcher);
  render(
    <ConsolePreferences>
      <TelegramLinkPanel request={"b".repeat(48)} />
    </ConsolePreferences>,
  );
  expect(await screen.findByText("@uji (ID 123)")).toBeDefined();
  expect(screen.getByText("a@example.test")).toBeDefined();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Ya, keduanya milik saya" }));
  await waitFor(() => expect(screen.getByText("/start wallet_fixture")).toBeDefined());
  expect(fetcher.mock.calls.map(([, opts]) => JSON.parse(opts.body).action)).toEqual(["preview", "approve"]);
  expect(screen.queryByRole("link", { name: "Lanjutkan di Telegram" })).toBeNull();
});
