// src/lib/telegram/group-promo/tick.ts — Tick share promo channel ke grup Telegram
// (userbot). Dipanggil tiap menit dari cron-lite `promo` dengan budget D1 sendiri.
// Per tick: MAKS 1 kirim + MAKS 1 cek penghapusan. Tidak pernah melempar ke pemanggil
// (error dicatat di ringkasan). Tidak pernah mencatat/alert secret atau token.
//
// Alur: gerbang (userbot/config/jeda) -> discover sumber (post channel yang baru
// terkirim) -> expire antrean basi -> kirim 1 grup (jeda antar kirim + jitter) -> cek 1
// pesan terkirim apakah dihapus bot anti-forward.

import type { DatabaseAccess } from "@/lib/db-access";
import type { D1Statement } from "@/lib/db";
import { TELEGRAM_PROMO_TEMPLATE_ID } from "@/lib/broadcasts/model";
import { loadCurrentFxSnapshot } from "@/lib/payments/market-snapshot";
import { siteOrigin } from "@/lib/site-url";
import { getChat, sendMessage } from "@/lib/telegram/api";
import { getUserbotConfig, sendChannelAdminAlert } from "@/lib/telegram/channel-sender-status";
import { promoCampaignId } from "@/lib/telegram/promo-broadcast";
import { gamesPediaCampaignId } from "@/lib/telegram/promo-games-pedia-slot";
import {
  classifyGroupCheckResponse,
  classifyGroupForwardResponse,
  GROUP_SOFT_FAIL_DISABLE_AT,
  textVariantFor,
  type ForwardAction,
} from "./classify";
import {
  GROUP_PROMO_CONFIG_KEY,
  GROUP_PROMO_LAST_SENT_KEY,
  GROUP_PROMO_PAUSE_KEY,
  GROUP_PROMO_SLOTS,
  GROUP_PROMO_STARS_SPENT_KEY,
  groupIdempotencyKey,
  isGroupPromoPaused,
  parseGroupPromoConfig,
  parseGroupPromoPause,
  parseStarsSpentToday,
  wibBusinessDate,
  type GroupPromoConfig,
  type GroupPromoSlot,
  type GroupPromoVariant,
} from "./config";
import { buildEnglishLinkVariant, buildEnglishTextVariant, toTextVariant } from "./variants";

export const GROUP_PROMO_FORWARD_TIMEOUT_MS = 12_000;
export const GROUP_PROMO_MIN_TIME_LEFT_MS = 16_000;
/** Antrean sebuah slot kedaluwarsa bila sumbernya sudah lebih tua dari ini. */
export const GROUP_PROMO_SLOT_TTL_MS = 4 * 3_600_000;
/** Post channel yang dianggap "baru terkirim" untuk di-discover. */
// 2 jam: cukup untuk retry kirim channel, tapi slot lama (mis. saat deploy/jeda) tidak ikut menumpuk.
export const GROUP_PROMO_DISCOVER_WINDOW_MS = 2 * 3_600_000;
export const GROUP_PROMO_JITTER_MAX_MS = 30_000;
export const GROUP_PROMO_CHECK_MIN_AGE_MS = 10 * 60_000;
export const GROUP_PROMO_CHECK_MAX_AGE_MS = 90 * 60_000;
export const GROUP_PROMO_STALE_SENDING_MS = 5 * 60_000;
export const GROUP_PROMO_RETENTION_DAYS = 30;
const STAGING_RETRY_SEC = 120;
const STAGING_MAX_ATTEMPTS = 3;
const PEER_FLOOD_PAUSE_SEC = 24 * 3600;
/** Store key: FLOOD_WAIT grup terakhir {groupId, at} untuk mendeteksi batasan seluruh akun. */
export const GROUP_PROMO_FLOOD_SEEN_KEY = "telegram_group_promo_flood_seen";
/** FLOOD_WAIT di grup BERBEDA dalam jendela ini = batasan akun -> jeda global. */
export const GROUP_FLOOD_ACCOUNT_WINDOW_MS = 15 * 60_000;
/** FLOOD_WAIT lebih lama dari ini: lewati delivery slot ini (harga/stok promo sudah basi). */
export const GROUP_FLOOD_SKIP_AFTER_SEC = 3600;

const CHANNEL_NUMERIC_ID_PATTERN = /^-100\d{5,20}$/;
const CHANNEL_USERNAME_PATTERN = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/;

export type GroupPromoTickSummary = {
  skipped?: "no_userbot" | "no_d1" | "disabled" | "budget";
  paused?: boolean;
  discovered?: string;
  expired?: number;
  send?: string;
  check?: string;
  error?: string;
};

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => Number(v) || 0;

type TickContext = {
  db: DatabaseAccess;
  d1: NonNullable<ReturnType<DatabaseAccess["getD1"]>>;
  nowMs: number;
  nowIso: string;
  config: GroupPromoConfig;
  userbot: NonNullable<ReturnType<typeof getUserbotConfig>>;
  random: () => number;
  /** Stars yang sudah dibelanjakan hari ini (WIB), dibaca sekali di awal tick. */
  starsSpentToday: number;
};

