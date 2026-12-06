import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isPaymentMaintenanceEnabled, paymentMaintenanceResponse } from "@/lib/payment-maintenance";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  guardBuyerAccountApi,
  jsonNoStore,
  requireActiveClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";
import { assertOrderAccessConfigured, createBuyerAccessSession } from "@/lib/order-access";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import { checkoutSubjects, consumeCheckoutSlot } from "@/lib/checkout-guard";
import { clientIp } from "@/lib/rateLimit";
import { verifyPediaQuoteToken } from "@/lib/pedia/quote";
import { pediaBounds } from "@/lib/pedia/bounds";
import { computePediaPrice, pediaMargin } from "@/lib/pedia/pricing";
import { pediaEffectiveMinOrderRp } from "@/lib/pedia/ops-config";
import { generateOrderCode } from "@/lib/security";
import { isPediaProvider } from "@/lib/pedia/proxy";
import { deriveNameFromEmail } from "@/lib/utils";
import { pediaApiLocale, pick } from "@/lib/pedia/api-locale";
import { CUSTOM_COMMENT_MAX_LINES, pediaServiceTypeFor } from "@/lib/pedia/custom-comments";
import type { Locale } from "@/lib/i18n/locale";
import { getWalletSnapshot, walletPostingStatements } from "@/lib/wallet";
import { schedulePaidFulfillment } from "@/lib/payments/paid-fulfillment";
import { trackFunnelEvent } from "@/lib/analytics/funnel";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const ACTIVE_PEDIA_STATUSES =
  "('awaiting_payment','queued','submitting','submitted','in_progress','needs_check')";

const schemaFor = (locale: Locale) =>
  z.object({
    customer_wa: z
      .string()
      .trim()
      .transform((s) => s.replace(/[\s().-]+/g, ""))
      .refine(
        (s) => isValidWaNumber(s),
        pick(
          locale,
          "No WA tidak valid. Gunakan format internasional (+62 / +60 / kode negara) atau 08…",
          "Invalid WhatsApp number. Use international format (+62 / +60 / country code) or 08…",
        ),
      ),
    customer_email: z
      .string()
      .trim()
      .email(
        pick(
          locale,
          "Tulis email aktif yang benar sebelum bayar.",
          "Enter a valid active email before paying.",
        ),
      )
      .max(160),
    quote_token: z
      .string()
      .trim()
      .min(20, pick(locale, "Quote checkout wajib disertakan", "Checkout quote is required"))
      .max(20_000),
    pin: z.string().regex(/^\d{6}$/).optional(),
  });

async function ownedExistingResponse(
  existing: Record<string, unknown>,
  buyerId: string,
  locale: Locale,
) {
  if (String(existing.buyer_user_id ?? "") !== buyerId) {
    return jsonNoStore(
      {
        error: "quote_stale",
        message: pick(
          locale,
          "Quote checkout sudah dipakai. Muat ulang checkout.",
          "This checkout quote has already been used. Reload checkout.",
        ),
      },
      409,
    );
  }
  return jsonNoStore({
    code: String(existing.code),
    buyer_access_session: await createBuyerAccessSession(existing),
    subtotal: Number(existing.subtotal ?? 0),
    credit_used: 0,
    payable: 0,
    status: String(existing.status ?? "lunas"),
    payment_status: String(existing.payment_status ?? "paid"),
    payment_method: String(existing.payment_method ?? "wallet"),
    paid: String(existing.status) === "lunas" && String(existing.payment_status) === "paid",
    reused: true,
  });
}

