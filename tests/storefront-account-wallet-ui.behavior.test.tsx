// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AccountNavMenu } from "@/components/shared/AccountNavMenu";
import { BuyerAccountProvider } from "@/components/shared/BuyerAccountContext";
import { PaymentMethodPicker, type WalletPaymentSlot } from "@/components/storefront/PaymentMethodPicker";
import { Navbar } from "@/components/storefront/Navbar";
import { PediaNavbar } from "@/components/pedia/PediaNavbar";
import { GamesNavbar } from "@/components/games/GamesNavbar";
import { clearMemberNavSessionCache } from "@/hooks/useMemberNavSession";
import { safeBuyerRedirectPath } from "@/lib/buyer-account/config";
import { parsePayOptions } from "@/lib/payment-ui";

const navState = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useRouter: () => ({ push: navState.push, replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  navState.pathname = "/";
  navState.push.mockReset();
  clearMemberNavSessionCache();
  sessionStorage.clear();
  localStorage.clear();
  document.cookie = "__client_uat=; max-age=0; path=/";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("safeBuyerRedirectPath storefront allowlist", () => {
  it("allows safe storefront return paths while rejecting open redirects and admin/auth loops", () => {
    expect(safeBuyerRedirectPath("/")).toBe("/");
    expect(safeBuyerRedirectPath("/checkout?buy=gpt-plus&qty=1")).toBe("/checkout?buy=gpt-plus&qty=1");
    expect(safeBuyerRedirectPath("/games/mobile-legends")).toBe("/games/mobile-legends");
    expect(safeBuyerRedirectPath("/pedia/o/followers-instagram")).toBe("/pedia/o/followers-instagram");
    expect(safeBuyerRedirectPath("/produk/chatgpt-plus")).toBe("/produk/chatgpt-plus");
    expect(safeBuyerRedirectPath("/akun/saldo")).toBe("/akun/saldo");
    expect(safeBuyerRedirectPath("https://evil.example/checkout")).toBe("/akun");
    expect(safeBuyerRedirectPath("//evil.example/checkout")).toBe("/akun");
    expect(safeBuyerRedirectPath("/admin")).toBe("/akun");
    expect(safeBuyerRedirectPath("/masuk")).toBe("/akun");
    expect(safeBuyerRedirectPath("/api/account/wallet")).toBe("/akun");
  });
});

describe("AccountNavMenu across Market, Pedia, and Games headers", () => {
  it("renders Masuk button for guest with return redirect_url and zero /api/account calls", () => {
    navState.pathname = "/games/mobile-legends";
    const fetchSpy = vi.fn(async (_url: string | URL | Request) => new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchSpy);

    render(<GamesNavbar games={[]} buyerAccountEnabled />);
    const signIn = screen.getByRole("link", { name: /Masuk atau daftar akun/i });
    expect(signIn.getAttribute("href")).toBe("/masuk?redirect_url=%2Fgames%2Fmobile-legends");

    cleanup();
    navState.pathname = "/pedia";
    render(<PediaNavbar buyerAccountEnabled />);
    expect(screen.getByRole("link", { name: /Masuk atau daftar akun/i }).getAttribute("href")).toBe(
      "/masuk?redirect_url=%2Fpedia",
    );

    cleanup();
    navState.pathname = "/";
    render(<Navbar buyerAccountEnabled />);
    expect(screen.getByRole("link", { name: /Masuk atau daftar akun/i }).getAttribute("href")).toBe(
      "/masuk?redirect_url=%2F",
    );
    const accountCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes("/api/account/"));
    expect(accountCalls).toHaveLength(0);
  });

  it("updates cross-host redirect_url immediately from usePathname during SPA navigation", () => {
    const originalLocation = window.location;
    const mockLocation = {
      ...originalLocation,
      origin: "https://games.axvara.tech",
      host: "games.axvara.tech",
      hostname: "games.axvara.tech",
      pathname: "/",
      search: "",
    };
    Object.defineProperty(window, "location", { configurable: true, value: mockLocation });
    try {
      navState.pathname = "/";
      const { rerender } = render(<GamesNavbar games={[]} buyerAccountEnabled />);
      expect(screen.getByRole("link", { name: /Masuk atau daftar akun/i }).getAttribute("href")).toBe(
        "https://axvara.tech/masuk?redirect_url=https%3A%2F%2Fgames.axvara.tech%2F",
      );

      // Simulate Next.js SPA transition where usePathname() updates before window.location.pathname settles.
      navState.pathname = "/games/mobile-legends";
      rerender(<GamesNavbar games={[]} buyerAccountEnabled />);
      expect(screen.getByRole("link", { name: /Masuk atau daftar akun/i }).getAttribute("href")).toBe(
        "https://axvara.tech/masuk?redirect_url=https%3A%2F%2Fgames.axvara.tech%2Fgames%2Fmobile-legends",
      );
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
    }
  });

  it("renders nothing when buyerAccountEnabled is false", () => {
    render(<AccountNavMenu enabled={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hydrates avatar, balance pill, and quick dropdown for signed-in member", async () => {
    document.cookie = "__client_uat=1796400000; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u === "/api/account/session") {
          return new Response(
            JSON.stringify({
              user: { id: "user_1", name: "Muhammad Hifzi", email: "hifzi@example.com", initials: "MH", hasPin: true },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (u === "/api/account/wallet") {
          return new Response(JSON.stringify({ shopping: 355_000, affiliate: 10_000 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }),
    );

    render(
      <BuyerAccountProvider enabled>
        <AccountNavMenu enabled />
      </BuyerAccountProvider>,
    );

    const trigger = await screen.findByRole("button", { name: /Menu akun, saldo Rp355\.000/i });
    expect(trigger.textContent).toContain("MH");
    expect(trigger.textContent).toContain("Rp355.000");

    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "Menu akun" });
    expect(menu.textContent).toContain("Muhammad Hifzi");
    expect(menu.textContent).toContain("Isi saldo");
    expect(menu.textContent).toContain("Dashboard akun");
    expect(menu.textContent).toContain("Pesanan saya");
    expect(menu.textContent).toContain("Saldo & mutasi");
    expect(menu.textContent).toContain("Keamanan & PIN");
    expect(screen.queryByRole("menuitem", { name: /Monitoring Pedia|Pedia Monitoring/i })).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("PaymentMethodPicker unified Saldo AXVARA card (guest / insufficient / ready)", () => {
  const options = parsePayOptions([
    { id: "qris", kind: "qris", label: "QRIS Dinamis", available: true, currency: "IDR" },
  ]);

  it("renders Saldo AXVARA at top as non-selectable guest card with Masuk CTA while QRIS remains default", () => {
    const onSelect = vi.fn();
    const wallet: WalletPaymentSlot = { status: "guest", loginHref: "/masuk?redirect_url=%2Fcheckout" };
    render(<PaymentMethodPicker options={options} selectedId="qris" onSelect={onSelect} wallet={wallet} />);

    const card = document.querySelector('[data-wallet-card="guest"]');
    expect(card).toBeTruthy();
    expect(card?.textContent).toContain("Saldo AXVARA");
    expect(card?.textContent).toContain("Bayar instan tanpa biaya admin");
    const loginLink = screen.getByRole("link", { name: "Masuk" });
    expect(loginLink.getAttribute("href")).toBe("/masuk?redirect_url=%2Fcheckout");

    // Only QRIS has a radio input; guest default stays QRIS with Paling cepat badge
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(1);
    expect(radios[0].value).toBe("qris");
    expect(radios[0].checked).toBe(true);
    expect(screen.getByText("Paling cepat")).toBeTruthy();
  });

  it("renders insufficient balance state with shortfall and Isi saldo link (no radio)", () => {
    const wallet: WalletPaymentSlot = {
      status: "insufficient",
      balance: 10_000,
      shortfall: 15_000,
      topupHref: "/akun/topup",
    };
    render(<PaymentMethodPicker options={options} selectedId="qris" onSelect={vi.fn()} wallet={wallet} />);

    const card = document.querySelector('[data-wallet-card="insufficient"]');
    expect(card).toBeTruthy();
    const text = (card?.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("Tersedia Rp 10.000");
    expect(text).toContain("Kurang Rp 15.000");
    const topupLink = screen.getByRole("link", { name: "Isi saldo" });
    expect(topupLink.getAttribute("href")).toBe("/akun/topup");
    expect(topupLink.getAttribute("target")).toBe("_blank");
    expect(screen.getAllByRole("radio")).toHaveLength(1);
  });

  it("renders selectable radio card with Instan badge and inline PIN when ready & selected", () => {
    const onSelect = vi.fn();
    const onPinChange = vi.fn();
    const wallet: WalletPaymentSlot = {
      status: "ready",
      balance: 355_000,
      hasPin: true,
      pin: "1234",
      onPinChange,
    };
    render(<PaymentMethodPicker options={options} selectedId="wallet" onSelect={onSelect} wallet={wallet} />);

    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual(["wallet", "qris"]);
    expect(radios[0].checked).toBe(true);
    expect(radios[1].checked).toBe(false);
    expect(screen.getByText("Instan")).toBeTruthy();
    expect(screen.queryByText("Paling cepat")).toBeNull();

    const pinInput = screen.getByLabelText(/PIN Transaksi/i) as HTMLInputElement;
    fireEvent.change(pinInput, { target: { value: "12a3456" } });
    expect(onPinChange).toHaveBeenCalledWith("123456");
  });

  it("keeps Saldo AXVARA selectable even when external payment rails are unavailable (options=[])", () => {
    const wallet: WalletPaymentSlot = {
      status: "ready",
      balance: 200_000,
      hasPin: false,
      pin: "",
      onPinChange: vi.fn(),
    };
    render(<PaymentMethodPicker options={[]} selectedId="wallet" onSelect={vi.fn()} wallet={wallet} />);

    const card = document.querySelector('[data-wallet-card="ready"]');
    expect(card).toBeTruthy();
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(1);
    expect(radios[0].value).toBe("wallet");
    expect(radios[0].checked).toBe(true);
    expect(screen.getByRole("status")).toBeTruthy();
  });
});
