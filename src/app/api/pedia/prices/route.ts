// Harga per jumlah untuk membandingkan layanan. Read-only, tanpa quote/order,
// identitas supplier, tarif modal, atau parameter markup di respons publik.
import { NextRequest, NextResponse } from "next/server";
import { createDatabaseAccess } from "@/lib/db-access";
import { checkRateLimit } from "@/lib/rateLimit";
import { computePediaPrice } from "@/lib/pedia/pricing";
import { pediaBounds } from "@/lib/pedia/bounds";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { PEDIA_SALE_PROVIDER } from "@/lib/pedia/sales-policy";
import { CUSTOM_COMMENT_MAX_LINES } from "@/lib/pedia/custom-comments";
import { pediaApiLocale, pick } from "@/lib/pedia/api-locale";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const locale = pediaApiLocale(request);
  if (!checkRateLimit(request, "pedia:prices")) return NextResponse.json({ error: pick(locale, "Terlalu banyak permintaan. Coba lagi sebentar.", "Too many requests. Try again shortly.") }, { status: 429, headers: { "Retry-After": "60" } });
  if (process.env.PEDIA_ENABLED !== "true") return NextResponse.json({ error: pick(locale, "Pedia belum tersedia.", "Pedia is not available yet.") }, { status: 503 });
  const slug = request.nextUrl.searchParams.get("product_slug") ?? "";
  const quantity = Number(request.nextUrl.searchParams.get("quantity"));
  if (!/^[a-z0-9-]{1,80}$/.test(slug) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000_000) return NextResponse.json({ error: pick(locale, "Produk atau jumlah tidak valid.", "Product or quantity is invalid.") }, { status: 400 });
  const db = createDatabaseAccess();
  const product = await db.queryFirst("SELECT id, step FROM pedia_products WHERE slug=? AND is_active=1", slug);
  if (!product) return NextResponse.json({ error: pick(locale, "Produk tidak tersedia.", "Product is not available.") }, { status: 404 });
  if (quantity % (Number(product.step) || 1) !== 0) return NextResponse.json({ error: pick(locale, `Jumlah harus kelipatan ${Number(product.step) || 1}.`, `Quantity must be a multiple of ${Number(product.step) || 1}.`) }, { status: 422 });
  // INDO-POLICY-20: comparison prices offer the sale supplier only, even when
  // stale historical tiers from the retired provider remain active in DB.
  const rows = await db.queryAll(
    `SELECT t.id, t.managed, t.input_kind, t.markup_pct, t.min_profit_rp, t.min_qty_override, t.max_qty_override, t.quantity_step, s.rate_idr_per_1k, s.min_qty, s.max_qty
       FROM pedia_tiers t JOIN pedia_supplier_services s ON s.supplier=t.supplier AND s.service_id=t.supplier_service_id
      WHERE t.product_id=? AND t.is_active=1 AND t.supplier=?
        AND s.present=1 AND s.type=(CASE WHEN t.input_kind='comments' THEN 'Custom Comments' ELSE 'Default' END) AND s.rate_idr_per_1k>0
      ORDER BY t.is_recommended DESC, t.sort_order ASC, t.id ASC LIMIT 1000`, product.id, PEDIA_SALE_PROVIDER,
  );
  const prices = rows.filter((r) => {
    const svc = r.input_kind === "comments" ? { ...r, max_qty: Math.min(Number(r.max_qty), CUSTOM_COMMENT_MAX_LINES) } : r;
    const b = pediaBounds(svc, r, Number(product.step));
    return b && quantity >= b.min && quantity <= b.max && quantity % b.step === 0;
  })
    .map((r) => ({ tier_id: Number(r.id), total: computePediaPrice({ supplierRatePer1k: Number(r.rate_idr_per_1k), quantity, markupPct: Number(r.markup_pct), minProfitRp: Number(r.min_profit_rp), minOrderRp: pediaEffectiveMinOrderRp(r) }) }));
  return NextResponse.json({ ok: true, product_slug: slug, quantity, prices }, { headers: { "Cache-Control": "no-store" } });
}
