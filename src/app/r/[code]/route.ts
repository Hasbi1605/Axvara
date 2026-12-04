import { NextRequest, NextResponse } from "next/server";
import { isSecureForRequest } from "@/lib/auth";
import { buildReferralCookie, isBuyerAccountEnabled, sanitizeReferralCode } from "@/lib/buyer-account/config";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  if (!isBuyerAccountEnabled()) {
    return new NextResponse("Not Found", { status: 404 });
  }
  const { code } = await params;
  const clean = sanitizeReferralCode(code);
  const target = new URL(req.url);
  target.pathname = "/daftar";
  target.search = clean ? `?ref=${encodeURIComponent(clean)}` : "";
  const res = NextResponse.redirect(target, 307);
  res.headers.set("Cache-Control", "no-store");
  if (clean) {
    res.headers.append("Set-Cookie", buildReferralCookie(clean, isSecureForRequest(req)));
  }
  return res;
}
