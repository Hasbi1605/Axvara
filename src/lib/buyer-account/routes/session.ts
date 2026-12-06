import { NextRequest } from "next/server";
import { isSecureForRequest } from "@/lib/auth";
import { BUYER_REFERRAL_COOKIE, expireCookie } from "@/lib/buyer-account/config";
import {
  guardBuyerAccountApi,
  jsonNoStore,
  publicUserView,
  requireClerkBuyer,
} from "@/lib/buyer-account/http";
import { appendBuyerBridgeCookies } from "@/lib/buyer-account/session-bridge";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const publicUser = publicUserView(auth.user, auth.clerkFlags);
  const res = jsonNoStore({
    ok: true,
    authenticated: true,
    user: publicUser,
    currentSessionId: auth.sessionId,
  });
  const isSecure = isSecureForRequest(req);
  if (auth.clearRefCookie) {
    res.headers.append("Set-Cookie", expireCookie(BUYER_REFERRAL_COOKIE, isSecure));
  }
  if (auth.authSource === "clerk") {
    await appendBuyerBridgeCookies(res, {
      uid: auth.user.id,
      email: publicUser.email,
      imageUrl: auth.clerkFlags.imageUrl,
      epoch: auth.user.session_epoch,
      host: req.headers.get("host") || req.nextUrl.hostname,
      isSecure,
    });
  }
  return res;
}
