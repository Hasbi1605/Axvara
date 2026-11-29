// src/paid.mjs — forward grup BERBAYAR (Telegram Stars, `allow_paid_stars`) via mtcute.
// gramjs 2.26.x (layer 198) tidak punya field ini di messages.forwardMessages, jadi
// HANYA jalur berbayar yang memakai mtcute (layer 223+); semua yang lain tetap gramjs.
//
// - Sesi: StringSession gramjs yang sama (atau TG_PAID_SESSION_FILE bila diisi)
//   dikonversi dengan @mtcute/convert ke sesi mtcute, storage MEMORI (tanpa sqlite;
//   better-sqlite3 hanya di-import secara statis oleh @mtcute/node, binding native
//   baru dimuat saat `new Database`, yang tidak pernah terjadi di sini).
// - Tanpa update loop/getDifference (`updates: false`), tanpa resolusi peer lewat storage:
//   input peer dibangun dari entity cache gramjs (channelId + accessHash).
// - Method Telegram yang dipakai: messages.forwardMessages (raw call, hanya untuk
//   group_forward berbayar) plus handshake/initConnection (help.getConfig) saat connect.
//   Tidak membaca chat dan tidak ada event handler.
import fs from "node:fs";
import { BaseTelegramClient, MemoryStorage, Long } from "@mtcute/node";
import { convertFromGramjsSession } from "@mtcute/convert";

/** Error pra-kirim yang pasti-ditolak (bentuk gramjs: errorMessage + code) agar jadi 409, bukan outcome_unknown. */
function preSendRejection(name) {
  return Object.assign(new Error(name), { errorMessage: name, code: 400 });
}

/** Konversi angka/BigInteger/Long (apa pun yang `toString()` desimal bertanda) ke Long mtcute. */
export function toLong(value) {
  const s = String(value);
  if (!/^-?\d{1,20}$/.test(s)) throw preSendRejection("PEER_ID_INVALID");
  return Long.fromString(s, false); // signed 64-bit
}

/** InputPeer gramjs (Api.InputPeerChannel) → TL mentah mtcute `inputPeerChannel`. */
export function toMtInputPeer(peer) {
  const cls = peer?.className;
  if (cls === "InputPeerChannel" && peer.channelId !== undefined && peer.accessHash !== undefined) {
    const channelId = Number(String(peer.channelId));
    if (!Number.isSafeInteger(channelId) || channelId <= 0) throw preSendRejection("PEER_ID_INVALID");
    return { _: "inputPeerChannel", channelId, accessHash: toLong(peer.accessHash) };
  }
  throw preSendRejection("PEER_ID_INVALID"); // hanya supergroup/channel yang didukung
}

/** Request TL mentah messages.forwardMessages dengan allowPaidStars. */
export function buildPaidForwardRequest({ fromPeer, toPeer, messageId, randomId, dropAuthor, allowPaidStars }) {
  if (!Number.isSafeInteger(allowPaidStars) || allowPaidStars <= 0) throw preSendRejection("ALLOW_PAID_STARS_INVALID");
  return {
    _: "messages.forwardMessages",
    dropAuthor: Boolean(dropAuthor),
    fromPeer: toMtInputPeer(fromPeer),
    toPeer: toMtInputPeer(toPeer),
    id: [messageId],
    randomId: [toLong(randomId)],
    allowPaidStars: Long.fromNumber(allowPaidStars, false),
  };
}

/** StringSession gramjs → data sesi mtcute (authKey + DC utama). */
export function convertSession(sessionString) {
  return convertFromGramjsSession(String(sessionString).trim());
}

/**
 * Bangun klien mtcute (belum terhubung) dan fungsi `invokePaidForward`.
 * `deps` hanya untuk uji (fake client).
 */
export function createPaidClient({ apiId, apiHash, sessionString, invokeTimeoutMs = 15_000, deps = {} }) {
  const makeClient = deps.makeClient ?? ((opts) => new BaseTelegramClient(opts));
  const client = makeClient({
    apiId,
    apiHash,
    storage: new MemoryStorage(), // tidak ada file sesi/sqlite; auth key dari sesi gramjs
    updates: false, // tanpa update loop / getDifference
  });
  let started = null;

  /** Impor sesi + connect (sekali; idempoten). Kegagalan mengosongkan agar bisa dicoba ulang. */
  function start() {
    started ??= (async () => {
      await client.importSession(convertSession(sessionString), true);
      await client.connect();
    })().catch((e) => {
      started = null;
      throw e;
    });
    return started;
  }

  async function invokePaidForward(args) {
    const request = buildPaidForwardRequest(args);
    await start();
    return client.call(request, {
      floodSleepThreshold: 0, // FLOOD_WAIT dikembalikan ke pemanggil, tidak ditidurkan
      maxRetryCount: 1, // tanpa retry internal; idempotensi ada di state forwarder
      timeout: invokeTimeoutMs,
    });
  }

  async function destroy() {
    try { await client.destroy(); } catch { /* abaikan */ }
  }

  return { client, start, invokePaidForward, destroy };
}

/** Baca file sesi (dibaca sekali, tidak pernah dicatat). */
export function readSessionFile(file) {
  return fs.readFileSync(file, "utf8").trim();
}
