import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import {
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  publicUserView,
  requireActiveClerkBuyer,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  whatsapp: z
    .string()
    .trim()
    .max(24)
    .refine((v) => v === "" || isValidWaNumber(v), {
      message: "invalid_whatsapp",
    })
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
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    const waIssue = parsed.error.issues.some((i) => i.path[0] === "whatsapp");
    return jsonNoStore(
      {
        error: waIssue
          ? pickBuyerCopy(
              locale,
              "Nomor WhatsApp tidak valid. Gunakan format 08… atau +62…",
              "Invalid WhatsApp number. Use 08… or international format (+62…).",
            )
          : pickBuyerCopy(
              locale,
              "Data profil tidak valid.",
              "Invalid profile data.",
            ),
      },
      400,
    );
  }

  const normalizedWhatsapp =
    parsed.data.whatsapp === undefined
      ? undefined
      : parsed.data.whatsapp === ""
        ? ""
        : normalizeWa(parsed.data.whatsapp);

  const updated = await auth.store.updateProfile({
    user: auth.user,
    name: parsed.data.name,
    whatsapp: normalizedWhatsapp,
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