const iso = (ms: number) => new Date(ms).toISOString();
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
const escapeAlert = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const safeCode = (text: string) => text.replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 60) || "unknown";

const SETTING_UPSERT =
  `INSERT INTO store_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
   ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`;

const stmt = (ctx: TickContext, sql: string, ...params: unknown[]): D1Statement => ctx.d1.prepare(sql).bind(...params);

function errorLabel(error: unknown): string {
  return error instanceof Error ? safeCode(error.name || "error") : "error";
}

// ---------------------------------------------------------------------------
// Proxy userbot
// ---------------------------------------------------------------------------

type ProxyResult = { status: number; body: unknown } | { error: "timeout" | "fetch_error" };

async function callUserbot(ctx: TickContext, payload: Record<string, unknown>): Promise<ProxyResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, GROUP_PROMO_FORWARD_TIMEOUT_MS);
  try {
    const response = await fetch(ctx.userbot.proxyUrl + "/tgu/forward", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "x-proxy-token": ctx.userbot.proxyToken,
      },
      body: JSON.stringify(payload),
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const msg = err instanceof Error ? err.message : "";
    return { error: timedOut || name === "TimeoutError" || name === "AbortError" || /timeout|abort/i.test(msg) ? "timeout" : "fetch_error" };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Discover
// ---------------------------------------------------------------------------

function candidateCampaignIds(now: Date): string[] {
  const ids: string[] = [];
  for (const date of [wibBusinessDate(now), wibBusinessDate(new Date(now.getTime() - 86_400_000))]) {
    ids.push(promoCampaignId(date, "morning"), promoCampaignId(date, "evening"));
    ids.push(gamesPediaCampaignId(date, "games"), gamesPediaCampaignId(date, "pedia"));
  }
  return ids;
}

type SnapshotPromo = {
  businessDate?: unknown; slot?: unknown; bannerUrl?: unknown; bannerMode?: unknown;
  channelMessagesHtml?: unknown; messagesHtml?: unknown;
};

async function discoverSource(ctx: TickContext, now: Date): Promise<string | undefined> {
  const ids = candidateCampaignIds(now);
  const row = await ctx.db.queryFirst(
    `SELECT d.campaign_id, d.destination, d.provider_id, c.snapshot_json
       FROM broadcast_deliveries d
       JOIN broadcast_campaigns c ON c.id=d.campaign_id
      WHERE d.campaign_id IN (${ids.map(() => "?").join(",")})
        AND d.channel='telegram_channel' AND d.status='sent'
        AND c.template_id=?
        AND julianday(d.updated_at) >= julianday(?)
        AND NOT EXISTS (SELECT 1 FROM telegram_promo_group_sources s WHERE s.campaign_id=d.campaign_id)
      ORDER BY d.updated_at, d.id LIMIT 1`,
    ...ids, TELEGRAM_PROMO_TEMPLATE_ID, iso(ctx.nowMs - GROUP_PROMO_DISCOVER_WINDOW_MS),
  );
  if (!row) return undefined;

  let promo: SnapshotPromo | undefined;
  try { promo = (JSON.parse(str(row.snapshot_json)) as { promo?: SnapshotPromo }).promo; } catch { promo = undefined; }
  const slot = str(promo?.slot) as GroupPromoSlot;
  const businessDate = str(promo?.businessDate);
  const html = [promo?.channelMessagesHtml, promo?.messagesHtml]
    .map((list) => (Array.isArray(list) && typeof list[0] === "string" ? list[0] : ""))
    .find(Boolean) ?? "";
  if (!GROUP_PROMO_SLOTS.includes(slot) || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || !html) return "bad_snapshot";

  let progress: { channelMessageId?: unknown; lastMessageId?: unknown; channelChatId?: unknown } = {};
  try { progress = JSON.parse(str(row.provider_id)) ?? {}; } catch { progress = {}; }
  const rawId = progress.channelMessageId ?? progress.lastMessageId;
  const messageId = typeof rawId === "string" && /^\d+$/.test(rawId) ? rawId : typeof rawId === "number" && Number.isInteger(rawId) && rawId > 0 ? String(rawId) : "";
  let chatId = typeof progress.channelChatId === "string" && CHANNEL_NUMERIC_ID_PATTERN.test(progress.channelChatId) ? progress.channelChatId : "";
  if (messageId && !chatId) {
    const handle = CHANNEL_USERNAME_PATTERN.exec(str(row.destination));
    if (handle) {
      try {
        const chat = await getChat(`@${handle[1]}`);
        const id = chat.ok && chat.result ? String(chat.result.id) : "";
        if (CHANNEL_NUMERIC_ID_PATTERN.test(id)) chatId = id;
      } catch { /* dicoba lagi tick berikutnya */ }
    }
    if (!chatId) return "channel_lookup_failed";
  }

  const bannerUrl = promo?.bannerMode === "link_preview" && typeof promo.bannerUrl === "string" ? promo.bannerUrl : null;
  const ready = Boolean(messageId && chatId) && ctx.config.slots[slot];
  const retentionDate = wibBusinessDate(new Date(ctx.nowMs - GROUP_PROMO_RETENTION_DAYS * 86_400_000));
  const statements: D1Statement[] = [
    stmt(ctx,
      `INSERT OR IGNORE INTO telegram_promo_group_sources
         (business_date, slot, campaign_id, channel_chat_id, channel_message_id, channel_html, banner_url, en_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      businessDate, slot, str(row.campaign_id), chatId || null, messageId || null, html, bannerUrl, ctx.nowIso, ctx.nowIso),
  ];
  if (ready) {
    statements.push(stmt(ctx,
      `INSERT OR IGNORE INTO telegram_promo_group_deliveries
         (business_date, slot, group_id, variant, status, attempts, next_attempt_at, created_at, updated_at)
       SELECT ?, ?, id, mode, 'pending', 0, ?, ?, ? FROM telegram_promo_groups WHERE enabled=1`,
      businessDate, slot, ctx.nowIso, ctx.nowIso, ctx.nowIso));
    // Slot baru menggantikan antrean slot lama: tiap grup tidak menerima promo bertumpuk.
    statements.push(stmt(ctx,
      `UPDATE telegram_promo_group_deliveries SET status='skipped', error='superseded', updated_at=?
        WHERE status='pending' AND NOT (business_date=? AND slot=?)`,
      ctx.nowIso, businessDate, slot));
  }
  // Retensi: sekali per slot baru (indeks UNIQUE/PK berawalan business_date).
  statements.push(
    stmt(ctx, `DELETE FROM telegram_promo_group_deliveries WHERE business_date < ?`, retentionDate),
    stmt(ctx, `DELETE FROM telegram_promo_group_sources WHERE business_date < ?`, retentionDate),
  );
  await ctx.d1.batch(statements);
  if (!messageId) return `${slot}:no_message_id`;
  if (!ready) return `${slot}:${ctx.config.slots[slot] ? "no_chat" : "slot_off"}`;
  return `${slot}:queued`;
}

// ---------------------------------------------------------------------------
// Expire
// ---------------------------------------------------------------------------

async function expireStale(ctx: TickContext): Promise<number> {
  const results = await ctx.d1.batch([
    stmt(ctx,
      `UPDATE telegram_promo_group_deliveries
          SET status='skipped', error='slot_expired', updated_at=?
        WHERE status='pending'
          AND EXISTS (SELECT 1 FROM telegram_promo_group_sources s
                       WHERE s.business_date=telegram_promo_group_deliveries.business_date
                         AND s.slot=telegram_promo_group_deliveries.slot AND s.created_at < ?)`,
      ctx.nowIso, iso(ctx.nowMs - GROUP_PROMO_SLOT_TTL_MS)),
    // Isolate mati di tengah kirim: hasil tidak pasti, tidak pernah dicoba ulang otomatis.
    stmt(ctx,
      `UPDATE telegram_promo_group_deliveries
          SET status='unknown', error='sending_stale', updated_at=?
        WHERE status='sending' AND updated_at < ?`,
      ctx.nowIso, iso(ctx.nowMs - GROUP_PROMO_STALE_SENDING_MS)),
  ]);
  return results.reduce((sum, r) => sum + num(r.meta?.changes), 0);
}

// ---------------------------------------------------------------------------
// Staging (varian non-forward)
// ---------------------------------------------------------------------------

type StagingResult = { messageId: string } | { skipped: string } | { failed: string };

type StagingColumn = "staging_text_id" | "staging_en_id" | "staging_en_text_id";
const STAGING_COLUMN: Record<Exclude<GroupPromoVariant, "forward">, StagingColumn> = {
  text: "staging_text_id",
  en: "staging_en_id",
  en_text: "staging_en_text_id",
};

/** Sufiks kombinasi varian teks per grup: ":nc" (tanpa channel), ":pe" (emoji biasa). "" = bawaan. */
export function comboSuffix(variant: GroupPromoVariant, row: Row): string {
  if (variant !== "text" && variant !== "en_text") return "";
  return (num(row.cta_channel) === 0 ? ":nc" : "") + (num(row.custom_emoji) === 0 ? ":pe" : "");
}

function extraStaging(row: Row, key: string): string {
  try {
    const map = JSON.parse(str(row.staging_extra) || "{}") as Record<string, unknown>;
    const v = map[key];
    return typeof v === "string" || typeof v === "number" ? String(v) : "";
  } catch {
    return "";
  }
}

async function ensureStaging(ctx: TickContext, row: Row, variant: Exclude<GroupPromoVariant, "forward">): Promise<StagingResult> {
  const suffix = comboSuffix(variant, row);
  const column = STAGING_COLUMN[variant];
  const cta = { includeChannel: !suffix.includes(":nc"), plainEmoji: suffix.includes(":pe") };
  const extraKey = `${variant}${suffix}`;
  const existing = suffix ? extraStaging(row, extraKey) : str(row[column]);
  if (existing) return { messageId: existing };
  const businessDate = str(row.business_date);
  const slot = str(row.slot);
  const html = str(row.channel_html);

  let text: string | null;
  if (variant === "text") {
    text = toTextVariant(html, undefined, cta);
  } else {
    if (str(row.en_status) === "unavailable") return { skipped: "fx_unavailable" };
    const fx = await loadCurrentFxSnapshot(ctx.d1, ctx.nowMs);
    text = variant === "en"
      ? buildEnglishLinkVariant(html, fx, siteOrigin(), undefined, ctx.nowMs)
      : buildEnglishTextVariant(html, fx, undefined, ctx.nowMs, cta);
    if (text == null) {
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_sources SET en_status='unavailable', updated_at=? WHERE business_date=? AND slot=?`, ctx.nowIso, businessDate, slot),
        stmt(ctx,
          `UPDATE telegram_promo_group_deliveries SET status='skipped', error='fx_unavailable', updated_at=?
            WHERE business_date=? AND slot=? AND status='pending' AND variant IN ('en','en_text')`,
          ctx.nowIso, businessDate, slot),
      ]);
      return { skipped: "fx_unavailable" };
    }
  }

  const bannerUrl = str(row.banner_url);
  try {
    const staged = await sendMessage(variant === "en" && bannerUrl
      ? {
          chat_id: ctx.userbot.stagingChatId,
          text,
          parse_mode: "HTML",
          link_preview_options: { url: bannerUrl, prefer_large_media: true, show_above_text: true },
        }
      : {
          chat_id: ctx.userbot.stagingChatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(cta.plainEmoji ? { plainEmoji: true } : {}),
        });
    if (!staged.ok || !staged.result?.message_id) return { failed: "staging_failed" };
    const messageId = String(staged.result.message_id);
    if (suffix) {
      await ctx.d1.prepare(
        `UPDATE telegram_promo_group_sources SET staging_extra=json_set(COALESCE(staging_extra,'{}'), ?, ?),
                en_status=CASE WHEN ? THEN 'ready' ELSE en_status END, updated_at=?
          WHERE business_date=? AND slot=?`,
      ).bind(`$."${extraKey}"`, messageId, variant === "text" ? 0 : 1, ctx.nowIso, businessDate, slot).run();
    } else {
      await ctx.d1.prepare(
        `UPDATE telegram_promo_group_sources SET ${column}=?, en_status=CASE WHEN ? THEN 'ready' ELSE en_status END, updated_at=?
          WHERE business_date=? AND slot=?`,
      ).bind(messageId, variant === "text" ? 0 : 1, ctx.nowIso, businessDate, slot).run();
    }
    return { messageId };
  } catch {
    return { failed: "staging_failed" };
  }
}

