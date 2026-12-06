// /api/admin/pedia/products — CRUD produk kurasi + tingkat (§10 Produk, PD-40).
// GET: daftar produk + tingkatnya (termasuk pratinjau harga per paket +
// margin per paket; merah bila < min profit — dihitung di UI dari field).
// POST: buat produk. PUT: ubah produk / tingkat / urutan / aktif.
// Badge "Nonaktif otomatis" dibaca dari tiers.auto_disabled_reason.
import { CUSTOM_COMMENT_MAX_LINES, pediaServiceTypeFor } from "@/lib/pedia/custom-comments";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { createDatabaseAccess } from "@/lib/db-access";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { PEDIA_SEED_PRODUCTS } from "@/lib/pedia/seed";
import { isPediaProvider, PEDIA_PROVIDERS } from "@/lib/pedia/proxy";
import { isPediaSaleProvider, PEDIA_SALE_PROVIDER, PEDIA_SALE_RETIRED, isPediaPremiumToolCandidate } from "@/lib/pedia/sales-policy";
import { pediaBounds } from "@/lib/pedia/bounds";
import { providerPricingGate } from "../_shared";
import type { DatabaseAccess } from "@/lib/db-access";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const productSchema = z.object({
  slug: z.string().trim().min(1).max(80),
  platform: z.string().trim().min(1).max(30),
  metric: z.string().trim().min(1).max(30),
  target_kind: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(120),
  tagline: z.string().trim().max(200).optional().default(""),
  description_md: z.string().max(5000).optional().default(""),
  checklist_json: z.string().max(5000).refine((raw) => {
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) && v.every((c) => c && typeof c.id === "string" && c.id.trim().length > 0 && c.id.length <= 120 &&
        typeof c.label === "string" && c.label.trim().length > 0 && c.label.length <= 500 &&
        (c.help === undefined || (typeof c.help === "string" && c.help.length <= 2000))) &&
        new Set(v.map((c) => c.id.trim())).size === v.length;
    } catch { return false; }
  }, "Checklist harus memiliki id unik (1-120 karakter), label (1-500 karakter), dan bantuan teks opsional (maksimal 2000 karakter)").optional().default("[]"),
  packages_json: z.string().max(500).refine((raw) => {
    try { const v = JSON.parse(raw); return Array.isArray(v) && v.length > 0 && v.every((n) => Number.isInteger(n) && n > 0); } catch { return false; }
  }, "Paket harus berupa array bilangan positif").optional().default("[100,250,500,1000]"),
  step: z.coerce.number().int().min(1).max(100000).default(1),
  sort_order: z.coerce.number().int().min(0).max(100000).default(0),
  is_active: z.coerce.number().int().min(0).max(1).default(0),
  is_featured: z.coerce.number().int().min(0).max(1).default(0),
});

