import { NextRequest, NextResponse } from "next/server";
import { queryFirst, execRun } from "@/lib/db";
import { requireAgent, audit } from "@/lib/agent-auth";
import { isSafeMarkdown } from "@/lib/articles";

export const runtime = "edge";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await requireAgent(req, "articles:publish");
  if ("error" in a) return NextResponse.json({ error: a.error }, { status: a.status });
  const { id } = await params;
  const row = await queryFirst("SELECT * FROM articles WHERE id=?", id);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  const currentStatus = String(row.status ?? ((row.is_published as number) === 1 ? "published" : "draft"));
  if (!["draft", "review", "scheduled"].includes(currentStatus)) {
    return NextResponse.json({ error: "Artikel pada status ini tidak dapat dipublish" }, { status: 409 });
  }
  if (!isSafeMarkdown(String(row.content ?? ""))) {
    return NextResponse.json({ error: "Markdown tidak aman" }, { status: 400 });
  }
  const now = new Date().toISOString();
  const updated = await execRun(
    "UPDATE articles SET status=?,is_published=?,scheduled_at=NULL,published_at=?,updated_at=? WHERE id=? AND COALESCE(status,'draft') IN ('draft','review','scheduled')",
    "published",
    1,
    now,
    now,
    id,
  );
  if (!updated.changes) {
    return NextResponse.json({ error: "Artikel pada status ini tidak dapat dipublish" }, { status: 409 });
  }
  await audit(Number(id), a.token.name, "publish", {});
  return NextResponse.json({ status: "published", published_at: now }, { headers: { "Cache-Control": "private, no-store" } });
}