// ---------------------------------------------------------------------------
// Kirim satu grup
// ---------------------------------------------------------------------------

const PICK_SQL = `SELECT d.id AS delivery_id, d.business_date, d.slot, d.group_id, d.variant, d.attempts,
         g.chat_id, g.title, g.consecutive_failures, g.paid_stars, g.cta_channel, g.custom_emoji,
         s.channel_chat_id, s.channel_message_id, s.channel_html, s.banner_url,
         s.staging_text_id, s.staging_en_id, s.staging_en_text_id, s.staging_extra, s.en_status
    FROM telegram_promo_group_deliveries d
    JOIN telegram_promo_groups g ON g.id=d.group_id AND g.enabled=1
    JOIN telegram_promo_group_sources s ON s.business_date=d.business_date AND s.slot=d.slot
   WHERE d.status='pending' AND d.next_attempt_at <= ?
   ORDER BY d.next_attempt_at, d.id LIMIT 1`;

function setLastSentStatement(ctx: TickContext): D1Statement {
  return stmt(ctx, SETTING_UPSERT, GROUP_PROMO_LAST_SENT_KEY, ctx.nowIso);
}

/** Catat belanja Stars (hari WIB) — konservatif: dihitung juga untuk hasil 'unknown'. */
function starsSpendStatement(ctx: TickContext, paidStars: number): D1Statement {
  return stmt(ctx, SETTING_UPSERT, GROUP_PROMO_STARS_SPENT_KEY,
    JSON.stringify({ date: wibBusinessDate(new Date(ctx.nowMs)), stars: ctx.starsSpentToday + paidStars }));
}

