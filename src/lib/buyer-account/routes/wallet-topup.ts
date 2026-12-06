import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";
import { isActiveQrisConfigured } from "@/lib/payments/qris";
import { isBinancePayConfigured, isNowpaymentsConfigured, isSekalipayGatewayConfigured } from "@/lib/payments/rails";
import {
  cancelWebWalletTopup,
  confirmWebWalletTopupGatewayFee,
  getOrCreateWebWalletTopup,
  getPendingWebWalletTopup,
  isValidWebTopupAmount,
  listRecentWebWalletTopups,
  listWalletTopupOptions,
  listWebTopupPaymentCatalog,
  parseTopupMethod,
  refreshWebWalletTopup,
  TOPUP_AMOUNTS,
  TOPUP_MAX_AMOUNT,
  TOPUP_MIN_AMOUNT,
  TOPUP_STEP_AMOUNT,
  verifyWebWalletTopupBinanceOrderId,
  WEB_TOPUP_PRESETS,
  type TopupMethod,
  type TopupOptionsSummary,
} from "@/lib/wallet/topups";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const MAX_TOPUP_ATTEMPTS = 5;
const MAX_VERIFY_ATTEMPTS = 12;

const createSchema = z.object({
  amount: z.coerce
    .number()
    .int()
    .refine(
      (n) => isValidWebTopupAmount(n),
      "Nominal top up harus Rp10.000–Rp10.000.000 (kelipatan Rp1.000).",
    ),
  method: z
    .string()
    .trim()
    .min(1)
    .max(96)
    .refine((m) => parseTopupMethod(m) !== null, "Metode pembayaran tidak valid."),
  intent: z.string().regex(/^[a-f0-9]{16}$/).optional(),
  phone: z.string().trim().max(24).optional(),
});

const verifyBinanceSchema = z.object({
  code: z.string().trim().regex(/^AXV-\d{8}-[A-F0-9]{8}$/),
  binance_order_id: z.string().trim().min(8).max(64),
});

const confirmGatewayFeeSchema = z.object({
  action: z.literal("confirm_gateway_fee"),
  code: z.string().trim().regex(/^AXV-\d{8}-[A-F0-9]{8}$/),
  expected_final_total: z.coerce.number().int().safe().positive(),
});

const cancelSchema = z.object({
  code: z.string().regex(/^AXV-\d{8}-[A-F0-9]{8}$/),
});

