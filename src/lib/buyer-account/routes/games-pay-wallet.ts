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
import { checkoutSubjects, consumeCheckoutSlot } from "@/lib/checkout-guard";
import { clientIp } from "@/lib/rateLimit";
import { generateOrderCode } from "@/lib/security";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import { deriveNameFromEmail } from "@/lib/utils";
import { gamesMaxPrice } from "@/lib/games/checkout";
import { gamesOrderingOpen, gamesPreviewResponse } from "@/lib/games/ordering";
import { verifyGamesQuoteToken } from "@/lib/games/quote";
import {
  gamesSkContractDigest,
  parseGamesSkContract,
  validateGamesSkTarget,
} from "@/lib/games/registry";
import { isGamesNicknameProduct, sanitizeGamesNickname } from "@/lib/games/sellable";
import { skGamesRef } from "@/lib/games/sk-dispatch";
import { pediaApiLocale, pick } from "@/lib/pedia/api-locale";
import type { Locale } from "@/lib/i18n/locale";
import { getWalletSnapshot, walletPostingStatements } from "@/lib/wallet";
import { schedulePaidFulfillment } from "@/lib/payments/paid-fulfillment";
import { trackFunnelEvent } from "@/lib/analytics/funnel";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const ACTIVE_ITEM_STATUSES = "('awaiting_payment','queued','submitting','pending','needs_check')";

const schemaFor = (locale: Locale) =>
  z.object({
    quote_token: z.string().trim().min(20).max(30_000),
    whatsapp: z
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
    email: z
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
    pin: z.string().regex(/^\d{6}$/).optional(),
  });

const statusUrl = (code: unknown) => `/games/pesanan/${String(code)}`;

