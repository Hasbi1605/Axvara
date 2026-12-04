import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import {
  guardBuyerAccountApi,
  jsonNoStore,
  publicUserView,
  requireClerkBuyer,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  whatsapp: z
    .string()
    .trim()
    .max(24)
    .refine(
      (v) =>
        v === "" ||
        (/^[+\d\s()-]+$/.test(v) && v.replace(/\D/g, "").length >= 8 && v.replace(/\D/g, "").length <= 15),
      { message: "Nomor WhatsApp tidak valid." },
    )
    .optional(),
  notifPrefs: z
    .object({
      orders: z.boolean().optional(),
      topup: z.boolean().optional(),
      affiliate: z.boolean().optional(),
    })
    .optional(),
});

export async function PATCH(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: "Data profil tidak valid." }, 400);
  }

  const updated = await auth.store.updateProfile({
    user: auth.user,
    name: parsed.data.name,
    whatsapp: parsed.data.whatsapp,
    notifPrefs: parsed.data.notifPrefs,
  });

  if (parsed.data.name) {
    const parts = parsed.data.name.trim().split(/\s+/);
    const firstName = parts[0] || "";
    const lastName = parts.slice(1).join(" ") || "";
    try {
      const client = await clerkClient();
      await client.users.updateUser(auth.user.id, { firstName, lastName });
    } catch {
      // Best-effort sync to Clerk user metadata; D1 stays source of truth.
    }
  }

  return jsonNoStore({ ok: true, user: publicUserView(updated, auth.clerkFlags) });
}
