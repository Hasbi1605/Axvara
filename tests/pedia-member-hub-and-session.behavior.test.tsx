// @vitest-environment jsdom
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PediaMemberHubClient } from "@/components/pedia/PediaMemberHubClient";
import { PediaHomeClient } from "@/app/pedia/home-client";
import { AccountNavMenu } from "@/components/shared/AccountNavMenu";
import { BuyerAccountProvider } from "@/components/shared/BuyerAccountContext";
import { clearMemberNavSessionCache } from "@/hooks/useMemberNavSession";
import { DisplayPreferencesProvider } from "@/hooks/useDisplayPrices";

const navState = vi.hoisted(() => ({ pathname: "/pedia/monitoring" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function clearAuthCookies() {
  for (const name of ["axv_buyer_hint", "__client_uat", "__session", "axv_locale", "axv_currency"]) {
    document.cookie = `${name}=; max-age=0; path=/`;
  }
}

beforeEach(() => {
  navState.pathname = "/pedia/monitoring";
  clearMemberNavSessionCache();
  sessionStorage.clear();
  localStorage.clear();
  clearAuthCookies();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AXVARA Pedia member hub gate, session stability & RSC boundary guard", () => {
  it("prevents /akun Server Component from calling any function imported from a 'use client' module", () => {
    const pageSrc = fs.readFileSync("src/app/(console)/akun/[[...section]]/page.tsx", "utf8");
    const sectionsSrc = fs.readFileSync("src/lib/console/sections.ts", "utf8");
    expect(sectionsSrc.trimStart().startsWith('"use client"')).toBe(false);
    expect(pageSrc).toContain('from "@/lib/console/sections"');
    expect(pageSrc).not.toMatch(/import\s+ConsoleSectionSwitch\s*,\s*\{/);
  });

  it("shows explicit login lock gate on /pedia/monitoring for guests and never fetches monitor API", () => {
    const fetchSpy = vi.fn(async (_url: string | URL | Request) => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetchSpy);

    render(
      <BuyerAccountProvider enabled>
        <DisplayPreferencesProvider>
          <PediaMemberHubClient buyerAccountEnabled />
        </DisplayPreferencesProvider>
      </BuyerAccountProvider>,
    );

    const locked = document.querySelector('[data-pedia-member-gate="locked"]');
    expect(locked).toBeTruthy();
    expect(locked?.textContent).toContain("Login untuk melihat Rekomendasi Layanan by AI & Monitoring Layanan Live");
    const cta = screen.getByRole("link", { name: /Masuk \/ Daftar Member/i });
    expect(cta.getAttribute("href")).toContain("/masuk?redirect_url=");
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("/api/account/pedia-monitor"))).toHaveLength(0);
  });

  it("unlocks 4 member tabs on Pedia when signed in and fetches live service specs + orders", async () => {
    document.cookie = "__session=jwt_dummy_token; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "/api/account/session") {
          return Response.json({
            user: {
              id: "u_1",
              name: "Hasbi",
              email: "hasbi@example.com",
              initials: "HA",
              imageUrl: "https://img.clerk.com/avatar.png",
              hasPin: true,
            },
          });
        }
        if (url === "/api/account/wallet") {
          return Response.json({ shopping: 50_000, affiliate: 0 });
        }
        if (url.startsWith("/api/account/pedia-monitor?describeTierId=10")) {
          return Response.json({
            ok: true,
            spec: {
              tierId: 10,
              serviceName: "Followers IG Real",
              platformLabel: "Instagram",
              pricePer1k: 25000,
              quality: "High Quality",
              startTime: "0-1 Hours",
              speed: "20K/Day",
              refillText: "Refill 30 Hari",
              linkExample: "https://instagram.com/axvara",
              description: "Spesifikasi aman terverifikasi.",
              source: "bridge",
            },
          });
        }
        if (url.startsWith("/api/account/pedia-monitor")) {
          return Response.json({
            ok: true,
            summary: { activeServices: 120, healthyServices: 95, newServices30d: 8, autoProtectedPaused: 2 },
            liveTelemetry: { completed24h: 34, activeQueue: 5, avgCompletionMinutes7d: 18, successRate7d: 98.5 },
            platforms: [{ id: "instagram", label: "Instagram", count: 60 }],
            recommended: [
              {
                tierId: 10,
                productSlug: "followers-instagram",
                productName: "Followers Instagram",
                platform: "instagram",
                platformLabel: "Instagram",
                metric: "followers",
                serviceName: "Followers IG Real",
                region: "indonesia",
                refillDays: 30,
                dropLabel: "low_drop",
                pricePer1k: 25000,
                minQty: 100,
                maxQty: 10000,
                avgTime: "18 menit",
                orders7d: 45,
                successRate: 99,
                cancelRate: 1,
                aiScore: 93,
                health: "sehat",
                isRecommended: true,
                isRecent: false,
                orderUrl: "/pedia/o/followers-instagram",
              },
            ],
            recentServices: [],
            pausedServices: [],
            serviceUpdates: [
              {
                id: 1,
                tierId: 10,
                productSlug: "followers-instagram",
                platform: "instagram",
                platformLabel: "Instagram",
                serviceName: "Followers IG Real",
                changeType: "price_down",
                oldPricePer1k: 30000,
                newPricePer1k: 25000,
                detailNote: "Tarif turun otomatis",
                createdAt: "2026-12-06 01:00:00",
                orderUrl: "/pedia/o/followers-instagram",
              },
            ],
          });
        }
        if (url.startsWith("/api/account/orders")) {
          return Response.json({
            ok: true,
            orders: [
              {
                code: "AXP-20261206-COMP0001",
                orderKind: "pedia",
                title: "Followers IG Real",
                itemCount: 1,
                subtotal: 25000,
                paymentMethod: "qris",
                status: "lunas",
                paymentStatus: "paid",
                fulfillmentStatus: "completed",
                salesChannel: "web",
                createdAt: "2026-12-06 01:00:00",
                paidAt: "2026-12-06 01:01:00",
                expiresAt: null,
                trackingUrl: "/pedia/pesanan/AXP-20261206-COMP0001",
                pedia: {
                  itemStatus: "completed",
                  quantity: 1000,
                  remains: 0,
                  refillDays: 30,
                  refillStatus: null,
                  refillEligible: true,
                  cancelEligible: true,
                  cancelMode: "supplier",
                  cancelStatus: null,
                },
              },
            ],
          });
        }
        if (url.startsWith("/api/account/pedia-tickets")) {
          return Response.json({ ok: true, tickets: [] });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    render(
      <BuyerAccountProvider enabled>
        <DisplayPreferencesProvider>
          <PediaMemberHubClient buyerAccountEnabled />
        </DisplayPreferencesProvider>
      </BuyerAccountProvider>,
    );

    const unlocked = await waitFor(() => {
      const el = document.querySelector('[data-pedia-member-gate="unlocked"]');
      expect(el).toBeTruthy();
      expect(el?.textContent).toContain("Followers IG Real");
      return el!;
    });
    expect(unlocked).toBeTruthy();
    expect(unlocked.textContent).not.toContain("Pusat Layanan Member AXVARA Pedia");

    fireEvent.click(screen.getByRole("button", { name: /Cek Spek Live/i }));
    await waitFor(() => expect(document.body.textContent).toContain("0-1 Hours"));

    fireEvent.click(screen.getByRole("tab", { name: /Update Layanan/i }));
    expect(document.body.textContent).toContain("Tarif turun otomatis");
    expect(document.body.textContent).toContain("Harga turun");

    const ticketTab = screen.getByRole("tab", { name: /^Refill & Tiket$/i });
    fireEvent.click(ticketTab);
    await waitFor(() => expect(document.body.textContent).toContain("AXP-20261206-COMP0001"));
    expect(screen.getByRole("button", { name: /Refill Otomatis/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cancel Otomatis/i })).toBeNull();
    const catSelect = screen.getByLabelText(/Kategori/i) as HTMLSelectElement;
    const optionValues = Array.from(catSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(["refill", "speed_up", "other"]);
  });

  it("renders clean AI & Monitoring utility bar on /pedia homepage and points AccountNavMenu directly to /pedia/monitoring", async () => {
    navState.pathname = "/";
    document.cookie = "__session=clerk_session_jwt; path=/";
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const u = String(input);
        if (u === "/api/account/session") {
          return Response.json({
            user: {
              id: "u_3",
              name: "Hasbi",
              email: "hasbi@example.com",
              initials: "HA",
              imageUrl: null,
              hasPin: true,
            },
          });
        }
        if (u === "/api/account/wallet") {
          return Response.json({ shopping: 10_000, affiliate: 0 });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    render(
      <BuyerAccountProvider enabled>
        <DisplayPreferencesProvider>
          <AccountNavMenu enabled />
          <PediaHomeClient products={[]} />
        </DisplayPreferencesProvider>
      </BuyerAccountProvider>,
    );

    const trigger = await screen.findByRole("button", { name: /Menu akun, saldo Rp10\.000/i });
    fireEvent.click(trigger);
    const pediaLink = screen.getByRole("menuitem", { name: /Pedia AI & Monitoring/i });
    expect(pediaLink.getAttribute("href")).toBe("/pedia/monitoring");

    const memberBar = document.querySelector("[data-pedia-member-bar]");
    expect(memberBar).toBeTruthy();
    expect(memberBar?.textContent).toContain("AI & Monitoring");
    expect(memberBar?.textContent).not.toContain("Fitur Member AXVARA Pedia Aktif");
    expect(memberBar?.textContent).not.toContain("Refill/Cancel");
  });

  it("detects __session hint, renders loading pill without 'Masuk' flash, and keeps member UI when /wallet fails transiently", async () => {
    document.cookie = "__session=clerk_session_jwt; path=/";
    let resolveSession: ((r: Response) => void) | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const u = String(input);
        if (u === "/api/account/session") {
          return new Promise<Response>((resolve) => {
            resolveSession = resolve;
          });
        }
        if (u === "/api/account/wallet") {
          return new Response("gateway error", { status: 503 });
        }
        return new Response("{}", { status: 404 });
      }),
    );

    render(
      <BuyerAccountProvider enabled>
        <AccountNavMenu enabled />
      </BuyerAccountProvider>,
    );

    // While session check is inflight, shows calm loading pill and NEVER flashes "Masuk"
    expect(document.querySelector("[data-account-nav-loading]")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Masuk atau daftar akun/i })).toBeNull();

    resolveSession!(
      Response.json({
        user: {
          id: "u_2",
          name: "Hasbi",
          email: "hasbi@example.com",
          initials: "HA",
          imageUrl: "https://img.clerk.com/avatar.png",
          hasPin: true,
        },
      }),
    );

    // Even when /wallet failed with 503 transiently, member profile pill renders properly (not stuck on Masuk!)
    const trigger = await screen.findByRole("button", { name: /Menu akun, saldo Rp0/i });
    const img = trigger.querySelector("img");
    expect(img?.getAttribute("referrerpolicy")).toBe("no-referrer");
  });
});
