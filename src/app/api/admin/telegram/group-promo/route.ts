// GET/POST /api/admin/telegram/group-promo — Kelola share promo channel ke grup
// Telegram (userbot): konfigurasi, jeda darurat, daftar grup + mode, dan ringkasan
// antrean. Hanya admin; tidak pernah mengirim pesan ke grup dari sini.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import { readJsonBody } from "@/lib/http-body";
import { checkRateLimit } from "@/lib/rateLimit";
import { getChat } from "@/lib/telegram/api";
import {
  GROUP_PROMO_CONFIG_KEY,
  GROUP_PROMO_DAILY_STARS_CAP_MAX,
  GROUP_PROMO_PAID_STARS_MAX,
  GROUP_PROMO_STARS_SPENT_KEY,
  parseStarsSpentToday,
  GROUP_PROMO_MIN_GAP_SEC_MAX,
  GROUP_PROMO_MIN_GAP_SEC_MIN,
  GROUP_PROMO_PAUSE_KEY,
  GROUP_PROMO_SLOTS,
  GROUP_PROMO_VARIANTS,
  isGroupPromoPaused,
  parseGroupPromoConfig,
  parseGroupPromoPause,
  wibBusinessDate,
  type GroupPromoConfig,
} from "@/lib/telegram/group-promo/config";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const CHAT_ID_PATTERN = /^-100\d{5,20}$/;
const USERNAME_PATTERN = /^(?:https?:\/\/)?(?:t\.me\/)?@?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/;
const modeSchema = z.enum(GROUP_PROMO_VARIANTS as unknown as [string, ...string[]]);

const saveConfigSchema = z.object({
  action: z.literal("save_config"),
  enabled: z.boolean(),
  slots: z.object({
    morning: z.boolean(), games: z.boolean(), pedia: z.boolean(), evening: z.boolean(),
  }).strict(),
  minGapSec: z.number().int().min(GROUP_PROMO_MIN_GAP_SEC_MIN).max(GROUP_PROMO_MIN_GAP_SEC_MAX),
  dailyStarsCap: z.number().int().min(0).max(GROUP_PROMO_DAILY_STARS_CAP_MAX).optional(),
}).strict();

const pauseSchema = z.object({
  action: z.literal("pause"),
  hours: z.number().int().min(1).max(72),
}).strict();

const resumeSchema = z.object({ action: z.literal("resume") }).strict();

const addGroupSchema = z.object({
  action: z.literal("add_group"),
  username: z.string().trim().min(1).max(120).optional(),
  chat_id: z.string().trim().max(32).optional(),
  mode: modeSchema,
  notes: z.string().trim().max(200).optional(),
}).strict();

const updateGroupSchema = z.object({
  action: z.literal("update_group"),
  id: z.number().int().positive(),
  mode: modeSchema.optional(),
  enabled: z.boolean().optional(),
  notes: z.string().trim().max(200).nullable().optional(),
  paid_stars: z.number().int().min(0).max(GROUP_PROMO_PAID_STARS_MAX).optional(),
  cta_channel: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
  custom_emoji: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
}).strict();

const removeGroupSchema = z.object({
  action: z.literal("remove_group"),
  id: z.number().int().positive(),
}).strict();

const UPSERT_SETTING =
  `INSERT INTO store_settings(key, value, updated_at) VALUES(?, ?, datetime('now'))
   ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`;