export async function POST(req: NextRequest) {
  const locale = pediaApiLocale(req);
  if (isPaymentMaintenanceEnabled()) return paymentMaintenanceResponse();

  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) return jsonNoStore({ error: "wallet_unavailable" }, 503);

  if (process.env.PEDIA_ENABLED !== "true" || process.env.PEDIA_ORDERS_ENABLED !== "true") {
    return jsonNoStore(
      { error: pick(locale, "Pedia belum dibuka untuk order.", "Pedia is not open for orders yet.") },
      503,
    );
  }

  const body = await readJsonBody(req, 64_000);
  if (!body.ok) return body.response;
  const parsed = schemaFor(locale).safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? pick(locale, "Validasi gagal.", "Validation failed.") },
      400,
    );
  }

  try {
    assertOrderAccessConfigured();
  } catch {
    return jsonNoStore(
      { error: pick(locale, "Checkout sementara tidak tersedia.", "Checkout is temporarily unavailable.") },
      503,
    );
  }
  if (!process.env.ADMIN_JWT_SECRET && process.env.NODE_ENV === "production") {
    return jsonNoStore(
      { error: pick(locale, "Checkout sementara tidak tersedia.", "Checkout is temporarily unavailable.") },
      503,
    );
  }

  const { customer_wa, customer_email, quote_token, pin } = parsed.data;
  const quote = await verifyPediaQuoteToken(quote_token);
  if (!quote) {
    return jsonNoStore(
      {
        error: "quote_stale",
        code: "quote_stale",
        message: pick(
          locale,
          "Quote checkout tidak valid atau sudah kedaluwarsa. Muat ulang checkout.",
          "The checkout quote is invalid or expired. Reload checkout.",
        ),
      },
      409,
    );
  }

  const quoteIdRow = `pedia:${quote.jti}`;
  const reused = await auth.db
    .queryFirst(
      `SELECT code, subtotal, status, payment_status, payment_method, buyer_access_version, buyer_access_format, buyer_user_id FROM orders WHERE quote_id=?`,
      quoteIdRow,
    )
    .catch(() => null);
  if (reused) return ownedExistingResponse(reused, auth.userId, locale);

  if (quote.credit_used !== 0 || quote.credit_code_hash) {
    return jsonNoStore(
      {
        error: "credits_retired",
        message: pick(
          locale,
          "Muat ulang harga. Kode kredit tidak lagi digunakan.",
          "Reload the price. Credit codes are no longer used.",
        ),
      },
      409,
    );
  }

  if (auth.user.pin_hash) {
    const limited = await admitBuyerAuthAttempt(auth.db, "pin-verify", auth.userId, MAX_PIN_FAILURES, locale);
    if (limited) return limited;
    const pinCheck = await auth.store.verifyPin({ user: auth.user, pin });
    if (!pinCheck.ok) {
      const status = pinCheck.reason === "locked" ? 429 : pinCheck.reason === "invalid_pin" ? 401 : 400;
      return jsonNoStore(
        {
          ok: false,
          error:
            pinCheck.reason === "locked"
              ? pick(locale, "PIN terkunci sementara.", "PIN temporarily locked.")
              : pick(locale, "PIN keamanan tidak sesuai.", "Incorrect security PIN."),
          reason: pinCheck.reason,
        },
        status,
      );
    }
    await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  }

  try {
    const snap = await getWalletSnapshot(auth.db, { kind: "buyer", id: auth.userId });
    if (snap.shopping < quote.total) {
      return jsonNoStore(
        {
          error: pick(
            locale,
            "Saldo Belanja tidak mencukupi untuk pesanan ini.",
            "Insufficient Shopping Balance for this order.",
          ),
          reason: "insufficient_funds",
          balance: snap.shopping,
          required: quote.total,
        },
        409,
      );
    }
  } catch {
    return jsonNoStore(
      {
        error: pick(
          locale,
          "Saldo Belanja tidak bisa diverifikasi saat ini.",
          "Could not verify Shopping Balance right now.",
        ),
      },
      503,
    );
  }

  const product = await auth.db
    .queryFirst(`SELECT * FROM pedia_products WHERE id=? AND is_active=1`, quote.product_id)
    .catch(() => null);
  const tier = await auth.db
    .queryFirst(`SELECT * FROM pedia_tiers WHERE id=? AND product_id=? AND is_active=1`, quote.tier_id, quote.product_id)
    .catch(() => null);
  if (!product || !tier) {
    return jsonNoStore(
      {
        error: pick(
          locale,
          "Produk atau tingkat sudah tidak tersedia. Muat ulang katalog.",
          "The product or quality level is no longer available. Reload the catalog.",
        ),
      },
      404,
    );
  }
  const minOrderRp = pediaEffectiveMinOrderRp(tier);
  if (
    !isPediaProvider(tier.supplier) ||
    tier.supplier !== quote.supplier ||
    Number(tier.supplier_service_id) !== quote.supplier_service_id
  ) {
    return jsonNoStore(
      {
        error: "service_changed",
        message: pick(locale, "Layanan berubah. Muat ulang checkout.", "The service changed. Reload checkout."),
      },
      409,
    );
  }

  const live = await auth.db
    .queryFirst(
      `SELECT * FROM pedia_supplier_services WHERE supplier=? AND service_id=? AND present=1 AND type=? AND rate_idr_per_1k>0`,
      tier.supplier,
      Number(tier.supplier_service_id),
      pediaServiceTypeFor(tier.input_kind),
    )
    .catch(() => null);
  if (!live) {
    return jsonNoStore(
      {
        error: pick(
          locale,
          "Layanan sedang tidak tersedia. Coba lagi nanti.",
          "The service is temporarily unavailable. Try again later.",
        ),
      },
      409,
    );
  }

  const qty = quote.quantity;
  const limits = pediaBounds(
    tier.input_kind === "comments" ? { ...live, max_qty: Math.min(Number(live.max_qty), CUSTOM_COMMENT_MAX_LINES) } : live,
    tier,
    Number(product.step),
  );
  if (!limits || qty < limits.min || qty > limits.max || qty % limits.step !== 0) {
    return jsonNoStore(
      {
        error: pick(
          locale,
          "Jumlah tidak lagi valid untuk layanan ini. Muat ulang checkout.",
          "The quantity is no longer valid for this service. Reload checkout.",
        ),
      },
      409,
    );
  }

  const freshTotal = computePediaPrice({
    supplierRatePer1k: Number(live.rate_idr_per_1k),
    quantity: qty,
    markupPct: Number(tier.markup_pct) || 0,
    minProfitRp: Number(tier.min_profit_rp) || 0,
    minOrderRp,
  });
  if (!Number.isFinite(freshTotal) || freshTotal <= 0) {
    return jsonNoStore(
      { error: pick(locale, "Layanan sedang tidak tersedia.", "The service is temporarily unavailable.") },
      409,
    );
  }

  const margin = pediaMargin({
    supplierRatePer1k: Number(live.rate_idr_per_1k),
    quantity: qty,
    sellPrice: freshTotal,
  });
  if (margin < Number(tier.min_profit_rp)) {
    if (String(tier.managed ?? "curated") !== "auto") {
      const disabled = await auth.db
        .execRun(
          `UPDATE pedia_tiers SET is_active=0, auto_disabled_reason='margin', updated_at=datetime('now') WHERE id=? AND is_active=1`,
          Number(tier.id),
        )
        .catch(() => ({ changes: 0 }));
      if (Number(disabled?.changes ?? 0) > 0) {
        const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
        await bumpCatalogRevision("pedia", auth.db);
      }
    }
    return jsonNoStore(
      {
        error: "pedia_guard_margin",
        message: pick(
          locale,
          "Kualitas ini baru saja dinonaktifkan otomatis (margin). Pilih kualitas lain.",
          "This quality was just disabled automatically (margin). Choose another quality.",
        ),
      },
      410,
    );
  }

  if (freshTotal !== quote.total) {
    return jsonNoStore(
      {
        error: "price_changed",
        message: pick(
          locale,
          "Harga berubah sejak halaman checkout dibuka. Muat ulang agar kamu membayar harga terbaru.",
          "The price changed since checkout was opened. Reload so you pay the latest price.",
        ),
      },
      409,
    );
  }

  const wa = normalizeWa(customer_wa);
  const guard = await consumeCheckoutSlot(
    auth.db,
    await checkoutSubjects({ ip: clientIp(req), wa, email: customer_email }),
    quoteIdRow,
  );
  if (!guard.allowed) {
    if (guard.reason === "unavailable") {
      return NextResponse.json(
        {
          error: "checkout_unavailable",
          message: pick(
            locale,
            "Checkout sementara tidak tersedia. Coba lagi dengan data yang sama.",
            "Checkout is temporarily unavailable. Try again with the same details.",
          ),
        },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store", "Retry-After": String(guard.retryAfterSeconds) },
        },
      );
    }
    return NextResponse.json(
      {
        error: "checkout_rate_limited",
        message: pick(
          locale,
          "Terlalu banyak pesanan baru dari koneksi/nomor ini. Tunggu sebentar lalu coba lagi.",
          "Too many new orders from this connection/number. Wait a moment and try again.",
        ),
      },
      {
        status: 429,
        headers: { "Cache-Control": "private, no-store", "Retry-After": String(guard.retryAfterSeconds) },
      },
    );
  }

  const d1 = auth.db.d1;
  const code = generateOrderCode().replace(/^AXV-/, "AXP-");
  const derivedName = auth.user.name?.trim() || deriveNameFromEmail(customer_email);
  const items = JSON.stringify([
    {
      product_id: quote.product_id,
      variant_id: null,
      qty: 1,
      price: freshTotal,
      name: String(product.name),
      pedia: {
        tier_id: quote.tier_id,
        quantity: qty,
        target: quote.target_normalized,
        unit_price: quote.unit_price,
        credit_used: 0,
      },
    },
  ]);
  const snapshot = JSON.stringify({
    supplier_target: quote.supplier_target ?? quote.target_normalized,
    refill_anchor: quote.refill_anchor ?? "created",
    supplier: quote.supplier,
    supplier_service_id: quote.supplier_service_id,
    refill_days: quote.refill_days ?? (Number(tier.refill_days) || 0),
    min_profit_rp: quote.min_profit_rp ?? (Number(tier.min_profit_rp) || 0),
    service_copy: quote.service_copy,
    ...(quote.custom_comments ? { custom_comments: quote.custom_comments } : {}),
  });
  const guardId = `${quoteIdRow}:wallet:pedia:${code}`;
  const owned = `EXISTS(SELECT 1 FROM orders WHERE code=? AND quote_id=?)`;
  const stmt = (sql: string, ...params: unknown[]) => d1.prepare(sql).bind(...params);

  try {
    await d1.batch([
      stmt(
        `INSERT INTO orders(code,quote_id,customer_name,customer_wa,customer_email,items,subtotal,payment_method,payment_account,status,sales_channel,order_kind,payment_status,paid_at,expires_at,buyer_access_version,buyer_access_format,locale,buyer_user_id)
         SELECT ?,?,?,?,?,?,?,'wallet','Saldo Belanja','lunas','web','pedia','paid',datetime('now'),datetime('now','+60 minutes'),1,'pin6',?,?
          WHERE NOT EXISTS(SELECT 1 FROM pedia_order_items WHERE target_normalized=? AND product_id=? AND status IN ${ACTIVE_PEDIA_STATUSES})`,
        code,
        quoteIdRow,
        derivedName,
        wa,
        customer_email,
        items,
        freshTotal,
        quote.locale ?? locale,
        auth.userId,
        quote.target_normalized,
        quote.product_id,
      ),
      stmt(
        `INSERT INTO operation_guards(operation_id, valid)
         SELECT ?, CASE WHEN ${owned} THEN 1 ELSE 0 END`,
        guardId,
        code,
        quoteIdRow,
      ),
      stmt(
        `INSERT INTO pedia_order_items(order_code,product_id,tier_id,snapshot_json,target_raw,target_normalized,quantity,unit_price,total,credit_used,supplier,supplier_service_id,supplier_rate_snapshot,status,submit_attempts)
         SELECT ?,?,?,?,?,?,?,?,?,0,?,?,?,'queued',0 WHERE ${owned}`,
        code,
        quote.product_id,
        quote.tier_id,
        snapshot,
        quote.target_raw,
        quote.target_normalized,
        qty,
        quote.unit_price,
        freshTotal,
        quote.supplier,
        quote.supplier_service_id,
        quote.supplier_rate_snapshot,
        code,
        quoteIdRow,
      ),
      ...walletPostingStatements(d1, "debit", {
        identity: { kind: "buyer", id: auth.userId },
        wallet: "shopping",
        amount: freshTotal,
        reason: "purchase",
        reference: code,
        idempotencyKey: `wallet:order:${code}`,
      }),
      stmt(`DELETE FROM operation_guards WHERE operation_id=?`, guardId),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("wallet_insufficient_funds")) {
      return jsonNoStore(
        {
          error: pick(locale, "Saldo Belanja tidak mencukupi.", "Insufficient Shopping Balance."),
          reason: "insufficient_funds",
        },
        409,
      );
    }
    const existing = await auth.db
      .queryFirst(
        `SELECT code, subtotal, status, payment_status, payment_method, buyer_access_version, buyer_access_format, buyer_user_id FROM orders WHERE quote_id=?`,
        quoteIdRow,
      )
      .catch(() => null);
    if (existing) return ownedExistingResponse(existing, auth.userId, locale);

    if (/operation_guards|CHECK constraint/i.test(message)) {
      const dup = await auth.db
        .queryFirst(
          `SELECT order_code FROM pedia_order_items WHERE target_normalized=? AND product_id=? AND status IN ${ACTIVE_PEDIA_STATUSES} ORDER BY id DESC LIMIT 1`,
          quote.target_normalized,
          quote.product_id,
        )
        .catch(() => null);
      if (dup) {
        return jsonNoStore(
          {
            error: "duplicate_active_order",
            message: pick(
              locale,
              "Link ini masih memiliki pesanan yang diproses. Tunggu selesai atau hubungi admin.",
              "This link still has an order in progress. Wait for it to finish or contact admin.",
            ),
          },
          409,
        );
      }
      return jsonNoStore(
        {
          error: "checkout_changed",
          message: pick(
            locale,
            "Pesanan berubah. Periksa ulang sebelum melanjutkan.",
            "The order changed. Review again before continuing.",
          ),
        },
        409,
      );
    }
    return jsonNoStore(
      {
        error: pick(
          locale,
          "Gagal memproses pembayaran Saldo Belanja. Coba lagi.",
          "Could not process Shopping Balance payment. Try again.",
        ),
      },
      500,
    );
  }

  await schedulePaidFulfillment(code, "pedia", "wallet").catch(() => undefined);
  trackFunnelEvent(
    {
      stage: "order",
      orderKind: "pedia",
      productId: quote.product_id,
      variantId: quote.tier_id,
      subtotal: freshTotal,
      quantity: quote.quantity,
      locale: quote.locale ?? locale,
      method: "wallet",
    },
    req,
  );

  return jsonNoStore(
    {
      code,
      buyer_access_session: await createBuyerAccessSession({
        code,
        buyer_access_version: 1,
        buyer_access_format: "pin6",
      }),
      subtotal: freshTotal,
      credit_used: 0,
      payable: 0,
      status: "lunas",
      payment_status: "paid",
      payment_method: "wallet",
      paid: true,
      reused: false,
    },
    201,
  );
}
