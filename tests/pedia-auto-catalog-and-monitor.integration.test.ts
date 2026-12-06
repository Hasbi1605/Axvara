import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import {
  classifyIndoSmmService,
  isNonSmmSupplierService,
  materializeIndoSmmAutoCatalog,
} from "@/lib/pedia/indosmm-auto-catalog";
import { applyPediaDiff } from "@/lib/pedia/sync";
import {
  isDegradedPediaStat,
  isRecoveredPediaStat,
  reconcilePediaAutoTierHealth,
} from "@/lib/pedia/service-stats";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { PEDIA_AUTO_MIN_ORDER_RP, pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";

const clerkMock = vi.hoisted(() => ({
  userId: "user_hub_1" as string | null,
  sessionId: "sess_hub_1" as string | null,
  user: {
    id: "user_hub_1",
    firstName: "Sinta",
    lastName: "Maharani",
    primaryEmailAddressId: "em_1",
    emailAddresses: [{ id: "em_1", emailAddress: "sinta@example.com", verification: { status: "verified" } }],
    externalAccounts: [{ provider: "google" }],
    passwordEnabled: false,
    twoFactorEnabled: false,
    totpEnabled: false,
    hasImage: false,
    imageUrl: "",
  } as Record<string, unknown> | null,
}));

const dbState = vi.hoisted(() => ({
  d1: undefined as unknown,
  isAdmin: true,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({
    env: { DB: dbState.d1 },
    ctx: { waitUntil: vi.fn() },
  }),
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    requireAdmin: vi.fn(async () => dbState.isAdmin),
  };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: clerkMock.userId, sessionId: clerkMock.sessionId, sessionClaims: null })),
  currentUser: vi.fn(async () => clerkMock.user),
  clerkClient: vi.fn(async () => ({
    users: { getUser: vi.fn(async (id: string) => (id === clerkMock.userId ? clerkMock.user : null)) },
    sessions: { getSessionList: vi.fn(async () => ({ data: [] })) },
  })),
}));

const ORIG_ENV = { ...process.env };
const openFixtures: Array<{ close: () => void }> = [];

function setupEnvDb() {
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.PEDIA_ENABLED = "true";
  process.env.PEDIA_ORDERS_ENABLED = "true";
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_Y2xlcmsuYXh2YXJhLnRlY2gk";
  process.env.CLERK_SECRET_KEY = "sk_test_auto_catalog_secret";
  process.env.ADMIN_JWT_SECRET = "auto-catalog-jwt-secret";
  clearRateLimitBucketsForTest();
  clerkMock.userId = "user_hub_1";
  clerkMock.sessionId = "sess_hub_1";

  const fx = createD1Fixture();
  openFixtures.push(fx);
  dbState.d1 = fx.db;
  dbState.isAdmin = true;
  const db = createDatabaseAccess(fx.db);
  return { fx, db };
}

afterEach(() => {
  for (const fx of openFixtures.splice(0)) fx.close();
  dbState.d1 = undefined;
  process.env = { ...ORIG_ENV };
  vi.restoreAllMocks();
});

