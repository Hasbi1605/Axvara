// GET/POST /api/admin/telegram/channel — Kelola pengaturan Channel Resmi Telegram
// (@axvaratech), Smart Force-Join, auto-promo channel/DM, dan verifikasi status admin bot.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { checkRateLimit } from "@/lib/rateLimit";
import { createChatInviteLink, ensureWebhookAllowedUpdates } from "@/lib/telegram/api";
import { postWelcomePin } from "@/lib/telegram/channel-welcome-post";
import { createDatabaseAccess } from "@/lib/db-access";
import {
  DEFAULT_FORCE_SUB_CACHE_TTL_SEC,
  MAX_FORCE_SUB_CACHE_TTL_SEC,
  MIN_FORCE_SUB_CACHE_TTL_SEC,
  normalizeChannelUsername,
  normalizeWelcomeInviteLink,
  readTelegramChannelConfig,
  saveTelegramChannelConfig,
  verifyBotChannelAdmin,
} from "@/lib/telegram/force-sub";
import { TELEGRAM_PROMO_SETTINGS_KEY } from "@/lib/telegram/promo-broadcast";

/** Sama dengan `TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY` (restock-card-detector.ts); literal agar route ringan. */
const TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY = "telegram_restock_cards_enabled";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const saveSchema = z.object({
  action: z.literal("save"),
  channelUsername: z.string().trim().min(1).max(120),
  channelTitle: z.string().trim().min(1).max(80).optional(),
  forceSubEnabled: z.boolean(),
  channelPromoEnabled: z.boolean(),
  gamesPromoEnabled: z.boolean().optional(),
  pediaPromoEnabled: z.boolean().optional(),
  dmPromoEnabled: z.boolean().optional(),
  cacheTtlSeconds: z.number().int().min(MIN_FORCE_SUB_CACHE_TTL_SEC).max(MAX_FORCE_SUB_CACHE_TTL_SEC).optional(),
  welcomeEnabled: z.boolean().optional(),
  restockCardsEnabled: z.boolean().optional(),
}).strict();

const welcomeActionSchema = z.object({
  action: z.enum(["create_welcome_invite", "post_welcome_pin"]),
}).strict();

const verifySchema = z.object({
  action: z.literal("verify"),
  channelUsername: z.string().trim().max(120).optional(),
}).strict();

async function readDmPromoEnabled(db = createDatabaseAccess()): Promise<boolean> {
  if (!db.getD1()) return true;
  const row = await db.queryFirst(
    `SELECT value FROM store_settings WHERE key=?`,
    TELEGRAM_PROMO_SETTINGS_KEY,
  ).catch(() => null);
  return String(row?.value ?? "").trim().toLowerCase() !== "false";
}

/** Kartu restok DM: default MATI — hanya nilai "true" yang menyalakan. */
async function readRestockCardsEnabled(db = createDatabaseAccess()): Promise<boolean> {
  if (!db.getD1()) return false;
  const row = await db.queryFirst(
    `SELECT value FROM store_settings WHERE key=?`,
    TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY,
  ).catch(() => null);
  return String(row?.value ?? "").trim().toLowerCase() === "true";
}

