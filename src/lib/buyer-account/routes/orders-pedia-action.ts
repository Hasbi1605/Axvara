import type { NextRequest } from "next/server";
import { z } from "zod";
import { guardBuyerAccountApi, jsonNoStore, pickBuyerCopy, requireActiveClerkBuyerId } from "@/lib/buyer-account/http";
import { readJsonBody } from "@/lib/http-body";
import { executePediaOrderCancel, isPediaOrderOwnedByBuyer } from "@/lib/pedia/cancel-action";
import { executePediaRefill } from "@/lib/pedia/refill-action";
import { checkRateLimit } from "@/lib/rateLimit";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().trim().regex(/^AXP-\d{8}-[A-Z0-9]{8}$/i, "Format kode pesanan Pedia tidak valid."),
  action: z.enum(["refill", "cancel"]),
  locale: z.enum(["id", "en"]).optional(),
});

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (!auth.db.d1) {
    return jsonNoStore({ error: "database_unavailable" }, 503);
  }

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? "Payload tidak valid." },
      400,
    );
  }

  const locale = parsed.data.locale === "en" ? "en" : "id";
  const scope = parsed.data.action === "refill" ? "pedia:refill" : "pedia:cancel";
  if (!checkRateLimit(req, scope)) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Terlalu sering, coba lagi 1 menit.",
          "Too many requests, try again in 1 minute.",
        ),
      },
      429,
    );
  }

  const clean = parsed.data.code.toUpperCase();
  const orderRow = await auth.db
    .queryFirst(
      `SELECT o.code, o.buyer_user_id, o.sales_channel, o.telegram_user_id
         FROM orders o
        WHERE o.code = ? AND COALESCE(o.order_kind, 'apps') = 'pedia'
        LIMIT 1`,
      clean,
    )
    .catch(() => null);

  if (!orderRow || !(await isPediaOrderOwnedByBuyer(auth.db, orderRow, auth.userId))) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Pesanan Pedia tidak ditemukan di akun Anda. Tautkan pesanan tamu terlebih dahulu bila belum terhubung.",
          "Pedia order not found on your account. Link the guest order first if needed.",
        ),
      },
      404,
    );
  }

  if (parsed.data.action === "refill") {
    const res = await executePediaRefill(auth.db, clean, locale);
    if (!res.ok) {
      return jsonNoStore(
        { error: res.error, ...(res.reason ? { reason: res.reason } : {}) },
        res.status,
      );
    }
    return jsonNoStore({ ok: true, action: "refill", code: clean, mode: res.mode, message: res.message });
  }

  const res = await executePediaOrderCancel(auth.db, clean, locale, { actor: "member" });
  if (!res.ok) {
    return jsonNoStore(
      { error: res.error, reason: res.reason },
      res.status,
    );
  }
  return jsonNoStore({
    ok: true,
    action: "cancel",
    code: clean,
    mode: res.mode,
    status: res.status,
    refundedAmount: res.refundedAmount,
    message: res.message,
  });
}