function ownedExistingResponse(existing: Record<string, unknown>, buyerId: string, locale: Locale) {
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
    status_url: statusUrl(existing.code),
    status: String(existing.status ?? "lunas"),
    payment_status: String(existing.payment_status ?? "paid"),
    payment_method: String(existing.payment_method ?? "wallet"),
    total: Number(existing.subtotal ?? 0),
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

  if (!gamesOrderingOpen()) {
    return NextResponse.json(gamesPreviewResponse(locale), {
      status: 503,
      headers: { "Cache-Control": "private, no-store" },
    });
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

  if (!process.env.ADMIN_JWT_SECRET && process.env.NODE_ENV === "production") {
    return jsonNoStore(
      { error: pick(locale, "Checkout sementara tidak tersedia.", "Checkout is temporarily unavailable.") },
      503,
    );
  }

  const quote = await verifyGamesQuoteToken(parsed.data.quote_token);
  if (!quote) {
    return jsonNoStore(
      {
        error: "quote_expired",
        message: pick(
          locale,
          "Quote checkout tidak valid atau sudah kedaluwarsa. Muat ulang checkout.",
          "The checkout quote is invalid or expired. Reload checkout.",
        ),
      },
      409,
    );
  }
  if (quote.supplier !== "sekalipay" || !quote.sk_variant_id || !quote.target_snapshot || !quote.contract_digest) {
    return jsonNoStore(
      { error: "quote_stale", message: pick(locale, "Muat ulang checkout.", "Reload checkout.") },
      409,
    );
  }

  const quoteId = `games:${quote.jti}`;
  const reused = await auth.db
    .queryFirst(
      `SELECT code, subtotal, status, payment_status, payment_method, buyer_user_id FROM orders WHERE quote_id=?`,
      quoteId,
    )
    .catch(() => null);
  if (reused) return ownedExistingResponse(reused, auth.userId, locale);

  if (auth.user.pin_hash) {
    const limited = await admitBuyerAuthAttempt(auth.db, "pin-verify", auth.userId, MAX_PIN_FAILURES, locale);
    if (limited) return limited;
    const pinCheck = await auth.store.verifyPin({ user: auth.user, pin: parsed.data.pin });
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
    .queryFirst(
      `SELECT gp.id, gp.buyer_sku_code, gp.product_name, gp.game_brand, gp.game_slug, gp.cost, gp.sell_price, gp.supplier, gp.supplier_active,
              gp.stock, gp.min_order, gp.required_fields_json, gp.enabled, gp.sk_variant_id,
              COALESCE(gm.hidden, 0) AS game_hidden
         FROM games_products gp
         LEFT JOIN games_meta gm ON gm.slug=gp.game_slug
        WHERE gp.buyer_sku_code=?`,
      quote.buyer_sku_code,
    )
    .catch(() => null);
  if (product && isGamesNicknameProduct(product)) {
    return jsonNoStore({ error: "not_sellable" }, 409);
  }

  const contract = product ? parseGamesSkContract(product.required_fields_json) : null;
  const target = contract ? validateGamesSkTarget(contract, quote.target_snapshot) : null;
  const digest = product ? await gamesSkContractDigest(product.required_fields_json) : "";
  if (
    !product ||
    Number(product.game_hidden) === 1 ||
    String(product.supplier ?? "") !== "sekalipay" ||
    Number(product.enabled) !== 1 ||
    Number(product.supplier_active) !== 1 ||
    !(Number(product.stock) === -1 || Number(product.stock) > 0) ||
    Number(product.min_order) !== 1 ||
    Number(product.id) !== quote.product_id ||
    Number(product.sk_variant_id) !== quote.sk_variant_id ||
    String(product.game_slug ?? "") !== quote.slug ||
    !contract?.supported ||
    !target?.ok ||
    digest !== quote.contract_digest ||
    target.display !== quote.customer_no ||
    Number(product.cost) !== quote.cost_snapshot
  ) {
    return jsonNoStore(
      {
        error: "quote_stale",
        message: pick(
          locale,
          "Nominal ini sudah tidak tersedia. Muat ulang checkout.",
          "This amount is no longer available. Reload checkout.",
        ),
      },
      409,
    );
  }

  const price = Number(product.sell_price);
  if (!Number.isSafeInteger(price) || price <= 0 || price !== quote.total || price !== quote.unit_price) {
    return jsonNoStore(
      {
        error: "quote_stale",
        message: pick(
          locale,
          "Harga berubah sejak checkout dibuka. Muat ulang agar kamu membayar harga terbaru.",
          "The price changed since checkout was opened. Reload so you pay the latest price.",
        ),
      },
      409,
    );
  }

  const customerWa = normalizeWa(parsed.data.whatsapp);
  const customerEmail = parsed.data.email;
  const guard = await consumeCheckoutSlot(
    auth.db,
    await checkoutSubjects({ ip: clientIp(req), wa: customerWa, email: customerEmail }),
    quoteId,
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
  const code = generateOrderCode().replace(/^AXV-/, "AXG-");
  const maxPrice = gamesMaxPrice(price, Number(product.cost));
  const supplierRef = skGamesRef(code);
  const targetJson = JSON.stringify(target.target);
  const fieldsJson = JSON.stringify(target.fields);
  const derivedName = auth.user.name?.trim() || deriveNameFromEmail(customerEmail);
  const guardId = `${quoteId}:wallet:games:${code}`;
  const owned = `EXISTS(SELECT 1 FROM orders WHERE code=? AND quote_id=?)`;
  const stmt = (sql: string, ...params: unknown[]) => d1.prepare(sql).bind(...params);

  try {
    await d1.batch([
      stmt(
        `INSERT INTO orders(code,quote_id,customer_name,customer_wa,customer_email,items,subtotal,payment_method,payment_account,status,payment_status,paid_at,sales_channel,order_kind,expires_at,buyer_access_version,buyer_access_format,locale,buyer_user_id)
         SELECT ?,?,?,?,?,'[]',?,'wallet','Saldo Belanja','lunas','paid',datetime('now'),'web','games',datetime('now','+15 minutes'),0,'code26',?,?
          WHERE EXISTS(SELECT 1 FROM games_products WHERE id=? AND buyer_sku_code=? AND supplier='sekalipay'
            AND enabled=1 AND supplier_active=1 AND (stock=-1 OR stock>0) AND min_order=1 AND game_slug=? AND sk_variant_id=?
            AND required_fields_json=? AND sell_price=? AND cost=?
            AND NOT EXISTS(SELECT 1 FROM games_meta gm WHERE gm.slug=games_products.game_slug AND gm.hidden=1))
            AND NOT EXISTS(SELECT 1 FROM games_order_items WHERE customer_no=? AND buyer_sku_code=? AND status IN ${ACTIVE_ITEM_STATUSES})`,
        code,
        quoteId,
        derivedName,
        customerWa,
        customerEmail,
        price,
        quote.locale,
        auth.userId,
        quote.product_id,
        quote.buyer_sku_code,
        quote.slug,
        quote.sk_variant_id,
        String(product.required_fields_json ?? ""),
        price,
        Number(product.cost),
        quote.customer_no,
        quote.buyer_sku_code,
      ),
      stmt(
        `INSERT INTO operation_guards(operation_id, valid)
         SELECT ?, CASE WHEN ${owned} THEN 1 ELSE 0 END`,
        guardId,
        code,
        quoteId,
      ),
      stmt(
        `INSERT INTO games_order_items(order_code,product_id,buyer_sku_code,customer_no,customer_nickname,quantity,unit_price,total,cost_snapshot,max_price,status,attempt_no,supplier,sk_variant_id,target_snapshot,fields_snapshot,supplier_ref)
         SELECT ?,?,?,?,?,1,?,?,?,?,'queued',1,'sekalipay',?,?,?,? WHERE ${owned}`,
        code,
        Number(product.id),
        quote.buyer_sku_code,
        quote.customer_no,
        quote.customer_nickname ? sanitizeGamesNickname(quote.customer_nickname) || null : null,
        quote.unit_price,
        quote.total,
        Number(product.cost),
        maxPrice,
        quote.sk_variant_id,
        targetJson,
        fieldsJson,
        supplierRef,
        code,
        quoteId,
      ),
      ...walletPostingStatements(d1, "debit", {
        identity: { kind: "buyer", id: auth.userId },
        wallet: "shopping",
        amount: price,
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
        `SELECT code, subtotal, status, payment_status, payment_method, buyer_user_id FROM orders WHERE quote_id=?`,
        quoteId,
      )
      .catch(() => null);
    if (existing) return ownedExistingResponse(existing, auth.userId, locale);

    if (/operation_guards|CHECK constraint/i.test(message)) {
      const duplicate = await auth.db
        .queryFirst(
          `SELECT order_code FROM games_order_items WHERE customer_no=? AND buyer_sku_code=? AND status IN ${ACTIVE_ITEM_STATUSES} ORDER BY id DESC LIMIT 1`,
          quote.customer_no,
          quote.buyer_sku_code,
        )
        .catch(() => null);
      if (duplicate) {
        return jsonNoStore(
          {
            error: "duplicate_active_order",
            message: pick(
              locale,
              "ID ini masih memiliki pesanan yang diproses. Tunggu selesai atau hubungi admin.",
              "This ID still has an order in progress. Wait for it to finish or contact admin.",
            ),
          },
          409,
        );
      }
      return jsonNoStore(
        {
          error: "quote_stale",
          message: pick(
            locale,
            "Nominal atau harga berubah. Muat ulang checkout.",
            "The amount or price changed. Reload checkout.",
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

  await schedulePaidFulfillment(code, "games", "wallet").catch(() => undefined);
  trackFunnelEvent(
    {
      stage: "order",
      orderKind: "games",
      productId: quote.product_id,
      productSlug: quote.slug,
      variantId: quote.sk_variant_id,
      subtotal: price,
      quantity: 1,
      locale: quote.locale,
      method: "wallet",
    },
    req,
  );

  return jsonNoStore(
    {
      code,
      status_url: statusUrl(code),
      status: "lunas",
      payment_status: "paid",
      payment_method: "wallet",
      total: price,
      paid: true,
      reused: false,
    },
    201,
  );
}
