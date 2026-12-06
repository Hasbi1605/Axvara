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
import { isBinancePayConfigured, isNowpaymentsConfigured } from "@/lib/payments/rails";
import {
  cancelWebWalletTopup,
  getOrCreateWebWalletTopup,
  getPendingWebWalletTopup,
  listWalletTopupOptions,
  refreshWebWalletTopup,
  TOPUP_AMOUNTS,
  TOPUP_CRYPTO_METHODS,
  verifyWebWalletTopupBinanceOrderId,
  type TopupMethod,
  type TopupOptionsSummary,
} from "@/lib/wallet/topups";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const MAX_TOPUP_ATTEMPTS = 5;
const MAX_VERIFY_ATTEMPTS = 12;

const ALLOWED_METHODS = ["qris", "crypto", "binance_pay", ...TOPUP_CRYPTO_METHODS] as const;

const createSchema = z.object({
  amount: z.coerce.number().int().refine((n) => TOPUP_AMOUNTS.includes(n), "Nominal top up tidak valid."),
  method: z.enum(ALLOWED_METHODS),
  intent: z.string().regex(/^[a-f0-9]{16}$/).optional(),
});

const verifyBinanceSchema = z.object({
  code: z.string().trim().regex(/^AXV-\d{8}-[A-F0-9]{8}$/),
  binance_order_id: z.string().trim().min(8).max(64),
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
    const bill = refreshCode
      ? await refreshWebWalletTopup(auth.db, auth.userId, refreshCode)
      : await getPendingWebWalletTopup(auth.db, auth.userId);
    const optionsByAmount: Record<string, TopupOptionsSummary> = {};
    for (const amt of TOPUP_AMOUNTS) {
      optionsByAmount[String(amt)] = await listWalletTopupOptions(auth.db, amt);
    }
    const defaultOpts = optionsByAmount[String(50_000)] ?? optionsByAmount[String(TOPUP_AMOUNTS[0])];
    return jsonNoStore({
      ok: true,
      bill,
      amounts: TOPUP_AMOUNTS,
      methods: {
        qris: isActiveQrisConfigured(),
        crypto: isNowpaymentsConfigured(),
        binance_pay: isBinancePayConfigured() && Boolean(defaultOpts?.binance_pay),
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
          "Invalid top-up request.",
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
    );
    return jsonNoStore({ ok: true, bill }, 201);
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_method_unavailable")) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Metode pembayaran sedang tidak tersedia untuk nominal ini.",
            "This payment method is currently unavailable for the selected amount.",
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
      return jsonNoStore({ ok: true, status: result.status, message: msg, bill }, 200);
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
    return jsonNoStore({ ok: true });
  } catch {
    return jsonNoStore({ error: "wallet_unavailable" }, 503);
  }
}