const tierSchema = z.object({
  product_id: z.coerce.number().int().min(1),
  tier: z.enum(["hemat", "standar", "premium"]),
  label_note: z.string().trim().max(120).optional().default(""),
  public_name: z.string().trim().max(200).optional(),
  description_md: z.string().max(3000).optional(),
  terms_md: z.string().max(3000).optional(),
  instructions_md: z.string().max(3000).optional(),
  recommendation_note: z.string().max(200).optional(),
  min_qty_override: z.coerce.number().int().positive().max(100_000_000).nullable().optional(),
  max_qty_override: z.coerce.number().int().positive().max(100_000_000).nullable().optional(),
  target_format: z.enum(["url", "username"]).optional(),
  refill_anchor: z.enum(["created", "completed"]).optional(),
  quantity_step: z.coerce.number().int().positive().max(100000).optional(),
  region: z.enum(["indonesia", "global", "mixed"]).optional(),
  quality: z.enum(["ekonomis", "standar", "hq", "real"]).optional(),
  drop_risk: z.enum(["rendah", "sedang", "tinggi"]).optional(),
  speed_note: z.string().max(120).optional(),
  drop_label: z.enum(["no_drop", "less_drop", "high_drop", "unknown"]).optional(),
  speed_per_day: z.string().trim().max(40).optional(),
  input_kind: z.enum(["comments", ""]).optional().transform((v) => v === "" ? null : v),
  is_recommended: z.coerce.number().int().min(0).max(1).optional(),
  sort_order: z.coerce.number().int().min(0).max(100000).optional(),
  supplier: z.enum(PEDIA_PROVIDERS).default(PEDIA_SALE_PROVIDER),
  supplier_service_id: z.coerce.number().int().min(1),
  backup_service_id: z.coerce.number().int().min(1).optional().nullable(),
  price_group: z.enum(["G1", "G2", "G3"]),
  markup_pct: z.coerce.number().min(0).max(1000),
  min_profit_rp: z.coerce.number().int().min(0).max(10000000),
  refill_days: z.coerce.number().int().min(0).max(365).default(0),
  eta_start: z.string().trim().max(40).optional().default(""),
  eta_finish: z.string().trim().max(40).optional().default(""),
  is_active: z.coerce.number().int().min(0).max(1).default(0),
});

function priceTier(tier: Record<string, unknown>, product: Record<string, unknown>, service: Record<string, unknown> | null) {
  const rate = Number(service?.rate_idr_per_1k);
  if (!service || !isPediaProvider(tier.supplier) || Number(service.present) !== 1 ||
      service.type !== pediaServiceTypeFor(tier.input_kind) || !Number.isFinite(rate) || rate <= 0) return null;
  const liveBounds = tier.input_kind === "comments"
    ? { ...service, max_qty: Math.min(Number(service.max_qty), CUSTOM_COMMENT_MAX_LINES) }
    : service;
  const limits = pediaBounds(liveBounds, tier, Number(product.step));
  const prices = Object.fromEntries((JSON.parse(String(product.packages_json)) as number[])
    .filter((qty) => limits && qty % limits.step === 0 && qty >= limits.min && qty <= limits.max)
    .map((quantity) => [quantity, computePediaPrice({
      quantity, supplierRatePer1k: rate, markupPct: Number(tier.markup_pct),
      minProfitRp: Number(tier.min_profit_rp), minOrderRp: pediaEffectiveMinOrderRp(tier),
    })]));
  return { rate, prices };
}

function loadService(db: DatabaseAccess, supplier: unknown, serviceId: unknown) {
  return db.queryFirst(`SELECT * FROM pedia_supplier_services WHERE supplier=? AND service_id=?`, supplier, serviceId);
}

