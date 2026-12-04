import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyer } from "@/lib/buyer-account/http";
import { readJsonBody } from "@/lib/http-body";
import { authorizeWalletLink, previewWalletLink } from "@/lib/wallet/link";
import { walletBotUrl } from "@/lib/wallet/bot-url";

export const runtime = "edge";
export const dynamic = "force-dynamic";

// Preview and approval are separate deliberate steps. Keep the invitation
// out of fetch URLs and do not accept a browser-supplied buyer/Telegram ID.
export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;
  try {
    const auth = await requireClerkBuyer(req);
    if (!auth.ok) return auth.response;
    if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return jsonNoStore({ error: "invalid_format" },415);
    const body = await readJsonBody(req, 1024);
    if (!body.ok) return body.response;
    const { action, request } = (body.data ?? {}) as Record<string,unknown>;
    if (typeof request !== "string" || !/^[a-f0-9]{48}$/.test(request)) return jsonNoStore({ error: "invalid_request" },400);
    if (action === "preview") return jsonNoStore({ telegram: await previewWalletLink(auth.db,request), buyerEmail: auth.user.email });
    if (action !== "approve") return jsonNoStore({ error: "invalid_action" },400);
    const token = await authorizeWalletLink(auth.db, request, auth.user.id);
    return jsonNoStore({ url: walletBotUrl(`wallet_${token}`), command: `/start wallet_${token}` });
  } catch (error) {
    if (String(error).includes("wallet_link_invalid")) return jsonNoStore({ error: "invalid_or_expired" },409);
    return jsonNoStore({ error: "wallet_unavailable" },503);
  }
}
