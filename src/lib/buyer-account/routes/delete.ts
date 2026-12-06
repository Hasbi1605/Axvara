import type { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { isSecureForRequest } from "@/lib/auth";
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
import { clearBuyerBridgeCookies } from "@/lib/buyer-account/session-bridge";
import { readBuyerWallet } from "@/lib/wallet/link";
import { retireStaleTopups } from "@/lib/wallet/topups";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  confirmEmail: z.string().trim().email().max(160),
  pin: z.string().regex(/^\d{6}$/).optional(),
});

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (auth.authSource !== "clerk") {
    return jsonNoStore({ error: "unauthorized" }, 401);
  }

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Konfirmasi email wajib diisi.",
          "Confirmation email is required.",
        ),
      },
      400,
    );
  }

  if (parsed.data.confirmEmail.toLowerCase() !== auth.user.email.trim().toLowerCase()) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Email konfirmasi tidak cocok dengan akun Anda.",
          "Confirmation email does not match your account.",
        ),
      },
      403,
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
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "PIN Transaksi tidak valid atau terkunci.",
            "Transaction PIN is invalid or temporarily locked.",
          ),
          reason: pinCheck.reason,
        },
        status,
      );
    }
    await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  }

  if (auth.db.d1) {
    const d1 = auth.db.d1;
    await retireStaleTopups(d1, "buyer_user_id", auth.userId);

    const walletAccount = await auth.db.queryFirst(
      "SELECT id, telegram_user_id FROM wallet_accounts WHERE buyer_id=?",
      auth.userId,
    );
    const walletAccountId = walletAccount?.id ? String(walletAccount.id) : null;
    const linkedTgId = walletAccount?.telegram_user_id
      ? String(walletAccount.telegram_user_id)
      : null;

    if (linkedTgId) {
      await retireStaleTopups(d1, "telegram_user_id", linkedTgId);
    }

    const wallet = await readBuyerWallet(auth.db, auth.userId).catch(() => null);
    if (!wallet) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Gagal memeriksa saldo akun. Coba lagi sebentar.",
            "Could not verify account balances. Please try again shortly.",
          ),
        },
        503,
      );
    }
    if (wallet.shopping > 0 || wallet.affiliate > 0) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Akun tidak dapat dihapus selama Saldo Belanja atau Saldo Affiliate masih tersisa.",
            "Account cannot be deleted while Shopping or Affiliate Balance remains.",
          ),
          reason: "balance_remaining",
        },
        409,
      );
    }

    const pendingTopup = await auth.db.queryFirst(
      `SELECT o.code
       FROM orders o
       LEFT JOIN wallet_topups wt ON wt.order_code = o.code
       WHERE o.order_kind = 'wallet_topup'
         AND o.status = 'pending'
         AND (
           o.buyer_user_id = ?
           OR (? IS NOT NULL AND o.telegram_user_id = ?)
           OR (? IS NOT NULL AND wt.wallet_account_id = ?)
         )
       LIMIT 1`,
      auth.userId,
      linkedTgId,
      linkedTgId,
      walletAccountId,
      walletAccountId,
    );
    if (pendingTopup) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Masih ada tagihan isi saldo (top up) yang menunggu pembayaran. Batalkan atau tunggu kedaluwarsa sebelum menghapus akun.",
            "You still have a pending wallet top-up invoice. Cancel it or wait for expiry before deleting your account.",
          ),
          reason: "pending_topup",
        },
        409,
      );
    }

    if (walletAccountId) {
      const pendingWithdrawal = await auth.db.queryFirst(
        "SELECT id FROM wallet_withdrawals WHERE wallet_account_id=? AND status IN ('pending','processing') LIMIT 1",
        walletAccountId,
      );
      if (pendingWithdrawal) {
        return jsonNoStore(
          {
            error: pickBuyerCopy(
              locale,
              "Masih ada penarikan saldo yang sedang diproses.",
              "You still have a pending balance withdrawal in progress.",
            ),
            reason: "active_orders",
          },
          409,
        );
      }
    }

    const pendingOrder = await auth.db.queryFirst(
      `SELECT code FROM orders
       WHERE buyer_user_id=? AND status='pending' AND COALESCE(order_kind,'apps')!='wallet_topup'
       LIMIT 1`,
      auth.userId,
    );
    if (pendingOrder) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Selesaikan atau batalkan pesanan yang masih aktif sebelum menghapus akun.",
            "Complete or cancel your active orders before deleting your account.",
          ),
          reason: "active_orders",
        },
        409,
      );
    }

    const activeFulfillmentOrder = await auth.db.queryFirst(
      `SELECT o.code
       FROM orders o
       WHERE o.buyer_user_id = ?
         AND o.status = 'lunas'
         AND COALESCE(o.order_kind, 'apps') != 'wallet_topup'
         AND (
           EXISTS (
             SELECT 1 FROM fulfillment_jobs fj
             WHERE fj.order_code = o.code
               AND fj.status IN ('queued','sending','retry','manual_required')
           )
           OR EXISTS (
             SELECT 1 FROM fulfillment_items fi
             WHERE fi.order_code = o.code
               AND fi.status IN ('queued','sending','retry','manual_required')
           )
           OR EXISTS (
             SELECT 1 FROM pedia_order_items pi
             WHERE pi.order_code = o.code
               AND pi.status IN ('awaiting_payment','queued','submitting','submitted','in_progress','needs_check')
           )
           OR EXISTS (
             SELECT 1 FROM games_order_items gi
             WHERE gi.order_code = o.code
               AND gi.status IN ('awaiting_payment','queued','submitting','pending','needs_check')
           )
         )
       LIMIT 1`,
      auth.userId,
    );
    if (activeFulfillmentOrder) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Masih ada pesanan lunas yang sedang diproses pengirimannya. Tunggu pengiriman selesai sebelum menghapus akun.",
            "You still have a paid order whose delivery is in progress. Please wait until fulfillment completes before deleting your account.",
          ),
          reason: "active_orders",
        },
        409,
      );
    }
  }

  await auth.store.deleteAccount(auth.userId);
  try {
    const client = await clerkClient();
    if (typeof client.sessions.getSessionList === "function") {
      const list = await client.sessions.getSessionList({ userId: auth.userId, status: "active" });
      for (const s of list?.data ?? []) {
        await client.sessions.revokeSession(s.id).catch(() => {});
      }
    }
    if (typeof client.users.deleteUser === "function") {
      await client.users.deleteUser(auth.userId);
    }
  } catch {
    // D1 account is already closed/anonymized; Clerk cleanup can be retried by admin if Clerk API glitches.
  }

  const res = jsonNoStore({ ok: true });
  clearBuyerBridgeCookies(res, {
    host: req.headers.get("host") || req.nextUrl.hostname,
    isSecure: isSecureForRequest(req),
  });
  return res;
}
