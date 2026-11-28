// src/lib/telegram/channel-welcome-post.ts — Posting welcome (varian "pin") ke channel
// resmi lalu pin senyap. Memakai jalur kirim yang sama dengan promo channel
// (userbot mempertahankan emoji animasi; fallback ke bot) lewat `sendChannelPostOnce`.

import { sendChannelPostOnce } from "@/lib/broadcasts/sender";
import type { BroadcastPromoPayload } from "@/lib/broadcasts/model";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import { SITE, WA_GROUP_HREF } from "@/lib/site";
import { siteOrigin } from "@/lib/site-url";
import * as tgApi from "@/lib/telegram/api";
import type { TelegramChannelConfig } from "@/lib/telegram/force-sub";
import { channelWelcomeKeyboard, channelWelcomeMessage } from "@/lib/telegram/messages/channel-welcome";

const WELCOME_BANNER_FILE = "tg-welcome.jpg";
const WELCOME_BANNER_VERSION = "20261120";

export type WelcomePinResult =
  | { ok: true; messageId: number; pinned: boolean; pinError?: string; via?: string; warning?: string }
  | { ok: false; error: string; unknown?: boolean };

async function readWhatsAppGroupUrl(db: DatabaseAccess): Promise<string> {
  try {
    const row = db.getD1() ? await db.queryFirst(`SELECT value FROM store_settings WHERE key=?`, "whatsapp_group_url") : null;
    const value = typeof row?.value === "string" ? row.value.trim() : "";
    return /^https?:\/\//i.test(value) ? value : WA_GROUP_HREF;
  } catch {
    return WA_GROUP_HREF;
  }
}

export async function postWelcomePin(
  config: Pick<TelegramChannelConfig, "channelUsername">,
  database?: DatabaseAccess,
): Promise<WelcomePinResult> {
  const db = database ?? createDatabaseAccess();
  const text = channelWelcomeMessage({
    variant: "pin",
    locale: "id",
    channelUsername: config.channelUsername,
    whatsappGroupUrl: await readWhatsAppGroupUrl(db),
  });
  const now = Date.now();
  const promo: BroadcastPromoPayload = {
    kind: "telegram_promo",
    businessDate: new Date(now + 7 * 3_600_000).toISOString().slice(0, 10),
    slot: "morning",
    bannerUrl: `${siteOrigin()}/banners/${WELCOME_BANNER_FILE}?v=${WELCOME_BANNER_VERSION}`,
    bannerMode: "link_preview",
    captionHtml: text,
    messagesHtml: [text],
    channelMessagesHtml: [text],
    channelReplyMarkup: channelWelcomeKeyboard({ variant: "pin", locale: "id", botUsername: SITE.adminTelegram }),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
  };
  const destination = `@${config.channelUsername}`;
  const outcome = await sendChannelPostOnce(destination, promo);
  if (outcome.state === "unknown") {
    return { ok: false, unknown: true, error: "Hasil pengiriman tidak pasti. Periksa channel sebelum mengirim ulang agar tidak dobel." };
  }
  if (outcome.state !== "sent") {
    return { ok: false, error: outcome.error || "Posting welcome gagal dikirim." };
  }
  if (!outcome.messageId) {
    return { ok: false, unknown: true, error: "Posting terkirim tetapi id pesan tidak terbaca; pin manual di channel." };
  }
  const pin = await tgApi.pinChatMessage(destination, outcome.messageId, { disable_notification: true }).catch(
    () => ({ ok: false as const, description: "Request gagal" }),
  );
  return {
    ok: true,
    messageId: outcome.messageId,
    pinned: pin.ok,
    ...(pin.ok ? {} : { pinError: String(pin.description || "Pin gagal. Pastikan bot punya hak Pin Messages.").slice(0, 160) }),
    ...(outcome.error ? { warning: outcome.error } : {}),
  };
}
