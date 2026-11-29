import type { InlineKeyboardMarkup } from '@/lib/telegram/types';

export const CHANNELS = ['whatsapp','email','telegram','telegram_channel'] as const;
export type BroadcastChannel = typeof CHANNELS[number];
export type BroadcastContent = { name: string; title: string; body: string; cta_label: string; cta_url: string };
export type BroadcastTemplate = BroadcastContent & { id: string; revision: number; archived: number };
export const TELEGRAM_PROMO_TEMPLATE_ID = '00000000-0000-4000-8000-000000000000';
export type BroadcastPromoPayload = {
  kind: 'telegram_promo';
  businessDate: string;
  /** 'games' | 'pedia' = promo harian channel-only (13.00 / 15.00 WIB, 29 Nov 2026). */
  slot: 'morning' | 'evening' | 'games' | 'pedia';
  bannerUrl: string;
  /**
   * 'link_preview' (sejak 2026-11-20): banner tampil sebagai pratinjau besar
   * di atas teks chunk pertama → satu bubble, judul hanya sekali, tanpa
   * sendPhoto. Absen = snapshot lama (sendPhoto + captionHtml lalu chunk).
   * 'none' (Games/Pedia): satu bubble teks murni tanpa banner/pratinjau.
   */
  bannerMode?: 'link_preview' | 'none';
  captionHtml: string;
  messagesHtml: string[];
  /** Versi khusus channel publik + tombol order. */
  channelMessagesHtml?: string[];
  channelReplyMarkup?: InlineKeyboardMarkup;
  expiresAt: string;
};
/**
 * Kartu restok DM (N6, 29 Nov 2026): satu pesan HTML + tombol per varian.
 * `disable_notification` dihitung sender saat kirim (22.00–07.00 WIB senyap).
 * Satu kampanye per locale (ID→IDR, EN→USD bila kurs segar tersedia, selain itu
 * fallback IDR); lewat `expiresAt` baris dilewati (stok bisa basi).
 */
export type BroadcastRestockPayload = {
  kind: 'telegram_restock';
  variantId: number;
  productId: number;
  locale: 'id' | 'en';
  currency?: 'IDR' | 'USD';
  messageHtml: string;
  replyMarkup: InlineKeyboardMarkup;
  expiresAt: string;
};
export type BroadcastSnapshot = BroadcastContent & {
  wa?: { destination: string; botNumber: string; botRevision: string };
  tgChannel?: { destination: string; title: string };
  promo?: BroadcastPromoPayload;
  restock?: BroadcastRestockPayload;
};
export const CHANNEL_LABELS: Record<BroadcastChannel, string> = {
  whatsapp: 'Grup WhatsApp',
  email: 'Subscriber email',
  telegram: 'Pengguna Telegram',
  telegram_channel: 'Channel Telegram',
};
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function broadcastText(content: BroadcastContent) {
  return [content.title, content.body, ...(content.cta_url ? [content.cta_label + ': ' + content.cta_url] : [])].filter(Boolean).join('\n\n');
}
export function escapeHtml(value: string) {
  return value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
export function unsubscribeUrl(token: string) { return 'https://axvara.tech/api/subscribers/unsubscribe?token=' + token; }
