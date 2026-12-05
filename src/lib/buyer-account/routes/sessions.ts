import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/http-body";
import type { Locale } from "@/lib/i18n/locale";
import {
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireClerkBuyerId,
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

function formatLastActive(ms: number, current: boolean, locale: Locale): string {
  if (current) {
    return locale === "en" ? "Active now" : "Aktif sekarang";
  }
  try {
    const d = new Date(ms);
    const dateLocale = locale === "en" ? "en-GB" : "id-ID";
    return `${d.toLocaleDateString(dateLocale, {
      day: "numeric",
      month: "short",
      timeZone: "Asia/Jakarta",
    })}, ${d.toLocaleTimeString(dateLocale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Jakarta",
    })} WIB`;
  } catch {
    return "";
  }
}

function formatClerkSession(
  s: ClerkSessionLike,
  currentSessionId: string,
  locale: Locale,
): BuyerSessionPublic {
  const current = s.id === currentSessionId;
  const browser = s.latestActivity?.browserName?.trim();
  const device = s.latestActivity?.deviceType?.trim();
  const defaultLabel = locale === "en" ? "Web Browser" : "Browser Web";
  const label = [browser, device].filter(Boolean).join(" · ") || defaultLabel;
  const city = s.latestActivity?.city?.trim();
  const country = s.latestActivity?.country?.trim();
  const location = [city, country].filter(Boolean).join(", ") || "AXVARA Web";
  return {
    id: s.id,
    label,
    location,
    lastActive: formatLastActive(s.lastActiveAt, current, locale),
    current,
  };
}

async function listOwnedActiveSessions(
  userId: string,
  currentSessionId: string,
  locale: Locale,
  maxPages = 1,
): Promise<BuyerSessionPublic[]> {
  const client = await clerkClient();
  const seen = new Set<string>();
  const all: ClerkSessionLike[] = [];
  const pageSize = maxPages > 1 ? 100 : 20;
  for (let page = 0; page < maxPages; page++) {
    const list = await client.sessions.getSessionList({
      userId,
      status: "active",
      limit: pageSize,
      ...(page > 0 ? { offset: page * pageSize } : {}),
    });
    const rows = Array.isArray(list?.data) ? (list.data as ClerkSessionLike[]) : [];
    for (const row of rows) {
      if (row.userId === userId && !seen.has(row.id)) {
        seen.add(row.id);
        all.push(row);
      }
    }
    if (rows.length < pageSize) break;
  }
  return all
    .sort((a, b) => Number(b.lastActiveAt ?? 0) - Number(a.lastActiveAt ?? 0))
    .map((s) => formatClerkSession(s, currentSessionId, locale));
}

export async function GET(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (auth.authSource !== "clerk") {
    return jsonNoStore({ error: "unauthorized" }, 401);
  }

  try {
    const sessions = await listOwnedActiveSessions(auth.userId, auth.sessionId, locale);
    return jsonNoStore({ ok: true, sessions });
  } catch {
    return jsonNoStore({ error: "service_unavailable" }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const locale = buyerRequestLocale(req);
  const blocked = guardBuyerAccountApi(req, "account:security_write");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (auth.authSource !== "clerk") {
    return jsonNoStore({ error: "unauthorized" }, 401);
  }

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;

  const parsed = deleteSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      {
        error: pickBuyerCopy(
          locale,
          "Permintaan pencabutan sesi tidak valid.",
          "Invalid session revocation request.",
        ),
      },
      400,
    );
  }

  try {
    const client = await clerkClient();
    if ("revokeOthers" in parsed.data) {
      const owned = await listOwnedActiveSessions(auth.userId, auth.sessionId, locale, 5);
      for (const s of owned) {
        if (!s.current) {
          await client.sessions.revokeSession(s.id).catch(() => {});
        }
      }
    } else if (parsed.data.sessionId !== auth.sessionId) {
      const targetSessionId = parsed.data.sessionId;
      let ownedMatch = false;
      if (typeof client.sessions.getSession === "function") {
        const target = (await client.sessions.getSession(targetSessionId).catch(() => null)) as ClerkSessionLike | null;
        ownedMatch = Boolean(target && target.userId === auth.userId);
      } else {
        const owned = await listOwnedActiveSessions(auth.userId, auth.sessionId, locale, 5);
        ownedMatch = owned.some((s) => s.id === targetSessionId);
      }
      if (ownedMatch) {
        await client.sessions.revokeSession(targetSessionId);
      }
    }

    const sessions = await listOwnedActiveSessions(auth.userId, auth.sessionId, locale);
    return jsonNoStore({ ok: true, sessions });
  } catch {
    return jsonNoStore({ error: "service_unavailable" }, 503);
  }
}