function binanceVerifyMessage(status: string, locale: "id" | "en", extra?: { received?: string; minimum?: string }): string {
  const en = locale === "en";
  switch (status) {
    case "paid":
    case "already_paid":
      return en ? "Payment verified! Shopping Balance has been updated." : "Pembayaran terverifikasi! Saldo Belanja sudah ditambahkan.";
    case "invalid_order_id":
      return en ? "Invalid Binance Order ID format. Copy the Order ID from your Binance Pay receipt." : "Format Order ID Binance tidak valid. Salin Order ID dari struk transfer Binance Pay.";
    case "already_used":
      return en ? "This Binance Order ID has already been used for another transaction." : "Order ID Binance ini sudah pernah dipakai untuk transaksi lain.";
    case "underpaid":
      return en
        ? `Transfer amount (${extra?.received ?? "?"} USDT) is below the required minimum (${extra?.minimum ?? "?"} USDT).`
        : `Nominal transfer (${extra?.received ?? "?"} USDT) lebih kecil dari total minimum (${extra?.minimum ?? "?"} USDT).`;
    case "not_found":
      return en
        ? "Order ID not found in recent incoming USDT transfers yet. Make sure the transfer is completed in USDT and double-check the Order ID."
        : "Order ID belum ditemukan pada transfer USDT masuk. Pastikan transfer sudah selesai dalam mata uang USDT dan Order ID benar.";
    case "expired":
      return en ? "This top-up invoice has expired. Please create a new top-up." : "Tagihan top up sudah kedaluwarsa. Silakan buat tagihan baru.";
    case "manual_review":
      return en ? "Payment is under manual review. Contact support with your Order ID." : "Pembayaran sedang dalam pemeriksaan manual. Hubungi admin dengan Order ID kamu.";
    case "rate_limited":
      return en ? "Please wait a few seconds before checking again." : "Tunggu beberapa detik sebelum mengecek ulang.";
    default:
      return en ? "Verification service is temporarily unavailable. Try again shortly." : "Layanan verifikasi sedang sibuk. Coba lagi sebentar.";
  }
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  try {
    const refreshCode = req.nextUrl.searchParams.get("refresh")?.trim().toUpperCase();
    const rawAmountParam = req.nextUrl.searchParams.get("amount")?.trim();
    const parsedQueryAmount = rawAmountParam ? Number(rawAmountParam) : NaN;
    const hasExplicitAmount = Boolean(rawAmountParam && isValidWebTopupAmount(parsedQueryAmount));

    const bill = refreshCode
      ? await refreshWebWalletTopup(auth.db, auth.userId, refreshCode)
      : await getPendingWebWalletTopup(auth.db, auth.userId);

    const quoteAmount = hasExplicitAmount
      ? parsedQueryAmount
      : bill && isValidWebTopupAmount(bill.amount)
        ? bill.amount
        : 50_000;

    const [paymentMethods, recentTopups, activeSummary] = await Promise.all([
      listWebTopupPaymentCatalog(auth.db, quoteAmount),
      listRecentWebWalletTopups(auth.db, auth.userId, 15),
      listWalletTopupOptions(auth.db, quoteAmount),
    ]);

    const optionsByAmount: Record<string, TopupOptionsSummary> = {
      [String(quoteAmount)]: activeSummary,
    };

    const hasGateway = paymentMethods.some((m) => m.kind === "gateway");

    return jsonNoStore({
      ok: true,
      bill,
      recent_topups: recentTopups,
      quote_amount: quoteAmount,
      amounts: TOPUP_AMOUNTS,
      presets: WEB_TOPUP_PRESETS,
      limits: {
        min: TOPUP_MIN_AMOUNT,
        max: TOPUP_MAX_AMOUNT,
        step: TOPUP_STEP_AMOUNT,
      },
      payment_methods: paymentMethods,
      methods: {
        qris: isActiveQrisConfigured(),
        gateway: isSekalipayGatewayConfigured() && hasGateway,
        crypto: isNowpaymentsConfigured(),
        binance_pay: isBinancePayConfigured() && Boolean(activeSummary.binance_pay),
      },
      options_by_amount: optionsByAmount,
    });
  } catch {
    return jsonNoStore({ error: "wallet_unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = createSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          parsed.error.issues[0]?.message ?? "Permintaan top up tidak valid.",
          "Invalid top-up request. Amount must be Rp10,000–Rp10,000,000 (multiples of Rp1,000).",
        ),
      },
      400,
    );
  }

  const limited = await admitBuyerAuthAttempt(
    auth.db,
    "wallet-topup",
    auth.userId,
    MAX_TOPUP_ATTEMPTS,
    locale,
  );
  if (limited) return limited;

  try {
    const intent = parsed.data.intent ?? crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const bill = await getOrCreateWebWalletTopup(
      auth.db,
      auth.userId,
      parsed.data.amount,
      parsed.data.method as TopupMethod,
      intent,
      locale,
      { phone: parsed.data.phone },
    );
    const recentTopups = await listRecentWebWalletTopups(auth.db, auth.userId, 15).catch(() => []);
    return jsonNoStore({ ok: true, bill, recent_topups: recentTopups }, 201);
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_phone_required")) {
      return jsonNoStore(
        {
          error_code: "phone_required",
          error: pickBuyerCopy(
            locale,
            "Masukkan nomor HP / WhatsApp yang valid untuk membayar via Virtual Account atau E-Wallet.",
            "Enter a valid mobile / WhatsApp number to pay via Virtual Account or E-Wallet.",
          ),
        },
        400,
      );
    }
    if (msg.includes("wallet_method_unavailable")) {
      return jsonNoStore(
        {
          error_code: "payment_method_unavailable",
          error: pickBuyerCopy(
            locale,
            "Metode pembayaran ini sedang gangguan atau tidak tersedia untuk nominal ini. Silakan pilih metode lain.",
            "This payment method is currently unavailable for the selected amount. Please choose another method.",
          ),
        },
        503,
      );
    }
    if (msg.includes("payment_maintenance")) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Pembayaran sedang dalam pemeliharaan.",
            "Payments are temporarily under maintenance.",
          ),
        },
        503,
      );
    }
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Gagal membuat tagihan top up. Coba lagi sebentar.",
          "Could not create top-up invoice. Please try again shortly.",
        ),
      },
      503,
    );
  }
}

