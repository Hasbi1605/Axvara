// src/lib/telegram/handlers/join-request.ts — Sambutan channel via permintaan gabung.
//
// Bot TIDAK bisa mengirim DM ke orang yang belum pernah /start, KECUALI orang yang
// mengirim permintaan gabung (`chat_join_request`): Telegram memberi `user_chat_id`
// yang boleh di-DM selama permintaan masih menunggu (maks. 5 menit). Maka urutannya:
// DM sambutan DULU, lalu setujui permintaan.
//
// Kontrak:
// 1. Hanya untuk channel resmi (cocok `chat.username`, tanpa beda huruf besar/kecil).
// 2. `welcomeEnabled=true` → DM (sekali per user+chat dalam 10 menit) lalu approve.
//    Approve SELALU dicoba walau DM gagal agar pemohon tidak menggantung.
// 3. `welcomeEnabled=false` → bila permintaan datang lewat tautan undangan kita
//    (`welcomeInviteLink`), approve saja tanpa DM; selain itu abaikan (urusan admin).
// 4. Kegagalan approve yang bisa dicoba ulang (jaringan/429/5xx) dilempar agar webhook
//    menjawab 500 dan Telegram mengirim ulang; kegagalan permanen (4xx) hanya dicatat.

import { execRun, isD1Mode, queryFirst } from "@/lib/db";
import type { Locale } from "@/lib/i18n/locale";
import { SITE, WA_GROUP_HREF } from "@/lib/site";
import * as tgApi from "@/lib/telegram/api";
import { readTelegramChannelConfig } from "@/lib/telegram/force-sub";
import { channelWelcomeKeyboard, channelWelcomeMessage } from "@/lib/telegram/messages/channel-welcome";
import type { TelegramChatJoinRequest } from "@/lib/telegram/types";

export const JOIN_REQUEST_DEDUPE_MINUTES = 10;

export type JoinRequestResult =
  | { status: "ignored" }
  | { status: "approved_only"; approved: boolean }
  | { status: "welcomed"; dmSent: boolean; dmSkippedDuplicate: boolean; approved: boolean };

/** Approve yang sudah tidak relevan (pemohon batal / sudah masuk) dianggap sukses. */
const APPROVE_BENIGN_RE = /USER_ALREADY_PARTICIPANT|HIDE_REQUESTER_MISSING|already.*participant|request.*(?:not found|expired|missing)/i;

async function resolveLocale(userId: number, languageCode: string | undefined): Promise<Locale> {
  try {
    const { readTgPreferences } = await import("@/lib/telegram/preferences");
    const saved = (await readTgPreferences(String(userId))).locale;
    if (saved === "en" || saved === "id") return saved;
  } catch { /* fall through ke language_code */ }
  return String(languageCode ?? "").toLowerCase().startsWith("en") ? "en" : "id";
}

async function readWhatsAppGroupUrl(): Promise<string> {
  if (!isD1Mode()) return WA_GROUP_HREF;
  try {
    const row = await queryFirst(`SELECT value FROM store_settings WHERE key=?`, "whatsapp_group_url");
    const value = typeof row?.value === "string" ? row.value.trim() : "";
    return /^https?:\/\//i.test(value) ? value : WA_GROUP_HREF;
  } catch {
    return WA_GROUP_HREF;
  }
}

/** Klaim DM sambutan untuk (user, chat); `true` hanya bila belum ada klaim dalam 10 menit terakhir. */
async function claimWelcomeDm(chatId: number, userId: number): Promise<boolean> {
  if (!isD1Mode()) return true;
  const key = `jr:${chatId}:${userId}`;
  const res = await execRun(
    `INSERT INTO telegram_updates (update_id, status) VALUES (?, 'done')
     ON CONFLICT(update_id) DO UPDATE SET status='done', created_at=datetime('now'), updated_at=datetime('now')
     WHERE datetime(telegram_updates.created_at) <= datetime('now', '-${JOIN_REQUEST_DEDUPE_MINUTES} minutes')`,
    key,
  );
  return (res.changes ?? 0) > 0;
}

async function approve(chatId: number, userId: number): Promise<boolean> {
  let res;
  try {
    res = await tgApi.approveChatJoinRequest(chatId, userId);
  } catch (error) {
    throw new Error(`approve_join_request_failed: ${error instanceof Error ? error.message : "network"}`);
  }
  if (res.ok) return true;
  const description = String(res.description || "");
  if (APPROVE_BENIGN_RE.test(description)) return true;
  const code = res.error_code;
  // Tanpa error_code = jaringan/timeout; 429/5xx = sementara -> biarkan Telegram kirim ulang.
  if (code === undefined || code === 429 || code >= 500) {
    throw new Error(`approve_join_request_failed: ${description || `http_${code ?? "network"}`}`);
  }
  console.error(`telegram join request approve rejected (${code}): ${description.slice(0, 120)}`);
  return false;
}

export async function handleChatJoinRequest(request: TelegramChatJoinRequest): Promise<JoinRequestResult> {
  const config = await readTelegramChannelConfig();
  const chatUsername = String(request.chat?.username ?? "").toLowerCase();
  if (!chatUsername || chatUsername !== config.channelUsername.toLowerCase()) return { status: "ignored" };

  const viaOurLink = Boolean(
    config.welcomeInviteLink && request.invite_link?.invite_link === config.welcomeInviteLink,
  );

  if (!config.welcomeEnabled) {
    if (!viaOurLink) return { status: "ignored" };
    return { status: "approved_only", approved: await approve(request.chat.id, request.from.id) };
  }

  const claimed = await claimWelcomeDm(request.chat.id, request.from.id).catch(() => true);
  let dmSent = false;
  if (claimed) {
    try {
      const locale = await resolveLocale(request.from.id, request.from.language_code);
      const dm = await tgApi.sendMessage({
        chat_id: request.user_chat_id,
        text: channelWelcomeMessage({
          variant: "dm",
          locale,
          firstName: request.from.first_name,
          channelUsername: config.channelUsername,
          whatsappGroupUrl: await readWhatsAppGroupUrl(),
        }),
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: channelWelcomeKeyboard({ variant: "dm", locale, botUsername: SITE.adminTelegram }),
      });
      dmSent = dm.ok;
    } catch {
      dmSent = false; // DM gagal tidak boleh menahan approve.
    }
  }
  const approved = await approve(request.chat.id, request.from.id);
  return { status: "welcomed", dmSent, dmSkippedDuplicate: !claimed, approved };
}
