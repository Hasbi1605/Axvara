import { fetchLatestWaWebVersion } from "@whiskeysockets/baileys";

export const VERSION_RETRY_MS = 60_000;

export async function readWhatsAppWebVersion() {
  // rc14 returns its bundled version on lookup failure, including parse errors.
  const { version, isLatest } = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) });
  return isLatest && version.every(part => Number.isSafeInteger(part) && part > 0) ? version : null;
}
