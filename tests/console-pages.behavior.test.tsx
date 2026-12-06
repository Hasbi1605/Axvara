// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ConsoleOverviewPage from "@/components/console/views/ConsoleOverviewView";
import ConsoleOrdersPage from "@/components/console/views/ConsoleOrdersView";
import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import ConsoleAffiliatePage from "@/components/console/views/ConsoleAffiliateView";
import ConsoleSettingsPage from "@/components/console/views/ConsoleSettingsView";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";
import ConsoleSectionSwitch, { parseAccountPathname, resolveServerAccountSection } from "@/components/console/ConsoleSectionSwitch";
import ConsoleShell from "@/components/console/ConsoleShell";
import ConsoleAccountPage, { generateMetadata } from "@/app/(console)/akun/[[...section]]/page";

const navState = vi.hoisted(() => ({ pathname: "/akun", search: "", headerPathname: null as string | null }));
const notFoundMock = vi.hoisted(() => vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }));
const redirectMock = vi.hoisted(() => vi.fn((target: string) => { throw new Error(`NEXT_REDIRECT:${target}`); }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(navState.search),
  usePathname: () => navState.pathname,
  notFound: notFoundMock,
  redirect: redirectMock,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(navState.headerPathname ? { "x-axv-pathname": navState.headerPathname } : undefined),
  cookies: async () => ({ toString: () => "" }),
}));

