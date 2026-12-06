import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { isValidWaNumber } from "@/lib/order-contact";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  requireClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";
import { readBuyerWallet } from "@/lib/wallet/link";
import { buildBuyerPayoutBankView } from "@/lib/wallet/payout-banks";
import {
  listBuyerWithdrawals,
  MAX_AFFILIATE_WITHDRAWAL_RP,
  MIN_AFFILIATE_WITHDRAWAL_RP,
  requestAffiliateWithdrawal,
} from "@/lib/wallet/withdrawals";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const postSchema = z.object({
  amount: z.coerce.number().int().min(MIN_AFFILIATE_WITHDRAWAL_RP).max(MAX_AFFILIATE_WITHDRAWAL_RP),
  pin: z.string().regex(/^\d{6}$/).optional(),
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9:_-]{8,80}$/).optional(),
});

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function notifyAdminNewWithdrawal(params: {
  code: string;
  amount: number;
  buyerName: string;
  buyerEmail: string;
  buyerWa: string;
  bankLabel: string;
  accountNumber: string;
  accountName: string;
}): Promise<void> {
  const adminChatId = process.env.TELEGRAM_ADMIN_CHAT_ID?.trim();
  if (!adminChatId || process.env.TELEGRAM_BOT_ENABLED !== "true") return;
  try {
    const { sendMessage } = await import("@/lib/telegram/api");
    const text = [
      "🏦 <b>Pengajuan Penarikan Komisi Baru</b>",
      `Kode: <code>${escapeHtml(params.code)}</code>`,
      `Nominal: <b>Rp${params.amount.toLocaleString("id-ID")}</b>`,
      `Member: ${escapeHtml(params.buyerName)} (${escapeHtml(params.buyerEmail || "-")})`,
      `WhatsApp: <code>${escapeHtml(params.buyerWa || "-")}</code>`,
      `Tujuan: <b>${escapeHtml(params.bankLabel)}</b> · <code>${escapeHtml(params.accountNumber)}</code> a.n. ${escapeHtml(params.accountName)}`,
      "Proses melalui /admin → Member → Penarikan Komisi.",
    ].join("\n");
    await sendMessage({ chat_id: adminChatId, text, parse_mode: "HTML" });
  } catch {
    // Best-effort admin alert; never fail buyer request.
  }
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const payoutBank = buildBuyerPayoutBankView(auth.user);
  if (!auth.db.d1) {
    return jsonNoStore({
      ok: true,
      withdrawals: [],
      payoutBank,
      affiliateBalance: 0,
      shoppingBalance: 0,
      minAmount: MIN_AFFILIATE_WITHDRAWAL_RP,
      maxAmount: MAX_AFFILIATE_WITHDRAWAL_RP,
      hasActiveWithdrawal: false,
    });
  }

  const [withdrawals, wallet] = await Promise.all([
    listBuyerWithdrawals(auth.db, auth.userId, 20),
    readBuyerWallet(auth.db, auth.userId),
  ]);

  return jsonNoStore({
    ok: true,
    withdrawals,
    payoutBank,
    affiliateBalance: wallet.affiliate,
    shoppingBalance: wallet.shopping,
    minAmount: MIN_AFFILIATE_WITHDRAWAL_RP,
    maxAmount: MAX_AFFILIATE_WITHDRAWAL_RP,
    hasActiveWithdrawal: withdrawals.some((w) => w.status === "pending" || w.status === "processing"),
  });
}

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;
  if (!auth.db.d1) return jsonNoStore({ error: "wallet_unavailable" }, 503);

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = postSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error_code: "invalid_amount",
        error: pickBuyerCopy(
          locale,
          `Nominal penarikan harus antara Rp${MIN_AFFILIATE_WITHDRAWAL_RP.toLocaleString("id-ID")} dan Rp${MAX_AFFILIATE_WITHDRAWAL_RP.toLocaleString("id-ID")}.`,
          `Withdrawal amount must be between Rp${MIN_AFFILIATE_WITHDRAWAL_RP.toLocaleString("en-US")} and Rp${MAX_AFFILIATE_WITHDRAWAL_RP.toLocaleString("en-US")}.`,
        ),
      },
      400,
    );
  }

  if (!isValidWaNumber(auth.user.whatsapp)) {
    return jsonNoStore(
      {
        error_code: "whatsapp_required",
        error: pickBuyerCopy(
          locale,
          "Lengkapi nomor WhatsApp di Pengaturan terlebih dahulu sebelum mengajukan penarikan.",
          "Add your WhatsApp number in Settings before requesting a withdrawal.",
        ),
      },
      400,
    );
  }

  const payoutBank = buildBuyerPayoutBankView(auth.user);
  if (!payoutBank) {
    return jsonNoStore(
      {
        error_code: "payout_bank_required",
        error: pickBuyerCopy(
          locale,
          "Atur rekening bank penarikan di Pengaturan akun terlebih dahulu.",
          "Configure your payout bank account in Account Settings first.",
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
      return jsonNoStore(
        {
          ok: false,
          reason: pinCheck.reason,
          error:
            pinCheck.reason === "locked"
              ? pickBuyerCopy(locale, "PIN terkunci sementara karena terlalu banyak percobaan.", "PIN temporarily locked due to too many failed attempts.")
              : pinCheck.reason === "invalid_pin"
                ? pickBuyerCopy(locale, "PIN transaksi tidak cocok.", "Transaction PIN does not match.")
                : pickBuyerCopy(locale, "Masukkan PIN transaksi 6 digit untuk konfirmasi.", "Enter your 6-digit Transaction PIN to confirm."),
        },
        status,
      );
    }
    await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  }

  const idempotencyKey = parsed.data.idempotencyKey ?? crypto.randomUUID().replace(/-/g, "");
  const result = await requestAffiliateWithdrawal(auth.db, {
    buyerId: auth.userId,
    amount: parsed.data.amount,
    payoutBank,
    idempotencyKey,
  });

  if (!result.ok) {
    if (result.reason === "insufficient_funds") {
      return jsonNoStore(
        {
          error_code: "insufficient_funds",
          reason: "insufficient_funds",
          error: pickBuyerCopy(
            locale,
            "Saldo Affiliate tidak mencukupi untuk nominal penarikan ini.",
            "Insufficient Affiliate Balance for this withdrawal amount.",
          ),
        },
        409,
      );
    }
    if (result.reason === "pending_withdrawal_exists") {
      return jsonNoStore(
        {
          error_code: "pending_withdrawal_exists",
          reason: "pending_withdrawal_exists",
          error: pickBuyerCopy(
            locale,
            "Masih ada pengajuan penarikan yang sedang diproses. Tunggu hingga selesai sebelum mengajukan lagi.",
            "You already have an active withdrawal request being processed.",
          ),
        },
        409,
      );
    }
    if (result.reason === "idempotency_conflict") {
      return jsonNoStore(
        {
          error_code: "idempotency_conflict",
          reason: "idempotency_conflict",
          error: pickBuyerCopy(
            locale,
            "Kunci idempotensi sudah dipakai untuk permintaan berbeda.",
            "Idempotency key was already used for a different request.",
          ),
        },
        409,
      );
    }
    if (result.reason === "payout_bank_required" || result.reason === "invalid_amount") {
      return jsonNoStore(
        {
          error_code: result.reason,
          error: pickBuyerCopy(locale, "Permintaan penarikan tidak valid.", "Invalid withdrawal request."),
        },
        400,
      );
    }
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Layanan penarikan sedang tidak tersedia. Coba lagi sebentar.",
          "Withdrawal service is temporarily unavailable. Please try again shortly.",
        ),
      },
      503,
    );
  }

  if (!result.replayed) {
    await notifyAdminNewWithdrawal({
      code: result.withdrawal.code,
      amount: result.withdrawal.amount,
      buyerName: auth.user.name,
      buyerEmail: auth.user.email.endsWith(".invalid") ? "" : auth.user.email,
      buyerWa: auth.user.whatsapp,
      bankLabel: payoutBank.bankLabel,
      accountNumber: payoutBank.accountNumber,
      accountName: payoutBank.accountName,
    });
  }

  const [wallet, withdrawals] = await Promise.all([
    readBuyerWallet(auth.db, auth.userId),
    listBuyerWithdrawals(auth.db, auth.userId, 20),
  ]);

  return jsonNoStore(
    {
      ok: true,
      replayed: result.replayed,
      withdrawal: result.withdrawal,
      wallet,
      withdrawals,
    },
    result.replayed ? 200 : 201,
  );
}
