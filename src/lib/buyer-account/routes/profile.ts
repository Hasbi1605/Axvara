import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import {
  normalizePayoutAccountName,
  normalizePayoutAccountNumber,
  normalizePayoutBankCode,
} from "@/lib/wallet/payout-banks";
import {
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  publicUserView,
  requireActiveClerkBuyer,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const payoutBankSchema = z.object({
  bankCode: z.string().trim().min(2).max(24),
  accountNumber: z.string().trim().min(6).max(32),
  accountName: z.string().trim().min(2).max(80),
});

const schema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  whatsapp: z
    .string()
    .trim()
    .max(24)
    .refine((v) => v !== "" && isValidWaNumber(v), {
      message: "invalid_whatsapp",
    })
    .optional(),
  notifPrefs: z
    .object({
      orders: z.boolean().optional(),
      topup: z.boolean().optional(),
      affiliate: z.boolean().optional(),
    })
    .optional(),
  payoutBank: payoutBankSchema.optional(),
});

export async function PATCH(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    const waIssue = parsed.error.issues.some((i) => i.path[0] === "whatsapp");
    const bankIssue = parsed.error.issues.some((i) => i.path[0] === "payoutBank");
    return jsonNoStore(
      {
        error_code: waIssue ? "invalid_whatsapp" : bankIssue ? "invalid_payout_bank" : "invalid_profile",
        error: waIssue
          ? pickBuyerCopy(
              locale,
              "Nomor WhatsApp wajib diisi dan harus valid (08… atau format internasional +62…).",
              "A valid WhatsApp number is required (08… or international +62…).",
            )
          : bankIssue
            ? pickBuyerCopy(
                locale,
                "Data rekening bank tidak lengkap atau tidak valid.",
                "Bank account details are incomplete or invalid.",
              )
            : pickBuyerCopy(
                locale,
                "Data profil tidak valid.",
                "Invalid profile data.",
              ),
      },
      400,
    );
  }

  let validatedBank: { bankCode: string; accountNumber: string; accountName: string } | null = null;
  if (parsed.data.payoutBank) {
    const bankCode = normalizePayoutBankCode(parsed.data.payoutBank.bankCode);
    const accountNumber = normalizePayoutAccountNumber(parsed.data.payoutBank.accountNumber);
    const accountName = normalizePayoutAccountName(parsed.data.payoutBank.accountName);
    if (!bankCode) {
      return jsonNoStore(
        {
          error_code: "invalid_payout_bank",
          error: pickBuyerCopy(
            locale,
            "Pilih bank atau e-wallet yang tersedia dari daftar.",
            "Please choose a supported bank or e-wallet.",
          ),
        },
        400,
      );
    }
    if (!accountNumber) {
      return jsonNoStore(
        {
          error_code: "invalid_payout_bank",
          error: pickBuyerCopy(
            locale,
            "Nomor rekening harus berupa 8–20 digit angka.",
            "Account number must be 8–20 numeric digits.",
          ),
        },
        400,
      );
    }
    if (!accountName) {
      return jsonNoStore(
        {
          error_code: "invalid_payout_bank",
          error: pickBuyerCopy(
            locale,
            "Nama pemilik rekening minimal 2 karakter sesuai buku tabungan.",
            "Account holder name must be at least 2 characters.",
          ),
        },
        400,
      );
    }
    validatedBank = { bankCode, accountNumber, accountName };
  }

  let current = auth.user;

  if (
    parsed.data.name !== undefined ||
    parsed.data.whatsapp !== undefined ||
    parsed.data.notifPrefs !== undefined
  ) {
    const normalizedWhatsapp =
      parsed.data.whatsapp === undefined ? undefined : normalizeWa(parsed.data.whatsapp);
    current = await auth.store.updateProfile({
      user: current,
      name: parsed.data.name,
      whatsapp: normalizedWhatsapp,
      notifPrefs: parsed.data.notifPrefs,
    });
  }

  if (validatedBank) {
    const saved = await auth.store.savePayoutBank({
      user: current,
      ...validatedBank,
    });
    if (!saved.ok) {
      return jsonNoStore(
        {
          error_code: "payout_bank_locked",
          error: pickBuyerCopy(
            locale,
            "Rekening bank sudah tersimpan permanen. Hubungi admin AXVARA bila memerlukan perubahan.",
            "Your payout bank account is permanently locked. Contact AXVARA admin if you need a change.",
          ),
        },
        409,
      );
    }
    current = saved.user;
  }

  if (parsed.data.name) {
    const parts = parsed.data.name.trim().split(/\s+/);
    const firstName = parts[0] || "";
    const lastName = parts.slice(1).join(" ") || "";
    try {
      const client = await clerkClient();
      await client.users.updateUser(auth.user.id, { firstName, lastName });
    } catch {
      // Best-effort sync to Clerk user metadata; D1 stays source of truth.
    }
  }

  return jsonNoStore({ ok: true, user: publicUserView(current, auth.clerkFlags) });
}
