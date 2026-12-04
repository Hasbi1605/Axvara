import type { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  guardBuyerAccountApi,
  jsonNoStore,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";
import { readBuyerWallet } from "@/lib/wallet/link";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  confirmEmail: z.string().trim().email().max(160),
  pin: z.string().regex(/^\d{6}$/).optional(),
});

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: "Konfirmasi email wajib diisi." }, 400);
  }

  if (parsed.data.confirmEmail.toLowerCase() !== auth.user.email.trim().toLowerCase()) {
    return jsonNoStore({ error: "Email konfirmasi tidak cocok dengan akun Anda." }, 403);
  }

  if (auth.user.pin_hash) {
    const limited = await admitBuyerAuthAttempt(auth.db, "pin-delete", auth.userId, MAX_PIN_FAILURES);
    if (limited) return limited;
    const pinCheck = await auth.store.verifyPin({ user: auth.user, pin: parsed.data.pin });
    if (!pinCheck.ok) {
      const status = pinCheck.reason === "locked" ? 429 : pinCheck.reason === "invalid_pin" ? 401 : 400;
      return jsonNoStore({ error: "PIN Transaksi tidak valid atau terkunci.", reason: pinCheck.reason }, status);
    }
  }

  if (auth.db.d1) {
    const wallet = await readBuyerWallet(auth.db, auth.userId).catch(() => null);
    if (!wallet) {
      return jsonNoStore({ error: "Gagal memeriksa saldo akun. Coba lagi sebentar." }, 503);
    }
    if (wallet.shopping > 0 || wallet.affiliate > 0) {
      return jsonNoStore(
        { error: "Akun tidak dapat dihapus selama Saldo Belanja atau Saldo Affiliate masih tersisa.", reason: "balance_remaining" },
        409,
      );
    }
    const pendingOrder = await auth.db.queryFirst(
      `SELECT code FROM orders WHERE buyer_user_id=? AND status='pending' LIMIT 1`,
      auth.userId,
    );
    if (pendingOrder) {
      return jsonNoStore(
        { error: "Selesaikan atau batalkan pesanan yang masih aktif sebelum menghapus akun.", reason: "active_orders" },
        409,
      );
    }
  }

  await auth.store.deleteAccount(auth.userId);
  try {
    const client = await clerkClient();
    if (typeof client.users.deleteUser === "function") {
      await client.users.deleteUser(auth.userId);
    }
  } catch {
    // D1 account is already closed/anonymized; Clerk cleanup can be retried by admin if Clerk API glitches.
  }

  return jsonNoStore({ ok: true });
}
