import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";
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

const MAX_TOPUP_ATTEMPTS = 5;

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
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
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
      parsed.data.method,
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
