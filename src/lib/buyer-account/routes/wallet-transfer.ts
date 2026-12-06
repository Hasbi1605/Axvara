import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";
import { walletPostingStatements } from "@/lib/wallet";
import { readBuyerWallet } from "@/lib/wallet/link";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  amount: z.coerce.number().int().min(1_000).max(100_000_000),
  pin: z.string().regex(/^\d{6}$/).optional(),
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9:_-]{8,80}$/).optional(),
});

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) return jsonNoStore({ error: "wallet_unavailable" }, 503);

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Nominal pemindahan minimal Rp1.000.",
          "Minimum transfer amount is Rp1,000.",
        ),
      },
      400,
    );
  }

  if (auth.user.pin_hash) {
    const limited = await admitBuyerAuthAttempt(
      auth.db,
      "pin-verify",
      auth.userId,
      MAX_PIN_FAILURES,
      locale,
    );
    if (limited) return limited;
    const pinCheck = await auth.store.verifyPin({ user: auth.user, pin: parsed.data.pin });
    if (!pinCheck.ok) {
      const status = pinCheck.reason === "locked" ? 429 : pinCheck.reason === "invalid_pin" ? 401 : 400;
      return jsonNoStore({ ok: false, reason: pinCheck.reason }, status);
    }
    await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  }

  const keyBase = parsed.data.idempotencyKey ?? crypto.randomUUID().replace(/-/g, "");
  const ref = `TRF-${keyBase.slice(0, 12).toUpperCase()}`;
  const identity = { kind: "buyer" as const, id: auth.userId };
  const debitKey = `wallet:transfer:${auth.userId}:${keyBase}:debit`;
  const creditKey = `wallet:transfer:${auth.userId}:${keyBase}:credit`;
  const d1 = auth.db.d1;

  try {
    const debitStmts = walletPostingStatements(d1, "debit", {
      identity,
      wallet: "affiliate",
      amount: parsed.data.amount,
      reason: "affiliate_transfer",
      reference: ref,
      idempotencyKey: debitKey,
    });
    const creditStmts = walletPostingStatements(d1, "credit", {
      identity,
      wallet: "shopping",
      amount: parsed.data.amount,
      reason: "affiliate_transfer",
      reference: ref,
      idempotencyKey: creditKey,
    });
    // Single atomic D1 batch: insufficient Affiliate balance aborts both legs.
    await d1.batch([...debitStmts, ...creditStmts]);
    const wallet = await readBuyerWallet(auth.db, auth.userId);
    return jsonNoStore({ ok: true, reference: ref, wallet });
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_insufficient_funds")) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Saldo Affiliate tidak mencukupi.",
            "Insufficient Affiliate Balance.",
          ),
          reason: "insufficient_funds",
        },
        409,
      );
    }
    if (msg.includes("wallet_duplicate_key")) {
      const existing = await auth.db.queryFirst(
        `SELECT l.amount, l.reference, a.buyer_id
         FROM wallet_ledger l
         JOIN wallet_accounts a ON a.id = l.wallet_account_id
         WHERE l.idempotency_key = ?`,
        debitKey,
      );
      if (
        !existing ||
        String(existing.buyer_id ?? "") !== auth.userId ||
        Math.abs(Number(existing.amount ?? 0)) !== parsed.data.amount
      ) {
        return jsonNoStore(
          {
            ok: false,
            error: pickBuyerCopy(
              locale,
              "Kunci idempotensi sudah dipakai dengan nominal berbeda.",
              "Idempotency key was already used with a different amount.",
            ),
            reason: "idempotency_conflict",
          },
          409,
        );
      }
      const wallet = await readBuyerWallet(auth.db, auth.userId).catch(() => null);
      return jsonNoStore({
        ok: true,
        replayed: true,
        reference: existing.reference ? String(existing.reference) : ref,
        wallet,
      });
    }
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Pemindahan saldo gagal. Coba lagi sebentar.",
          "Balance transfer failed. Please try again shortly.",
        ),
      },
      503,
    );
  }
}
