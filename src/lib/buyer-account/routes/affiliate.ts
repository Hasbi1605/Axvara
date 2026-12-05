import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import { readBuyerWallet } from "@/lib/wallet/link";

export const runtime = "edge";
export const dynamic = "force-dynamic";

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "•••";
  return `${local.slice(0, 2)}•••@${domain}`;
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const referralCode = auth.user.referral_code;
  const referralLink = `https://axvara.tech/r/${encodeURIComponent(referralCode)}`;

  if (!auth.db.d1) {
    return jsonNoStore({
      ok: true,
      referralCode,
      referralLink,
      affiliateBalance: 0,
      totalEarned: 0,
      referredCount: 0,
      referrals: [],
      history: [],
    });
  }

  try {
    const [wallet, countRow, earnedRow, referredRows] = await Promise.all([
      readBuyerWallet(auth.db, auth.userId, { walletKind: "affiliate", limit: 30 }),
      auth.db.queryFirst(
        "SELECT COUNT(*) AS total FROM buyer_users WHERE referred_by_code=? AND deleted_at IS NULL",
        referralCode,
      ),
      auth.db.queryFirst(
        `SELECT COALESCE(SUM(l.amount), 0) AS total_earned
         FROM wallet_ledger l
         JOIN wallet_accounts a ON a.id = l.wallet_account_id
         WHERE a.buyer_id = ?
           AND l.wallet_kind = 'affiliate'
           AND l.amount > 0`,
        auth.userId,
      ),
      auth.db.queryAll(
        `SELECT id, name, email, created_at FROM buyer_users
         WHERE referred_by_code=? AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 50`,
        referralCode,
      ),
    ]);

    return jsonNoStore({
      ok: true,
      referralCode,
      referralLink,
      affiliateBalance: wallet.affiliate,
      totalEarned: Number(earnedRow?.total_earned ?? 0),
      referredCount: Number(countRow?.total ?? 0),
      referrals: referredRows.map((row) => ({
        id: String(row.id),
        name: String(row.name || "Pengguna AXVARA"),
        emailMasked: maskEmail(String(row.email || "")),
        joinedAt: String(row.created_at || ""),
      })),
      history: wallet.history,
    });
  } catch {
    return jsonNoStore({ error: "affiliate_unavailable" }, 503);
  }
}
