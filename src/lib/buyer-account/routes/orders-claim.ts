import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import {
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
} from "@/lib/buyer-account/http";
import { buyerOrderAccessMatches } from "@/lib/order-access";
import { buyerContactMatches, emailMatches, isValidWaNumber } from "@/lib/order-contact";
import { admitBuyerPin, releaseSuccessfulBuyerPin } from "@/lib/orders/pin-attempts";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().trim().min(10).max(32),
  accessCode: z.string().trim().max(32).optional(),
  contact: z.string().trim().max(254).optional(),
});

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Layanan belum tersedia.",
          "Service is temporarily unavailable.",
        ),
      },
      503,
    );
  }

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Format kode pesanan tidak valid.",
          "Invalid order code format.",
        ),
      },
      400,
    );
  }

  const code = parsed.data.code.toUpperCase();
  if (!/^(?:AXV|AXG|AXP)-\d{8}-[A-Z0-9]{8}$/.test(code)) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Format kode pesanan tidak valid.",
          "Invalid order code format.",
        ),
      },
      400,
    );
  }

  const claimDenied = () =>
    jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Pesanan tidak ditemukan atau tidak cocok dengan akun Anda.",
          "Order not found or does not match your account.",
        ),
      },
      404,
    );

  const order = await auth.db.queryFirst(
    `SELECT code, order_kind, customer_email, customer_wa, telegram_user_id,
            buyer_user_id, buyer_access_version, buyer_access_format
     FROM orders WHERE code=?`,
    code,
  );
  if (!order || String(order.order_kind || "apps") === "wallet_topup") {
    return claimDenied();
  }
  if (String(order.buyer_user_id || "") === auth.userId) {
    return jsonNoStore({ ok: true, code, alreadyClaimed: true });
  }
  if (order.buyer_user_id && String(order.buyer_user_id) !== auth.userId) {
    return claimDenied();
  }

  const walletLink = await auth.db.queryFirst(
    `SELECT wa.telegram_user_id
     FROM wallet_accounts wa
     JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
     WHERE wa.buyer_id = ? AND wa.telegram_user_id IS NOT NULL`,
    auth.userId,
  );
  const linkedTgId = walletLink?.telegram_user_id
    ? String(walletLink.telegram_user_id).trim()
    : "";
  const orderTgId =
    order.telegram_user_id != null ? String(order.telegram_user_id).trim() : "";

  if (orderTgId) {
    const otherLinkedOwner = await auth.db.queryFirst(
      `SELECT wa.buyer_id
       FROM wallet_accounts wa
       JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
       WHERE wa.telegram_user_id = ? AND wa.buyer_id IS NOT NULL AND wa.buyer_id != ?`,
      orderTgId,
      auth.userId,
    );
    if (otherLinkedOwner) {
      return claimDenied();
    }
  }

  const buyerEmail = auth.user.email.trim().toLowerCase();
  const hasVerifiedBuyerEmail =
    Boolean(buyerEmail) && !buyerEmail.endsWith(".invalid");
  const tgSafeForAutoClaim = !orderTgId || (Boolean(linkedTgId) && orderTgId === linkedTgId);

  const emailVerifiedMatch =
    hasVerifiedBuyerEmail &&
    tgSafeForAutoClaim &&
    emailMatches(buyerEmail, order.customer_email);

  let manualClaimVerified = false;
  if (!emailVerifiedMatch) {
    const providedAccessCode = parsed.data.accessCode?.trim() || "";
    if (!providedAccessCode || Number(order.buyer_access_version ?? 0) <= 0) {
      return claimDenied();
    }
    if (orderTgId && (!linkedTgId || orderTgId !== linkedTgId)) {
      return claimDenied();
    }

    const version = Math.max(1, Number(order.buyer_access_version ?? 1));
    const admission = await admitBuyerPin(auth.db, String(order.code), version);
    if (!admission.allowed) {
      return NextResponse.json(
        {
          error: admission.unavailable
            ? pickBuyerCopy(
                locale,
                "Verifikasi PIN belum tersedia. Coba lagi sebentar.",
                "PIN verification is temporarily unavailable. Try again shortly.",
              )
            : pickBuyerCopy(
                locale,
                "Terlalu banyak percobaan kode akses. Tunggu hingga 15 menit.",
                "Too many access code attempts. Wait up to 15 minutes.",
              ),
        },
        {
          status: admission.unavailable ? 503 : 429,
          headers: {
            "Cache-Control": "private, no-store",
            "Retry-After": String(admission.retryAfter),
          },
        },
      );
    }

    const contactMatched =
      (parsed.data.contact ? buyerContactMatches(parsed.data.contact, order) : false) ||
      (hasVerifiedBuyerEmail && emailMatches(buyerEmail, order.customer_email)) ||
      (isValidWaNumber(auth.user.whatsapp) && buyerContactMatches(auth.user.whatsapp, order));

    const pinMatch = await buyerOrderAccessMatches(providedAccessCode, order).catch(
      () => false,
    );
    if (!contactMatched || !pinMatch) {
      return claimDenied();
    }

    await releaseSuccessfulBuyerPin(
      auth.db,
      String(order.code),
      version,
      admission.window,
    );
    manualClaimVerified = true;
  }

  if (!emailVerifiedMatch && !manualClaimVerified) {
    return claimDenied();
  }

  const res = await auth.db.execRun(
    `UPDATE orders SET buyer_user_id=?, updated_at=datetime('now')
     WHERE code=?
       AND buyer_user_id IS NULL
       AND COALESCE(order_kind,'apps')!='wallet_topup'
       AND (telegram_user_id IS NULL OR telegram_user_id='' OR telegram_user_id=?)`,
    auth.userId,
    code,
    linkedTgId,
  );
  if (!res.changes) {
    const raced = await auth.db.queryFirst(
      "SELECT buyer_user_id FROM orders WHERE code=?",
      code,
    );
    if (String(raced?.buyer_user_id ?? "") === auth.userId) {
      return jsonNoStore({ ok: true, code, alreadyClaimed: true });
    }
    return claimDenied();
  }

  let autoRefundedAmount = 0;
  try {
    const { inspectOrderWalletRefund, executeOrderWalletRefund } = await import("@/lib/wallet/order-refund");
    const info = await inspectOrderWalletRefund(auth.db, code);
    if (
      info &&
      info.canCreditWallet &&
      info.suggestedAmount != null &&
      info.suggestedAmount > 0 &&
      info.alreadyRefunded === 0
    ) {
      const [ordStatusRow, gamesItemRow] = await Promise.all([
        auth.db.queryFirst("SELECT fulfillment_status FROM orders WHERE code=?", code).catch(() => null),
        info.orderKind === "games"
          ? auth.db.queryFirst("SELECT status FROM games_order_items WHERE order_code=?", code).catch(() => null)
          : Promise.resolve(null),
      ]);
      const eligibleTerminalFailure =
        String(ordStatusRow?.fulfillment_status ?? "") === "failed" ||
        String(gamesItemRow?.status ?? "") === "failed" ||
        info.pediaStatus === "canceled" ||
        (info.pediaStatus === "partial" && info.pediaRemains != null && info.pediaRemains > 0);
      if (eligibleTerminalFailure) {
        const refundRes = await executeOrderWalletRefund(auth.db, {
          code,
          amount: info.suggestedAmount,
          idempotencyKey: `wallet:auto-refund:claim:${code}`,
          mode: "auto",
          note: "Auto-refund saat klaim pesanan tamu",
          markPediaHandled: info.orderKind === "pedia",
        });
        if (refundRes.ok && (refundRes.outcome === "applied" || refundRes.outcome === "replayed")) {
          autoRefundedAmount = refundRes.creditedAmount;
        }
      }
    }
  } catch {
    /* best-effort auto-refund on claim; order claim itself stays successful */
  }

  return jsonNoStore({ ok: true, code, ...(autoRefundedAmount > 0 ? { autoRefundedAmount } : {}) });
}