vi.mock("@/components/console/ClerkRuntimeContext", () => ({
  useBuyerAuth: () => ({ clerkEnabled: false, isSignedIn: false, signOut: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  navState.pathname = "/akun";
  navState.search = "";
  navState.headerPathname = null;
  notFoundMock.mockClear();
  redirectMock.mockClear();
});

function wrap(node: React.ReactNode) {
  return render(<ConsolePreferences>{node}</ConsolePreferences>);
}

const SAMPLE_SESSION = {
  user: {
    id: "user_live_1",
    email: "terry@example.com",
    name: "Terry Pratama",
    whatsapp: "6281234567890",
    referralCode: "TERRY9K2",
    hasGoogle: true,
    hasPassword: false,
    hasPin: false,
    totpEnabled: false,
    imageUrl: "https://img.clerk.com/google-avatar.png",
    createdAt: "2026-11-10T05:00:00Z",
    notifPrefs: { orders: true, topup: true, affiliate: true },
  },
  currentSessionId: "sess_1",
};

const SAMPLE_ORDER = {
  code: "AXV-20261202-6B4X8CQ4",
  orderKind: "apps" as const,
  title: "Spotify Premium — 1 Bulan",
  itemCount: 1,
  subtotal: 29000,
  paymentMethod: "wallet",
  status: "lunas",
  paymentStatus: "paid",
  fulfillmentStatus: "delivered",
  salesChannel: "web",
  createdAt: "2026-12-02 10:00:00",
  paidAt: "2026-12-02 10:01:00",
  expiresAt: null,
  trackingUrl: "/lacak-pesanan?code=AXV-20261202-6B4X8CQ4",
};

describe("console pages live API flows (zero dummy data)", () => {
  it("renders real Overview metrics, orders, and referral code from API", async () => {
    const todayWib = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("/api/account/session")) return Promise.resolve(Response.json(SAMPLE_SESSION));
        if (u.includes("/api/account/wallet")) {
          return Promise.resolve(Response.json({ shopping: 85000, affiliate: 12000, linked: true, history: [] }));
        }
        if (u.includes("/api/account/orders")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              orders: [SAMPLE_ORDER],
              summary: {
                totalOrders: 1,
                activeOrders: 0,
                paidOrders: 1,
                totalSpend: 29000,
                dailySpend: [{ day: todayWib, amount: 29000, count: 1 }],
              },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    wrap(<ConsoleOverviewPage />);
    expect(await screen.findByText("Halo, Terry.")).toBeDefined();
    expect(await screen.findByText("Rp85.000")).toBeDefined();
    expect(await screen.findByText("Spotify Premium — 1 Bulan")).toBeDefined();
    expect(screen.getByText("https://axvara.tech/r/TERRY9K2")).toBeDefined();
  });

  it("opens real order details and links a guest order in Pesanan", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/api/account/orders/claim") && init?.method === "POST") {
          return Promise.resolve(Response.json({ ok: true, code: "AXV-20261115-4M9K2PQ4" }));
        }
        if (u.includes("/api/account/orders")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              orders: [SAMPLE_ORDER],
              summary: { totalOrders: 1, activeOrders: 0, paidOrders: 1, totalSpend: 29000, dailySpend: [] },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    wrap(<ConsoleOrdersPage />);
    const copyBtns = await screen.findAllByRole("button", { name: "Salin invoice AXV-20261202-6B4X8CQ4" });
    expect(copyBtns.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(copyBtns[copyBtns.length - 1]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("AXV-20261202-6B4X8CQ4"));
    expect(screen.queryByRole("dialog")).toBeNull();

    const detailBtn = (await screen.findAllByRole("button", { name: /Detail pesanan.*AXV-20261202-6B4X8CQ4/ }))[0];
    fireEvent.click(detailBtn);
    const dialog = screen.getByRole("dialog", { name: "Spotify Premium — 1 Bulan" });
    expect(within(dialog).getByRole("link", { name: /Buka halaman pesanan/ }).getAttribute("href")).toBe(
      "/lacak-pesanan?code=AXV-20261202-6B4X8CQ4",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Tutup" }));

    fireEvent.click(screen.getByRole("button", { name: /Tautkan pesanan tamu/ }));
    const claimDialog = screen.getByRole("dialog", { name: "Tautkan pesanan tamu" });
    fireEvent.change(within(claimDialog).getByLabelText("Nomor invoice"), {
      target: { value: "AXV-20261115-4M9K2PQ4" },
    });
    fireEvent.click(within(claimDialog).getByRole("button", { name: "Tautkan pesanan" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Tautkan pesanan tamu" })).toBeNull());
  });

  it("transfers Affiliate balance to Shopping balance and displays real Affiliate referrals", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/api/account/session")) return Promise.resolve(Response.json(SAMPLE_SESSION));
        if (u.includes("/api/account/wallet/transfer") && init?.method === "POST") {
          return Promise.resolve(
            Response.json({
              ok: true,
              reference: "TRF-123",
              wallet: { shopping: 35000, affiliate: 0, linked: false, history: [] },
            }),
          );
        }
        if (u.includes("/api/account/wallet")) {
          return Promise.resolve(Response.json({ shopping: 20000, affiliate: 15000, linked: false, history: [] }));
        }
        if (u.includes("/api/account/affiliate")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              referralCode: "TERRY9K2",
              referralLink: "https://axvara.tech/r/TERRY9K2",
              affiliateBalance: 15000,
              referredCount: 1,
              referrals: [{ id: "u2", name: "Rani Putri", emailMasked: "ra•••@example.com", joinedAt: "2026-12-01 08:00:00" }],
              history: [],
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    wrap(<BuyerWalletPanel botUrl={null} />);
    const moveBtn = await screen.findByRole("button", { name: /Pindah ke Saldo Belanja/ });
    fireEvent.click(moveBtn);
    const dialog = screen.getByRole("dialog", { name: "Pindah ke Saldo Belanja" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Konfirmasi pindah" }));
    expect(await screen.findByText("Rp35.000")).toBeDefined();

    cleanup();
    wrap(<ConsoleAffiliatePage />);
    expect(await screen.findByText("TERRY9K2")).toBeDefined();
    expect(await screen.findByText("Rani Putri")).toBeDefined();
  });

  it("links guest orders via API and enforces real account deletion guards in Pengaturan", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/api/account/session")) return Promise.resolve(Response.json(SAMPLE_SESSION));
        if (u.includes("/api/account/wallet")) {
          return Promise.resolve(Response.json({ shopping: 0, affiliate: 0, linked: false, history: [] }));
        }
        if (u.includes("/api/account/orders/claim") && init?.method === "POST") {
          return Promise.resolve(Response.json({ ok: true, code: "AXV-20261115-4M9K2PQ4" }));
        }
        if (u.includes("/api/account/orders")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              orders: [],
              summary: { totalOrders: 0, activeOrders: 0, paidOrders: 0, totalSpend: 0, dailySpend: [] },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    wrap(<ConsoleSettingsPage />);
    expect(await screen.findByText(/Member sejak/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Tautkan pesanan tamu" }));
    fireEvent.change(screen.getByLabelText("Nomor invoice"), { target: { value: "AXV-20261115-4M9K2PQ4" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifikasi & tautkan" }));
    expect(await screen.findByText(/berhasil ditautkan ke akun Anda/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Hapus akun" }));
    const delDialog = screen.getByRole("dialog", { name: "Hapus akun permanen" });
    expect(within(delDialog).getByText("Saldo Belanja Rp0")).toBeDefined();
    expect(within(delDialog).getByText("Saldo Affiliate Rp0")).toBeDefined();
    expect(within(delDialog).getByText("Tidak ada pesanan aktif")).toBeDefined();
    const delBtn = within(delDialog).getByRole("button", { name: "Hapus akun permanen" });
    expect(delBtn.hasAttribute("disabled")).toBe(true);
    fireEvent.change(within(delDialog).getByLabelText(/Ketik email akun Anda/), {
      target: { value: "terry@example.com" },
    });
    await waitFor(() => expect(delBtn.hasAttribute("disabled")).toBe(false));
  });

  it("resolves /akun/* sections from x-axv-pathname when Next.js 15 Edge drops optional catch-all params and switches views on sidebar navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("/api/account/session")) return Promise.resolve(Response.json(SAMPLE_SESSION));
        if (u.includes("/api/account/sessions")) return Promise.resolve(Response.json({ sessions: [] }));
        if (u.includes("/api/account/wallet")) {
          return Promise.resolve(Response.json({ shopping: 85000, affiliate: 12000, linked: false, history: [] }));
        }
        if (u.includes("/api/account/orders")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              orders: [SAMPLE_ORDER],
              summary: { totalOrders: 1, activeOrders: 0, paidOrders: 1, totalSpend: 29000, dailySpend: [] },
            }),
          );
        }
        if (u.includes("/api/account/affiliate")) {
          return Promise.resolve(
            Response.json({
              ok: true,
              referralCode: "TERRY9K2",
              referralLink: "https://axvara.tech/r/TERRY9K2",
              affiliateBalance: 12000,
              referredCount: 0,
              referrals: [],
              history: [],
            }),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    expect(parseAccountPathname("/akun")).toBe("overview");
    expect(parseAccountPathname("/akun/saldo.rsc")).toBe("saldo");
    expect(parseAccountPathname("/akun/pedia-hub")).toBe("not_found");
    expect(parseAccountPathname("/akun/unknown")).toBe("not_found");
    expect(resolveServerAccountSection(undefined, "/akun/keamanan")).toBe("keamanan");

    // Legacy /akun/pedia-hub redirects directly to /pedia/monitoring
    navState.headerPathname = "/akun/pedia-hub";
    await expect(
      ConsoleAccountPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_REDIRECT:/pedia/monitoring");
    expect(redirectMock).toHaveBeenCalledWith("/pedia/monitoring");

    // Simulate Next.js 15 Edge bug: params.section is undefined while middleware header carries /akun/saldo
    navState.headerPathname = "/akun/saldo";
    navState.pathname = "/akun/saldo";
    const meta = await generateMetadata({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    expect(meta.title).toBe("Saldo & Mutasi");

    navState.headerPathname = "/akun/telegram";
    const tgMeta = await generateMetadata({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    expect(tgMeta).toEqual({ title: "Hubungkan Telegram", referrer: "no-referrer" });

    navState.headerPathname = "/akun/unknown";
    await expect(
      ConsoleAccountPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    navState.headerPathname = "/akun/saldo";
    navState.pathname = "/akun/saldo";
    const pageEl = await ConsoleAccountPage({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    const ui = wrap(pageEl);
    expect(await screen.findByText("Rp85.000")).toBeDefined();

    // Switching sidebar routes dynamically updates active view even with same initialSection="overview"
    const sections: Array<[string, string, string]> = [
      ["/akun/pesanan", "pesanan", "Spotify Premium — 1 Bulan"],
      ["/akun/topup", "topup", "Top Up Saldo"],
      ["/akun/affiliate", "affiliate", "TERRY9K2"],
      ["/akun/keamanan", "keamanan", "Keamanan & PIN"],
      ["/akun/pengaturan", "pengaturan", "Hapus akun"],
      ["/akun", "overview", "Halo, Terry."],
    ];
    for (const [path, key, text] of sections) {
      navState.pathname = path;
      ui.rerender(
        <ConsolePreferences>
          <ConsoleSectionSwitch initialSection="overview" botUrl={null} />
        </ConsolePreferences>,
      );
      expect(ui.container.querySelector(`[data-console-section="${key}"]`)).not.toBeNull();
      expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
    }
  });

  it("shows and dismisses ConsoleArrivalCurtain smoothly when recent auth handoff marker exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes("/api/account/session")) return Promise.resolve(Response.json(SAMPLE_SESSION));
        if (u.includes("/api/account/wallet")) {
          return Promise.resolve(Response.json({ shopping: 0, affiliate: 0, linked: false, history: [] }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    sessionStorage.setItem("axv_auth_handoff", JSON.stringify({ kind: "google", ts: Date.now() }));
    render(
      <ConsoleShell>
        <div>Isi dashboard</div>
      </ConsoleShell>,
    );

    expect(screen.getByText("Memuat dashboard AXVARA…").closest("[data-console-handoff]")).not.toBeNull();
    expect(screen.queryByRole("link", { name: /Pedia Hub/i })).toBeNull();
    await waitFor(
      () => expect(document.querySelector("[data-console-handoff]")).toBeNull(),
      { timeout: 2500 },
    );
    expect(sessionStorage.getItem("axv_auth_handoff")).toBeNull();

    // Topbar profile pill renders Google/Clerk avatar image and falls back to initials on error
    const profileTrigger = await screen.findByRole("button", { name: "Menu profil" });
    const avatarImg = await waitFor(() => {
      const img = profileTrigger.querySelector("img");
      expect(img).not.toBeNull();
      return img as HTMLImageElement;
    });
    expect(avatarImg.getAttribute("src")).toBe("https://img.clerk.com/google-avatar.png");
    expect(avatarImg.getAttribute("referrerpolicy")).toBe("no-referrer");
    fireEvent.error(avatarImg);
    expect(profileTrigger.querySelector("img")).toBeNull();
    expect(profileTrigger.textContent).toContain("TP");
  });
});
