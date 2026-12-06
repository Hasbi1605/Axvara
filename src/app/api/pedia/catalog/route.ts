import { NextResponse, type NextRequest } from "next/server";
import { createDatabaseAccess } from "@/lib/db-access";
import { describePediaServiceForMember } from "@/lib/pedia/member-monitor";
import { publicPediaCatalogResponse } from "@/lib/pedia/public-catalog";

export type { PediaCatalogProduct, PediaCatalogTier } from "@/lib/pedia/public-catalog";
export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response>;
export async function GET(req: NextRequest): Promise<Response>;
export async function GET(req?: NextRequest): Promise<Response> {
  const rawDescribe = req?.nextUrl?.searchParams?.get("describeTierId");
  if (rawDescribe !== null && rawDescribe !== undefined && rawDescribe !== "") {
    const tierId = Number(rawDescribe);
    if (!Number.isSafeInteger(tierId) || tierId <= 0 || tierId > 1_000_000_000) {
      return NextResponse.json({ error: "invalid_tier_id" }, { status: 400 });
    }
    const spec = await describePediaServiceForMember(createDatabaseAccess(), tierId);
    if (!spec) {
      return NextResponse.json({ error: "service_not_found" }, { status: 404 });
    }
    return NextResponse.json(
      { ok: true, spec },
      { headers: { "Cache-Control": "public, max-age=300, s-maxage=300" } },
    );
  }
  return publicPediaCatalogResponse();
}
