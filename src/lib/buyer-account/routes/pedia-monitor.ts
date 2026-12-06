import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import {
  describePediaServiceForMember,
  queryMemberPediaMonitor,
  type MemberPediaLiveTelemetry,
  type MemberPediaMonitorItem,
  type MemberPediaMonitorResponse,
  type MemberPediaPausedServiceItem,
  type MemberPediaServiceSpec,
} from "@/lib/pedia/member-monitor";
import type { MemberPediaServiceUpdateItem } from "@/lib/pedia/service-updates";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export type {
  MemberPediaLiveTelemetry,
  MemberPediaMonitorItem,
  MemberPediaMonitorResponse,
  MemberPediaPausedServiceItem,
  MemberPediaServiceSpec,
  MemberPediaServiceUpdateItem,
};

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const sp = req.nextUrl.searchParams;
  const rawDescribe = sp.get("describeTierId");
  if (rawDescribe !== null && rawDescribe !== "") {
    const tierId = Number(rawDescribe);
    if (!Number.isSafeInteger(tierId) || tierId <= 0 || tierId > 1_000_000_000) {
      return jsonNoStore({ error: "invalid_tier_id" }, 400);
    }
    const spec = await describePediaServiceForMember(auth.db, tierId);
    if (!spec) {
      return jsonNoStore({ error: "service_not_found" }, 404);
    }
    return jsonNoStore({ ok: true, spec });
  }

  const result = await queryMemberPediaMonitor(auth.db, {
    platform: sp.get("platform") ?? "",
    metric: sp.get("metric") ?? "",
    q: sp.get("q") ?? "",
  });
  return jsonNoStore(result);
}
