// POST /api/pedia/orders/[code]/cancel — Batal mandiri pembeli Pedia.
// Pola `POST /api/orders/[code]/cancel` Market: kode + kontak checkout (pola
// refill/lookup), hanya order pending yang belum dibayar, CAS atomik lewat
// `transitionPendingOrder` (kalah balapan vs pembayaran = 409). Item Pedia
// ditutup oleh `expirePediaCheckouts` yang sudah menangani status `dibatalkan`.
// Invoice QRIS di provider tidak dibatalkan; pembayaran terlambat tetap masuk
// Rekonsiliasi. Slot checkout anti-abuse tidak dikembalikan.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { checkRateLimit } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { transitionPendingOrder, OrderTransitionError } from "@/lib/db";
import { buyerOrderAccessMatches, requiresOrderAccessCode, newOrderAccessFailure } from "@/lib/order-access";
import { pediaApiLocale, pick } from "@/lib/pedia/api-locale";
import { expirePediaCheckouts } from "@/lib/pedia/expire";
import { cancelGuardForBinancePayRow, cancelGuardForNowpaymentsRow } from "@/lib/payments/payment-view";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  contact: z.string().trim().max(254).optional(),
  access_code: z.string().trim().max(100).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const locale = pediaApiLocale(request);
  if (!checkRateLimit(request, "pedia:cancel")) {
    return NextResponse.json({ error: pick(locale, "Terlalu sering, coba lagi 1 menit.", "Too many requests, try again in 1 minute.") }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const { code } = await params;
  const clean = String(code || "").trim().toUpperCase();
  if (!/^AXP-\d{8}-[A-Z0-9]{8}$/.test(clean)) return NextResponse.json({ error: pick(locale, "Kode pesanan tidak valid", "Invalid order code") }, { status: 400 });
  const body = await readJsonBody(request, 8_000);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.data);
  const contact = parsed.success ? (parsed.data.access_code ?? parsed.data.contact ?? "").trim() : "";
  if (!contact) return NextResponse.json({ error: pick(locale, "No. WA atau email checkout wajib diisi.", "WhatsApp number or checkout email is required.") }, { status: 400 });
  const db = createDatabaseAccess();
  const order = await db.queryFirst(
    `SELECT o.*, pt.provider AS payment_provider, pt.last_error AS payment_last_error,
            pt.provider_payment_id, pt.provider_status_text, pt.actually_paid_text, pt.pay_amount_text, pt.paid_at AS transaction_paid_at
       FROM orders o
       LEFT JOIN payment_transactions pt ON pt.order_code=o.code
      WHERE o.code=? AND COALESCE(o.order_kind,'apps')='pedia'`,
    clean,
  ).catch(() => null);
  const notFound = () => NextResponse.json({ error: pick(locale, "Pesanan tidak ditemukan atau kontak tidak cocok.", "Order not found or the contact does not match.") }, { status: 404 });
  if (!order) return notFound();
  const failure = await newOrderAccessFailure(request, order, contact);
  if (failure) return failure;
  if (!requiresOrderAccessCode(order) && !(await buyerOrderAccessMatches(contact, order))) return notFound();
  if (String(order.status) !== "pending") {
    return NextResponse.json({ error: pick(locale, `Pesanan sudah ${String(order.status)}, tidak bisa dibatalkan.`, `The order is already ${String(order.status)} and cannot be canceled.`) }, { status: 409 });
  }
  // Fail-closed untuk pembayaran crypto/gateway yang sedang diproses atau direview manual.
  if (order.payment_provider === "nowpayments") {
    const blocked = cancelGuardForNowpaymentsRow({
      provider: order.payment_provider,
      last_error: order.payment_last_error,
      provider_status_text: order.provider_status_text,
      actually_paid_text: order.actually_paid_text,
      pay_amount_text: order.pay_amount_text,
    });
    if (blocked.cancelBlocked) {
      return NextResponse.json(
        { error: pick(locale, blocked.reason || "Pembayaran crypto sedang diproses/diperiksa manual. Pembatalan mandiri tidak tersedia — hubungi admin bila dana belum terkirim.", "Payment is already detected or awaiting verification and cannot be canceled manually.") },
        { status: 409 },
      );
    }
  }
  if (order.payment_provider === "binance_pay") {
    const blocked = cancelGuardForBinancePayRow({
      provider: order.payment_provider,
      provider_payment_id: order.provider_payment_id,
      last_error: order.payment_last_error,
      paid_at: order.transaction_paid_at,
    });
    if (blocked.cancelBlocked) {
      return NextResponse.json(
        { error: pick(locale, blocked.reason || "Pembayaran Binance Pay sedang diproses/diperiksa manual.", "Payment is already detected or awaiting verification and cannot be canceled manually.") },
        { status: 409 },
      );
    }
  }
  if (order.payment_provider === "sekalipay_gateway"
    && (order.payment_last_error || order.transaction_paid_at || ["paid", "completed"].includes(String(order.provider_status_text ?? "")))) {
    return NextResponse.json({ error: pick(locale, "Pembayaran sedang diverifikasi dan tidak dapat dibatalkan.", "Payment is being verified and cannot be canceled.") }, { status: 409 });
  }
  let items: unknown;
  try { items = JSON.parse(String(order.items || "[]")); } catch {
    return NextResponse.json({ error: pick(locale, "Snapshot item pesanan rusak; status tidak diubah.", "The order item snapshot is corrupted; status was not changed.") }, { status: 500 });
  }
  if (!Array.isArray(items)) {
    return NextResponse.json({ error: pick(locale, "Snapshot item pesanan rusak; status tidak diubah.", "The order item snapshot is corrupted; status was not changed.") }, { status: 500 });
  }
  try {
    // Pedia tidak pernah mereservasi stok Market: `orders.items[].product_id` adalah
    // id pedia_products yang bisa bertabrakan angka dengan products.id, jadi restock
    // daftar item SELALU dikosongkan (transisi/guard status tetap sama).
    await transitionPendingOrder(clean, "dibatalkan", "buyer_cancel", []);
    // H-19: tutup `pedia_order_items` untuk kode ini seketika agar pembeli
    // bisa langsung pesan ulang target yang sama tanpa menunggu cron (409).
    await expirePediaCheckouts(db, clean).catch(() => {});
  } catch (error) {
    if (error instanceof OrderTransitionError) {
      return NextResponse.json({ error: pick(locale, "Pesanan tidak dapat dibatalkan — statusnya sudah berubah (mungkin baru saja dibayar).", "The order cannot be canceled — its status already changed (it may have just been paid).") }, { status: 409 });
    }
    console.error("POST /api/pedia/orders/[code]/cancel transition failed:", error);
    return NextResponse.json({ error: pick(locale, "Pembatalan gagal. Coba lagi.", "Cancellation failed. Try again.") }, { status: 500 });
  }
  return NextResponse.json({ ok: true, code: clean, status: "dibatalkan" }, { headers: { "Cache-Control": "private, no-store" } });
}
