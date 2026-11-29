// src/lib/telegram/types.ts — Subset of Telegram Bot API types used by AXVARA
// Only types actually consumed by the webhook handler and API wrapper.

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  entities?: TelegramMessageEntity[];
}

export interface TelegramMessageEntity {
  type: string;
  offset: number;
  length: number;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramChatInviteLink {
  invite_link: string;
  name?: string;
  creates_join_request?: boolean;
  is_revoked?: boolean;
}

/** Bot API `chat_join_request`: `user_chat_id` boleh di-DM bot selama permintaan masih menunggu (maks. 5 menit). */
export interface TelegramChatJoinRequest {
  chat: TelegramChat & { title?: string };
  from: TelegramUser;
  user_chat_id: number;
  date: number;
  bio?: string;
  invite_link?: TelegramChatInviteLink;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  chat_join_request?: TelegramChatJoinRequest;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  style?: "primary" | "success" | "danger";
  /** Bot API 9.4+: ikon custom emoji (animasi) sebelum teks tombol. */
  icon_custom_emoji_id?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

// ---- Persistent reply keyboard (sticks under the input field) ----

export interface ReplyKeyboardButton {
  text: string;
  style?: "primary" | "success" | "danger";
  /** Bot API 9.4+: ikon custom emoji (animasi) sebelum teks tombol. */
  icon_custom_emoji_id?: string;
}

export interface ReplyKeyboardMarkup {
  keyboard: ReplyKeyboardButton[][];
  resize_keyboard?: boolean;
  is_persistent?: boolean;
  one_time_keyboard?: boolean;
  input_field_placeholder?: string;
}

export interface ReplyKeyboardRemove {
  remove_keyboard: true;
  selective?: boolean;
}

export interface ForceReply {
  force_reply: true;
  input_field_placeholder?: string;
  selective?: boolean;
}

export type AnyReplyMarkup = InlineKeyboardMarkup | ReplyKeyboardMarkup | ReplyKeyboardRemove | ForceReply;

export interface SendMessageParams {
  chat_id: number | string;
  text: string;
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
  reply_markup?: AnyReplyMarkup;
  disable_web_page_preview?: boolean;
  disable_notification?: boolean;
  /** Bot API 7.0+: dipakai promo untuk menampilkan banner di atas teks dalam SATU bubble. */
  link_preview_options?: {
    is_disabled?: boolean;
    url?: string;
    prefer_large_media?: boolean;
    show_above_text?: boolean;
  };
}

export interface SendPhotoParams {
  chat_id: number | string;
  photo: string; // URL
  caption?: string;
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
  reply_markup?: AnyReplyMarkup;
}

export interface EditMessageTextParams {
  chat_id: number | string;
  message_id: number;
  text: string;
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
  reply_markup?: InlineKeyboardMarkup;
  disable_web_page_preview?: boolean;
  link_preview_options?: SendMessageParams["link_preview_options"];
}

export interface InputMediaPhoto {
  type: "photo";
  media: string;
  caption?: string;
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
}

export interface EditMessageMediaParams {
  chat_id: number | string;
  message_id: number;
  media: InputMediaPhoto;
  reply_markup?: InlineKeyboardMarkup;
}

export interface EditMessageCaptionParams {
  chat_id: number | string;
  message_id: number;
  caption?: string;
  parse_mode?: "HTML" | "Markdown" | "MarkdownV2";
  reply_markup?: InlineKeyboardMarkup;
}

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export interface CreateChatInviteLinkParams {
  chat_id: number | string;
  name?: string;
  creates_join_request?: boolean;
  expire_date?: number;
  member_limit?: number;
}

export interface WebhookInfo {
  url: string;
  has_custom_certificate: boolean;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
  allowed_updates?: string[];
}

export type TelegramChatMemberStatus =
  | "creator"
  | "administrator"
  | "member"
  | "restricted"
  | "left"
  | "kicked";

export interface TelegramChatMember {
  status: TelegramChatMemberStatus;
  user?: TelegramUser;
  is_member?: boolean;
  can_post_messages?: boolean;
  can_manage_chat?: boolean;
}
