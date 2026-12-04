import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import { readBuyerWallet } from "@/lib/wallet/link";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;
  try {
    const auth = await requireClerkBuyerId(req);
    if (!auth.ok) return auth.response;
    const sp = req.nextUrl.searchParams;
    const kindParam = sp.get("kind");
    const walletKind = kindParam === "shopping" || kindParam === "affiliate" ? kindParam : undefined;
    const limit = sp.get("limit") ? Number(sp.get("limit")) : undefined;
    const offset = sp.get("offset") ? Number(sp.get("offset")) : undefined;
    return jsonNoStore(await readBuyerWallet(auth.db, auth.userId, { walletKind, limit, offset }));
  } catch { return jsonNoStore({ error: "wallet_unavailable" }, 503); }
}