function pauseStatement(ctx: TickContext, seconds: number, reason: string): D1Statement {
  return stmt(ctx, SETTING_UPSERT, GROUP_PROMO_PAUSE_KEY, JSON.stringify({ until: iso(ctx.nowMs + seconds * 1000), reason }));
}

/** Nonaktifkan grup dan lewati semua antrean pending-nya. */
function disableGroupStatements(ctx: TickContext, groupId: number, reason: string): D1Statement[] {
  return [
    stmt(ctx,
      `UPDATE telegram_promo_groups SET enabled=0, disabled_reason=?, last_status='failed', last_error=?, updated_at=? WHERE id=?`,
      reason, reason, ctx.nowIso, groupId),
    stmt(ctx,
      `UPDATE telegram_promo_group_deliveries SET status='skipped', error='group_disabled', updated_at=?
        WHERE group_id=? AND status='pending'`,
      ctx.nowIso, groupId),
  ];
}

async function sendOne(ctx: TickContext): Promise<string> {
  const row = await ctx.db.queryFirst(PICK_SQL, ctx.nowIso);
  if (!row) return "idle";
  const deliveryId = num(row.delivery_id);
  const groupId = num(row.group_id);
  const variant = str(row.variant) as GroupPromoVariant;
  const title = clip(str(row.title), 60);
  const businessDate = str(row.business_date);
  const slot = str(row.slot);
  const paidStars = Math.max(0, Math.floor(num(row.paid_stars)));

  if (paidStars > 0 && ctx.starsSpentToday + paidStars > ctx.config.dailyStarsCap) {
    await ctx.db.execRun(
      `UPDATE telegram_promo_group_deliveries SET status='skipped', error='stars_cap_reached', updated_at=? WHERE id=?`,
      ctx.nowIso, deliveryId);
    return "stars_cap_reached";
  }

  let fromChatId = ctx.userbot.stagingChatId;
  let messageId = str(row.channel_message_id);
  let dropAuthor = true;
  if (variant === "forward") {
    fromChatId = str(row.channel_chat_id);
    dropAuthor = false;
    if (!CHANNEL_NUMERIC_ID_PATTERN.test(fromChatId) || !messageId) {
      await ctx.db.execRun(
        `UPDATE telegram_promo_group_deliveries SET status='failed', error='source_unavailable', updated_at=? WHERE id=?`,
        ctx.nowIso, deliveryId);
      return "source_unavailable";
    }
  } else {
    const staging = await ensureStaging(ctx, row, variant);
    if ("skipped" in staging) {
      await ctx.db.execRun(
        `UPDATE telegram_promo_group_deliveries SET status='skipped', error=?, updated_at=? WHERE id=?`,
        staging.skipped, ctx.nowIso, deliveryId);
      return staging.skipped;
    }
    if ("failed" in staging) {
      const attempts = num(row.attempts) + 1;
      await ctx.db.execRun(
        attempts >= STAGING_MAX_ATTEMPTS
          ? `UPDATE telegram_promo_group_deliveries SET status='failed', attempts=?, error='staging_failed', updated_at=? WHERE id=?`
          : `UPDATE telegram_promo_group_deliveries SET attempts=?, error='staging_failed', next_attempt_at='${iso(ctx.nowMs + STAGING_RETRY_SEC * 1000)}', updated_at=? WHERE id=?`,
        attempts, ctx.nowIso, deliveryId);
      return "staging_failed";
    }
    messageId = staging.messageId;
  }

  // Klaim atomik + hitung percobaan SEBELUM fetch (isolate mati = 'sending' basi -> 'unknown').
  const claim = await ctx.db.execRun(
    `UPDATE telegram_promo_group_deliveries SET status='sending', attempts=attempts+1, updated_at=? WHERE id=? AND status='pending'`,
    ctx.nowIso, deliveryId);
  if (!num(claim.changes)) return "claim_lost";

  const result = await callUserbot(ctx, {
    op: "group_forward",
    fromChatId,
    messageId: Number(messageId),
    toChatId: str(row.chat_id),
    idempotencyKey: groupIdempotencyKey(businessDate, slot, groupId, `${variant}${comboSuffix(variant, row)}`),
    dropAuthor,
    ...(paidStars > 0 ? { allowPaidStars: paidStars } : {}),
  });
  const action: ForwardAction = "error" in result
    ? { kind: "unknown", reason: result.error === "timeout" ? "fetch_timeout" : "fetch_error" }
    : classifyGroupForwardResponse(result.status, result.body, variant);
  await applyForwardAction(ctx, row, action, { deliveryId, groupId, variant, title, paidStars });
  return action.kind;
}

