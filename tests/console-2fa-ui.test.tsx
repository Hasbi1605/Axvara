// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ConsoleSecurityView from "@/components/console/ConsoleSecurityView";
import DualAuthView from "@/components/console/DualAuthView";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";
import type { AuthAdapter } from "@/lib/console/auth-adapter";

const mockParams = vi.hoisted(() => ({ search: "" }));
const authState = vi.hoisted(() => ({clerkEnabled:false}));
vi.mock("@/components/console/ClerkRuntimeContext",()=>({useBuyerAuth:()=>authState}));
vi.mock("@clerk/nextjs",()=>({
  SignIn:(p:{signUpUrl:string})=><a href={p.signUpUrl}>Sign up fixture</a>,
  SignUp:(p:{fallbackRedirectUrl:string})=><a href={p.fallbackRedirectUrl}>Continue fixture</a>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mockParams.search),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  mockParams.search = "";
  authState.clerkEnabled=false;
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
  it("displays Clerk sign-in protection, validates Transaction PIN with currentPin, revokes sessions, unlinks Telegram, and toggles notifications", async () => {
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

    // Revoke other Clerk session
    fireEvent.click(screen.getByRole("button", { name: "Keluarkan" }));
    await waitFor(() => expect(screen.queryByText("Safari · Mobile")).toBeNull());

    // Notification switches
    const ordersSwitch = screen.getByRole("switch", { name: "Pesanan & pengiriman" });
    expect(ordersSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(ordersSwitch);
    expect(ordersSwitch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "Peringatan keamanan" }).hasAttribute("disabled")).toBe(true);

    // Security cannot change wallet ownership in browser storage.
    expect(screen.queryByRole("button", {name:"Putuskan tautan"})).toBeNull();
    expect(screen.getByRole("link", {name:"Lihat Wallet"}).getAttribute("href")).toBe("/akun/saldo");
  });

  it("preserves the private wallet invitation when switching from Clerk sign-in to sign-up",()=>{
    authState.clerkEnabled=true;
    const target="/akun/telegram?request="+"a".repeat(48);
    mockParams.search=new URLSearchParams({redirect_url:target}).toString();
    const ui=wrap(<DualAuthView mode="masuk"/>);
    const url=new URL(screen.getByText("Sign up fixture").getAttribute("href")!,"http://localhost");
    expect(url.pathname).toBe("/daftar");mockParams.search=url.search;
    ui.rerender(<ConsolePreferences><DualAuthView mode="daftar"/></ConsolePreferences>);
    expect(screen.getByText("Continue fixture").getAttribute("href")).toBe(target);
  });

  it("renders DualAuthView with AXVARA mascot showcase, referral pill, and unconfigured Clerk fallback", () => {
    mockParams.search = "ref=TERRY26";
    wrap(<DualAuthView mode="daftar" />);

    expect(screen.getByRole("heading", { name: "Buat akun AXVARA" })).toBeTruthy();
    expect(screen.getAllByAltText("Maskot AXVARA")[0].getAttribute("src")).toBe(
      "/console/axvara-mascot-affiliate.webp",
    );
    expect(screen.getByRole("status").textContent).toContain("Kode referral TERRY26 diterapkan otomatis");
    expect(screen.getByText("Autentikasi Clerk belum dikonfigurasi")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Kembali ke toko/ }).getAttribute("href")).toBe("/");
  });
});