export async function GET(request: NextRequest) {
  if (!(await requireAdmin(request))) return json({ error: "unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.getD1()) return json({ error: "db_unavailable" }, 503);
  const [config, dmPromoEnabled, restockCardsEnabled] = await Promise.all([
    readTelegramChannelConfig(db, { bypassMemo: true }),
    readDmPromoEnabled(db),
    readRestockCardsEnabled(db),
  ]);
  return json({ config, dmPromoEnabled, restockCardsEnabled });
}

export async function POST(request: NextRequest) {
  if (!(await requireAdmin(request))) return json({ error: "unauthorized" }, 401);
  const bounded = await readJsonBody(request, 4_000);
  if (!bounded.ok) return bounded.response;
  const raw = bounded.data ?? {};
  const action = (raw as { action?: unknown }).action;

  if (action === "verify") {
    const parsed = verifySchema.safeParse(raw);
    if (!parsed.success) return json({ error: "Permintaan verifikasi tidak valid." }, 400);
    const db = createDatabaseAccess();
    const saved = await readTelegramChannelConfig(db, { bypassMemo: true });
    const target = parsed.data.channelUsername ? parsed.data.channelUsername : saved.channelUsername;
    const verification = await verifyBotChannelAdmin(target);
    return json(verification, 200);
  }

  if (action === "save") {
    const parsed = saveSchema.safeParse(raw);
    if (!parsed.success) {
      return json({ error: parsed.error.issues[0]?.message || "Pengaturan channel tidak valid." }, 400);
    }
    const username = normalizeChannelUsername(parsed.data.channelUsername);
    if (!username) {
      return json({ error: "Username channel tidak valid (4–32 karakter huruf/angka/garis bawah, diawali huruf)." }, 400);
    }
    const db = createDatabaseAccess();
    if (!db.getD1()) return json({ error: "Database belum tersedia." }, 503);
    const config = await saveTelegramChannelConfig({
      channelUsername: username,
      channelTitle: parsed.data.channelTitle,
      forceSubEnabled: parsed.data.forceSubEnabled,
      channelPromoEnabled: parsed.data.channelPromoEnabled,
      gamesPromoEnabled: parsed.data.gamesPromoEnabled,
      pediaPromoEnabled: parsed.data.pediaPromoEnabled,
      cacheTtlSeconds: parsed.data.cacheTtlSeconds ?? DEFAULT_FORCE_SUB_CACHE_TTL_SEC,
      welcomeEnabled: parsed.data.welcomeEnabled,
    }, db);
    let dmPromoEnabled = await readDmPromoEnabled(db);
    if (typeof parsed.data.dmPromoEnabled === "boolean") {
      dmPromoEnabled = parsed.data.dmPromoEnabled;
      await db.execRun(
        `INSERT INTO store_settings(key, value, updated_at) VALUES(?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
        TELEGRAM_PROMO_SETTINGS_KEY,
        dmPromoEnabled ? "true" : "false",
      );
    }
    let restockCardsEnabled = await readRestockCardsEnabled(db);
    if (typeof parsed.data.restockCardsEnabled === "boolean") {
      restockCardsEnabled = parsed.data.restockCardsEnabled;
      await db.execRun(
        `INSERT INTO store_settings(key, value, updated_at) VALUES(?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`,
        TELEGRAM_RESTOCK_CARDS_SETTINGS_KEY,
        restockCardsEnabled ? "true" : "false",
      );
    }
    const webhookSync = parsed.data.welcomeEnabled === true
      ? await ensureWebhookAllowedUpdates()
      : null;
    return json({
      ok: true,
      config,
      dmPromoEnabled,
      restockCardsEnabled,
      ...(webhookSync ? { webhook_synced: webhookSync.synced, webhook_missing_updates: webhookSync.synced ? [] : webhookSync.missingBefore } : {}),
    });
  }

  if (action === "create_welcome_invite" || action === "post_welcome_pin") {
    if (!welcomeActionSchema.safeParse(raw).success) return json({ error: "Permintaan tidak valid." }, 400);
    if (!checkRateLimit(request, "products:write")) {
      return json({ error: "Terlalu banyak permintaan. Coba lagi sebentar lagi." }, 429);
    }
    const db = createDatabaseAccess();
    if (!db.getD1()) return json({ error: "Database belum tersedia." }, 503);
    const config = await readTelegramChannelConfig(db, { bypassMemo: true });

    if (action === "create_welcome_invite") {
      const res = await createChatInviteLink({
        chat_id: `@${config.channelUsername}`,
        name: "AXVARA welcome",
        creates_join_request: true,
      }).catch(() => null);
      const link = normalizeWelcomeInviteLink(res?.result?.invite_link);
      if (!res?.ok || !link) {
        return json({
          error: String(res?.description || "Gagal membuat tautan undangan. Pastikan bot Admin channel dengan hak \"Undang pengguna lewat tautan\".").slice(0, 200),
        }, 502);
      }
      const saved = await saveTelegramChannelConfig({ welcomeInviteLink: link }, db);
      const webhookSync = await ensureWebhookAllowedUpdates();
      return json({
        ok: true,
        config: saved,
        webhook_synced: webhookSync.synced,
        webhook_missing_updates: webhookSync.synced ? [] : webhookSync.missingBefore,
      });
    }

    const result = await postWelcomePin(config, db);
    if (!result.ok) return json({ error: result.error, unknown: result.unknown === true }, 502);
    return json(result);
  }

  return json({ error: "Aksi tidak valid." }, 400);
}
