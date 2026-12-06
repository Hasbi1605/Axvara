// @vitest-environment jsdom
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PediaMemberHubClient } from "@/components/pedia/PediaMemberHubClient";
import { ServiceInfoCard } from "@/components/pedia/ServiceInfoCard";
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
    expect(locked?.textContent).toContain("Login untuk melihat Layanan Terbaik & Monitoring Live");
    const cta = screen.getByRole("link", { name: /Masuk \/ Daftar Member/i });
    expect(cta.getAttribute("href")).toContain("/masuk?redirect_url=");
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("/api/account/pedia-monitor"))).toHaveLength(0);
  });

  it("unlocks 4 member tabs on Pedia when signed in, renders clean dropdowns & white-label live order monitor", async () => {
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
              serviceName: "Followers Indonesia Real",
              platformLabel: "Instagram",
              pricePer1k: 25000,
              quality: "High Quality",
              startTime: "0-1 Hours",
              speed: "20K/Day",
              refillText: "Refill Lifetime",
              linkExample: "https://instagram.com/axvara",
              description: "Spesifikasi aman terverifikasi.",
              source: "bridge",
            },
          });
        }
        if (url.startsWith("/api/account/pedia-monitor?liveTierId=10")) {
          return Response.json({
            ok: true,
            live: {
              tierId: 10,
              productSlug: "followers-instagram",
              serviceName: "Followers Indonesia Real",
              platform: "instagram",
              platformLabel: "Instagram",
              pricePer1k: 25000,
              refillDays: 3650,
              orderUrl: "/pedia/o/followers-instagram",
              available: true,
              checkedAt: "2026-12-06T08:30:00Z",
              sampleSize: 25,
              totalRecentCount: 120,
              counts: {
                completed: 20,
                inProgress: 3,
                processing: 1,
                partial: 1,
                canceled: 0,
              },
              percentages: {
                completed: 80,
                inProgress: 12,
                processing: 4,
                partial: 4,
                canceled: 0,
                healthy: 92,
              },
              statusLabel: "lancar",
              recentOrders: [
                {
                  quantity: 1000,
                  remains: 0,
                  progressPct: 100,
                  status: "completed",
                  createdAt: "2026-12-06 15:20:00",
                },
              ],
              fallbackStats: {
                orders7d: 45,
                successRate: 99,
                cancelRate: 1,
                avgTime: "18 menit",
              },
            },
          });
        }
        if (url.startsWith("/api/account/pedia-monitor")) {
          return Response.json({
            ok: true,
            sort: "best",
            summary: { activeServices: 495, healthyServices: 320, newServices30d: 8, autoProtectedPaused: 2 },
            liveTelemetry: { completed24h: 34, activeQueue: 5, avgCompletionMinutes7d: 18, successRate7d: 98.5 },
            platforms: [{ id: "instagram", label: "Instagram", count: 60 }],
            serviceOptions: [
              {
                tierId: 10,
                productSlug: "followers-instagram",
                platform: "instagram",
                platformLabel: "Instagram",
                serviceName: "Followers Indonesia Real",
                orders7d: 45,
              },
            ],
            recommended: [
              {
                tierId: 10,
                productSlug: "followers-instagram",
                productName: "Followers Instagram",
                platform: "instagram",
                platformLabel: "Instagram",
                metric: "followers",
                serviceName: "Followers Indonesia Real",
                region: "indonesia",
                refillDays: 3650,
                dropLabel: "less_drop",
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
                serviceName: "Followers Indonesia Real",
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
                title: "Followers Indonesia Real",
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
      expect(el?.textContent).toContain("Followers Indonesia Real");
      return el!;
    });
    expect(unlocked).toBeTruthy();
    // Anti-AI-slop assertions
    expect(unlocked.textContent).not.toContain("Pusat Layanan Member AXVARA Pedia");
    expect(unlocked.textContent).not.toContain("Pilihan AI");
    expect(unlocked.textContent).not.toContain("AI 93/100");
    expect(unlocked.textContent).not.toContain("Refill 3650d");
    expect(unlocked.textContent).not.toContain("Proteksi auto-jeda");
    expect(unlocked.textContent).toContain("Refill Lifetime");

    // Dropdown caret padding fix verified
    const platformSelect = screen.getByLabelText(/Filter platform/i) as HTMLSelectElement;
    expect(platformSelect.className).toContain("appearance-none");
    expect(platformSelect.className).toContain("pr-9");

    // Detail button (renamed from Cek Spek Live)
    fireEvent.click(screen.getByRole("button", { name: /^Detail$/i }));
    await waitFor(() => expect(document.body.textContent).toContain("0-1 Hours"));

    // Monitoring Live tab fetches real white-label live orders
    fireEvent.click(screen.getByRole("tab", { name: /^Monitoring Live$/i }));
    await waitFor(() => expect(document.body.textContent).toContain("92%"));
    expect(document.body.textContent).toContain("Lancar");
    expect(document.body.textContent).toContain("dari 25 transaksi terakhir");

    // Update Layanan tab
    fireEvent.click(screen.getByRole("tab", { name: /Update Layanan/i }));
    expect(document.body.textContent).toContain("Tarif turun otomatis");
    expect(document.body.textContent).toContain("Harga turun");

    // Refill & Tiket tab (dropdown fixed + no Cancel option)
    const ticketTab = screen.getByRole("tab", { name: /^Refill & Tiket$/i });
    fireEvent.click(ticketTab);
    await waitFor(() => expect(document.body.textContent).toContain("AXP-20261206-COMP0001"));
    expect(screen.getByRole("button", { name: /Refill Otomatis/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Cancel Otomatis/i })).toBeNull();
    const catSelect = screen.getByLabelText(/Kategori/i) as HTMLSelectElement;
    expect(catSelect.className).toContain("appearance-none");
    expect(catSelect.className).toContain("pr-9");
    const optionValues = Array.from(catSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(["refill", "speed_up", "other"]);
  });

  it("renders clean Layanan & Monitoring bar on /pedia homepage, omits Monitoring Pedia from AccountNavMenu, and renders checkout ServiceInfoCard detail drawer", async () => {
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
        if (u === "/api/pedia/catalog?describeTierId=77") {
          return Response.json({
            ok: true,
            spec: {
              tierId: 77,
              serviceName: "Followers Indonesia Real",
              platformLabel: "Instagram",
              pricePer1k: 25000,
              quality: "Real Active",
              startTime: "0-30 Menit",
              speed: "10K/Hari",
              refillText: "Refill 30 Days",
              linkExample: null,
              description: "Akun publik wajib aktif selama proses pengiriman.",
              source: "bridge",
            },
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    render(
      <BuyerAccountProvider enabled>
        <DisplayPreferencesProvider>
          <AccountNavMenu enabled />
          <PediaHomeClient products={[]} />
          <ServiceInfoCard
            t={{
              id: 77,
              tier: "standar",
              label_note: null,
              refill_days: 30,
              eta_start: null,
              eta_finish: null,
              prices: { "100": 3500 },
              min_qty: 100,
              max_qty: 10000,
              public_name: "Followers Indonesia Real",
            }}
            productName="Followers Instagram"
          />
        </DisplayPreferencesProvider>
      </BuyerAccountProvider>,
    );

    const trigger = await screen.findByRole("button", { name: /Menu akun, saldo Rp10\.000/i });
    fireEvent.click(trigger);
    expect(screen.queryByRole("menuitem", { name: /Monitoring Pedia|Pedia Monitoring/i })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /Dashboard akun/i }).getAttribute("href")).toBe("/akun");

    const memberBar = document.querySelector("[data-pedia-member-bar]");
    expect(memberBar).toBeTruthy();
    expect(memberBar?.textContent).toContain("Layanan & Monitoring");
    expect(memberBar?.textContent).not.toContain("Fitur Member AXVARA Pedia Aktif");
    expect(memberBar?.textContent).not.toContain("Refill/Cancel");

    // Checkout ServiceInfoCard on-demand detail disclosure
    fireEvent.click(screen.getByRole("button", { name: /Lihat deskripsi & catatan lengkap/i }));
    await waitFor(() => expect(document.body.textContent).toContain("Akun publik wajib aktif"));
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

  it("renders structured Format tautan and bulleted notes cleanly inside ServiceInfoCard detail drawer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        if (String(input) === "/api/pedia/catalog?describeTierId=88") {
          return Response.json({
            ok: true,
            spec: {
              tierId: 88,
              serviceName: "Followers Toko Indonesia",
              platformLabel: "Shopee",
              pricePer1k: 28000,
              quality: "Real Active",
              startTime: "0-1 Hours",
              speed: "5K/Day",
              refillText: "No Refill",
              linkExample: "https://shopee.co.id/namatoko",
              description: "Tidak menerima link pendek seperti https://shp.ee/abc\nPastikan toko publik.",
              notes: [
                "Tidak menerima link pendek seperti https://shp.ee/abc",
                "Pastikan toko bersifat publik selama proses.",
              ],
              source: "bridge",
            },
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    render(
      <DisplayPreferencesProvider>
        <ServiceInfoCard
          t={{
            id: 88,
            tier: "standar",
            label_note: null,
            refill_days: 0,
            eta_start: null,
            eta_finish: null,
            prices: { "100": 3500 },
            min_qty: 100,
            max_qty: 10000,
            public_name: "Followers Toko Indonesia",
            description: "Diproses otomatis untuk toko Shopee yang bersifat publik.",
          }}
          productDescription="Diproses otomatis untuk toko Shopee yang bersifat publik."
          productName="Shopee Followers"
        />
      </DisplayPreferencesProvider>,
    );

    // Duplicate identical tier + product description deduplicates into one sentence
    expect(screen.getAllByText("Diproses otomatis untuk toko Shopee yang bersifat publik.")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Lihat deskripsi & catatan lengkap/i }));
    await waitFor(() => expect(document.body.textContent).toContain("https://shopee.co.id/namatoko"));
    expect(document.body.textContent).toContain("Format tautan:");
    expect(screen.getByText("Tidak menerima link pendek seperti https://shp.ee/abc").tagName).toBe("LI");
    expect(screen.getByText("Pastikan toko bersifat publik selama proses.").tagName).toBe("LI");
  });
});