async function loadState(db: DatabaseAccess, now = new Date()) {
  const settings = await db.queryFirst(
    `SELECT (SELECT value FROM store_settings WHERE key=?) AS config,
            (SELECT value FROM store_settings WHERE key=?) AS pause,
            (SELECT value FROM store_settings WHERE key=?) AS stars_spent`,
    GROUP_PROMO_CONFIG_KEY, GROUP_PROMO_PAUSE_KEY, GROUP_PROMO_STARS_SPENT_KEY,
  );
  const config = parseGroupPromoConfig(settings?.config);
  const parsedPause = parseGroupPromoPause(settings?.pause);
  const pause = parsedPause ? { ...parsedPause, active: isGroupPromoPaused(parsedPause, now.getTime()) } : null;
  const businessDate = wibBusinessDate(now);
  const starsSpentToday = parseStarsSpentToday(settings?.stars_spent, businessDate);
  const [groups, counts, recent] = await Promise.all([
    db.queryAll(
      `SELECT g.id, g.chat_id, g.username, g.title, g.mode, g.enabled, g.notes, g.last_sent_at, g.last_status,
              g.last_error, g.consecutive_failures, g.deleted_count, g.disabled_reason, g.auto_switched_at, g.paid_stars, g.cta_channel, g.custom_emoji,
              (SELECT COUNT(*) FROM telegram_promo_group_deliveries d WHERE d.group_id=g.id AND d.status='sent') AS sent_total,
              (SELECT COUNT(*) FROM telegram_promo_group_deliveries d WHERE d.group_id=g.id AND d.status IN ('failed','unknown')) AS failed_total
         FROM telegram_promo_groups g ORDER BY g.enabled DESC, g.id`,
    ),
    db.queryAll(
      `SELECT slot, status, COUNT(*) AS n FROM telegram_promo_group_deliveries WHERE business_date=? GROUP BY slot, status`,
      businessDate,
    ),
    db.queryAll(
      `SELECT d.id, d.business_date, d.slot, d.group_id, g.title AS group_title, d.variant, d.status, d.attempts,
              d.next_attempt_at, d.message_id, d.error, d.sent_at, d.checked_at, d.updated_at
         FROM telegram_promo_group_deliveries d JOIN telegram_promo_groups g ON g.id=d.group_id
        ORDER BY d.updated_at DESC, d.id DESC LIMIT 50`,
    ),
  ]);
  const today: Record<string, Record<string, number>> = {};
  for (const slot of GROUP_PROMO_SLOTS) today[slot] = {};
  for (const row of counts) {
    const slot = String(row.slot);
    (today[slot] ??= {})[String(row.status)] = Number(row.n) || 0;
  }
  return { config, pause, businessDate, starsSpentToday, groups, today, recent };
}

async function saveSetting(db: DatabaseAccess, key: string, value: string) {
  await db.execRun(UPSERT_SETTING, key, value);
}

function normalizeUsername(raw: string): string | null {
  const match = USERNAME_PATTERN.exec(raw.trim());
  return match ? match[1] : null;
}

