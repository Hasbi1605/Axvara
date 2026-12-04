import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import { buyerOrderAccessMatches } from "@/lib/order-access";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().trim().min(10).max(32),
  accessCode: z.string().trim().max(32).optional(),
});

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) return jsonNoStore({ error: "Layanan belum tersedia." }, 503);

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: "Format kode pesanan tidak valid." }, 400);
  }

  const code = parsed.data.code.toUpperCase();
  if (!/^(?:AXV|AXG|AXP)-\d{8}-[A-Z0-9]{8}$/.test(code)) {
    return jsonNoStore({ error: "Format kode pesanan tidak valid." }, 400);
  }

  const order = await auth.db.queryFirst(
    `SELECT code, order_kind, customer_email, buyer_user_id, buyer_access_version, buyer_access_format
     FROM orders WHERE code=?`,
    code,
  );
  if (!order || String(order.order_kind || "apps") === "wallet_topup") {
    return jsonNoStore({ error: "Pesanan tidak ditemukan atau tidak cocok dengan akun Anda." }, 404);
  }
  if (order.buyer_user_id && String(order.buyer_user_id) !== auth.userId) {
    return jsonNoStore({ error: "Pesanan sudah tertaut ke akun lain." }, 409);
  }
  if (String(order.buyer_user_id || "") === auth.userId) {
    return jsonNoStore({ ok: true, code, alreadyClaimed: true });
  }

  const orderEmail = typeof order.customer_email === "string" ? order.customer_email.trim().toLowerCase() : "";
  const buyerEmail = auth.user.email.trim().toLowerCase();
  const emailVerifiedMatch =
    Boolean(orderEmail) &&
    Boolean(buyerEmail) &&
    !buyerEmail.endsWith(".invalid") &&
    orderEmail === buyerEmail;

  let pinMatch = false;
  if (parsed.data.accessCode && Number(order.buyer_access_version ?? 0) > 0) {
    pinMatch = await buyerOrderAccessMatches(parsed.data.accessCode, order).catch(() => false);
  }

  if (!emailVerifiedMatch && !pinMatch) {
    return jsonNoStore(
      { error: "Pesanan tidak cocok. Pastikan email checkout sama dengan email akun atau masukkan kode akses pesanan." },
      403,
    );
  }

  const res = await auth.db.execRun(
    `UPDATE orders SET buyer_user_id=?, updated_at=datetime('now')
     WHERE code=? AND buyer_user_id IS NULL AND COALESCE(order_kind,'apps')!='wallet_topup'`,
    auth.userId,
    code,
  );
  if (!res.changes) {
    return jsonNoStore({ error: "Pesanan tidak dapat ditautkan." }, 409);
  }

  return jsonNoStore({ ok: true, code });
}
