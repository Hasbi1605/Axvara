import { NextRequest } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  resetBuyerAuthAttempt,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  newPin: z.string().regex(/^\d{6}$/),
  currentPin: z.string().regex(/^\d{6}$/).optional(),
});

export async function POST(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        ok: false,
        reason: "invalid_format",
        error: pickBuyerCopy(
          locale,
          "Format PIN harus 6 angka.",
          "PIN must be 6 digits.",
        ),
      },
      400,
    );
  }

  const limited = await admitBuyerAuthAttempt(
    auth.db,
    "pin-verify",
    auth.userId,
    MAX_PIN_FAILURES,
    locale,
  );
  if (limited) return limited;

  const res = await auth.store.updatePin({
    user: auth.user,
    currentPin: parsed.data.currentPin,
    newPin: parsed.data.newPin,
  });
  if (!res.ok) {
    const status =
      res.reason === "locked" ? 429 : res.reason === "invalid_current_pin" ? 401 : 400;
    return jsonNoStore({ ok: false, reason: res.reason }, status);
  }

  await resetBuyerAuthAttempt(auth.db, "pin-verify", auth.userId);
  return jsonNoStore({ ok: true });
}
