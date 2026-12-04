import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import {
  guardBuyerAccountApi,
  jsonNoStore,
  requireClerkBuyer,
} from "@/lib/buyer-account/http";
import type { BuyerSessionPublic } from "@/lib/buyer-account/store";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const deleteSchema = z.union([
  z.object({ sessionId: z.string().min(4).max(120) }),
  z.object({ revokeOthers: z.literal(true) }),
]);

type ClerkSessionLike = {
  id: string;
  userId: string;
  lastActiveAt: number;
  latestActivity?: {
    browserName?: string | null;
    deviceType?: string | null;
    city?: string | null;
    country?: string | null;
  } | null;
};

function formatLastActive(ms: number, current: boolean): string {
  if (current) return "Aktif sekarang";
  try {
    const d = new Date(ms);
    return `${d.toLocaleDateString("id-ID", {
      day: "numeric",
      month: "short",
      timeZone: "Asia/Jakarta",
    })}, ${d.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Jakarta",
    })} WIB`;
  } catch {
    return "";
  }
}

function formatClerkSession(
  s: ClerkSessionLike,
  currentSessionId: string,
): BuyerSessionPublic {
  const current = s.id === currentSessionId;
  const browser = s.latestActivity?.browserName?.trim();
  const device = s.latestActivity?.deviceType?.trim();
  const label = [browser, device].filter(Boolean).join(" · ") || "Browser Web";
  const city = s.latestActivity?.city?.trim();
  const country = s.latestActivity?.country?.trim();
  const location = [city, country].filter(Boolean).join(", ") || "AXVARA Web";
  return {
    id: s.id,
    label,
    location,
    lastActive: formatLastActive(s.lastActiveAt, current),
    current,
  };
}

async function listOwnedActiveSessions(
  userId: string,
  currentSessionId: string,
): Promise<BuyerSessionPublic[]> {
  const client = await clerkClient();
  const list = await client.sessions.getSessionList({
    userId,
    status: "active",
    limit: 20,
  });
  const rows = Array.isArray(list?.data) ? (list.data as ClerkSessionLike[]) : [];
  return rows
    .sort((a, b) => Number(b.lastActiveAt ?? 0) - Number(a.lastActiveAt ?? 0))
    .map((s) => formatClerkSession(s, currentSessionId));
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const sessions = await listOwnedActiveSessions(auth.user.id, auth.sessionId);
  return jsonNoStore({ ok: true, sessions });
}

export async function DELETE(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyer(req);
  if (!auth.ok) return auth.response;

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const parsed = deleteSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore({ error: "Permintaan pencabutan sesi tidak valid." }, 400);
  }

  const client = await clerkClient();
  const owned = await listOwnedActiveSessions(auth.user.id, auth.sessionId);
  const ownedIds = new Set(owned.map((s) => s.id));

  if ("revokeOthers" in parsed.data) {
    for (const s of owned) {
      if (!s.current) {
        await client.sessions.revokeSession(s.id).catch(() => {});
      }
    }
  } else if (
    parsed.data.sessionId !== auth.sessionId &&
    ownedIds.has(parsed.data.sessionId)
  ) {
    await client.sessions.revokeSession(parsed.data.sessionId);
  }

  const sessions = await listOwnedActiveSessions(auth.user.id, auth.sessionId);
  return jsonNoStore({ ok: true, sessions });
}
