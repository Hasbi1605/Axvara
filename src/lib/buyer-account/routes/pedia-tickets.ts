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
  createMemberPediaTicket,
  listMemberPediaTickets,
  PEDIA_TICKET_CATEGORIES,
} from "@/lib/pedia/tickets";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  category: z.enum(PEDIA_TICKET_CATEGORIES),
  orderCode: z.string().trim().max(40).optional().nullable(),
  subject: z.string().trim().max(140).optional().nullable(),
  message: z.string().trim().min(8, "Pesan minimal 8 karakter.").max(1500),
  locale: z.enum(["id", "en"]).optional(),
});

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const tickets = await listMemberPediaTickets(auth.db, auth.userId, 30);
  return jsonNoStore({ ok: true, tickets });
}

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (!auth.db.d1) {
    return jsonNoStore({ error: "database_unavailable" }, 503);
  }

  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;

  const parsed = createSchema.safeParse(body.data);
  if (!parsed.success) {
    const locale =
      body.data && typeof body.data === "object" && (body.data as { locale?: unknown }).locale === "en"
        ? "en"
        : "id";
    const firstIssue = parsed.error.issues[0];
    const invalidCat = firstIssue?.path?.[0] === "category";
    return jsonNoStore(
      {
        error: invalidCat
          ? pickBuyerCopy(locale, "Kategori tiket tidak valid.", "Invalid ticket category.")
          : firstIssue?.message ??
            pickBuyerCopy(locale, "Data tiket tidak valid.", "Invalid ticket payload."),
        ...(invalidCat ? { reason: "invalid_category" } : {}),
      },
      400,
    );
  }

  const res = await createMemberPediaTicket(auth.db, {
    buyerUserId: auth.userId,
    orderCode: parsed.data.orderCode ?? null,
    category: parsed.data.category,
    subject: parsed.data.subject ?? null,
    message: parsed.data.message,
    locale: parsed.data.locale === "en" ? "en" : "id",
  });

  if (!res.ok) {
    return jsonNoStore({ error: res.error, reason: res.reason }, res.status);
  }
  return jsonNoStore({ ok: true, ticket: res.ticket, message: res.message }, 201);
}
