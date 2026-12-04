// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ConsoleTopupPage from "./fixtures/console-prototype/TopupPreview";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
});

describe("console topup picker & invoice lifecycle", () => {
  it("starts with four closed payment groups and removes hidden selections on close or switch", () => {
    render(<ConsolePreferences><ConsoleTopupPage /></ConsolePreferences>);
    const picker = within(screen.getByRole("group", { name: "Metode pembayaran" }));
    const headers = picker.getAllByRole("button");
    expect(headers.map((el) => el.textContent?.split("+")[0])).toEqual(["QRIS", "Virtual Account", "E-Wallet", "Crypto"]);
    for (const header of headers) {
      expect(header.getAttribute("aria-expanded")).toBe("false");
      expect(document.getElementById(header.getAttribute("aria-controls")!)?.hasAttribute("inert")).toBe(true);
    }
    expect(picker.queryByRole("radio")).toBeNull();

    const crypto = picker.getByRole("button", { name: "Crypto" });
    fireEvent.click(crypto);
    const usdt = picker.getByRole("button", { name: /USDT.*8 jaringan/ });
    fireEvent.click(usdt);
    const usdtPanel = document.getElementById("topup-networks-USDT")!;
    const network = within(usdtPanel).getByRole("radio", { name: /BNB Smart Chain/ });
    fireEvent.click(network);

    const summary = within(screen.getByRole("complementary"));
    expect(summary.getByText("USDT · BNB Smart Chain")).toBeDefined();

    fireEvent.click(usdt);
    expect(summary.queryByText("USDT · BNB Smart Chain")).toBeNull();

    fireEvent.click(headers[1]);
    expect(crypto.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(picker.getByRole("radio", { name: /BCA Virtual Account/ }));
    expect(summary.getByText("BCA Virtual Account")).toBeDefined();
    fireEvent.click(headers[1]);
    expect(picker.queryByRole("radio")).toBeNull();
    expect(summary.queryByText("BCA Virtual Account")).toBeNull();
  });

  it("creates an invoice, persists across reload, returns straight to summary on cancel, and supports payment confirmation", async () => {
    const view = render(<ConsolePreferences><ConsoleTopupPage /></ConsolePreferences>);
    fireEvent.click(screen.getByRole("button", { name: "QRIS" }));
    fireEvent.click(screen.getByRole("radio", { name: /QRIS Dinamis/ }));
    fireEvent.click(screen.getByRole("button", { name: /Buat invoice/ }));
    expect(screen.getByText("Menunggu pembayaran")).toBeDefined();
    expect(screen.getByRole("button", { name: /Cek status pembayaran/ })).toBeDefined();

    view.unmount();
    render(<ConsolePreferences><ConsoleTopupPage /></ConsolePreferences>);
    expect(screen.getByText("Menunggu pembayaran")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Batalkan invoice" }));
    fireEvent.click(screen.getByRole("button", { name: "Ya, batalkan" }));

    expect(screen.getByRole("heading", { name: "Ringkasan top up" })).toBeDefined();
    expect(screen.getByText(/dibatalkan · saldo tidak berubah/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Buat top up baru" })).toBeNull();
    expect(within(screen.getByRole("complementary")).getByText("QRIS Dinamis")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Buat invoice/ }));
    expect(screen.getByText("Menunggu pembayaran")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /Cek status pembayaran/ }));
    await waitFor(() => expect(screen.getByText("Lunas")).toBeDefined(), { timeout: 2000 });
    expect(screen.getByText(/masuk ke Saldo Belanja/)).toBeDefined();
  });

  it("dismisses cancelled notice on edit, validates missing method, and opens recent top-up details from table Detail", () => {
    render(<ConsolePreferences><ConsoleTopupPage /></ConsolePreferences>);
    fireEvent.click(screen.getByRole("button", { name: /Buat invoice/ }));
    expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "QRIS" }));
    fireEvent.click(screen.getByRole("radio", { name: /QRIS Dinamis/ }));
    fireEvent.click(screen.getByRole("button", { name: /Buat invoice/ }));
    fireEvent.click(screen.getByRole("button", { name: "Batalkan invoice" }));
    fireEvent.click(screen.getByRole("button", { name: "Ya, batalkan" }));
    expect(screen.getByText(/dibatalkan · saldo tidak berubah/)).toBeDefined();

    fireEvent.change(screen.getByRole("textbox", { name: "Nominal top up" }), { target: { value: "200.000" } });
    expect(screen.queryByText(/dibatalkan · saldo tidak berubah/)).toBeNull();

    const table = screen.getByRole("table");
    fireEvent.click(within(table).getByRole("button", { name: /QRIS.*150.000/ }));
    const dialog = screen.getByRole("dialog", { name: "Rincian top up" });
    expect(within(dialog).getByText("+Rp150.000")).toBeDefined();
    expect(within(dialog).getByRole("link", { name: /Lihat mutasi/ }).getAttribute("href")).toBe("/akun/saldo?wallet=belanja&kind=topup#mutasi-title");
    fireEvent.click(within(dialog).getByRole("button", { name: "Tutup" }));
    expect(screen.queryByRole("dialog", { name: "Rincian top up" })).toBeNull();
  });
});
