import { SITE } from "@/lib/site";

// Development must not send a local confirmation token to the live bot.
// Tests and local navigation can use the copyable /start command without a bot.
export function walletBotUrl(payload: string): string | null {
  const localName = process.env.AXVARA_TEST_BOT_USERNAME?.trim();
  const name = process.env.NODE_ENV === "production" ? SITE.adminTelegram : localName;
  if (!name || !/^[a-z][a-z0-9_]{3,28}bot$/i.test(name) ||
    (process.env.NODE_ENV !== "production" && name.toLowerCase() === SITE.adminTelegram.toLowerCase())) return null;
  return `https://t.me/${name}?start=${encodeURIComponent(payload)}`;
}