describe("IndoSMM full auto-catalog, dynamic A2 pricing, health guard & member monitor", () => {
  it("classifies valid SMM services across platforms & Custom Comments while excluding non-SMM products", () => {
    expect(isNonSmmSupplierService("Canva Pro 1 Bulan", "Akun Premium")).toBe(true);
    expect(isNonSmmSupplierService("ChatGPT Plus Private", "AI Tools")).toBe(true);
    expect(isNonSmmSupplierService("Netflix UHD", "Streaming")).toBe(true);

    expect(
      classifyIndoSmmService({
        service_id: 101,
        name: "Instagram Followers Indonesia Real [R30] [10K/hari]",
        category: "Instagram Followers Indonesia",
        type: "Default",
        rate_idr_per_1k: 25_000,
        min_qty: 50,
        max_qty: 100_000,
        api_refill: 1,
        present: 1,
      }),
    ).toMatchObject({
      platform: "instagram",
      metric: "followers",
      targetKind: "profile",
      inputKind: null,
      region: "indonesia",
      quality: "real",
      refillDays: 30,
      speedPerDay: "10K/hari",
    });

    expect(
      classifyIndoSmmService({
        service_id: 102,
        name: "TikTok Custom Comments Indonesia Real",
        category: "TikTok Comments",
        type: "Custom Comments",
        rate_idr_per_1k: 60_000,
        min_qty: 10,
        max_qty: 500,
        api_refill: 0,
        present: 1,
      }),
    ).toMatchObject({
      platform: "tiktok",
      metric: "comments",
      targetKind: "video",
      inputKind: "comments",
      productSlug: "auto-tiktok-comments-video-comments",
    });

    expect(
      classifyIndoSmmService({
        service_id: 103,
        name: "Telegram Channel Post Views [No Refill]",
        category: "Telegram",
        type: "Default",
        rate_idr_per_1k: 400,
        min_qty: 100,
        max_qty: 500_000,
        api_refill: 0,
        present: 1,
      }),
    ).toMatchObject({
      platform: "telegram",
      metric: "views",
      targetKind: "post",
      refillDays: 0,
    });

    expect(
      classifyIndoSmmService({
        service_id: 104,
        name: "WhatsApp Channel Members Global",
        category: "WhatsApp",
        type: "Default",
        rate_idr_per_1k: 35_000,
        min_qty: 50,
        max_qty: 10_000,
        api_refill: 0,
        present: 1,
      }),
    ).toMatchObject({
      platform: "whatsapp",
      metric: "members",
      targetKind: "channel",
    });

    expect(
      classifyIndoSmmService({
        service_id: 105,
        name: "Canva Pro Education Lifetime",
        category: "Premium Accounts",
        type: "Default",
        rate_idr_per_1k: 15_000,
        min_qty: 1,
        max_qty: 10,
        api_refill: 0,
        present: 1,
      }),
    ).toBeNull();
  });

  it("materializes auto catalog with A2 pricing, preserves curated tiers, dynamically reprices auto, and runs health auto-pause/recover", async () => {
    const { fx, db } = setupEnvDb();

    // Seed 1 curated tier on service_id 86 + 3 auto services (healthy, degraded, and non-SMM)
    fx.sql.exec(`
      INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,packages_json,step,is_active,managed)
        VALUES(1,'ig-followers-curated','instagram','followers','profile','Followers Curated','[100,250]',10,1,'curated');
      INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,is_active,managed)
        VALUES(1,1,'standar','indosmm',86,'G3',20,1000,30,'{"100":4900,"250":12000}',1,'curated');
      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present) VALUES
        ('indosmm', 86, 'IG Followers Curated', 'IG', 'Default', 38750, 100, 1000, 1, 0, 1),
        ('indosmm', 501, 'Instagram Followers Indonesia Real [R30]', 'IG', 'Default', 20000, 50, 50000, 1, 1, 1),
        ('indosmm', 502, 'TikTok Views Fast Broken', 'TikTok', 'Default', 1000, 100, 1000000, 0, 0, 1),
        ('indosmm', 503, 'Canva Pro Shared', 'Design', 'Default', 5000, 1, 10, 0, 0, 1);
      INSERT INTO pedia_service_stats(supplier,service_id,avg_time,orders_7d,success_rate,cancel_rate,refill_rate,ai_score,period_hours) VALUES
        ('indosmm', 501, '12 menit', 45, 98, 2, 0, 92, 168),
        ('indosmm', 502, '90 menit', 12, 35, 65, 0, 30, 168);
    `);

    const mat = await materializeIndoSmmAutoCatalog(db, { cursor: 0, limit: 50 });
    expect(mat.ok).toBe(true);
    expect(mat.createdOrUpdated).toBe(2); // 501 and 502 (86 is curated, 503 excluded)

    // Curated tier 1 MUST remain curated & unmodified
    const curatedTier = fx.sql.prepare("SELECT managed, markup_pct FROM pedia_tiers WHERE id=1").get() as {
      managed: string;
      markup_pct: number;
    };
    expect(curatedTier).toEqual({ managed: "curated", markup_pct: 20 });

    // Service 501 uses A2 formula: markup 45%, min_profit 1500, minOrderRp 2000
    const tier501 = fx.sql
      .prepare("SELECT id, managed, markup_pct, min_profit_rp, is_active, is_recommended, package_prices_json FROM pedia_tiers WHERE supplier_service_id=501")
      .get() as Record<string, unknown>;
    expect(tier501.managed).toBe("auto");
    expect(tier501.markup_pct).toBe(45);
    expect(tier501.min_profit_rp).toBe(1500);
    expect(tier501.is_active).toBe(1);
    expect(tier501.is_recommended).toBe(1);
    const prices501 = JSON.parse(String(tier501.package_prices_json)) as Record<string, number>;
    expect(prices501["50"]).toBe(
      computePediaPrice({
        supplierRatePer1k: 20_000,
        quantity: 50,
        markupPct: 45,
        minProfitRp: 1500,
        minOrderRp: PEDIA_AUTO_MIN_ORDER_RP,
      }),
    );
    expect(prices501["50"]).toBe(2500); // max(1450, 2500) -> 2500 >= 2000

    // Service 502 has degraded 7d metrics -> auto paused with reason health_degraded
    const tier502 = fx.sql
      .prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=502")
      .get() as { is_active: number; auto_disabled_reason: string };
    expect(tier502).toEqual({ is_active: 0, auto_disabled_reason: "health_degraded" });

    // Dynamic repricing UP and DOWN on auto tier 501 WITHOUT locking margin (unlike curated 86!)
    await applyPediaDiff(
      db,
      "indosmm",
      [
        {
          service_id: 501,
          name: "Instagram Followers Indonesia Real [R30]",
          type: "Default",
          category: "IG",
          rate: 80_000,
          min_qty: 50,
          max_qty: 50_000,
          api_refill: 1,
          api_cancel: 1,
          api_dripfeed: 0,
        },
        {
          service_id: 86,
          name: "IG Followers Curated",
          type: "Default",
          category: "IG",
          rate: 200_000,
          min_qty: 100,
          max_qty: 1_000,
          api_refill: 1,
          api_cancel: 0,
          api_dripfeed: 0,
        },
      ],
      [],
      "IDR",
    );
    const tier501Up = fx.sql
      .prepare("SELECT is_active, package_prices_json FROM pedia_tiers WHERE supplier_service_id=501")
      .get() as { is_active: number; package_prices_json: string };
    expect(tier501Up.is_active).toBe(1);
    expect(JSON.parse(tier501Up.package_prices_json)["1000"]).toBe(116000); // 80k * 1.45 = 116k

    const tier86CuratedAfter = fx.sql
      .prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE id=1")
      .get() as { is_active: number; auto_disabled_reason: string };
    expect(tier86CuratedAfter).toEqual({ is_active: 0, auto_disabled_reason: "margin" });

    // Auto tier service_missing -> disabled, then auto-reactivates when service returns
    await applyPediaDiff(db, "indosmm", [], [501], "IDR");
    expect(
      (fx.sql.prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=501").get() as Record<string, unknown>),
    ).toMatchObject({ is_active: 0, auto_disabled_reason: "service_missing" });

    await applyPediaDiff(
      db,
      "indosmm",
      [
        {
          service_id: 501,
          name: "Instagram Followers Indonesia Real [R30]",
          type: "Default",
          category: "IG",
          rate: 20_000,
          min_qty: 50,
          max_qty: 50_000,
          api_refill: 1,
          api_cancel: 1,
          api_dripfeed: 0,
        },
      ],
      [],
      "IDR",
    );
    expect(
      (fx.sql.prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=501").get() as Record<string, unknown>),
    ).toMatchObject({ is_active: 1, auto_disabled_reason: null });

    // Health guard pause + recovery hysteresis on 502
    expect(isDegradedPediaStat({ orders_7d: 3, cancel_rate: 45, ai_score: 70 })).toBe(true);
    expect(isRecoveredPediaStat({ orders_7d: 10, cancel_rate: 10, ai_score: 82 })).toBe(true);

    fx.sql.exec(`
      UPDATE pedia_service_stats SET orders_7d=15, success_rate=95, cancel_rate=5, ai_score=85
       WHERE supplier='indosmm' AND service_id=502;
    `);
    const healthRes = await reconcilePediaAutoTierHealth(db);
    expect(healthRes.reactivated).toBe(1);
    expect(
      (fx.sql.prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=502").get() as { is_active: number; auto_disabled_reason: string | null }),
    ).toEqual({ is_active: 1, auto_disabled_reason: null });

    // Logged-in check & member-only Pedia Monitor API
    expect(pediaEffectiveMinOrderRp({ managed: "auto" })).toBe(2000);
    expect(pediaEffectiveMinOrderRp({ managed: "curated" })).toBe(1000);

    const store = getBuyerProfileStore(db);
    await store.ensureUserFromClerk({
      clerkUserId: "user_hub_1",
      email: "sinta@example.com",
      name: "Sinta Maharani",
    });

    const { GET: getMonitor } = await import("@/lib/buyer-account/routes/pedia-monitor");
    const authRes = await getMonitor(new NextRequest("https://axvara.tech/api/account/pedia-monitor"));
    expect(authRes.status).toBe(200);
    const monJson = (await authRes.json()) as {
      ok: boolean;
      summary: { activeServices: number; healthyServices: number };
      recommended: Array<{ serviceName: string; productSlug: string; health: string }>;
    };
    expect(monJson.ok).toBe(true);
    expect(monJson.summary.activeServices).toBeGreaterThanOrEqual(2);
    expect(monJson.summary.healthyServices).toBeGreaterThanOrEqual(1);
    expect(monJson.recommended.some((r) => r.serviceName.includes("Instagram Followers Indonesia Real"))).toBe(true);
    const rawMon = JSON.stringify(monJson).toLowerCase();
    expect(rawMon).not.toContain("indosmm");
    expect(rawMon).not.toContain("rate_idr_per_1k");

    // Guests CANNOT read /api/account/pedia-monitor
    clerkMock.userId = null;
    const guestRes = await getMonitor(new NextRequest("https://axvara.tech/api/account/pedia-monitor"));
    expect(guestRes.status).toBe(401);
  });
});
