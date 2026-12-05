import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ key: string[] }> }) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  const { key: parts } = await params;
  let key = "";
  try {
    key = parts.map(decodeURIComponent).join("/");
  } catch {
    return NextResponse.json({ error: "Invalid key" }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  if (!key.startsWith("bukti/") || key.includes("..") || key.includes("//")) {
    return NextResponse.json({ error: "Invalid key" }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
  const bucket = ((globalThis as unknown as Record<string, unknown>).R2_ASSETS ?? (process.env as unknown as Record<string, unknown>).R2_ASSETS) as {
    get: (k: string) => Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string } } | null>;
  } | undefined;
  if (!bucket) return NextResponse.json({ error: "R2 not bound" }, { status: 500, headers: { "Cache-Control": "private, no-store" } });
  const obj = await bucket.get(key);
  if (!obj) return NextResponse.json({ error: "Bukti tidak ditemukan" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  const contentType = obj.httpMetadata?.contentType ?? "image/jpeg";
  if (!/^image\/(?:jpeg|png|webp)$/.test(contentType)) {
    return NextResponse.json({ error: "Tipe bukti tidak didukung" }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  }
  return new NextResponse(obj.body as unknown as BodyInit, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
