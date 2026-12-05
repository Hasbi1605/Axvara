// POST /api/payments/binance-pay/verify — Verifikasi instan pembayaran Binance Pay via Order ID / Transaction ID.
// Mendukung pesanan web Market (AXV-*), Games (AXG-*), dan Pedia (AXP-*) dengan bukti kepemilikan
// yang sama persis dengan endpoint status/cancel masing-masing (tanpa login).
// Top-up Wallet web diverifikasi lewat POST/PATCH /api/account/wallet/topup (sesi Clerk).
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { queryFirst } from "@/lib/db";
import { readJsonBody } from "@/lib/http-body";
import { checkRateLimit } from "@/lib/rateLimit";
import { buyerOrderAccessMatches, newOrderAccessFailure, requiresOrderAccessCode, verifyBuyerAccessSession } from "@/lib/order-access";
import { verifyBinancePayByOrderId } from "@/lib/payments/binance-pay";
import { buildBinancePayPaymentView } from "@/lib/payments/payment-view";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const ORDER_CODE_RE = /^AX[VGP]-\d{8}-[A-Z0-9]{8}$/;

const schema = z.object({
  code: z.string().trim().min(1).max(32),
  binance_order_id: z.string().trim().min(8).max(64),
  contact: z.string().trim().max(254).optional(),
  wa: z.string().trim().max(254).optional(),
  access_code: z.string().trim().max(100).optional(),
});

function messageFor(status: string, locale: "id" | "en", extra?: { received?: string; minimum?: string }): string {
  const en = locale === "en";
  switch (status) {
    case "paid":
    case "already_paid":
      return en ? "Payment verified! Your order is now being processed." : "Pembayaran terverifikasi! Pesananmu sedang diproses.";
    case "invalid_order_id":
      return en ? "Invalid Binance Order ID format. Copy the Order ID from your Binance Pay receipt." : "Format Order ID Binance tidak valid. Salin Order ID dari struk transfer Binance Pay.";
    case "already_used":
      return en ? "This Binance Order ID has already been used for another order." : "Order ID Binance ini sudah pernah dipakai untuk pesanan lain.";
    case "underpaid":
      return en
        ? `Transfer amount (${extra?.received ?? "?"} USDT) is below the required minimum (${extra?.minimum ?? "?"} USDT). Contact support for assistance.`
        : `Nominal transfer (${extra?.received ?? "?"} USDT) lebih kecil dari total minimum (${extra?.minimum ?? "?"} USDT). Hubungi admin bila perlu bantuan.`;
    case "not_found":
      return en
        ? "Order ID not found in recent incoming USDT transfers yet. Ensure the transfer is completed in USDT and double-check the Order ID."
        : "Order ID belum ditemukan pada transfer USDT masuk. Pastikan transfer sudah selesai dalam mata uang USDT dan Order ID benar.";
    case "expired":
      return en ? "This order has expired. Do not send funds; please create a new order." : "Pesanan sudah kedaluwarsa. Jangan kirim ulang dana; silakan buat pesanan baru.";
    case "manual_review":
      return en ? "Payment is under manual review. Please contact support with your Order ID." : "Pembayaran sedang dalam pemeriksaan manual. Hubungi admin dengan Order ID kamu.";
    case "rate_limited":
      return en ? "Please wait a few seconds before checking again." : "Tunggu beberapa detik sebelum mengecek ulang.";
    default:
      return en ? "Verification service is temporarily unavailable. Please try again shortly." : "Layanan verifikasi sedang sibuk. Coba lagi sebentar.";
  }
}

export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!checkRateLimit(req, "orders:lookup")) {
    return NextResponse.json(
      { ok: false, status: "rate_limited", error: "Terlalu sering, coba lagi 1 menit." },
      { status: 429, headers: { ...headers, "Retry-After": "60" } },
    );
  }
  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, status: "invalid_order_id", error: "Kode pesanan dan Order ID Binance wajib diisi." },
      { status: 400, headers },
    );
  }
  const code = parsed.data.code.trim().toUpperCase();
  if (!ORDER_CODE_RE.test(code)) {
    return NextResponse.json({ ok: false, status: "order_not_found", error: "Kode pesanan tidak valid." }, { status: 400, headers });
  }
  const contactRaw = (
    parsed.data.access_code ??
    parsed.data.contact ??
    parsed.data.wa ??
    req.headers.get("x-order-access-code") ??
    req.headers.get("x-order-contact") ??
    ""
  ).trim();
  const sessionToken = req.headers.get("x-buyer-access-session") || "";
  if (!contactRaw && !sessionToken) {
    return NextResponse.json({ ok: false, status: "order_not_found", error: "Bukti akses pesanan diperlukan." }, { status: 401, headers });
  }

  const order = (await queryFirst(
    `SELECT o.code, o.quote_id, o.order_kind, o.locale, o.status, o.payment_status, o.customer_wa, o.customer_email,
            o.buyer_access_version, o.buyer_access_format
     FROM orders o WHERE o.code=?`,
    code,
  )) as Record<string, unknown> | undefined;

  const denied = () => NextResponse.json({ ok: false, status: "order_not_found", error: "Pesanan tidak ditemukan atau bukti akses tidak cocok." }, { status: 404, headers });
  if (!order || String(order.order_kind || "apps") === "wallet_topup") return denied();

  const failure = await newOrderAccessFailure(req, order, contactRaw, { allowStatusSession: true });
  if (failure) return failure;
  if (!requiresOrderAccessCode(order)) {
    const sessionOk = sessionToken ? await verifyBuyerAccessSession(sessionToken, order) : false;
    if (!sessionOk && !(await buyerOrderAccessMatches(contactRaw, order))) return denied();
  }

  const locale: "id" | "en" = order.locale === "en" ? "en" : "id";
  const result = await verifyBinancePayByOrderId(code, parsed.data.binance_order_id);
  const payment = await buildBinancePayPaymentView(code).catch(() => null);
  const msg = messageFor(result.status, locale, result.ok ? undefined : { received: result.received, minimum: result.minimum });

  if (result.ok) {
    return NextResponse.json({ ok: true, status: result.status, message: msg, payment }, { status: 200, headers });
  }
  const httpStatus =
    result.status === "invalid_order_id" ? 400
    : result.status === "rate_limited" ? 429
    : result.status === "unavailable" ? 503
    : result.status === "already_used" || result.status === "expired" || result.status === "underpaid" || result.status === "manual_review" ? 409
    : 404;
  return NextResponse.json(
    { ok: false, status: result.status, error: msg, payment },
    { status: httpStatus, headers },
  );
}
