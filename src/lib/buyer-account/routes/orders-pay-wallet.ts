import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isPaymentMaintenanceEnabled, paymentMaintenanceResponse } from "@/lib/payment-maintenance";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";
import { validateCheckoutInput } from "@/lib/orders/checkout/validate";
import { decideEmailNeed, decideMinCap, findStalePriceItem } from "@/lib/orders/checkout/guards";
import { wrJaspayCoveredSql, wrNewSaleAllowed } from "@/lib/warung-rebahan/new-sales";
import { checkoutSubjects, consumeCheckoutSlot } from "@/lib/checkout-guard";
import {
  createOrderWithStock,
  queryAll,
  queryFirst,
  StockReservationError,
  WalletInsufficientFundsError,
} from "@/lib/db";
import { generateOrderCode as generateCode } from "@/lib/security";
import { createBuyerAccessSession, createCheckoutCredentialGrant } from "@/lib/order-access";
import { normalizeWa } from "@/lib/order-contact";
import { clientIp } from "@/lib/rateLimit";
import { deriveNameFromEmail } from "@/lib/utils";
import { getWalletSnapshot } from "@/lib/wallet";
import { schedulePaidFulfillment } from "@/lib/payments/paid-fulfillment";
import { trackFunnelEvent } from "@/lib/analytics/funnel";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const pinSchema = z.string().regex(/^\d{6}$/).optional();

async function ownedExistingResponse(existing: Record<string, unknown>, buyerId: string) {
  if (String(existing.buyer_user_id ?? "") !== buyerId) {
    return jsonNoStore({ error: "Quote checkout sudah dipakai. Muat ulang checkout." }, 409);
  }
  const code = String(existing.code);
  const quoteId = String(existing.quote_id ?? "");
  return jsonNoStore({
    code,
    subtotal: Number(existing.subtotal ?? 0),
    locale: existing.locale === "en" ? "en" : "id",
    status: String(existing.status ?? "lunas"),
    payment_status: String(existing.payment_status ?? "paid"),
    payment_method: String(existing.payment_method ?? "wallet"),
    paid: String(existing.status) === "lunas" && String(existing.payment_status) === "paid",
    reused: true,
    buyer_access_session: await createBuyerAccessSession(existing),
    checkout_credential_grant: quoteId
      ? await createCheckoutCredentialGrant({
          code,
          quote_id: quoteId,
          buyer_access_version: Number(existing.buyer_access_version ?? 1),
          buyer_access_format: String(existing.buyer_access_format ?? "pin6"),
        })
      : undefined,
  });
}