async function validateMapping(db: DatabaseAccess, tier: Record<string, unknown>): Promise<string | null> {
  if (!isPediaProvider(tier.supplier)) return "invalid_provider";
  const gate = await providerPricingGate(tier.supplier);
  if (gate) return gate;
  for (const id of [tier.supplier_service_id, tier.backup_service_id].filter((id) => id != null)) {
    const service = await loadService(db, tier.supplier, id);
    if (service && isPediaPremiumToolCandidate(service.name, service.category)) return "premium_tool_excluded";
    if (!service || Number(service.present) !== 1 || service.type !== pediaServiceTypeFor(tier.input_kind) || !Number.isFinite(Number(service.rate_idr_per_1k)) || Number(service.rate_idr_per_1k) <= 0) return "service_unavailable";
  }
  return null;
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = createDatabaseAccess();
  try {
  const products = await db.queryAll(`SELECT * FROM pedia_products ORDER BY sort_order, id`);
  const tiers = await db.queryAll(
    `SELECT t.*, s.rate_idr_per_1k AS live_rate, s.name AS live_name, s.type AS live_type,
            s.min_qty AS live_min, s.max_qty AS live_max, s.present AS live_present,
            s.api_refill AS live_api_refill, s.api_cancel AS live_api_cancel,
            st.avg_time AS stat_avg_time, st.orders_7d AS stat_orders, st.success_rate AS stat_success,
            st.cancel_rate AS stat_cancel, st.refill_rate AS stat_refill, st.ai_score AS stat_score
       FROM pedia_tiers t
       LEFT JOIN pedia_supplier_services s
         ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
       LEFT JOIN pedia_service_stats st
         ON st.supplier=t.supplier AND st.service_id=t.supplier_service_id
      ORDER BY t.product_id, t.tier`,
   );
  return NextResponse.json({ ok: true, products, tiers });
  } catch { return NextResponse.json({ error: "load_failed" }, { status: 500 }); }
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const bounded = await readJsonBody(request, 64_000);
  if (!bounded.ok) return bounded.response;
  const body = (bounded.data ?? null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const db = createDatabaseAccess();

  // Seed kurasi awal §7.3 (nonaktif semua). Idempoten via INSERT OR IGNORE.
  if (body.action === "seed") {
    try {
    let products = 0;
    const tiers = 0;
    for (const [index, p] of PEDIA_SEED_PRODUCTS.entries()) {
      const r = await db.execRun(
        `INSERT OR IGNORE INTO pedia_products
           (slug, platform, metric, target_kind, name, tagline, checklist_json,
            packages_json, step, sort_order, is_active, is_featured)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
        p.slug, p.platform, p.metric, p.targetKind, p.name, p.tagline,
        JSON.stringify(p.checklist), JSON.stringify(p.packages), p.step, index,
      );
      if (Number(r?.changes || 0) > 0) products++;
      // Historical seed service IDs belong to a retired supplier. Keep product
      // skeletons only; IndoSMM drafts require a deliberately selected mapping.

    }
    if (products > 0) {
      const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
      await bumpCatalogRevision("pedia", db);
    }
    return NextResponse.json({ ok: true, seeded_products: products, seeded_tiers: tiers });
    } catch { return NextResponse.json({ error: "save_failed" }, { status: 500 }); }
  }

  if (body.kind === "tier") {
    const parsed = tierSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid_tier" }, { status: 400 });
    }
    const t = parsed.data;
    if (!isPediaSaleProvider(t.supplier)) return NextResponse.json(PEDIA_SALE_RETIRED, { status: 409 });
    try {
    const product = await db.queryFirst(`SELECT packages_json,step FROM pedia_products WHERE id=?`, t.product_id);
    if (!product) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const mappingError = await validateMapping(db, t);
    if (mappingError) return NextResponse.json({ error: mappingError }, { status: 400 });
    const price = priceTier(t, product, await loadService(db, t.supplier, t.supplier_service_id));
    if (!price || !Object.keys(price.prices).length) return NextResponse.json({ error: "service_unavailable" }, { status: 400 });
    const r = await db.execRun(
      `INSERT INTO pedia_tiers
         (product_id, tier, label_note, supplier, supplier_service_id, backup_service_id,
          price_group, markup_pct, min_profit_rp, refill_days, eta_start, eta_finish,
          package_prices_json, is_active, public_name, description_md, terms_md, instructions_md,
          recommendation_note, min_qty_override, max_qty_override, quantity_step, target_format,
          refill_anchor, region, quality, speed_note, drop_risk, is_recommended, sort_order,
          input_kind, drop_label, speed_per_day, rate_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t.product_id, t.tier, t.label_note, t.supplier, t.supplier_service_id, t.backup_service_id ?? null,
      t.price_group, t.markup_pct, t.min_profit_rp, t.refill_days,
      t.eta_start, t.eta_finish, JSON.stringify(price.prices), t.is_active, t.public_name ?? null, t.description_md ?? null,
      t.terms_md ?? null, t.instructions_md ?? null, t.recommendation_note ?? null,
      t.min_qty_override ?? null, t.max_qty_override ?? null, t.quantity_step ?? 1,
      t.target_format ?? "url", t.refill_anchor ?? "created", t.region ?? "global", t.quality ?? "standar",
      t.speed_note ?? null, t.drop_risk ?? "sedang", t.is_recommended ?? 0, t.sort_order ?? 0,
      t.input_kind ?? null, t.drop_label ?? null, t.speed_per_day ?? null, price.rate,
    );
    if (!r.changes) return NextResponse.json({ error: "save_failed" }, { status: 500 });
    const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
    await bumpCatalogRevision("pedia", db);
    return NextResponse.json({ ok: true, id: r.lastInsertRowid });
    } catch { return NextResponse.json({ error: "save_failed" }, { status: 500 }); }
  }

  const parsed = productSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid_product" }, { status: 400 });
  }
  const p = parsed.data;
  if ((JSON.parse(p.packages_json) as number[]).some((qty) => qty % p.step !== 0)) return NextResponse.json({ error: "Paket harus sesuai kelipatan jumlah" }, { status: 400 });
  const r = await db.execRun(
    `INSERT INTO pedia_products
       (slug, platform, metric, target_kind, name, tagline, description_md,
        checklist_json, packages_json, step, sort_order, is_active, is_featured)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.slug, p.platform, p.metric, p.target_kind, p.name, p.tagline, p.description_md,
    p.checklist_json, p.packages_json, p.step, p.sort_order, p.is_active, p.is_featured,
  ).catch(() => null);
  if (!r) return NextResponse.json({ error: "save_failed" }, { status: 500 });
  const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
  await bumpCatalogRevision("pedia", db);
  return NextResponse.json({ ok: true, id: r.lastInsertRowid });
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const bounded = await readJsonBody(request, 64_000);
  if (!bounded.ok) return bounded.response;
  const body = (bounded.data ?? null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const db = createDatabaseAccess();

  const id = z.coerce.number().int().positive().safeParse(body.id);
  if (!id.success) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  const isTier = body.kind === "tier";
  const parsed = (isTier ? tierSchema.partial() : productSchema.partial()).safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid_body" }, { status: 400 });
  // Partial schemas still contain defaults; only write fields actually submitted.
  const values = Object.fromEntries(Object.entries(parsed.data).filter(([key]) => body[key] !== undefined));
  const table = isTier ? "pedia_tiers" : "pedia_products";
  try {
    const current = await db.queryFirst(`SELECT * FROM ${table} WHERE id=?`, id.data);
    if (!current) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const merged = { ...current, ...values };
    if (isTier) {
      if ((values.supplier !== undefined) !== (values.supplier_service_id !== undefined)) return NextResponse.json({ error: "supplier_service_pair_required" }, { status: 400 });
      const mappingChanged = (values.supplier !== undefined && values.supplier !== current.supplier) ||
        (values.supplier_service_id !== undefined && Number(values.supplier_service_id) !== Number(current.supplier_service_id)) ||
        (values.backup_service_id != null && Number(values.backup_service_id) !== Number(current.backup_service_id));
      if (!isPediaSaleProvider(merged.supplier) && (mappingChanged || values.is_active === 1)) return NextResponse.json(PEDIA_SALE_RETIRED, { status: 409 });
      if (values.supplier !== undefined && values.supplier !== current.supplier && values.backup_service_id === undefined) merged.backup_service_id = values.backup_service_id = null;
      if (isPediaSaleProvider(merged.supplier) && (values.supplier !== undefined || values.backup_service_id !== undefined)) {
        const mappingError = await validateMapping(db, merged);
        if (mappingError) return NextResponse.json({ error: mappingError }, { status: 400 });
      }
      else if (values.is_active === 1 && isPediaProvider(current.supplier)) {
        const service = await db.queryFirst(`SELECT name,category FROM pedia_supplier_services WHERE supplier=? AND service_id=?`,current.supplier,current.supplier_service_id);
        if (service && isPediaPremiumToolCandidate(service.name,service.category)) return NextResponse.json({error:"premium_tool_excluded"},{status:400});
        const gate = await providerPricingGate(current.supplier);
        if (gate) return NextResponse.json({ error: gate }, { status: 400 });
      }
    }
    if (!isTier) {
      const packages = JSON.parse(String(merged.packages_json)) as number[];
      if (packages.some((qty) => qty % Number(merged.step) !== 0)) return NextResponse.json({ error: "Paket harus sesuai kelipatan jumlah" }, { status: 400 });
    }
    const allow = isTier
      ? ["label_note", "public_name", "description_md", "terms_md", "instructions_md", "recommendation_note", "target_format", "refill_anchor", "min_qty_override", "max_qty_override", "quantity_step", "region", "quality", "drop_risk", "drop_label", "speed_per_day", "input_kind", "speed_note", "is_recommended", "sort_order", "supplier", "supplier_service_id", "backup_service_id", "price_group", "markup_pct", "min_profit_rp", "refill_days", "eta_start", "eta_finish", "is_active"]
      : ["slug", "platform", "metric", "target_kind", "name", "tagline", "description_md", "checklist_json", "packages_json", "step", "sort_order", "is_active", "is_featured"];
    const keys = allow.filter((key) => values[key] !== undefined);
    if (!keys.length) return NextResponse.json({ error: "no_changes" }, { status: 400 });
    if (isTier) {
      const product = await db.queryFirst(`SELECT packages_json,step FROM pedia_products WHERE id=?`, current.product_id);
      if (!product) return NextResponse.json({ error: "not_found" }, { status: 404 });
      const price = priceTier(merged, product, await loadService(db, merged.supplier, merged.supplier_service_id));
      values.package_prices_json = JSON.stringify(price?.prices ?? {});
      keys.push("package_prices_json");
      if (price) {
        values.rate_snapshot = price.rate;
        keys.push("rate_snapshot");
      } else {
        values.is_active = 0;
        if (!keys.includes("is_active")) keys.push("is_active");
      }
      if (!price || values.is_active === 1) {
        values.auto_disabled_reason = price ? null : "service_missing";
        keys.push("auto_disabled_reason");
      }
    }
    const update = `UPDATE ${table} SET ${keys.map((key) => `${key}=?`).join(", ")}, updated_at=datetime('now') WHERE id=?`;
    const bindings = [...keys.map((key) => values[key]), id.data];
    if (!isTier && (values.packages_json !== undefined || values.step !== undefined)) {
      const d1 = db.d1;
      if (!d1) return NextResponse.json({ error: "save_failed" }, { status: 503 });
      const tiers = await db.queryAll(
        `SELECT t.*, s.type, s.present, s.rate_idr_per_1k, s.min_qty, s.max_qty
           FROM pedia_tiers t LEFT JOIN pedia_supplier_services s
             ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
          WHERE t.product_id=? ORDER BY t.id`, id.data,
      );
      // Prepare all prices before writing; a failed statement rolls back the
      // product edit and every derived tier price together.
      const [result] = await d1.batch([d1.prepare(update).bind(...bindings), ...tiers.map((tier) => {
        const price = priceTier(tier, merged, tier);
        return price
          ? d1.prepare(`UPDATE pedia_tiers SET package_prices_json=?, rate_snapshot=?, updated_at=datetime('now') WHERE id=?`)
              .bind(JSON.stringify(price.prices), price.rate, tier.id)
          : d1.prepare(`UPDATE pedia_tiers SET package_prices_json='{}', is_active=0, auto_disabled_reason='service_missing', updated_at=datetime('now') WHERE id=?`)
              .bind(tier.id);
      })]);
      if (!result?.meta.changes) return NextResponse.json({ error: "save_failed" }, { status: 500 });
    } else {
      const result = await db.execRun(update, ...bindings);
      if (!result.changes) return NextResponse.json({ error: "save_failed" }, { status: 500 });
    }
  } catch { return NextResponse.json({ error: "save_failed" }, { status: 500 }); }
  const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
  await bumpCatalogRevision("pedia", db);
  return NextResponse.json({ ok: true });
}
