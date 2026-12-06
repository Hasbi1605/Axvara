// POST /api/pedia/orders/[code]/cancel — Batal mandiri pembeli Pedia.
// Tamu: wajib kode + kontak checkout, hanya untuk order pending.
// Member terautentikasi pemilik order: juga mendukung pembatalan 1-klik
// pada pesanan lunas (queued pre-submit auto-refund, atau submitted/in_progress
// bila layanan mendukung api_cancel=1) tanpa perlu input kontak ulang.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getOptionalClerkBuyerId, requireActiveClerkBuyerId } from "@/lib/buyer-account/http";
import { readJsonBody } from "@/lib/http-body";
import { checkRateLimit } from "@/lib/rateLimit";
import { createDatabaseAccess } from "@/lib/db-access";
import { buyerOrderAccessMatches, requiresOrderAccessCode, newOrderAccessFailure } from "@/lib/order-access";
import { pediaApiLocale, pick } from "@/lib/pedia/api-locale";
import { executePediaOrderCancel, isPediaOrderOwnedByBuyer } from "@/lib/pedia/cancel-action";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  contact: z.string().trim().max(254).optional(),
  access_code: z.string().trim().max(100).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const locale = pediaApiLocale(request);
  if (!checkRateLimit(request, "pedia:cancel")) {
    return NextResponse.json(
      { error: pick(locale, "Terlalu sering, coba lagi 1 menit.", "Too many requests, try again in 1 minute.") },
      { status: 429, headers: { "Retry-After": "60" } },
    );
  }
  const { code } = await params;
  const clean = String(code || "").trim().toUpperCase();
  if (!/^AXP-\d{8}-[A-Z0-9]{8}$/.test(clean)) {
    return NextResponse.json({ error: pick(locale, "Kode pesanan tidak valid", "Invalid order code") }, { status: 400 });
  }
  const body = await readJsonBody(request, 8_000);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.data);
  const contact = parsed.success ? (parsed.data.access_code ?? parsed.data.contact ?? "").trim() : "";

  const clerkBuyerId = await getOptionalClerkBuyerId(request).catch(() => null);
  if (!contact && !clerkBuyerId) {
    return NextResponse.json(
      { error: pick(locale, "No. WA atau email checkout wajib diisi.", "WhatsApp number or checkout email is required.") },
      { status: 400 },
    );
  }

  const db = createDatabaseAccess();
  const order = await db
    .queryFirst(
      `SELECT o.* FROM orders o WHERE o.code=? AND COALESCE(o.order_kind,'apps')='pedia'`,
      clean,
    )
    .catch(() => null);
  const notFound = () =>
    NextResponse.json(
      { error: pick(locale, "Pesanan tidak ditemukan atau kontak tidak cocok.", "Order not found or the contact does not match.") },
      { status: 404 },
    );
  if (!order) return notFound();

  const isOwner = Boolean(clerkBuyerId && (await isPediaOrderOwnedByBuyer(db, order, clerkBuyerId)));
  if (isOwner) {
    const activeAuth = await requireActiveClerkBuyerId(request);
    if (!activeAuth.ok) return activeAuth.response;

    const res = await executePediaOrderCancel(db, clean, locale, { actor: "member" });
    if (!res.ok) {
      return NextResponse.json({ error: res.error, reason: res.reason }, { status: res.status });
    }
    if (res.mode === "pending") {
      return NextResponse.json(
        { ok: true, code: clean, status: "dibatalkan" },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return NextResponse.json(
      {
        ok: true,
        code: clean,
        mode: res.mode,
        status: res.status,
        refundedAmount: res.refundedAmount,
        message: res.message,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  if (!contact) {
    return NextResponse.json(
      { error: pick(locale, "No. WA atau email checkout wajib diisi.", "WhatsApp number or checkout email is required.") },
      { status: 400 },
    );
  }
  const failure = await newOrderAccessFailure(request, order, contact);
  if (failure) return failure;
  if (!requiresOrderAccessCode(order) && !(await buyerOrderAccessMatches(contact, order))) return notFound();

  if (String(order.status) !== "pending") {
    return NextResponse.json(
      {
        error: pick(
          locale,
          `Pesanan sudah ${String(order.status)}, tidak bisa dibatalkan tanpa login pemilik akun.`,
          `The order is already ${String(order.status)} and requires the owning member account to request cancellation.`,
        ),
      },
      { status: 409 },
    );
  }

  const res = await executePediaOrderCancel(db, clean, locale, { actor: "member" });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(
    { ok: true, code: clean, status: "dibatalkan" },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