export async function GET(request: NextRequest) {
  if (!(await requireAdmin(request))) return json({ error: "unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.getD1()) return json({ error: "db_unavailable" }, 503);
  return json(await loadState(db));
}

export async function POST(request: NextRequest) {
  if (!(await requireAdmin(request))) return json({ error: "unauthorized" }, 401);
  const bounded = await readJsonBody(request, 4_000);
  if (!bounded.ok) return bounded.response;
  const raw = bounded.data ?? {};
  const action = (raw as { action?: unknown }).action;
  const db = createDatabaseAccess();
  if (!db.getD1()) return json({ error: "Database belum tersedia." }, 503);
  const invalid = (message: string) => json({ error: message }, 400);
  const done = async () => json({ ok: true, ...(await loadState(db)) });
  const nowIso = new Date().toISOString();

  if (action === "save_config") {
    const parsed = saveConfigSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message || "Pengaturan tidak valid.");
    const config: GroupPromoConfig = { enabled: parsed.data.enabled, slots: parsed.data.slots, minGapSec: parsed.data.minGapSec,
      dailyStarsCap: parsed.data.dailyStarsCap ?? parseGroupPromoConfig((await db.queryFirst(`SELECT value FROM store_settings WHERE key=?`, GROUP_PROMO_CONFIG_KEY))?.value).dailyStarsCap };
    await saveSetting(db, GROUP_PROMO_CONFIG_KEY, JSON.stringify(config));
    return done();
  }

  if (action === "pause") {
    const parsed = pauseSchema.safeParse(raw);
    if (!parsed.success) return invalid("Durasi jeda harus 1–72 jam.");
    const until = new Date(Date.now() + parsed.data.hours * 3_600_000).toISOString();
    await saveSetting(db, GROUP_PROMO_PAUSE_KEY, JSON.stringify({ until, reason: "admin" }));
    return done();
  }

  if (action === "resume") {
    if (!resumeSchema.safeParse(raw).success) return invalid("Permintaan tidak valid.");
    await db.execRun(`DELETE FROM store_settings WHERE key=?`, GROUP_PROMO_PAUSE_KEY);
    return done();
  }

  if (action === "add_group") {
    const parsed = addGroupSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error.issues[0]?.message || "Data grup tidak valid.");
    const { username: rawUsername, chat_id: rawChatId, mode, notes } = parsed.data;
    if ((rawUsername ? 1 : 0) + (rawChatId ? 1 : 0) !== 1) return invalid("Isi salah satu: username atau chat_id grup.");
    let target: string;
    if (rawChatId) {
      if (!CHAT_ID_PATTERN.test(rawChatId)) return invalid("chat_id harus berbentuk -100… (supergrup).");
      target = rawChatId;
    } else {
      const handle = normalizeUsername(rawUsername!);
      if (!handle) return invalid("Username grup tidak valid (5–32 karakter huruf/angka/garis bawah).");
      target = `@${handle}`;
    }
    if (!checkRateLimit(request, "products:write")) {
      return json({ error: "Terlalu banyak permintaan. Coba lagi sebentar lagi." }, 429);
    }
    const chat = await getChat(target).catch(() => null);
    if (!chat?.ok || !chat.result) return invalid("Grup tidak ditemukan oleh bot (pastikan grup publik atau bot ada di dalamnya).");
    if (chat.result.type !== "supergroup") return invalid("Hanya supergrup yang didukung (bukan grup biasa/channel).");
    const chatId = String(chat.result.id);
    if (!CHAT_ID_PATTERN.test(chatId)) return invalid("ID grup dari Telegram tidak valid.");
    const info = chat.result as { title?: string; username?: string };
    const title = String(info.title ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 120);
    if (!title) return invalid("Judul grup tidak terbaca dari Telegram.");
    const username = info.username ? String(info.username).slice(0, 64) : rawUsername ? normalizeUsername(rawUsername) : null;
    const exists = await db.queryFirst(`SELECT id FROM telegram_promo_groups WHERE chat_id=?`, chatId);
    if (exists) return json({ error: "Grup sudah terdaftar." }, 409);
    await db.execRun(
      `INSERT INTO telegram_promo_groups (chat_id, username, title, mode, enabled, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      chatId, username, title, mode, notes || null, nowIso, nowIso,
    );
    return done();
  }

  if (action === "update_group") {
    const parsed = updateGroupSchema.safeParse(raw);
    if (!parsed.success) return invalid("Data grup tidak valid.");
    const { id, mode, enabled, notes, paid_stars: paidStars, cta_channel: ctaChannel, custom_emoji: customEmoji } = parsed.data;
    if (mode === undefined && enabled === undefined && notes === undefined && paidStars === undefined && ctaChannel === undefined && customEmoji === undefined) return invalid("Tidak ada perubahan.");
    const group = await db.queryFirst(`SELECT id FROM telegram_promo_groups WHERE id=?`, id);
    if (!group) return json({ error: "Grup tidak ditemukan." }, 404);
    const sets: string[] = ["updated_at=?"];
    const params: unknown[] = [nowIso];
    if (mode !== undefined) { sets.push("mode=?"); params.push(mode); }
    if (notes !== undefined) { sets.push("notes=?"); params.push(notes || null); }
    if (paidStars !== undefined) { sets.push("paid_stars=?"); params.push(paidStars); }
    if (ctaChannel !== undefined) { sets.push("cta_channel=?"); params.push(ctaChannel === true || ctaChannel === 1 ? 1 : 0); }
    if (customEmoji !== undefined) { sets.push("custom_emoji=?"); params.push(customEmoji === true || customEmoji === 1 ? 1 : 0); }
    if (enabled === true) sets.push("enabled=1", "disabled_reason=NULL", "consecutive_failures=0");
    if (enabled === false) { sets.push("enabled=0", "disabled_reason=?"); params.push("admin"); }
    const d1 = db.getD1()!;
    const statements = [d1.prepare(`UPDATE telegram_promo_groups SET ${sets.join(", ")} WHERE id=?`).bind(...params, id)];
    if (mode !== undefined) {
      statements.push(d1.prepare(`UPDATE telegram_promo_group_deliveries SET variant=?, updated_at=? WHERE group_id=? AND status='pending'`).bind(mode, nowIso, id));
    }
    if (enabled === false) {
      statements.push(d1.prepare(`UPDATE telegram_promo_group_deliveries SET status='skipped', error='group_disabled', updated_at=? WHERE group_id=? AND status='pending'`).bind(nowIso, id));
    }
    await d1.batch(statements);
    return done();
  }

  if (action === "remove_group") {
    const parsed = removeGroupSchema.safeParse(raw);
    if (!parsed.success) return invalid("Data grup tidak valid.");
    const d1 = db.getD1()!;
    await d1.batch([
      d1.prepare(`DELETE FROM telegram_promo_group_deliveries WHERE group_id=?`).bind(parsed.data.id),
      d1.prepare(`DELETE FROM telegram_promo_groups WHERE id=?`).bind(parsed.data.id),
    ]);
    return done();
  }

  return json({ error: "Aksi tidak valid." }, 400);
}
