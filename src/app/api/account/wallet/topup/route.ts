import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import { requestLocale } from "@/lib/i18n/server-locale";
import { isActiveQrisConfigured } from "@/lib/payments/qris";
import { isNowpaymentsConfigured } from "@/lib/payments/rails";
import {
  cancelWebWalletTopup,
  getOrCreateWebWalletTopup,
  getPendingWebWalletTopup,
  refreshWebWalletTopup,
  TOPUP_AMOUNTS,
} from "@/lib/wallet/topups";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  amount: z.coerce.number().int().refine((n) => TOPUP_AMOUNTS.includes(n), "Nominal top up tidak valid."),
  method: z.enum(["qris", "crypto"]),
  intent: z.string().regex(/^[a-f0-9]{16}$/).optional(),
});

const cancelSchema = z.object({
  code: z.string().regex(/^AXV-\d{8}-[A-F0-9]{8}$/),
});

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
    return jsonNoStore({
      ok: true,
      bill,
      amounts: TOPUP_AMOUNTS,
      methods: {
        qris: isActiveQrisConfigured(),
        crypto: isNowpaymentsConfigured(),
      },
    });
  } catch {
    return jsonNoStore({ error: "wallet_unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = createSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Permintaan top up tidak valid." }, 400);
  }

  try {
    const intent = parsed.data.intent ?? crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const locale = await requestLocale();
    const bill = await getOrCreateWebWalletTopup(
      auth.db,
      auth.userId,
      parsed.data.amount,
      parsed.data.method,
      intent,
      locale,
    );
    return jsonNoStore({ ok: true, bill }, 201);
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_method_unavailable")) {
      return jsonNoStore({ error: "Metode pembayaran sedang tidak tersedia untuk nominal ini." }, 503);
    }
    if (msg.includes("payment_maintenance")) {
      return jsonNoStore({ error: "Pembayaran sedang dalam pemeliharaan." }, 503);
    }
    return jsonNoStore({ error: "Gagal membuat tagihan top up. Coba lagi sebentar." }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 1_024);
  if (!body.ok) return body.response;

  const parsed = cancelSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: "Kode tagihan tidak valid." }, 400);
  }

  try {
    const cancelled = await cancelWebWalletTopup(auth.db, auth.userId, parsed.data.code);
    if (!cancelled) {
      return jsonNoStore({ error: "Tagihan tidak dapat dibatalkan." }, 409);
    }
    return jsonNoStore({ ok: true });
  } catch {
    return jsonNoStore({ error: "wallet_unavailable" }, 503);
  }
}
