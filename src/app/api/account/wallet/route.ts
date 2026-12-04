import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyer } from "@/lib/buyer-account/http";
import { readBuyerWallet } from "@/lib/wallet/link";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;
  try {
    const auth = await requireClerkBuyer(req);
    if (!auth.ok) return auth.response;
    return jsonNoStore(await readBuyerWallet(auth.db, auth.user.id));
  } catch { return jsonNoStore({ error: "wallet_unavailable" }, 503); }
}
