import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import {
  queryMemberPediaMonitor,
  type MemberPediaMonitorItem,
  type MemberPediaMonitorResponse,
} from "@/lib/pedia/member-monitor";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export type { MemberPediaMonitorItem, MemberPediaMonitorResponse };

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const sp = req.nextUrl.searchParams;
  const result = await queryMemberPediaMonitor(auth.db, {
    platform: sp.get("platform") ?? "",
    metric: sp.get("metric") ?? "",
    q: sp.get("q") ?? "",
  });
  return jsonNoStore(result);
}
