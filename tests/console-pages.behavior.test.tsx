// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ConsoleOverviewPage from "@/app/(console)/akun/page";
import ConsoleOrdersPage from "@/app/(console)/akun/pesanan/page";
import ConsoleSaldoPage from "./fixtures/console-prototype/SaldoPreview";
import ConsoleAffiliatePage from "@/app/(console)/akun/affiliate/page";
import ConsoleSettingsPage from "@/app/(console)/akun/pengaturan/page";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

function wrap(node: React.ReactNode) {
  return render(<ConsolePreferences>{node}</ConsolePreferences>);
}

describe("console pages 1:1 interactive flows", () => {
  it("inspects daily spending bars interactively in Overview", () => {
    wrap(<ConsoleOverviewPage />);
    const bar = screen.getByRole("button", { name: /^1 Des:/ });
    fireEvent.click(bar);
    expect(bar.getAttribute("aria-pressed")).toBe("true");
  });

  it("cancels an unpaid order and preserves refund details in Pesanan", () => {
    wrap(<ConsoleOrdersPage />);
    const detailBtn = screen.getAllByRole("button", { name: /Spotify Premium.*AXV-20261202-6B4X8CQ4/ })[0];
    fireEvent.click(detailBtn);
    const dialog = screen.getByRole("dialog", { name: "Spotify Premium" });
    expect(within(dialog).getByText("Lanjutkan pembayaran")).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Batalkan pesanan ini" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ya, batalkan" }));
    expect(within(dialog).getAllByText("Dibatalkan").length).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Tutup" }));
  });

  it("supports withdrawal shortfall recovery, ledger detail sheet, and affiliate filtering", () => {
    wrap(<ConsoleSaldoPage />);
    fireEvent.click(screen.getByRole("button", { name: /Tarik saldo/ }));
    const wdDialog = screen.getByRole("dialog", { name: "Tarik Saldo Affiliate" });
    expect(within(wdDialog).getByText(/Kurang Rp8.050 lagi/)).toBeDefined();
    fireEvent.click(within(wdDialog).getByRole("button", { name: /Pindah ke Saldo Belanja saja/ }));
    expect(screen.getByRole("dialog", { name: "Pindah ke Saldo Belanja" })).toBeDefined();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Pindah ke Saldo Belanja" })).getByRole("button", { name: "Batal" }));

    fireEvent.click(screen.getByRole("button", { name: /Refund CapCut Pro/ }));
    const detailDialog = screen.getByRole("dialog", { name: "Refund CapCut Pro" });
    expect(within(detailDialog).getByRole("link", { name: /Lihat pesanan/ }).getAttribute("href")).toBe("/akun/pesanan?q=AXV-20261125-2P6L9KQ4");
    fireEvent.click(within(detailDialog).getByRole("button", { name: "Tutup" }));

    cleanup();
    wrap(<ConsoleAffiliatePage />);
    fireEvent.click(screen.getByRole("button", { name: "Menunggu garansi" }));
    expect(screen.getAllByText("Salsa Nabila").length).toBeGreaterThan(0);
    expect(screen.queryByText("Rizky Pratama")).toBeNull();
  });

  it("links guest orders and enforces account deletion requirements in Pengaturan", async () => {
    wrap(<ConsoleSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tautkan pesanan tamu" }));
    fireEvent.change(screen.getByLabelText("Nomor invoice"), { target: { value: "AXV-20261115-4M9K2PQ4" } });
    fireEvent.change(screen.getByLabelText("Email / WhatsApp checkout"), { target: { value: "terry@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifikasi & tautkan" }));
    expect(await screen.findByText(/berhasil ditautkan ke akun Anda/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Hapus akun" }));
    const delDialog = screen.getByRole("dialog", { name: "Hapus akun" });
    expect(within(delDialog).getByText("Saldo Belanja Rp0")).toBeDefined();
    expect(within(delDialog).getByText("Saldo Affiliate Rp0")).toBeDefined();
    expect(within(delDialog).getByText("Tidak ada pesanan aktif")).toBeDefined();
    expect(within(delDialog).getByRole("button", { name: "Hapus akun permanen" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(delDialog).toBeDefined());
  });
});
