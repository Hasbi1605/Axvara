import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";
import { readJsonBody } from "@/lib/http-body";
import {
  createBuyerMcpToken,
  listBuyerMcpTokens,
  revokeBuyerMcpToken,
} from "@/lib/pedia/member-mcp";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create").optional().default("create"),
    name: z.string().trim().min(2, "Nama token minimal 2 karakter.").max(60),
  }),
  z.object({
    action: z.literal("revoke"),
    id: z.coerce.number().int().positive(),
  }),
]);

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const tokens = await listBuyerMcpTokens(auth.db, auth.userId);
  return jsonNoStore({ ok: true, tokens });
}

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (!auth.db.d1) {
    return jsonNoStore({ error: "database_unavailable" }, 503);
  }

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const rawPayload =
    body.data && typeof body.data === "object" && !("action" in body.data)
      ? { action: "create" as const, ...(body.data as Record<string, unknown>) }
      : body.data;

  const parsed = postSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return jsonNoStore(
      { error: parsed.error.issues[0]?.message ?? "Payload token MCP tidak valid." },
      400,
    );
  }

  if (parsed.data.action === "revoke") {
    const revoked = await revokeBuyerMcpToken(auth.db, auth.userId, parsed.data.id);
    if (!revoked) {
      return jsonNoStore({ error: "Token tidak ditemukan atau sudah dicabut." }, 404);
    }
    return jsonNoStore({ ok: true, revokedId: parsed.data.id });
  }

  const res = await createBuyerMcpToken(auth.db, auth.userId, parsed.data.name);
  if (!res.ok) {
    return jsonNoStore({ error: res.error }, res.status);
  }
  return jsonNoStore(
    {
      ok: true,
      token: res.token,
      rawToken: res.rawToken,
      message: pickBuyerCopy(
        "id",
        "Token MCP berhasil dibuat. Simpan nilai token sekarang karena hanya ditampilkan sekali.",
        "MCP token created. Save the token value now as it is shown only once.",
      ),
    },
    201,
  );
}

export async function DELETE(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write", { allowEmptyBody: true });
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (!auth.db.d1) {
    return jsonNoStore({ error: "database_unavailable" }, 503);
  }

  const queryId = Number(req.nextUrl.searchParams.get("id"));
  let tokenId = Number.isSafeInteger(queryId) && queryId > 0 ? queryId : 0;
  if (!tokenId) {
    const body = await readJsonBody(req, 2_000);
    if (!body.ok) return body.response;
    const bodyId =
      body.data && typeof body.data === "object"
        ? Number((body.data as { id?: unknown }).id)
        : 0;
    tokenId = Number.isSafeInteger(bodyId) && bodyId > 0 ? bodyId : 0;
  }
  if (!tokenId) {
    return jsonNoStore({ error: "ID token tidak valid." }, 400);
  }

  const revoked = await revokeBuyerMcpToken(auth.db, auth.userId, tokenId);
  if (!revoked) {
    return jsonNoStore({ error: "Token tidak ditemukan atau sudah dicabut." }, 404);
  }
  return jsonNoStore({ ok: true, revokedId: tokenId });
}