export async function POST(req: NextRequest) {
  if (isPaymentMaintenanceEnabled()) return paymentMaintenanceResponse();
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) return jsonNoStore({ error: "wallet_unavailable" }, 503);

  const body = await readJsonBody(req, 64_000);
  if (!body.ok) return body.response;
  if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
    return jsonNoStore({ error: "Body checkout tidak valid." }, 400);
  }

  const raw = body.data as Record<string, unknown>;
  const pinParsed = pinSchema.safeParse(raw.pin);
  if (!pinParsed.success) {
    return jsonNoStore({ error: "Format PIN harus 6 digit angka.", reason: "invalid_pin" }, 400);
  }

  const validated = await validateCheckoutInput({
    ...raw,
    payment_method: "qris",
    proof_url: null,
  });
  if (validated.kind === "responded") return validated.response;
  const { customer_name, customer_wa, customer_email, quote, orderItems } = validated.value;

  const previous = await queryFirst(
    "SELECT code,quote_id,subtotal,status,payment_status,payment_method,locale,buyer_access_version,buyer_access_format,buyer_user_id FROM orders WHERE quote_id=?",
    quote.quote_id,
  );
  if (previous) {
    return ownedExistingResponse(previous as Record<string, unknown>, auth.userId);
  }

  if (auth.user.pin_hash) {
    const locale = buyerRequestLocale(req);
    const limited = await admitBuyerAuthAttempt(auth.db, "pin-verify", auth.userId, MAX_PIN_FAILURES, locale);
    if (limited) return limited;
    const pinCheck = await auth.store.verifyPin({ user: auth.user, pin: pinParsed.data });
    if (!pinCheck.ok) {
      const status = pinCheck.reason === "locked" ? 429 : pinCheck.reason === "invalid_pin" ? 401 : 400;
      return jsonNoStore(
        {
          ok: false,
          error:
            pinCheck.reason === "locked"
              ? pickBuyerCopy(locale, "PIN terkunci sementara.", "PIN temporarily locked.")
              : pickBuyerCopy(locale, "PIN keamanan tidak sesuai.", "Incorrect security PIN."),
          reason: pinCheck.reason,
        },
        status,
      );
    }
    await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  }

  try {
    const snap = await getWalletSnapshot(auth.db, { kind: "buyer", id: auth.userId });
    if (snap.shopping < quote.subtotal) {
      return jsonNoStore(
        {
          error: "Saldo Belanja tidak mencukupi untuk pesanan ini.",
          reason: "insufficient_funds",
          balance: snap.shopping,
          required: quote.subtotal,
        },
        409,
      );
    }
  } catch {
    return jsonNoStore({ error: "Saldo Belanja tidak bisa diverifikasi saat ini." }, 503);
  }

  try {
    const { needsEmailForVariant } = await import("@/lib/warung-rebahan/delivery-class");
    const variantIds = [...new Set(quote.items.map((i) => Number(i.variant_id || 0)).filter((v) => v > 0))];
    let variantRows: Record<string, unknown>[] = [];
    let productRows: Record<string, unknown>[] = [];
    if (variantIds.length > 0) {
      variantRows = await queryAll(
        `SELECT pv.id, wv.wr_type AS wr_type, p.require_email AS require_email
         FROM product_variants pv
         LEFT JOIN wr_variants wv ON wv.wr_variant_id = pv.wr_variant_id
         LEFT JOIN products p ON p.id = pv.product_id
         WHERE pv.id IN (${variantIds.map(() => "?").join(",")})`,
        ...variantIds,
      );
    } else {
      const productIds = [...new Set(quote.items.map((i) => Number(i.product_id || 0)).filter((v) => v > 0))];
      if (productIds.length > 0) {
        productRows = await queryAll(
          `SELECT require_email FROM products WHERE id IN (${productIds.map(() => "?").join(",")})`,
          ...productIds,
        );
      }
    }
    const { emailNeeded, emailOk } = decideEmailNeed(
      { variantRows, productRows, hasVariants: variantIds.length > 0, customerEmail: customer_email },
      needsEmailForVariant,
    );
    if (emailNeeded && !emailOk) {
      return jsonNoStore({ error: "Produk ini dikirim via email invite — tulis email aktif yang benar sebelum bayar." }, 422);
    }
  } catch {
    // Best-effort defense-in-depth; atomic check enforces integrity.
  }

  try {
    const variantIds = [...new Set(quote.items.map((i) => Number(i.variant_id || 0)).filter((v) => v > 0))];
    if (variantIds.length > 0) {
      const rows = await queryAll(
        `SELECT pv.id, pv.min_qty AS min_qty, pv.label AS label, p.name AS product_name,
                pv.wr_variant_id AS wr_variant_id, wv.wr_delivery_class AS wr_delivery_class, wv.wr_max_quantity AS wr_max_quantity,
                ${wrJaspayCoveredSql("pv.product_id")} AS wr_jaspay_covered
         FROM product_variants pv
         LEFT JOIN products p ON p.id = pv.product_id
         LEFT JOIN wr_variants wv ON wv.wr_variant_id = pv.wr_variant_id
         WHERE pv.id IN (${variantIds.map(() => "?").join(",")})`,
        ...variantIds,
      );
      const { violation } = decideMinCap({ rows, quoteItems: quote.items, isNewSaleAllowed: wrNewSaleAllowed });
      if (violation) {
        if (violation.kind === "unavailable") return jsonNoStore({ error: "Paket ini tidak lagi tersedia. Pilih paket otomatis terbaru." }, 409);
        if (violation.kind === "below_min") return jsonNoStore({ error: `${violation.name} minimal pembelian ${violation.need} (kamu pilih ${violation.qty}).` }, 409);
        if (violation.cap === -1) return jsonNoStore({ error: `${violation.name} sedang tidak tersedia.` }, 409);
        return jsonNoStore({ error: `${violation.name} maksimal pembelian ${violation.cap} (kamu pilih ${violation.qty}).` }, 409);
      }
    }
  } catch {
    // Atomic reservation enforces bounds.
  }

  try {
    const variantIds = [...new Set(quote.items.map((i) => Number(i.variant_id || 0)).filter((v) => v > 0))];
    if (variantIds.length > 0) {
      const rows = await queryAll(
        `SELECT pv.id, pv.price, pv.bulk_pricing_enabled, pv.bulk_pricing_tiers,
                p.source AS p_source, p.wr_product_id AS p_wr_product_id, p.wr_auto_managed AS p_wr_auto_managed,
                p.sk_product_id AS p_sk_product_id, p.sk_auto_managed AS p_sk_auto_managed
           FROM product_variants pv
           JOIN products p ON p.id = pv.product_id
          WHERE pv.id IN (${variantIds.map(() => "?").join(",")})`,
        ...variantIds,
      );
      const { bulkOwnerFromJoinedRow, resolveBulkPriceForProduct } = await import("@/lib/bulk-pricing");
      const stale = findStalePriceItem({ rows, quoteItems: quote.items, bulkOwnerFromJoinedRow, resolveBulkPriceForProduct });
      if (stale) {
        return jsonNoStore(
          { error: "price_changed", message: "Harga produk berubah sejak halaman checkout dibuka. Muat ulang checkout." },
          409,
        );
      }
    }
  } catch {
    // Atomic reservation checks signed price.
  }

  const wa = normalizeWa(customer_wa);

  const guard = await consumeCheckoutSlot(
    auth.db,
    await checkoutSubjects({ ip: clientIp(req), wa, email: customer_email }),
    quote.quote_id,
  );
  if (!guard.allowed) {
    if (guard.reason === "unavailable") {
      return NextResponse.json(
        { error: "Checkout sementara tidak tersedia. Coba lagi sebentar." },
        { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": String(guard.retryAfterSeconds) } },
      );
    }
    return NextResponse.json(
      { error: "Terlalu banyak pesanan baru dari koneksi/nomor ini. Tunggu sebentar lalu coba lagi." },
      { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": String(guard.retryAfterSeconds) } },
    );
  }

  const code = generateCode();
  const fallbackName = customer_name?.trim()
    ? customer_name.trim().slice(0, 80)
    : auth.user.name?.trim() || deriveNameFromEmail(customer_email);

  try {
    await createOrderWithStock({
      code,
      quoteId: quote.quote_id,
      customerName: fallbackName,
      customerWa: wa,
      customerEmail: customer_email,
      items: orderItems,
      subtotal: quote.subtotal,
      paymentMethod: "wallet",
      paymentAccount: "Saldo Belanja",
      proofUrl: null,
      locale: quote.locale ?? "id",
      buyerUserId: auth.userId,
      payWithWalletBuyerId: auth.userId,
    });
  } catch (error) {
    if (error instanceof WalletInsufficientFundsError) {
      return jsonNoStore({ error: "Saldo Belanja tidak mencukupi.", reason: "insufficient_funds" }, 409);
    }
    if (error instanceof StockReservationError) {
      const winner = await queryFirst(
        "SELECT code,quote_id,subtotal,status,payment_status,payment_method,locale,buyer_access_version,buyer_access_format,buyer_user_id FROM orders WHERE quote_id=?",
        quote.quote_id,
      ).catch(() => null);
      if (winner) return ownedExistingResponse(winner as Record<string, unknown>, auth.userId);
      return jsonNoStore({ error: error.message }, 409);
    }
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("UNIQUE")) {
      const existing = await queryFirst(
        "SELECT code,quote_id,subtotal,status,payment_status,payment_method,locale,buyer_access_version,buyer_access_format,buyer_user_id FROM orders WHERE quote_id=?",
        quote.quote_id,
      );
      if (existing) return ownedExistingResponse(existing as Record<string, unknown>, auth.userId);
      return jsonNoStore({ error: "Kode pesanan bentrok, coba lagi." }, 409);
    }
    return jsonNoStore({ error: "Gagal memproses pembayaran Saldo Belanja. Coba lagi." }, 500);
  }

  await schedulePaidFulfillment(code, "apps", "wallet").catch(() => undefined);
  trackFunnelEvent(
    {
      stage: "order",
      method: "wallet",
      subtotal: quote.subtotal,
      locale: quote.locale,
      productId: quote.items[0]?.product_id,
      variantId: quote.items[0]?.variant_id,
      quantity: quote.items.reduce((sum, item) => sum + item.qty, 0),
    },
    req,
  );

  return jsonNoStore(
    {
      code,
      subtotal: quote.subtotal,
      locale: quote.locale ?? "id",
      status: "lunas",
      payment_status: "paid",
      payment_method: "wallet",
      paid: true,
      buyer_access_session: await createBuyerAccessSession({ code, buyer_access_version: 1, buyer_access_format: "pin6" }),
      checkout_credential_grant: await createCheckoutCredentialGrant({
        code,
        quote_id: quote.quote_id,
        buyer_access_version: 1,
        buyer_access_format: "pin6",
      }),
    },
    201,
  );
}
