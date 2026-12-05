import type { NextRequest } from "next/server";
import { isSecureForRequest } from "@/lib/auth";
import { guardBuyerAccountApi, jsonNoStore } from "@/lib/buyer-account/http";
import { clearBuyerBridgeCookies } from "@/lib/buyer-account/session-bridge";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session", { allowEmptyBody: true });
  if (blocked) return blocked;

  const res = jsonNoStore({ ok: true });
  clearBuyerBridgeCookies(res, {
    host: req.headers.get("host") || req.nextUrl.hostname,
    isSecure: isSecureForRequest(req),
  });
  return res;
}