async function applyForwardAction(
  ctx: TickContext,
  row: Row,
  action: ForwardAction,
  info: { deliveryId: number; groupId: number; variant: GroupPromoVariant; title: string; paidStars: number },
): Promise<void> {
  const { deliveryId, groupId, variant, title, paidStars } = info;
  const now = ctx.nowIso;
  const label = escapeAlert(title);
  const retryAt = (seconds: number) => iso(ctx.nowMs + seconds * 1000);
  const requeue = (seconds: number, error: string, refundAttempt: boolean) => stmt(ctx,
    `UPDATE telegram_promo_group_deliveries
        SET status='pending', next_attempt_at=?, error=?, attempts=${refundAttempt ? "MAX(attempts-1, 0)" : "attempts"}, updated_at=?
      WHERE id=?`,
    retryAt(seconds), error, now, deliveryId);
  const groupNote = (status: string, error: string | null) => stmt(ctx,
    `UPDATE telegram_promo_groups SET last_status=?, last_error=?, updated_at=? WHERE id=?`, status, error, now, groupId);

  switch (action.kind) {
    case "sent":
      await ctx.d1.batch([
        stmt(ctx,
          `UPDATE telegram_promo_group_deliveries
              SET status='sent', message_id=?, sent_at=?, error=NULL, next_attempt_at=NULL, updated_at=? WHERE id=?`,
          action.messageId, now, now, deliveryId),
        stmt(ctx,
          `UPDATE telegram_promo_groups
              SET last_sent_at=?, last_status='sent', last_error=NULL, consecutive_failures=0, updated_at=? WHERE id=?`,
          now, now, groupId),
        setLastSentStatement(ctx),
        ...(paidStars > 0 ? [starsSpendStatement(ctx, paidStars)] : []),
      ]);
      return;

    case "switch_to_text": {
      const next = textVariantFor(variant);
      await ctx.d1.batch([
        stmt(ctx,
          `UPDATE telegram_promo_groups SET mode=?, auto_switched_at=?, last_status='switched', last_error=?, updated_at=? WHERE id=?`,
          next, now, action.rpc, now, groupId),
        stmt(ctx,
          `UPDATE telegram_promo_group_deliveries
              SET variant=?, status='pending', next_attempt_at=?, error=?, updated_at=? WHERE id=?`,
          next, now, action.rpc, now, deliveryId),
        stmt(ctx,
          `UPDATE telegram_promo_group_deliveries SET variant=?, updated_at=?
            WHERE group_id=? AND status='pending' AND id<>? AND variant IN ('forward','en')`,
          next, now, groupId, deliveryId),
        setLastSentStatement(ctx),
      ]);
      await sendChannelAdminAlert(`ℹ️ Share grup "${label}" beralih ke mode ${next} (${escapeAlert(action.rpc)}).`);
      return;
    }

    case "slowmode":
      await ctx.d1.batch([requeue(action.retryAfter + 5, "SLOWMODE_WAIT", false), groupNote("slowmode", "SLOWMODE_WAIT"), setLastSentStatement(ctx)]);
      return;

    case "flood_wait": {
      // FLOOD_WAIT dari SATU grup (produksi 1 Des 2026: WTB/WTS ALIAN ±8 jam, grup lain terkirim
      // normal) cukup menunda grup itu. Jeda global hanya bila grup BERBEDA juga kena FLOOD_WAIT
      // dalam GROUP_FLOOD_ACCOUNT_WINDOW_MS (tanda batasan seluruh akun).
      const seenRow = await ctx.db.queryFirst(`SELECT value FROM store_settings WHERE key=?`, GROUP_PROMO_FLOOD_SEEN_KEY);
      let seen: { groupId?: unknown; at?: unknown } = {};
      try { seen = JSON.parse(str(seenRow?.value)) ?? {}; } catch { seen = {}; }
      const seenAt = Date.parse(str(seen.at));
      const accountWide = Number.isFinite(seenAt) && ctx.nowMs - seenAt <= GROUP_FLOOD_ACCOUNT_WINDOW_MS && num(seen.groupId) !== groupId;
      const failures = num(row.consecutive_failures) + 1;
      const disable = !accountWide && failures >= GROUP_SOFT_FAIL_DISABLE_AT;
      const longWait = action.retryAfter > GROUP_FLOOD_SKIP_AFTER_SEC;
      await ctx.d1.batch([
        longWait
          ? stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='skipped', error='FLOOD_WAIT', updated_at=? WHERE id=?`, now, deliveryId)
          : requeue(action.retryAfter + 5, "FLOOD_WAIT", false),
        stmt(ctx,
          `UPDATE telegram_promo_groups SET consecutive_failures=consecutive_failures+1, last_status='flood_wait', last_error='FLOOD_WAIT', updated_at=? WHERE id=?`,
          now, groupId),
        ...(disable ? disableGroupStatements(ctx, groupId, "failures:FLOOD_WAIT") : []),
        stmt(ctx, SETTING_UPSERT, GROUP_PROMO_FLOOD_SEEN_KEY, JSON.stringify({ groupId, at: now })),
        ...(accountWide ? [pauseStatement(ctx, action.retryAfter, "flood_wait")] : []),
        setLastSentStatement(ctx),
      ]);
      if (accountWide && action.retryAfter > 3600) {
        await sendChannelAdminAlert(`⚠️ Share grup dijeda ${Math.ceil(action.retryAfter / 3600)} jam (Telegram FLOOD_WAIT di beberapa grup).`);
      } else if (disable) {
        await sendChannelAdminAlert(`⚠️ Grup "${label}" dinonaktifkan dari share promo (FLOOD_WAIT ${failures}x).`);
      }
      return;
    }

    case "peer_flood":
      await ctx.d1.batch([
        requeue(PEER_FLOOD_PAUSE_SEC, "PEER_FLOOD", false),
        pauseStatement(ctx, PEER_FLOOD_PAUSE_SEC, "peer_flood"),
        setLastSentStatement(ctx),
      ]);
      await sendChannelAdminAlert("🚨 Akun userbot ditandai spam Telegram (PEER_FLOOD), share grup dijeda 24 jam.");
      return;

    case "disable_group":
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='failed', error=?, updated_at=? WHERE id=?`, action.reason, now, deliveryId),
        ...disableGroupStatements(ctx, groupId, action.reason),
        setLastSentStatement(ctx),
      ]);
      await sendChannelAdminAlert(
        action.reason === "ALLOW_PAYMENT_REQUIRED" && paidStars > 0
          ? `⚠️ Grup "${label}" dinonaktifkan dari share promo: harga Stars grup melebihi batas ${paidStars} Stars/pesan (ALLOW_PAYMENT_REQUIRED). Naikkan "Bayar Stars/pesan" bila sesuai.`
          : `⚠️ Grup "${label}" dinonaktifkan dari share promo (${escapeAlert(action.reason)}).`);
      return;

    case "stars_balance_low":
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='failed', error=?, updated_at=? WHERE id=?`, "STARS_BALANCE_LOW", now, deliveryId),
        ...disableGroupStatements(ctx, groupId, "STARS_BALANCE_LOW"),
        setLastSentStatement(ctx),
      ]);
      await sendChannelAdminAlert(`⚠️ Saldo Stars Axvara Support habis/kurang — topup lalu aktifkan lagi grup ${label}.`);
      return;

    case "soft_fail": {
      const failures = num(row.consecutive_failures) + 1;
      const disable = failures >= GROUP_SOFT_FAIL_DISABLE_AT;
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='failed', error=?, updated_at=? WHERE id=?`, action.rpc, now, deliveryId),
        stmt(ctx,
          `UPDATE telegram_promo_groups SET consecutive_failures=consecutive_failures+1, last_status='failed', last_error=?, updated_at=? WHERE id=?`,
          action.rpc, now, groupId),
        ...(disable ? disableGroupStatements(ctx, groupId, `failures:${action.rpc}`.slice(0, 80)) : []),
        setLastSentStatement(ctx),
      ]);
      if (disable) {
        await sendChannelAdminAlert(`⚠️ Grup "${label}" dinonaktifkan dari share promo (gagal ${failures}x, ${escapeAlert(action.rpc)}).`);
      }
      return;
    }

    case "rate_limited":
      await ctx.d1.batch([requeue(action.retryAfter, "rate_limited", true)]);
      return;

    case "group_paused":
      await ctx.d1.batch([requeue(action.retryAfter, "group_paused", true), pauseStatement(ctx, action.retryAfter, "group_paused")]);
      await sendChannelAdminAlert(`⚠️ Userbot menjeda share grup (group_paused) selama ${Math.ceil(action.retryAfter / 60)} menit.`);
      return;

    case "forbidden_chat":
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='failed', error='forbidden_chat', updated_at=? WHERE id=?`, now, deliveryId),
        ...disableGroupStatements(ctx, groupId, "not_allowed_by_userbot"),
      ]);
      await sendChannelAdminAlert(`⚠️ Grup "${label}" dinonaktifkan: tidak diizinkan userbot (bukan supergrup/anggota).`);
      return;

    case "retry_later":
      await ctx.d1.batch([requeue(action.seconds, action.reason, true)]);
      return;

    case "failed":
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='failed', error=?, updated_at=? WHERE id=?`, action.reason, now, deliveryId),
        groupNote("failed", action.reason),
      ]);
      return;

    case "unknown":
      await ctx.d1.batch([
        stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='unknown', error=?, updated_at=? WHERE id=?`, action.reason, now, deliveryId),
        groupNote("unknown", action.reason),
        setLastSentStatement(ctx),
        ...(paidStars > 0 ? [starsSpendStatement(ctx, paidStars)] : []),
      ]);
      return;
  }
}

// ---------------------------------------------------------------------------
// Cek penghapusan
// ---------------------------------------------------------------------------

async function checkOne(ctx: TickContext): Promise<string> {
  const row = await ctx.db.queryFirst(
    `SELECT d.id AS delivery_id, d.variant, d.message_id, g.id AS group_id, g.chat_id, g.title, g.mode, g.deleted_count
       FROM telegram_promo_group_deliveries d
       JOIN telegram_promo_groups g ON g.id=d.group_id
      WHERE d.status='sent' AND d.checked_at IS NULL AND d.sent_at >= ? AND d.sent_at <= ?
      ORDER BY d.sent_at LIMIT 1`,
    iso(ctx.nowMs - GROUP_PROMO_CHECK_MAX_AGE_MS), iso(ctx.nowMs - GROUP_PROMO_CHECK_MIN_AGE_MS),
  );
  if (!row) return "idle";
  const deliveryId = num(row.delivery_id);
  const groupId = num(row.group_id);
  const variant = str(row.variant) as GroupPromoVariant;
  const label = escapeAlert(clip(str(row.title), 60));
  const messageId = Number(str(row.message_id));

  let action: ReturnType<typeof classifyGroupCheckResponse> = { kind: "error" };
  if (Number.isInteger(messageId) && messageId > 0) {
    const result = await callUserbot(ctx, { op: "group_check", chatId: str(row.chat_id), messageId });
    if (!("error" in result)) action = classifyGroupCheckResponse(result.status, result.body);
  }
  if (action.kind !== "deleted") {
    await ctx.db.execRun(`UPDATE telegram_promo_group_deliveries SET checked_at=?, updated_at=? WHERE id=?`, ctx.nowIso, ctx.nowIso, deliveryId);
    return action.kind;
  }

  const deletedCount = num(row.deleted_count) + 1;
  const statements: D1Statement[] = [
    stmt(ctx, `UPDATE telegram_promo_group_deliveries SET status='deleted', checked_at=?, updated_at=? WHERE id=?`, ctx.nowIso, ctx.nowIso, deliveryId),
    stmt(ctx, `UPDATE telegram_promo_groups SET deleted_count=deleted_count+1, updated_at=? WHERE id=?`, ctx.nowIso, groupId),
  ];
  let alert: string | null = null;
  const mode = str(row.mode) as GroupPromoVariant;
  if ((variant === "forward" || variant === "en") && (mode === "forward" || mode === "en")) {
    const next = textVariantFor(variant);
    statements.push(
      stmt(ctx, `UPDATE telegram_promo_groups SET mode=?, auto_switched_at=?, last_status='switched', last_error='messages_deleted', updated_at=? WHERE id=?`, next, ctx.nowIso, ctx.nowIso, groupId),
      stmt(ctx, `UPDATE telegram_promo_group_deliveries SET variant=?, updated_at=? WHERE group_id=? AND status='pending' AND variant IN ('forward','en')`, next, ctx.nowIso, groupId),
    );
    alert = `ℹ️ Grup "${label}" menghapus pesan forward, beralih ke mode ${next}.`;
  } else if ((variant === "text" || variant === "en_text") && deletedCount >= 2) {
    statements.push(...disableGroupStatements(ctx, groupId, "messages_deleted"));
    alert = `⚠️ Grup "${label}" dinonaktifkan dari share promo (pesan teks juga dihapus ${deletedCount}x).`;
  }
  await ctx.d1.batch(statements);
  if (alert) await sendChannelAdminAlert(alert);
  return "deleted";
}

// ---------------------------------------------------------------------------
// Tick
// ---------------------------------------------------------------------------

/**
 * Satu tick (tiap menit, dari cron-lite `promo`). `db` sebaiknya budget sendiri
 * (~40 statement). Tidak pernah melempar; hasilnya ringkasan kecil untuk hasil job.
 */
export async function runGroupPromoTick(
  db: DatabaseAccess,
  now: Date = new Date(),
  options: { random?: () => number; deadline?: number } = {},
): Promise<GroupPromoTickSummary> {
  // Sisa waktu langkah cron (45 dtk) harus cukup untuk 1 fetch userbot (12 dtk) + D1.
  const hasTime = () => options.deadline === undefined || options.deadline - Date.now() >= GROUP_PROMO_MIN_TIME_LEFT_MS;
  const summary: GroupPromoTickSummary = {};
  try {
    const userbot = getUserbotConfig();
    if (!userbot) return { skipped: "no_userbot" };
    const d1 = db.getD1();
    if (!d1) return { skipped: "no_d1" };
    if (!db.canSpend(6)) return { skipped: "budget" };

    const nowMs = now.getTime();
    const state = await db.queryFirst(
      `SELECT (SELECT value FROM store_settings WHERE key=?) AS config,
              (SELECT value FROM store_settings WHERE key=?) AS pause,
              (SELECT value FROM store_settings WHERE key=?) AS last_sent,
              (SELECT value FROM store_settings WHERE key=?) AS stars_spent`,
      GROUP_PROMO_CONFIG_KEY, GROUP_PROMO_PAUSE_KEY, GROUP_PROMO_LAST_SENT_KEY, GROUP_PROMO_STARS_SPENT_KEY,
    );
    const config = parseGroupPromoConfig(state?.config);
    if (!config.enabled) return { skipped: "disabled" };
    const paused = isGroupPromoPaused(parseGroupPromoPause(state?.pause), nowMs);
    const ctx: TickContext = {
      db, d1, nowMs, nowIso: iso(nowMs), config, userbot, random: options.random ?? Math.random,
      starsSpentToday: parseStarsSpentToday(state?.stars_spent, wibBusinessDate(now)),
    };
    if (paused) summary.paused = true;

    try {
      const discovered = await discoverSource(ctx, now);
      if (discovered) summary.discovered = discovered;
    } catch (error) {
      summary.error = `discover:${errorLabel(error)}`;
    }
    try {
      const expired = await expireStale(ctx);
      if (expired) summary.expired = expired;
    } catch (error) {
      summary.error ??= `expire:${errorLabel(error)}`;
    }
    if (paused) return summary;

    try {
      const lastSentMs = Date.parse(str(state?.last_sent));
      const gapMs = config.minGapSec * 1000 + Math.floor(ctx.random() * GROUP_PROMO_JITTER_MAX_MS);
      if (Number.isFinite(lastSentMs) && nowMs - lastSentMs < gapMs) summary.send = "paced";
      else if (!hasTime()) summary.send = "no_time";
      else summary.send = await sendOne(ctx);
    } catch (error) {
      summary.error ??= `send:${errorLabel(error)}`;
    }
    try {
      summary.check = hasTime() ? await checkOne(ctx) : "no_time";
    } catch (error) {
      summary.error ??= `check:${errorLabel(error)}`;
    }
    return summary;
  } catch (error) {
    return { ...summary, error: errorLabel(error) };
  }
}
