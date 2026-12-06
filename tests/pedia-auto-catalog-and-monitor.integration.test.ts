import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createD1Fixture } from "./helpers/d1-fixture";
import { clearRateLimitBucketsForTest } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { getBuyerProfileStore } from "@/lib/buyer-account/store";
import {
  classifyIndoSmmService,
  extractRefillDays,
  formatAxvaraServiceName,
  hasManualOnlyRefillClaim,
  isForeignCountryTargeted,
  isNonSmmSupplierService,
  isSupplierMarkedUnavailable,
  materializeIndoSmmAutoCatalog,
  rebalancePediaCuratedPool,
  selectPediaPoolWinners,
} from "@/lib/pedia/indosmm-auto-catalog";
import {
  alignSpecDescriptionRefill,
  cleanPediaSpecDescription,
  clearPediaLiveOrdersCache,
  parsePediaLiveOrdersPayload,
  queryPediaServiceLiveOrders,
} from "@/lib/pedia/member-monitor";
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
    expect(monJson.recommended.some((r) => r.serviceName.includes("Followers Indonesia Real"))).toBe(true);
    const rawMon = JSON.stringify(monJson).toLowerCase();
    expect(rawMon).not.toContain("indosmm");
    expect(rawMon).not.toContain("rate_idr_per_1k");

    // Guests CANNOT read /api/account/pedia-monitor
    clerkMock.userId = null;
    const guestRes = await getMonitor(new NextRequest("https://axvara.tech/api/account/pedia-monitor"));
    expect(guestRes.status).toBe(401);
  });

  it("formats clean AXVARA service names, enforces api_refill=1, and handles Lifetime refillDays=3650", () => {
    const clean = formatAxvaraServiceName({
      rawName: "🔥 𝐈𝐧𝐬𝐭𝐚𝐠𝐫𝐚𝐦 𝐅𝐨𝐥𝐥𝐨𝐰𝐞𝐫𝐬 𝐈𝐧𝐝𝐨𝐧𝐞𝐬𝐢𝐚 | Real Active | [Max 500K] | Cancel Enable | Lifetime ♻️ ~ Super Fast",
      platform: "instagram",
      metric: "followers",
      targetKind: "profile",
      inputKind: null,
      region: "indonesia",
    });
    expect(clean).toContain("Followers Indonesia Real");
    expect(clean).not.toMatch(/🔥|♻️|Max 500K|Cancel Enable|𝐈𝐧𝐬𝐭𝐚𝐠𝐫𝐚𝐦/i);

    // Lifetime refill recognized when api_refill=1
    const life = classifyIndoSmmService({
      service_id: 901,
      name: "Instagram Followers Global HQ | Lifetime ♻️ [Max 1M]",
      category: "Instagram Followers",
      type: "Default",
      rate_idr_per_1k: 18_000,
      min_qty: 50,
      max_qty: 1_000_000,
      api_refill: 1,
      present: 1,
    });
    expect(life?.refillDays).toBe(3650);
    expect(life?.publicName).not.toContain("♻️");
    expect(life?.publicName).not.toContain("Max 1M");

    // api_refill=0 MUST force refillDays=0 even if raw name claims Refill 30d
    const fakeRefill = classifyIndoSmmService({
      service_id: 902,
      name: "Instagram Likes Global [Refill 30 Days] ♻️",
      category: "Instagram Likes",
      type: "Default",
      rate_idr_per_1k: 4_000,
      min_qty: 50,
      max_qty: 100_000,
      api_refill: 0,
      present: 1,
    });
    expect(fakeRefill?.refillDays).toBe(0);
  });

  it("rebalances curated pool with cap, re-curates legacy tiers, auto-replaces degraded/missing services, and respects manual disables", async () => {
    const { fx, db } = setupEnvDb();

    // Seed canonical product + stale curated tier + 5 IG followers candidates + 1 manually disabled candidate
    fx.sql.exec(`
      INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,packages_json,step,is_active,managed)
        VALUES(1,'followers-instagram','instagram','followers','profile','Followers Instagram','[100,250,500,1000]',10,1,'curated');
      INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,is_active,managed,public_name)
        VALUES
          (1,1,'standar','indosmm',701,'G3',20,1000,30,'{"100":3000}',1,'curated','Old Stale Curated Name &amp; Trash'),
          (2,1,'hemat','indosmm',706,'G2',45,1500,0,'{"100":2000}',0,'auto','Manually Blocked Service');
      UPDATE pedia_tiers SET auto_disabled_reason='manual' WHERE id=2;

      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present) VALUES
        ('indosmm', 701, 'Instagram Followers Global HQ [R30]', 'Instagram Followers', 'Default', 20000, 50, 100000, 1, 0, 1),
        ('indosmm', 702, 'Instagram Followers Global Real [R30]', 'Instagram Followers', 'Default', 24000, 50, 100000, 1, 0, 1),
        ('indosmm', 703, 'Instagram Followers Global Standar [R30]', 'Instagram Followers', 'Default', 10000, 50, 100000, 1, 0, 1),
        ('indosmm', 704, 'Instagram Followers Global Ekonomis [R30]', 'Instagram Followers', 'Default', 8000, 50, 100000, 1, 0, 1),
        ('indosmm', 705, 'Instagram Followers Global Backup Real [R30]', 'Instagram Followers', 'Default', 22000, 50, 100000, 1, 0, 1),
        ('indosmm', 706, 'Instagram Followers Global Top Manual Disabled [R30]', 'Instagram Followers', 'Default', 12000, 50, 100000, 1, 0, 1);

      INSERT INTO pedia_service_stats(supplier,service_id,avg_time,orders_7d,success_rate,cancel_rate,refill_rate,ai_score,period_hours) VALUES
        ('indosmm', 701, '10 menit', 200, 99, 1, 0, 96, 168),
        ('indosmm', 702, '15 menit', 120, 98, 2, 0, 92, 168),
        ('indosmm', 703, '20 menit', 80, 96, 3, 0, 88, 168),
        ('indosmm', 704, '25 menit', 40, 94, 4, 0, 84, 168),
        ('indosmm', 705, '18 menit', 70, 97, 2, 0, 90, 168),
        ('indosmm', 706, '5 menit', 500, 99.5, 0.5, 0, 99, 168);
    `);

    // Bucket quota for IG followers is max 4, and 706 MUST be excluded because auto_disabled_reason='manual'
    const firstRun = await rebalancePediaCuratedPool(db, { force: true, recureLegacy: true, maxUpserts: 50, maxTotal: 50 });
    expect(firstRun.ok).toBe(true);
    expect(firstRun.done).toBe(true);
    expect(firstRun.activeAfter).toBeLessThanOrEqual(4);

    // Manually disabled service 706 stays inactive with reason='manual'
    const manualRow = fx.sql
      .prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=706")
      .get() as { is_active: number; auto_disabled_reason: string };
    expect(manualRow).toEqual({ is_active: 0, auto_disabled_reason: "manual" });

    // Stale curated tier 701 was re-curated cleanly with AXVARA name & canonical product preserved
    const tier701 = fx.sql
      .prepare("SELECT product_id, public_name, managed, is_active FROM pedia_tiers WHERE supplier_service_id=701")
      .get() as { product_id: number; public_name: string; managed: string; is_active: number };
    expect(tier701.product_id).toBe(1);
    expect(tier701.is_active).toBe(1);
    expect(tier701.managed).toBe("auto");
    expect(tier701.public_name).not.toContain("Old Stale");
    expect(tier701.public_name).not.toContain("&amp;");

    // Self-healing test: service 701 degrades severely -> next rebalance retires 701 and promotes backup!
    fx.sql.exec(`
      UPDATE pedia_service_stats SET orders_7d=30, success_rate=30, cancel_rate=60, ai_score=25
       WHERE supplier='indosmm' AND service_id=701;
    `);
    const healRun = await rebalancePediaCuratedPool(db, { force: true, recureLegacy: true, maxUpserts: 50, maxTotal: 50 });
    expect(healRun.ok).toBe(true);
    expect(healRun.retiredCount).toBeGreaterThanOrEqual(1);

    const retired701 = fx.sql
      .prepare("SELECT is_active, auto_disabled_reason FROM pedia_tiers WHERE supplier_service_id=701")
      .get() as { is_active: number; auto_disabled_reason: string };
    expect(retired701).toEqual({ is_active: 0, auto_disabled_reason: "health_degraded" });

    // Ensure backup candidates fill the slot automatically
    const activeIds = (
      fx.sql.prepare("SELECT supplier_service_id FROM pedia_tiers WHERE is_active=1 ORDER BY supplier_service_id").all() as Array<{ supplier_service_id: number }>
    ).map((r) => r.supplier_service_id);
    expect(activeIds).not.toContain(701);
    expect(activeIds).not.toContain(706);
    expect(activeIds.length).toBe(4);

    // Pure selector cap check
    const pureWinners = selectPediaPoolWinners(
      [
        { service_id: 1, name: "Instagram Followers Global Real [R30]", category: "IG", type: "Default", rate_idr_per_1k: 15000, min_qty: 50, max_qty: 10000, api_refill: 1, present: 1, orders_7d: 50, success_rate: 98, cancel_rate: 1, ai_score: 94 },
        { service_id: 2, name: "TikTok Likes Global Real [R30]", category: "TT", type: "Default", rate_idr_per_1k: 5000, min_qty: 50, max_qty: 10000, api_refill: 1, present: 1, orders_7d: 40, success_rate: 97, cancel_rate: 2, ai_score: 90 },
        { service_id: 3, name: "YouTube Views Global Real [R30]", category: "YT", type: "Default", rate_idr_per_1k: 12000, min_qty: 50, max_qty: 10000, api_refill: 1, present: 1, orders_7d: 30, success_rate: 96, cancel_rate: 2, ai_score: 89 },
      ],
      { maxTotal: 2 },
    );
    expect(pureWinners).toHaveLength(2);
  });

  it("anonymizes live order monitoring payload (strips all PII & supplier IDs) and supports public describeTierId", async () => {
    const { fx, db } = setupEnvDb();
    clearPediaLiveOrdersCache();

    fx.sql.exec(`
      INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,packages_json,step,is_active,managed)
        VALUES(1,'followers-instagram','instagram','followers','profile','Followers Instagram','[100,1000]',10,1,'auto');
      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present)
        VALUES('indosmm', 9640, 'Instagram Followers Global Real [R30]', 'IG', 'Default', 20000, 50, 100000, 1, 0, 1);
      INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,is_active,managed,public_name,description_md)
        VALUES(42,1,'standar','indosmm',9640,'G2',45,1500,30,'{"100":4400,"1000":29000}',1,'auto','Followers Global Real','Deskripsi aman untuk pembeli.');
      INSERT INTO pedia_service_stats(supplier,service_id,avg_time,orders_7d,success_rate,cancel_rate,refill_rate,ai_score,period_hours)
        VALUES('indosmm', 9640, '14 menit', 80, 97, 2, 0, 92, 168);
    `);

    // 1. Live feed parser + PII stripping
    const mockFetcher = vi.fn(async () =>
      Response.json({
        data: {
          count: 4,
          list: [
            {
              id: 8888111,
              user: "secret_reseller_username",
              link: "https://instagram.com/private_buyer_handle",
              ip_address: "203.0.113.42",
              charge: "1234.56",
              provider: "indosmm_internal",
              service_id: 9640,
              service_name: "IndoSMM Raw Secret Service",
              quantity: 1000,
              remains: 0,
              status: "completed",
              created: "2026-12-06 15:23:46",
            },
            {
              id: 8888112,
              user: "another_user",
              link: "https://instagram.com/other_target",
              quantity: 2000,
              remains: 500,
              status: "in_progress",
              created: "2026-12-06 15:20:00",
            },
            {
              quantity: 500,
              remains: 500,
              status: "processing",
              created: "2026-12-06 15:18:00",
            },
            {
              quantity: 1000,
              remains: 0,
              status: "completed",
              created: "2026-12-06 15:10:00",
            },
          ],
        },
      }),
    );

    const live = await queryPediaServiceLiveOrders(db, 42, mockFetcher as never);
    expect(live).not.toBeNull();
    expect(live?.available).toBe(true);
    expect(live?.sampleSize).toBe(4);
    expect(live?.counts).toEqual({
      completed: 2,
      inProgress: 1,
      processing: 1,
      partial: 0,
      canceled: 0,
    });
    expect(live?.percentages.healthy).toBe(75);
    expect(live?.statusLabel).toBe("padat");
    expect(live?.recentOrders[0]).toEqual({
      quantity: 1000,
      remains: 0,
      progressPct: 100,
      status: "completed",
      createdAt: "2026-12-06 15:23:46",
    });
    expect(live?.recentOrders[1].progressPct).toBe(75);

    const rawLive = JSON.stringify(live).toLowerCase();
    expect(rawLive).not.toContain("secret_reseller");
    expect(rawLive).not.toContain("private_buyer");
    expect(rawLive).not.toContain("203.0.113.42");
    expect(rawLive).not.toContain("8888111");
    expect(rawLive).not.toContain("indosmm");
    expect(rawLive).not.toContain("9640");

    // 2. Graceful fallback on fetch error (never throws!)
    const failingFetcher = vi.fn(async () => new Response("upstream down", { status: 502 }));
    const fallback = await queryPediaServiceLiveOrders(db, 42, failingFetcher as never);
    expect(fallback?.available).toBe(false);
    expect(fallback?.fallbackStats.orders7d).toBe(80);
    expect(fallback?.fallbackStats.successRate).toBe(97);

    // 3. Invalid payload rejected safely
    expect(parsePediaLiveOrdersPayload({ broken: true })).toBeNull();

    // 4. Public /api/pedia/catalog?describeTierId=42 returns white-label detail
    const { GET: getCatalog } = await import("@/app/api/pedia/catalog/route");
    const descRes = await getCatalog(new NextRequest("https://axvara.tech/api/pedia/catalog?describeTierId=42"));
    expect(descRes.status).toBe(200);
    const descJson = (await descRes.json()) as { ok: boolean; spec: { serviceName: string; refillText: string } };
    expect(descJson.ok).toBe(true);
    expect(descJson.spec.serviceName).toBe("Followers Global Real");
    expect(descJson.spec.refillText).toContain("Refill 30 Days");
    expect(JSON.stringify(descJson).toLowerCase()).not.toContain("indosmm");

    // 5. Admin POST /api/admin/pedia/services action=rebalance_pool
    const { POST: postAdminServices } = await import("@/app/api/admin/pedia/services/route");
    const rbRes = await postAdminServices(
      new NextRequest("https://axvara.tech/api/admin/pedia/services", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "rebalance_pool", force: true, maxUpserts: 20 }),
      }),
    );
    expect(rbRes.status).toBe(200);
    const rbJson = (await rbRes.json()) as { ok: boolean; done: boolean; activeAfter: number };
    expect(rbJson.ok).toBe(true);
    expect(rbJson.done).toBe(true);
    expect(rbJson.activeAfter).toBe(1);
  });

  it("fixes promo-category metric mismatches, blocks [DELAY] & foreign-country services, tightens health guard, and consolidates duplicate auto-* products safely", async () => {
    const { fx, db } = setupEnvDb();

    // 1. Multi-metric Promo category MUST use service name first (never mislabel Likes/Views as Followers)
    const promoLikes = classifyIndoSmmService({
      service_id: 6678,
      name: "Instagram Likes [ Max 1M ] | Mixed Quality | Cancel Enable | 90 Days ♻️ | Instant Start",
      category: "Layanan Instagram Promo [Followers / Likes / Views] 🔥",
      type: "Default",
      rate_idr_per_1k: 2000,
      min_qty: 50,
      max_qty: 100000,
      api_refill: 1,
      present: 1,
    });
    expect(promoLikes).toMatchObject({ metric: "likes", targetKind: "post" });
    expect(promoLikes?.publicName).toContain("Likes");
    expect(promoLikes?.publicName).not.toContain("Followers");

    const promoViews = classifyIndoSmmService({
      service_id: 9422,
      name: "Instagram Video Views [ Max 200M ] | All Link | 𝐈𝐍𝐒𝐓𝐀𝐍𝐓 ⚡️",
      category: "Layanan Instagram Promo [Followers / Likes / Views] 🔥",
      type: "Default",
      rate_idr_per_1k: 500,
      min_qty: 100,
      max_qty: 1000000,
      api_refill: 0,
      present: 1,
    });
    expect(promoViews).toMatchObject({ metric: "views", targetKind: "reel" });
    expect(promoViews?.publicName).toContain("Views");
    expect(promoViews?.publicName).not.toContain("Followers");

    // Likes + Impressions -> likes (not views!)
    const likesImp = classifyIndoSmmService({
      service_id: 2309,
      name: "Instagram Likes + Impressions [HQ] [Max: 7K] [Start Time: Instant]",
      category: "Instagram Likes [No Refill]",
      type: "Default",
      rate_idr_per_1k: 5000,
      min_qty: 50,
      max_qty: 7000,
      api_refill: 0,
      present: 1,
    });
    expect(likesImp).toMatchObject({ metric: "likes", targetKind: "post" });

    // 2. [DELAY SEMUA] / maintenance & foreign country-targeted services rejected; Indonesia & Global allowed
    expect(isSupplierMarkedUnavailable("Tiktok - Likes | R30", "TikTok Likes [DELAY SEMUA]")).toBe(true);
    expect(
      classifyIndoSmmService({
        service_id: 2378,
        name: "Tiktok - Likes | MQ 1K | R30",
        category: "TikTok Likes [DELAY SEMUA]",
        type: "Default",
        rate_idr_per_1k: 3000,
        min_qty: 50,
        max_qty: 10000,
        api_refill: 1,
        present: 1,
      }),
    ).toBeNull();

    expect(isForeignCountryTargeted("Spotify Followers [🇩🇪 GERMANY]", "Spotify Followers [Country Targeted]")).toBe(true);
    expect(isForeignCountryTargeted("🇸🇦 Instagram Followers [ Saudi Arabia Mix ]", "Instagram Followers [Country Targeted]")).toBe(true);
    expect(isForeignCountryTargeted("🇺🇸Twitter Comments [USA] [CUSTOM]", "X/Twitter Comments [Country Targeted]")).toBe(true);
    expect(isForeignCountryTargeted("🇮🇩 Instagram Followers Indonesia [REAL AKTIF]", "Instagram Followers Indonesia")).toBe(false);
    expect(isForeignCountryTargeted("Instagram Followers [Max 1M] [HQ]", "Instagram Followers [Guaranteed]")).toBe(false);

    expect(
      classifyIndoSmmService({
        service_id: 4824,
        name: "🇸🇦 Instagram Followers [ Saudi Arabia Mix ] [ Max 500K ]",
        category: "Instagram Followers [Country Targeted]",
        type: "Default",
        rate_idr_per_1k: 12000,
        min_qty: 50,
        max_qty: 500000,
        api_refill: 0,
        present: 1,
      }),
    ).toBeNull();

    // 3. Tighter health threshold kicks out high-volume weak services (e.g. 69% success / 31% cancel)
    const filteredWinners = selectPediaPoolWinners([
      {
        service_id: 7985,
        name: "Threads Likes Indonesia Real",
        category: "Threads [Indonesia] 🇮🇩",
        type: "Default",
        rate_idr_per_1k: 25000,
        min_qty: 20,
        max_qty: 5000,
        api_refill: 0,
        present: 1,
        orders_7d: 39,
        success_rate: 69,
        cancel_rate: 31,
        ai_score: 65,
      },
      {
        service_id: 7999,
        name: "Threads Likes Indonesia Real Backup",
        category: "Threads [Indonesia] 🇮🇩",
        type: "Default",
        rate_idr_per_1k: 26000,
        min_qty: 20,
        max_qty: 5000,
        api_refill: 0,
        present: 1,
        orders_7d: 25,
        success_rate: 96,
        cancel_rate: 4,
        ai_score: 88,
      },
    ]);
    expect(filteredWinners.map((w) => w.row.service_id)).toEqual([7999]);

    // 4. FK-safe consolidation of duplicate `auto-*` products into canonical products (including `comments-custom-*`)
    fx.sql.exec(`
      INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,packages_json,step,is_active,managed) VALUES
        (1,'followers-instagram','instagram','followers','profile','Followers Instagram','[100,250,500,1000]',10,1,'curated'),
        (2,'auto-instagram-followers-profile','instagram','followers','profile','Instagram Followers','[50,100,250,500,1000]',1,1,'auto'),
        (3,'comments-facebook','facebook','comments','post','Komentar Facebook','[10,25,50]',1,0,'curated'),
        (4,'comments-custom-facebook','facebook','comments','post','Komentar Custom Facebook','[10,25,50]',1,1,'curated'),
        (5,'auto-facebook-comments-post-comments','facebook','comments','post','Facebook Komentar (Custom)','[10,25,50]',1,1,'auto');

      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present) VALUES
        ('indosmm', 801, 'Instagram Followers Global Real [R30]', 'Instagram Followers', 'Default', 20000, 50, 100000, 1, 0, 1),
        ('indosmm', 802, 'Facebook Custom Comments Indonesia Real', 'Facebook Comments', 'Custom Comments', 45000, 10, 200, 0, 0, 1);

      INSERT INTO pedia_service_stats(supplier,service_id,avg_time,orders_7d,success_rate,cancel_rate,refill_rate,ai_score,period_hours) VALUES
        ('indosmm', 801, '10 menit', 120, 99, 1, 0, 94, 168),
        ('indosmm', 802, '12 menit', 80, 98, 2, 0, 91, 168);

      -- Existing tiers stranded on duplicate auto-* products
      INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,rate_snapshot,is_active,managed,public_name) VALUES
        (10,2,'premium','indosmm',801,'G2',45,1500,30,'{"100":4400}',20000,1,'auto','Followers Global Real'),
        (11,5,'premium','indosmm',802,'G2',45,1500,0,'{"10":2000}',45000,1,'auto','Komentar Custom Indonesia Real');
    `);

    const cons = await rebalancePediaCuratedPool(db, { force: true, recureLegacy: true, maxUpserts: 50 });
    expect(cons.ok).toBe(true);
    expect(cons.done).toBe(true);

    // Duplicate auto-* products MUST now be inactive, while canonical products hold the active tiers!
    const activeProdSlugs = (
      fx.sql.prepare("SELECT slug FROM pedia_products WHERE is_active=1 ORDER BY slug").all() as Array<{ slug: string }>
    ).map((r) => r.slug);
    expect(activeProdSlugs).toEqual(["comments-custom-facebook", "followers-instagram"]);

    // Old stranded tier rows (id 10, 11) MUST still exist (FK safe!) with is_active=0
    const oldRows = fx.sql
      .prepare("SELECT id, is_active, auto_disabled_reason FROM pedia_tiers WHERE id IN (10, 11) ORDER BY id")
      .all() as Array<{ id: number; is_active: number; auto_disabled_reason: string }>;
    expect(oldRows).toEqual([
      { id: 10, is_active: 0, auto_disabled_reason: "pool_replaced" },
      { id: 11, is_active: 0, auto_disabled_reason: "pool_replaced" },
    ]);

    // Active tiers MUST be exactly 2, attached to canonical products 1 and 4
    const activeTiers = fx.sql
      .prepare("SELECT product_id, supplier_service_id FROM pedia_tiers WHERE is_active=1 ORDER BY supplier_service_id")
      .all() as Array<{ product_id: number; supplier_service_id: number }>;
    expect(activeTiers).toEqual([
      { product_id: 1, supplier_service_id: 801 },
      { product_id: 4, supplier_service_id: 802 },
    ]);
  });

  it("detects manual-only refill claims (api_refill=0), rewrites misleading bridge Refill lines to No Refill, and filters them in admin API", async () => {
    const { fx } = setupEnvDb();

    expect(
      hasManualOnlyRefillClaim(
        "Facebook Post Likes [ Max 1M ] | 30 Days ♻️ | Instant Start",
        "Facebook Post Likes [FAST]",
        0,
      ),
    ).toBe(true);
    expect(
      hasManualOnlyRefillClaim(
        "Telegram Reactions | ♻️Refill: Lifetime Guaranteed",
        "Telegram Reactions",
        0,
      ),
    ).toBe(true);
    expect(
      hasManualOnlyRefillClaim(
        "Facebook Group Members | No Refill ⚠️",
        "Facebook Group Members",
        0,
      ),
    ).toBe(false);
    expect(
      hasManualOnlyRefillClaim(
        "Telegram Members | 365 Days ♻️",
        "Telegram Members",
        1,
      ),
    ).toBe(false);

    // Fix "30 Days Guaranteed ♻️" when api_refill=1
    expect(extractRefillDays("Twitter NFT Custom Comments | 30 Days Guaranteed ♻️", 1)).toBe(30);

    // Bridge description line rewrite when refillDays=0 / api_refill=0
    const alignedNoRefill = alignSpecDescriptionRefill(
      "🔗 Link Format: https://fb.com/p/1\n🔝Quality: High Quality\n♻️Refill: 30 Days\n⬇️Minimum: 10",
      0,
      false,
    );
    expect(alignedNoRefill).toContain("Refill: No Refill");
    expect(alignedNoRefill).not.toContain("30 Days");

    const alignedAutoRefill = alignSpecDescriptionRefill("♻️Refill: 30 Days", 30, true);
    expect(alignedAutoRefill).toBe("Refill: Refill 30 Days (otomatis)");

    // Admin GET /api/admin/pedia/services?refill_mismatch=1 returns ONLY api_refill=0 claiming refill
    fx.sql.exec(`
      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present) VALUES
        ('indosmm', 8696, 'Facebook Post Likes | 30 Days ♻️', 'Facebook Post Likes', 'Default', 5000, 10, 100000, 0, 1, 1),
        ('indosmm', 8765, 'Telegram Members | 365 Days ♻️', 'Telegram Members', 'Default', 10000, 10, 100000, 1, 1, 1),
        ('indosmm', 4515, 'Facebook Group Members | No Refill ⚠️', 'Facebook Group Members', 'Default', 5900, 10, 100000, 0, 1, 1);
    `);

    const { GET: getAdminServices } = await import("@/app/api/admin/pedia/services/route");
    const res = await getAdminServices(
      new NextRequest("https://axvara.tech/api/admin/pedia/services?supplier=indosmm&refill_mismatch=1"),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; total: number; rows: Array<{ service_id: number }> };
    expect(json.ok).toBe(true);
    expect(json.total).toBe(1);
    expect(json.rows.map((r) => r.service_id)).toEqual([8696]);
  });

  it("cleans supplier bridge descriptions into neutral AXVARA notes & refreshes natural Indonesian auto-catalog descriptions", async () => {
    const rawShopeeBridge = [
      "🔗 Link Format : https://shopee.co.id/bonstore",
      "Contoh: https://shopee.co.id/bonstore atau cukup masukkan username (bonstore)",
      "🔝Quality: Real Active Indonesia",
      "⌛ Start: 0-1 Hours",
      "⚡Speed: 10K/Day",
      "♻️Refill: 30 Days",
      "⬇️Minimum: 100",
      "⬆️Maximum: 1,000,000,000",
      "** MOHON DIBACA **",
      "⚠️Catatan: TIDAK MENERIMA LINK PENDEK SEPERTI HTTPS://SHP.EE/ABC123",
      "- Jangan order di provider lain pada tautan yang sama sebelum selesai.",
      "- Akun jangan diprivate atau dirubah username selama proses.",
      "- Gratis refill 30 hari jika drop.",
    ].join("\n");

    const cleanedNoRefill = cleanPediaSpecDescription(rawShopeeBridge, "https://shopee.co.id/bonstore", {
      refillDays: 0,
    });
    expect(cleanedNoRefill.linkExample).toContain("https://shopee.co.id/namatoko");
    expect(cleanedNoRefill.linkExample).not.toMatch(/bonstore|🔗/i);
    expect(cleanedNoRefill.notes).toHaveLength(3);
    expect(cleanedNoRefill.notes[0]).toBe("Tidak menerima link pendek seperti https://shp.ee/abc123");
    expect(cleanedNoRefill.notes[1]).toBe("Jangan order di layanan lain pada tautan yang sama sebelum selesai.");
    expect(cleanedNoRefill.notes[2]).toBe("Akun jangan diatur privat atau diubah username selama proses.");
    expect(cleanedNoRefill.description).not.toMatch(
      /Quality|Start|Speed|Minimum|Maximum|1,000,000,000|MOHON DIBACA|bonstore|provider lain|diprivate|dirubah|Gratis refill|🔗|🔝|⌛|⚡|♻️|⬇️|⬆️|⚠️|\*\*/i,
    );

    // Same description on a verified refillDays=30 tier retains valid refill prose
    const cleanedWithRefill = cleanPediaSpecDescription(rawShopeeBridge, null, { refillDays: 30 });
    expect(cleanedWithRefill.notes.some((n) => n.includes("Gratis refill 30 hari"))).toBe(true);

    // Sanitizes third-party Telegram & Facebook handles
    const tgClean = cleanPediaSpecDescription(
      "🔗 Link : https://t.me/jasajoki\nCatatan: Pastikan channel publik.",
      null,
    );
    expect(tgClean.linkExample).toBe("https://t.me/namachannel");
    expect(tgClean.notes).toEqual(["Pastikan channel publik."]);

    const fbClean = cleanPediaSpecDescription(
      "Link Format: https://www.facebook.com/abc/posts/123\nJangan gunakan link mobile (m.facebook.com).",
      null,
    );
    expect(fbClean.linkExample).toBe("https://www.facebook.com/username/posts/123456");
    expect(fbClean.notes).toEqual(["Jangan gunakan link mobile (m.facebook.com)."]);

    // Natural Indonesian descriptions & instructions from classifyIndoSmmService
    const shopeeCls = classifyIndoSmmService({
      service_id: 9501,
      name: "Shopee Followers Indonesia [Max 10K]",
      category: "Shopee Followers",
      type: "Default",
      rate_idr_per_1k: 25_000,
      min_qty: 100,
      max_qty: 10_000,
      api_refill: 0,
      present: 1,
    });
    expect(shopeeCls?.descriptionMd).toBe("Diproses otomatis untuk toko Shopee yang bersifat publik.");
    expect(shopeeCls?.instructionsMd).toBe("Masukkan tautan toko Shopee yang bersifat publik.");
    expect(shopeeCls?.descriptionMd).not.toMatch(/target shop|Shopee Followers \(/i);

    const commentCls = classifyIndoSmmService({
      service_id: 9502,
      name: "Instagram Custom Comments Indonesia",
      category: "Instagram Comments",
      type: "Custom Comments",
      rate_idr_per_1k: 55_000,
      min_qty: 10,
      max_qty: 500,
      api_refill: 0,
      present: 1,
    });
    expect(commentCls?.descriptionMd).toBe(
      "Komentar custom dikirim sesuai daftar teks Anda pada postingan Instagram yang bersifat publik.",
    );
    expect(commentCls?.instructionsMd).toContain("tulis komentar satu per baris");

    // rebalancePediaCuratedPool refreshes stale auto product & tier descriptions while preserving curated product copy
    const { fx, db } = setupEnvDb();
    fx.sql.exec(`
      INSERT INTO pedia_products(id,slug,platform,metric,target_kind,name,description_md,packages_json,step,is_active,managed) VALUES
        (1,'auto-shopee-followers-shop','shopee','followers','shop','Shopee Followers','Shopee Followers (Followers Toko Indonesia) diproses otomatis untuk target shop publik.','[100,500]',1,1,'auto'),
        (2,'followers-instagram','instagram','followers','profile','Followers Instagram','Deskripsi kurasi khusus AXVARA.','[100,500]',1,1,'curated');
      INSERT INTO pedia_supplier_services(supplier,service_id,name,category,type,rate_idr_per_1k,min_qty,max_qty,api_refill,api_cancel,present) VALUES
        ('indosmm', 9601, 'Shopee Followers Indonesia', 'Shopee Followers', 'Default', 20000, 100, 10000, 0, 0, 1),
        ('indosmm', 9602, 'Instagram Followers Indonesia Real', 'Instagram Followers', 'Default', 18000, 100, 10000, 1, 0, 1);
      INSERT INTO pedia_tiers(id,product_id,tier,supplier,supplier_service_id,price_group,markup_pct,min_profit_rp,refill_days,package_prices_json,rate_snapshot,is_active,managed,public_name,description_md) VALUES
        (20,1,'standar','indosmm',9601,'G2',45,1500,0,'{"100":3500}',20000,1,'auto','Followers Toko Indonesia','Shopee Followers (Followers Toko Indonesia) diproses otomatis untuk target shop publik.'),
        (21,2,'premium','indosmm',9602,'G2',45,1500,0,'{"100":3300}',18000,1,'auto','Followers Indonesia Real','Instagram Followers (Followers Indonesia Real) diproses otomatis untuk target profile publik.');
    `);

    const reb = await rebalancePediaCuratedPool(db, { force: true, recureLegacy: true, maxUpserts: 50 });
    expect(reb.ok).toBe(true);
    expect(reb.upsertedCount).toBe(2);

    const prodRows = fx.sql
      .prepare("SELECT slug, description_md FROM pedia_products ORDER BY id")
      .all() as Array<{ slug: string; description_md: string }>;
    expect(prodRows).toEqual([
      {
        slug: "auto-shopee-followers-shop",
        description_md: "Diproses otomatis untuk toko Shopee yang bersifat publik.",
      },
      {
        slug: "followers-instagram",
        description_md: "Deskripsi kurasi khusus AXVARA.",
      },
    ]);

    const tierRows = fx.sql
      .prepare("SELECT supplier_service_id, description_md FROM pedia_tiers WHERE is_active=1 ORDER BY supplier_service_id")
      .all() as Array<{ supplier_service_id: number; description_md: string }>;
    expect(tierRows).toEqual([
      {
        supplier_service_id: 9601,
        description_md: "Diproses otomatis untuk toko Shopee yang bersifat publik.",
      },
      {
        supplier_service_id: 9602,
        description_md: "Diproses otomatis untuk profil Instagram yang bersifat publik.",
      },
    ]);
  });
});
