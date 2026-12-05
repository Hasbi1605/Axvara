import { NextRequest, NextResponse } from "next/server";
import { queryAll } from "@/lib/db";
import { requireAgent } from "@/lib/agent-auth";

export const runtime = "edge";

function maskAuditActor(row: Record<string, unknown>) {
  const actorName = String(row.actor_name ?? "");
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const shouldMask = row.actor_type === "admin"
    || actorName.includes("@")
    || (Boolean(adminEmail) && actorName.toLowerCase() === adminEmail);
  return shouldMask ? { ...row, actor_name: "admin" } : row;
}

export async function GET(req: NextRequest) {
  const a = await requireAgent(req, "audit:read");
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const rows = await queryAll("SELECT * FROM article_audit_log ORDER BY created_at DESC LIMIT 100");
  return NextResponse.json(
    { activity: rows.map(maskAuditActor) },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