export async function PATCH(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  // Branch 1: Sekalipay gateway fee consent approval
  if (
    body.data &&
    typeof body.data === "object" &&
    !Array.isArray(body.data) &&
    (body.data as Record<string, unknown>).action === "confirm_gateway_fee"
  ) {
    const parsedConsent = confirmGatewayFeeSchema.safeParse(body.data);
    if (!parsedConsent.success) {
      return jsonNoStore(
        {
          ok: false,
          error: pickBuyerCopy(locale, "Data persetujuan biaya tidak valid.", "Invalid fee approval payload."),
        },
        400,
      );
    }
    try {
      const { ok, bill } = await confirmWebWalletTopupGatewayFee(
        auth.db,
        auth.userId,
        parsedConsent.data.code.toUpperCase(),
        parsedConsent.data.expected_final_total,
      );
      if (!ok || !bill) {
        return jsonNoStore(
          {
            ok: false,
            error: pickBuyerCopy(
              locale,
              "Total pembayaran berubah atau persetujuan tidak tersedia. Periksa status terbaru.",
              "Final total changed or approval is no longer available. Refresh status and try again.",
            ),
            bill,
          },
          409,
        );
      }
      return jsonNoStore({ ok: true, bill }, 200);
    } catch {
      return jsonNoStore({ ok: false, error: "wallet_unavailable" }, 503);
    }
  }

  // Branch 2: Binance Pay Order ID verification
  const parsed = verifyBinanceSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        ok: false,
        status: "invalid_order_id",
        error: pickBuyerCopy(
          locale,
          "Kode tagihan dan Order ID Binance wajib diisi.",
          "Invoice code and Binance Order ID are required.",
        ),
      },
      400,
    );
  }

  const limited = await admitBuyerAuthAttempt(
    auth.db,
    "wallet-topup-verify",
    auth.userId,
    MAX_VERIFY_ATTEMPTS,
    locale,
  );
  if (limited) return limited;

  try {
    const { result, bill } = await verifyWebWalletTopupBinanceOrderId(
      auth.db,
      auth.userId,
      parsed.data.code.toUpperCase(),
      parsed.data.binance_order_id,
    );
    const msg = binanceVerifyMessage(
      result.status,
      locale,
      result.ok ? undefined : { received: result.received, minimum: result.minimum },
    );
    if (result.ok) {
      const recentTopups = await listRecentWebWalletTopups(auth.db, auth.userId, 15).catch(() => []);
      return jsonNoStore({ ok: true, status: result.status, message: msg, bill, recent_topups: recentTopups }, 200);
    }
    const httpStatus =
      result.status === "invalid_order_id" ? 400
      : result.status === "rate_limited" ? 429
      : result.status === "unavailable" ? 503
      : result.status === "already_used" || result.status === "expired" || result.status === "underpaid" || result.status === "manual_review" ? 409
      : 404;
    return jsonNoStore({ ok: false, status: result.status, error: msg, bill }, httpStatus);
  } catch {
    return jsonNoStore({ ok: false, error: "wallet_unavailable" }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 1_024);
  if (!body.ok) return body.response;

  const parsed = cancelSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Kode tagihan tidak valid.",
          "Invalid invoice code.",
        ),
      },
      400,
    );
  }

  try {
    const cancelled = await cancelWebWalletTopup(auth.db, auth.userId, parsed.data.code);
    if (!cancelled) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Tagihan tidak dapat dibatalkan.",
            "This invoice cannot be cancelled.",
          ),
        },
        409,
      );
    }
    const recentTopups = await listRecentWebWalletTopups(auth.db, auth.userId, 15).catch(() => []);
    return jsonNoStore({ ok: true, recent_topups: recentTopups });
  } catch {
    return jsonNoStore({ error: "wallet_unavailable" }, 503);
  }
}
