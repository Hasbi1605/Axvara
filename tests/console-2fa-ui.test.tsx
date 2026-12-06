// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ConsoleSecurityView from "@/components/console/ConsoleSecurityView";
import DualAuthView, { AuthRouteFallback } from "@/components/console/DualAuthView";
import authFormStyles from "@/components/console/AuthForm.module.css";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";
import type { AuthAdapter } from "@/lib/console/auth-adapter";

const mockParams = vi.hoisted(() => ({ search: "", pathname: "/masuk" }));
const authState = vi.hoisted(() => ({ clerkEnabled: false, isSignedIn: false }));
const clerkComponents = vi.hoisted(() => ({ signIn: vi.fn(), signUp: vi.fn() }));
vi.mock("@/components/console/ClerkRuntimeContext", () => ({ useBuyerAuth: () => authState }));
vi.mock("@clerk/nextjs", () => ({
  SignIn: (p: { signUpUrl: string; forceRedirectUrl: string; signUpForceRedirectUrl?: string }) => {
    clerkComponents.signIn(p);
    return <a href={p.signUpUrl}>Sign up fixture</a>;
  },
  SignUp: (p: { forceRedirectUrl: string; signInForceRedirectUrl?: string }) => {
    clerkComponents.signUp(p);
    return <a href={p.forceRedirectUrl}>Continue fixture</a>;
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mockParams.search),
  usePathname: () => mockParams.pathname,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  mockParams.search = "";
  mockParams.pathname = "/masuk";
  authState.clerkEnabled = false;
  authState.isSignedIn = false;
  clerkComponents.signIn.mockClear();
  clerkComponents.signUp.mockClear();
});

function wrap(node: React.ReactNode) {
  return render(<ConsolePreferences>{node}</ConsolePreferences>);
}

function makeSecurityMockAdapter(overrides?: Partial<AuthAdapter>): AuthAdapter {
  let hasPin = true;
  let sessions = [
    {
      id: "sess_current",
      label: "Chrome · Desktop",
      location: "Jakarta, ID",
      lastActive: "Aktif sekarang",
      current: true,
    },
    {
      id: "sess_other",
      label: "Safari · Mobile",
      location: "Bandung, ID",
      lastActive: "3 Des, 14.00 WIB",
      current: false,
    },
  ];
  return {
    loadSession: vi.fn<AuthAdapter["loadSession"]>(async () => ({
      kind: "authenticated",
      currentSessionId: "sess_current",
      user: {
        id: "user_clerk_1",
        email: "ayu@example.com",
        name: "Ayu",
        whatsapp: "6281234567890",
        referralCode: "AYUX9K2P",
        hasGoogle: true,
        hasPassword: true,
        hasPin,
        totpEnabled: false,
        notifPrefs: { orders: true, topup: true, affiliate: true },
      },
    })),
    loadSessions: vi.fn<AuthAdapter["loadSessions"]>(async () => ({ kind: "sessions", sessions })),
    revokeSession: vi.fn<AuthAdapter["revokeSession"]>(async (id: string) => {
      sessions = sessions.filter((s) => s.id !== id);
      return sessions;
    }),
    revokeOtherSessions: vi.fn<AuthAdapter["revokeOtherSessions"]>(async () => {
      sessions = sessions.filter((s) => s.current);
      return sessions;
    }),
    updatePin: vi.fn<AuthAdapter["updatePin"]>(async (newPin: string, currentPin?: string) => {
      if (hasPin && currentPin !== "246810") {
        return { kind: "error", reason: "invalid_current_pin" };
      }
      if (newPin === "123456") {
        return { kind: "error", reason: "weak_pin" };
      }
      hasPin = true;
      return { kind: "authenticated" };
    }),
    requestPinResetOtp: vi.fn<NonNullable<AuthAdapter["requestPinResetOtp"]>>(async () => ({
      kind: "ok" as const,
      challengeToken: "tok_reset_1",
      expiresInSeconds: 600,
      cooldownSeconds: 60,
    })),
    resetPin: vi.fn<AuthAdapter["resetPin"]>(async (newPin: string, confirmEmail: string, otp?: string, challengeToken?: string) => {
      if (confirmEmail.toLowerCase() !== "ayu@example.com") {
        return { kind: "error", reason: "email_mismatch" };
      }
      if (challengeToken !== "tok_reset_1" || otp !== "654321") {
        return { kind: "error", reason: "otp_invalid" };
      }
      if (newPin === "123456") return { kind: "error", reason: "weak_pin" };
      hasPin = true;
      return { kind: "authenticated" };
    }),
    claimOrder: vi.fn<AuthAdapter["claimOrder"]>(async (code: string) => ({ kind: "ok", code })),
    deleteAccount: vi.fn<AuthAdapter["deleteAccount"]>(async () => ({ kind: "ok" })),
    updateProfile: vi.fn<AuthAdapter["updateProfile"]>(async (patch) => ({
      kind: "ok",
      user: {
        id: "user_clerk_1",
        email: "ayu@example.com",
        name: patch.name ?? "Ayu",
        whatsapp: patch.whatsapp ?? "6281234567890",
        referralCode: "AYUX9K2P",
        hasGoogle: true,
        hasPassword: true,
        hasPin,
        totpEnabled: false,
        notifPrefs: {
          orders: patch.notifPrefs?.orders ?? true,
          topup: patch.notifPrefs?.topup ?? true,
          affiliate: patch.notifPrefs?.affiliate ?? true,
        },
      },
    })),
    ...overrides,
  };
}

describe("console security & clerk session view", () => {
  it("displays Clerk sign-in protection, validates & resets Transaction PIN, revokes sessions, and toggles notifications", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ shopping: 0, affiliate: 0, linked: false, history: [] })),
    );
    const adapter = makeSecurityMockAdapter();
    wrap(<ConsoleSecurityView adapter={adapter} />);

    // Hydrates identity + active sessions from adapter
    expect(await screen.findByText("Chrome · Desktop")).toBeTruthy();
    expect(screen.getByText("Safari · Mobile")).toBeTruthy();
    expect(screen.getByText("Sesi & proteksi serangan aktif")).toBeTruthy();

    // Update Transaction PIN requiring current PIN
    fireEvent.click(screen.getByRole("button", { name: "Ubah PIN Transaksi" }));
    const pinDialog = screen.getByRole("dialog", { name: "Ubah PIN Transaksi" });
    fireEvent.change(within(pinDialog).getByLabelText("PIN saat ini (6 angka)"), { target: { value: "000000" } });
    fireEvent.change(within(pinDialog).getByLabelText("PIN baru (6 angka)"), { target: { value: "908172" } });
    fireEvent.change(within(pinDialog).getByLabelText("Ulangi PIN baru"), { target: { value: "908172" } });
    fireEvent.click(within(pinDialog).getByRole("button", { name: "Simpan PIN" }));
    expect(await within(pinDialog).findByText("PIN saat ini tidak cocok.")).toBeTruthy();

    fireEvent.change(within(pinDialog).getByLabelText("PIN saat ini (6 angka)"), { target: { value: "246810" } });
    fireEvent.click(within(pinDialog).getByRole("button", { name: "Simpan PIN" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Ubah PIN Transaksi" })).toBeNull());

    // Forgot PIN / Reset PIN flow (step-up OTP email)
    fireEvent.click(screen.getByRole("button", { name: /Lupa PIN/ }));
    const resetDialog = screen.getByRole("dialog", { name: "Reset PIN Transaksi" });
    fireEvent.click(within(resetDialog).getByRole("button", { name: "Kirim Kode OTP ke Email" }));
    await waitFor(() => expect(within(resetDialog).queryByRole("status")).toBeTruthy());
    fireEvent.change(within(resetDialog).getByLabelText("Kode OTP email (6 angka)"), { target: { value: "654321" } });
    fireEvent.change(within(resetDialog).getByLabelText("Konfirmasi email akun"), { target: { value: "wrong@example.com" } });
    fireEvent.change(within(resetDialog).getByLabelText("PIN baru (6 angka)"), { target: { value: "482913" } });
    fireEvent.change(within(resetDialog).getByLabelText("Ulangi PIN baru"), { target: { value: "482913" } });
    fireEvent.click(within(resetDialog).getByRole("button", { name: "Reset PIN" }));
    expect(await within(resetDialog).findByText(/Email konfirmasi tidak cocok/)).toBeTruthy();

    fireEvent.change(within(resetDialog).getByLabelText("Konfirmasi email akun"), { target: { value: "ayu@example.com" } });
    fireEvent.click(within(resetDialog).getByRole("button", { name: "Reset PIN" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Reset PIN Transaksi" })).toBeNull());

    // Revoke other Clerk session
    fireEvent.click(screen.getByRole("button", { name: "Keluarkan" }));
    await waitFor(() => expect(screen.queryByText("Safari · Mobile")).toBeNull());

    // Notification switches (awaited with server persistence)
    const ordersSwitch = screen.getByRole("switch", { name: "Pesanan & pengiriman" });
    expect(ordersSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(ordersSwitch);
    await waitFor(() => expect(ordersSwitch.getAttribute("aria-checked")).toBe("false"));
    expect(screen.getByRole("switch", { name: "Peringatan keamanan" }).hasAttribute("disabled")).toBe(true);

    // Security cannot change wallet ownership in browser storage, and hosts Telegram Wallet action directly.
    expect(screen.queryByRole("button", { name: "Putuskan tautan" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Lihat Wallet" })).toBeNull();
    expect(screen.getByText("/saldo")).toBeTruthy();
  });

  it("preserves the private wallet invitation via forceRedirectUrl when switching from Clerk sign-in to sign-up", () => {
    authState.clerkEnabled = true;
    const target = "/akun/telegram?request=" + "a".repeat(48);
    mockParams.search = new URLSearchParams({ redirect_url: target }).toString();
    const ui = wrap(<DualAuthView mode="masuk" />);
    const url = new URL(screen.getByText("Sign up fixture").getAttribute("href")!, "http://localhost");
    expect(url.pathname).toBe("/daftar");
    mockParams.search = url.search;
    ui.rerender(
      <ConsolePreferences>
        <DualAuthView mode="daftar" />
      </ConsolePreferences>,
    );
    expect(screen.getByText("Continue fixture").getAttribute("href")).toBe(target);
  });

  it.each([
    ["masuk", clerkComponents.signIn, "Menyiapkan form masuk…"],
    ["daftar", clerkComponents.signUp, "Menyiapkan form daftar…"],
  ] as const)("applies the AXVARA divider style and shimmer skeleton fallback to Clerk on /%s", (mode, component, expectedLabel) => {
    authState.clerkEnabled = true;
    wrap(<DualAuthView mode={mode} />);
    expect(component).toHaveBeenCalledWith(
      expect.objectContaining({
        forceRedirectUrl: "/akun",
        fallback: expect.anything(),
        appearance: expect.objectContaining({
          elements: expect.objectContaining({ dividerLine: authFormStyles.dividerLine }),
        }),
      }),
    );
    const props = component.mock.calls.at(-1)?.[0] as { fallback?: React.ReactElement; appearance?: { variables?: { colorBackground?: string } } };
    expect(props.appearance?.variables?.colorBackground).toBe("#191A1C");
    const { container } = render(props.fallback!);
    const skeleton = container.querySelector("[data-auth-skeleton]");
    expect(skeleton?.getAttribute("aria-busy")).toBe("true");
    expect(skeleton?.textContent).toContain(expectedLabel);
    const routeFallback = wrap(<AuthRouteFallback mode={mode} />);
    expect(routeFallback.container.querySelector("[data-auth-skeleton]")?.textContent).toContain(expectedLabel);
  });

  it("reveals a reload button in the auth skeleton if Clerk has not loaded after 8s", () => {
    vi.useFakeTimers();
    try {
      authState.clerkEnabled = true;
      wrap(<DualAuthView mode="masuk" />);
      const beforeProps = clerkComponents.signIn.mock.calls.at(-1)?.[0] as { fallback?: React.ReactElement };
      const beforeRender = render(beforeProps.fallback!);
      expect(beforeRender.queryByRole("button", { name: "Muat ulang form" })).toBeNull();
      beforeRender.unmount();

      act(() => {
        vi.advanceTimersByTime(8100);
      });
      const afterProps = clerkComponents.signIn.mock.calls.at(-1)?.[0] as { fallback?: React.ReactElement };
      const afterRender = render(afterProps.fallback!);
      expect(afterRender.getByRole("button", { name: "Muat ulang form" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders DualAuthView with AXVARA mascot showcase, referral pill, and sanitized fallback without leaking env names", () => {
    mockParams.search = "ref=TERRY26";
    wrap(<DualAuthView mode="daftar" />);

    expect(screen.getByRole("heading", { name: "Buat akun AXVARA" })).toBeTruthy();
    const poster = screen.getByRole("complementary", { name: "Koleksi AXVARA" });
    expect(poster.querySelector('img[src="/console/axvara-mascot-affiliate.webp"]')).toBeTruthy();
    const strips = [...poster.querySelectorAll("[data-strip]")];
    expect(strips.map((el) => el.getAttribute("data-strip"))).toEqual(["Apps", "Social", "Games", "Tools", "Pedia"]);
    for (const strip of strips) {
      const cycles = [...strip.firstElementChild!.children].map((cycle) =>
        [...cycle.querySelectorAll("img")].map((img) => img.getAttribute("src")),
      );
      expect(cycles).toHaveLength(3);
      expect(new Set(cycles[0]).size).toBe(8);
      expect(cycles[1]).toEqual(cycles[0]);
      expect(cycles[2]).toEqual(cycles[0]);
    }
    fireEvent.click(screen.getByRole("button", { name: "Jeda animasi koleksi" }));
    expect(poster.getAttribute("data-paused")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Putar animasi koleksi" }));
    expect(poster.getAttribute("data-paused")).toBe("false");
    expect(screen.getByRole("status").textContent).toContain("Kode referral TERRY26 diterapkan otomatis");
    expect(screen.getByText("Layanan akun sedang tidak tersedia")).toBeTruthy();
    expect(screen.queryByText(/CLERK_SECRET_KEY|NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY/)).toBeNull();
    expect(screen.getByRole("link", { name: /Kembali ke toko/ }).getAttribute("href")).toBe("/");
  });

  it("renders smooth AuthHandoffCard on Google OAuth sso-callback and post-signup transitions while keeping Clerk mounted", () => {
    authState.clerkEnabled = true;
    mockParams.pathname = "/masuk/sso-callback";
    const ui = wrap(<DualAuthView mode="masuk" />);

    const googleCard = ui.container.querySelector('[data-auth-handoff="google"]');
    expect(googleCard).not.toBeNull();
    expect(googleCard?.textContent).toContain("Akun Google berhasil terhubung");
    expect(googleCard?.textContent).toContain("Mengalihkan ke dashboard…");
    expect(clerkComponents.signIn).toHaveBeenCalledWith(
      expect.objectContaining({
        forceRedirectUrl: "/akun",
        signUpForceRedirectUrl: "/akun",
      }),
    );
    expect(JSON.parse(sessionStorage.getItem("axv_auth_handoff") || "{}").kind).toBe("google");

    mockParams.pathname = "/daftar";
    authState.isSignedIn = true;
    ui.rerender(
      <ConsolePreferences>
        <DualAuthView mode="daftar" />
      </ConsolePreferences>,
    );
    const signupCard = ui.container.querySelector('[data-auth-handoff="signup"]');
    expect(signupCard).not.toBeNull();
    expect(signupCard?.textContent).toContain("Akun AXVARA berhasil dibuat");
    expect(clerkComponents.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        forceRedirectUrl: "/akun",
        signInForceRedirectUrl: "/akun",
      }),
    );
    expect(JSON.parse(sessionStorage.getItem("axv_auth_handoff") || "{}").kind).toBe("signup");
  });
});
