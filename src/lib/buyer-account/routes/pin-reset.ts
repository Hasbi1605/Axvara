import type { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import { MAX_PIN_FAILURES } from "@/lib/buyer-account/config";
import {
  admitBuyerAuthAttempt,
  guardBuyerAccountApi,
  jsonNoStore,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  confirmEmail: z.string().trim().email().max(160),
  newPin: z.string().regex(/^\d{6}$/),
});

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 2_000);
  if (!body.ok) return body.response;

  const parsed = schema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ ok: false, reason: "invalid_format" }, 400);
  }

  const limited = await admitBuyerAuthAttempt(auth.db, "pin-reset", auth.userId, MAX_PIN_FAILURES);
  if (limited) return limited;

  if (parsed.data.confirmEmail.toLowerCase() !== auth.user.email.trim().toLowerCase()) {
    return jsonNoStore({ ok: false, reason: "email_mismatch" }, 403);
  }

  // Verify the Clerk session is genuinely active server-side before bypassing currentPin.
  if (auth.sessionId) {
    try {
      const client = await clerkClient();
      if (typeof client.sessions.getSession === "function") {
        const session = await client.sessions.getSession(auth.sessionId);
        if (!session || session.userId !== auth.userId || session.status !== "active") {
          return jsonNoStore({ ok: false, reason: "reauth_required" }, 401);
        }
      }
    } catch {
      return jsonNoStore({ ok: false, reason: "service_unavailable" }, 503);
    }
  }

  const res = await auth.store.resetPin({
    userId: auth.userId,
    newPin: parsed.data.newPin,
  });
  if (!res.ok) {
    return jsonNoStore({ ok: false, reason: res.reason }, 400);
  }

  return jsonNoStore({ ok: true });
}
