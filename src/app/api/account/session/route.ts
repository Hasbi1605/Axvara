import { NextRequest } from "next/server";
import { isSecureForRequest } from "@/lib/auth";
import { BUYER_REFERRAL_COOKIE, expireCookie } from "@/lib/buyer-account/config";
import {
  guardBuyerAccountApi,
  jsonNoStore,
  publicUserView,
  requireClerkBuyer,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const res = jsonNoStore({
    ok: true,
    authenticated: true,
    user: publicUserView(auth.user, auth.clerkFlags),
    currentSessionId: auth.sessionId,
  });
  if (auth.clearRefCookie) {
    res.headers.set("Set-Cookie", expireCookie(BUYER_REFERRAL_COOKIE, isSecureForRequest(req)));
  }
  return res;
}
