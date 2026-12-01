// src/paid.mjs — forward grup BERBAYAR (Telegram Stars, `allow_paid_stars`) via mtcute.
// gramjs 2.26.x (layer 198) tidak punya field ini di messages.forwardMessages, jadi
// HANYA jalur berbayar yang memakai mtcute (layer 223+); semua yang lain tetap gramjs.
//
// - Sesi: file sesi LOGIN KEDUA (TG_PAID_SESSION_FILE, auth key BERBEDA dari sesi
//   gramjs utama) dikonversi dengan @mtcute/convert ke sesi mtcute, storage MEMORI
//   (tanpa sqlite; better-sqlite3 hanya di-import secara statis oleh @mtcute/node,
//   binding native baru dimuat saat `new Database`, yang tidak pernah terjadi di sini).
// - TANPA update loop/getDifference (`updates: false`), tanpa event handler, tidak
//   membaca isi chat. Method Telegram yang dipakai klien ini:
//     * messages.forwardMessages (raw call, hanya group_forward berbayar),
//     * messages.getDialogs (baca-saja, ter-batas: maks 3 halaman x 100, hanya untuk
//       cache peer Session #2 — lihat di bawah),
//     * contacts.resolveUsername (baca-saja, hanya bila identifier berupa @username),
//     * users.getUsers([inputUserSelf]) (ping liveness baca-saja),
//     * handshake/initConnection (help.getConfig) saat connect.
// - PENTING (H-22): access_hash channel TERIKAT secara kriptografis pada auth_key
//   sesi yang memintanya. Access hash dari cache gramjs (Session #1) TIDAK PERNAH
//   boleh dipakai di koneksi mtcute (Session #2) — Telegram menjawab
//   400 CHANNEL_INVALID. Karena itu peer untuk forward berbayar SELALU di-resolve
//   ulang di Session #2 sendiri (cache dialog mtcute di bawah), dan resolusi itu
//   terjadi SEBELUM state `pending` ditulis (kegagalan = penolakan pra-kirim /
//   belum ada yang terkirim, bukan outcome_unknown).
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

/**
 * InputPeer gramjs (Api.InputPeerChannel) → TL mentah mtcute `inputPeerChannel`.
 * DIPERTAHANKAN untuk kompatibilitas mundur (diimpor langsung oleh unit test lama):
 * mengonversi peer APA ADANYA. JANGAN memakai hasilnya untuk panggilan Session #2
 * bila peer berasal dari Session #1 — accessHash-nya terikat auth_key Session #1.
 * Jalur produksi memakai `resolvePaidPeer` dari `createPaidClient`, yang me-resolve
 * peer di Session #2 sendiri.
 */
export function toMtInputPeer(peer) {
  const cls = peer?.className;
  if (cls === "InputPeerChannel" && peer.channelId !== undefined && peer.accessHash !== undefined) {
    const channelId = Number(String(peer.channelId));
    if (!Number.isSafeInteger(channelId) || channelId <= 0) throw preSendRejection("PEER_ID_INVALID");
    return { _: "inputPeerChannel", channelId, accessHash: toLong(peer.accessHash) };
  }
  throw preSendRejection("PEER_ID_INVALID"); // hanya supergroup/channel yang didukung
}

/**
 * Normalisasi peer mentah menjadi TL `inputPeerChannel` mtcute.
 * Menerima: (a) TL mtcute `{ _: "inputPeerChannel", channelId, accessHash }`
 * (dikembalikan apa adanya setelah validasi — inilah bentuk peer Session #2), atau
 * (b) InputPeerChannel gramjs (kompatibilitas mundur untuk pemanggil/test lama).
 * Access hash TIDAK PERNAH diubah/dicari di sini; asal-usulnya adalah tanggung
 * jawab pemanggil (produksi: selalu hasil resolusi Session #2).
 */
export function toMtInputPeerRaw(peer) {
  if (peer?._ === "inputPeerChannel" && peer.channelId !== undefined && peer.accessHash !== undefined) {
    const channelId = Number(String(peer.channelId));
    if (!Number.isSafeInteger(channelId) || channelId <= 0) throw preSendRejection("PEER_ID_INVALID");
    return { _: "inputPeerChannel", channelId, accessHash: toLong(peer.accessHash) };
  }
  return toMtInputPeer(peer);
}

/** Request TL mentah messages.forwardMessages dengan allowPaidStars. */
export function buildPaidForwardRequest({ fromPeer, toPeer, messageId, randomId, dropAuthor, allowPaidStars }) {
  if (!Number.isSafeInteger(allowPaidStars) || allowPaidStars <= 0) throw preSendRejection("ALLOW_PAID_STARS_INVALID");
  return {
    _: "messages.forwardMessages",
    dropAuthor: Boolean(dropAuthor),
    fromPeer: toMtInputPeerRaw(fromPeer),
    toPeer: toMtInputPeerRaw(toPeer),
    id: [messageId],
    randomId: [toLong(randomId)],
    allowPaidStars: Long.fromNumber(allowPaidStars, false),
  };
}

/** StringSession gramjs → data sesi mtcute (authKey + DC utama). */
export function convertSession(sessionString) {
  return convertFromGramjsSession(String(sessionString).trim());
}

// ---------------------------------------------------------------------------
// Resolusi peer Session #2 (mtcute) — cache dialog baca-saja.
//
// Cache ini SENGAJA meniru disiplin cache dialog gramjs di server.mjs:
// pemuatan/penyegaran lewat messages.getDialogs (baca-saja), refresh dibatasi
// paling sering 1x per `dialogRefreshMinMs` (default 10 menit, sama seperti
// DIALOG_REFRESH_MIN_MS gramjs), single-flight, dan jumlah halaman/kandidat
// dibatasi keras agar tidak pernah menjadi pemindaian tanpa batas.
// ---------------------------------------------------------------------------

export const PAID_DIALOG_PAGE_SIZE = 100;
export const PAID_DIALOG_MAX_PAGES = 3;
export const PAID_DIALOG_REFRESH_MIN_MS = 10 * 60 * 1000;

const CHANNEL_ID_RE = /^-100(\d{5,20})$/;
const USERNAME_RE = /^@([A-Za-z0-9_]{5,32})$/; // username WAJIB diawali "@" agar "-100…"/angka tidak tertukar

/** "-100<channelId>" → channelId numerik (id mentah MTProto); null bila bukan bentuk itu. */
export function channelIdFromChatId(chatId) {
  const m = CHANNEL_ID_RE.exec(String(chatId ?? ""));
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Ekstrak entri `{ channelId, accessHash(Long), megagroup?, username? }` dari satu
 * respons messages.getDialogs mentah. Hanya `channel` dengan accessHash yang
 * disimpan (`channelForbidden` tanpa accessHash tidak bisa dipakai → dilewati).
 * Mengembalikan juga penanda paging: id/date pesan terakhir (untuk offset
 * halaman berikutnya) dan apakah halaman ini "penuh" (== limit).
 */
export function extractDialogChannels(result, limit = PAID_DIALOG_PAGE_SIZE) {
  const entries = [];
  const chats = Array.isArray(result?.chats) ? result.chats : [];
  for (const chat of chats) {
    if (chat?._ !== "channel") continue;
    const channelId = Number(String(chat.id));
    if (!Number.isSafeInteger(channelId) || channelId <= 0) continue;
    if (chat.accessHash === undefined || chat.accessHash === null) continue;
    let accessHash;
    try { accessHash = toLong(chat.accessHash); } catch { continue; }
    entries.push({
      channelId,
      accessHash,
      ...(chat.megagroup !== undefined ? { megagroup: Boolean(chat.megagroup) } : {}),
      ...(typeof chat.username === "string" && chat.username ? { username: chat.username.toLowerCase() } : {}),
    });
  }
  const messages = Array.isArray(result?.messages) ? result.messages : [];
  const dialogs = Array.isArray(result?.dialogs) ? result.dialogs : [];
  const last = messages[messages.length - 1];
  // Offset halaman berikutnya: (offsetDate, offsetId=topMessage dialog terakhir,
  // offsetPeer=peer dialog terakhir). Bila bentuk tak dikenal → paging berhenti.
  let offset = null;
  const lastDialog = dialogs[dialogs.length - 1];
  if (lastDialog?.peer?._ === "peerChannel" && Number.isInteger(lastDialog.topMessage)
    && last && Number.isInteger(last.date)) {
    offset = {
      offsetDate: last.date,
      offsetId: lastDialog.topMessage,
      offsetPeer: { _: "inputPeerChannel", channelId: Number(String(lastDialog.peer.channelId)), accessHash: toLong(0) },
    };
    const known = entries.find((e) => e.channelId === offset.offsetPeer.channelId);
    if (known) offset.offsetPeer.accessHash = known.accessHash;
  }
  return { entries, offset, full: dialogs.length >= limit };
}

/**
 * Cache peer Session #2. `fetchDialogsPage(offset|null)` dan (opsional)
 * `resolveUsername(username)` diinjeksi agar murni/diuji tanpa jaringan.
 * Kegagalan memuat halaman TIDAK melempar: cache dianggap kosong dan pemanggil
 * memutuskan (penolakan pra-kirim), kecuali `prime()` yang melempar agar
 * kegagalan saat start terlihat eksplisit.
 */
export function createPaidPeerResolver({
  fetchDialogsPage,
  resolveUsername = null,
  now = Date.now,
  dialogRefreshMinMs = PAID_DIALOG_REFRESH_MIN_MS,
  pageSize = PAID_DIALOG_PAGE_SIZE,
  maxPages = PAID_DIALOG_MAX_PAGES,
} = {}) {
  if (typeof fetchDialogsPage !== "function") throw new Error("fetchDialogsPage_required");
  const byChannelId = new Map(); // channelId (number) -> { channelId, accessHash, megagroup?, username? }
  let loadedAt = 0; // 0 = belum pernah dimuat
  let loadPromise = null;

  function remember(entry) {
    if (entry) byChannelId.set(entry.channelId, entry);
  }

  async function loadAll() {
    let offset = null;
    for (let page = 0; page < maxPages; page++) {
      let result;
      try {
        result = await fetchDialogsPage(offset);
      } catch {
        return; // cache parsial/kosong; resolusi akan gagal pra-kirim, bukan unknown
      }
      const { entries, offset: next, full } = extractDialogChannels(result, pageSize);
      for (const e of entries) remember(e);
      if (!full || !next || entries.length === 0) break;
      offset = next;
    }
  }

  /** Muat/segarkan cache (single-flight). `force` melewati throttle refresh. */
  function ensureLoaded(force = false) {
    // loadedAt !== 0 menandai "sudah pernah memuat" — walau hasilnya kosong
    // (akun tanpa dialog channel), throttle tetap berlaku agar peer yang tidak
    // ada tidak memicu badai getDialogs pada setiap request.
    if (!force && loadedAt !== 0 && now() - loadedAt < dialogRefreshMinMs) {
      return Promise.resolve();
    }
    loadPromise ??= loadAll()
      .then(() => { loadedAt = now(); })
      .finally(() => { loadPromise = null; });
    return loadPromise;
  }

  function lookup(chatId) {
    const channelId = channelIdFromChatId(chatId);
    if (channelId !== null) {
      const hit = byChannelId.get(channelId);
      return hit ? { _: "inputPeerChannel", channelId: hit.channelId, accessHash: hit.accessHash } : null;
    }
    const raw = String(chatId ?? "");
    if (!raw.startsWith("@")) return null; // identifier numerik tak dikenal: jangan tebak username
    const um = USERNAME_RE.exec(raw);
    if (um) {
      const name = um[1].toLowerCase();
      for (const e of byChannelId.values()) {
        if (e.username === name) return { _: "inputPeerChannel", channelId: e.channelId, accessHash: e.accessHash };
      }
    }
    return null;
  }

  /**
   * Resolve identifier chat (`-100…` atau `@username`) menjadi inputPeerChannel
   * Session #2. Urutan: cache → (muat dialog bila belum/stale, throttled) →
   * cache lagi → (khusus @username: contacts.resolveUsername) → gagal dengan
   * penolakan pra-kirim PEER_ID_INVALID (BUKAN error jaringan/unknown).
   */
  async function resolve(chatId) {
    const cached = lookup(chatId);
    if (cached) return cached;
    await ensureLoaded(false);
    const afterLoad = lookup(chatId);
    if (afterLoad) return afterLoad;
    const rawChatId = String(chatId ?? "");
    const um = rawChatId.startsWith("@") ? USERNAME_RE.exec(rawChatId) : null;
    if (um && typeof resolveUsername === "function" && channelIdFromChatId(chatId) === null) {
      let entry = null;
      try {
        entry = await resolveUsername(um[1]);
      } catch (e) {
        // Penolakan RPC pasti (username tak dikenal dsb.) diteruskan apa adanya
        // agar terklasifikasi 409; kegagalan jaringan jatuh ke penolakan pra-kirim.
        if (e && (typeof e.errorMessage === "string" || typeof e.text === "string")) throw e;
        entry = null;
      }
      if (entry) {
        remember(entry);
        return { _: "inputPeerChannel", channelId: entry.channelId, accessHash: entry.accessHash };
      }
    }
    throw preSendRejection("PEER_ID_INVALID");
  }

  /** Muat cache sekarang (dipakai saat start agar kegagalan terlihat); melempar bila fetch gagal total. */
  async function prime() {
    const before = byChannelId.size;
    await ensureLoaded(true);
    if (byChannelId.size === before && before === 0 && loadedAt === 0) {
      // loadAll menelan error per-halaman; prime harus jujur: coba satu fetch langsung.
      await fetchDialogsPage(null);
    }
  }

  return {
    resolve,
    prime,
    ensureLoaded,
    lookup,
    get size() { return byChannelId.size; },
    get loadedAt() { return loadedAt; },
    _cache: byChannelId, // untuk uji
  };
}

/** Ekstrak entri channel dari respons contacts.resolveUsername mentah. */
export function extractResolvedChannel(result) {
  const peer = result?.peer;
  if (peer?._ !== "peerChannel") return null;
  const channelId = Number(String(peer.channelId));
  if (!Number.isSafeInteger(channelId) || channelId <= 0) return null;
  const chats = Array.isArray(result?.chats) ? result.chats : [];
  const chat = chats.find((c) => c?._ === "channel" && Number(String(c.id)) === channelId);
  if (!chat || chat.accessHash === undefined || chat.accessHash === null) return null;
  try {
    return {
      channelId,
      accessHash: toLong(chat.accessHash),
      ...(chat.megagroup !== undefined ? { megagroup: Boolean(chat.megagroup) } : {}),
      ...(typeof chat.username === "string" && chat.username ? { username: chat.username.toLowerCase() } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Bangun klien mtcute (belum terhubung) dan fungsi `invokePaidForward`.
 * `deps` hanya untuk uji (fake client: { call, importSession, connect, destroy,
 * disconnect? }).
 */
export function createPaidClient({ apiId, apiHash, sessionString, invokeTimeoutMs = 15_000, pingTimeoutMs = 3_000, deps = {} }) {
  const makeClient = deps.makeClient ?? ((opts) => new BaseTelegramClient(opts));
  const client = makeClient({
    apiId,
    apiHash,
    storage: new MemoryStorage(), // tidak ada file sesi/sqlite; auth key dari sesi gramjs
    updates: false, // tanpa update loop / getDifference
  });
  let started = null;
  let pinging = null;

  const callOpts = () => ({
    floodSleepThreshold: 0, // FLOOD_WAIT dikembalikan ke pemanggil, tidak ditidurkan
    maxRetryCount: 1, // tanpa retry internal; idempotensi ada di state forwarder
    timeout: invokeTimeoutMs,
  });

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

  function isStarted() {
    return started !== null;
  }

  /** Putus koneksi saat ini dan kosongkan `started` agar start berikutnya reconnect bersih. */
  async function resetConnection() {
    started = null;
    try {
      if (typeof client.disconnect === "function") await client.disconnect();
    } catch { /* abaikan */ }
    try { await client.destroy(); } catch { /* abaikan */ }
  }

  /**
   * Ping liveness Session #2: users.getUsers([inputUserSelf]) baca-saja dengan
   * batas waktu `pingTimeoutMs`. Single-flight. Bila gagal/timeout, koneksi
   * dianggap mati: `started` dikosongkan + disconnect/destroy dicoba, lalu error
   * dilempar agar pemanggil (preflight/keepalive) bisa menjadwalkan/mencoba
   * reconnect bersih pada panggilan berikutnya. TIDAK PERNAH mengirim pesan.
   */
  function ping() {
    pinging ??= (async () => {
      await start();
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error("paid_ping_timeout"), { code: "paid_ping_timeout" })), pingTimeoutMs);
          if (typeof timer.unref === "function") timer.unref();
        });
        const users = await Promise.race([
          Promise.resolve().then(() => client.call(
            { _: "users.getUsers", id: [{ _: "inputUserSelf" }] },
            { floodSleepThreshold: 0, maxRetryCount: 1, timeout: pingTimeoutMs },
          )),
          timeout,
        ]);
        if (!Array.isArray(users) || !users[0]) throw Object.assign(new Error("paid_ping_bad_result"), { code: "paid_ping_bad_result" });
        return true;
      } catch (e) {
        await resetConnection();
        throw e;
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => { pinging = null; });
    return pinging;
  }

  // --- Cache/resolusi peer Session #2 (lihat createPaidPeerResolver) ---
  const resolver = createPaidPeerResolver({
    fetchDialogsPage: async (offset) => {
      await start();
      return client.call({
        _: "messages.getDialogs",
        excludePinned: true,
        offsetDate: offset?.offsetDate ?? 0,
        offsetId: offset?.offsetId ?? 0,
        offsetPeer: offset?.offsetPeer ?? { _: "inputPeerEmpty" },
        limit: PAID_DIALOG_PAGE_SIZE,
        hash: Long.ZERO,
      }, callOpts());
    },
    resolveUsername: async (username) => {
      await start();
      const result = await client.call({ _: "contacts.resolveUsername", username }, callOpts());
      return extractResolvedChannel(result);
    },
  });

  /**
   * Resolve SATU identifier chat di Session #2 (hasil: TL inputPeerChannel
   * mtcute dengan accessHash Session #2). Melempar penolakan pra-kirim
   * (errorMessage+code 400) bila peer tidak ditemukan — pemanggil memetakannya
   * ke 409/403 sebelum `pending` ditulis.
   */
  async function resolvePaidPeer(chatId) {
    await start();
    return resolver.resolve(chatId);
  }

  /**
   * Preflight jalur berbayar SEBELUM `pending` ditulis: (1) ping Session #2
   * (reconnect bersih otomatis lewat start() berikutnya bila mati), lalu
   * (2) resolve kedua peer di Session #2. Mengembalikan `{ fromPeer, toPeer }`
   * TL mentah siap pakai. Setiap kegagalan terjadi sebelum ada kiriman apa pun.
   * Tanpa argumen: hanya ping (kompatibilitas mundur dengan preparePaid lama).
   */
  async function preparePaidForward({ fromChatId, toChatId } = {}) {
    await ping();
    if (fromChatId === undefined && toChatId === undefined) return {};
    const [fromPeer, toPeer] = await Promise.all([
      resolvePaidPeer(fromChatId),
      resolvePaidPeer(toChatId),
    ]);
    return { fromPeer, toPeer };
  }

  async function invokePaidForward(args) {
    const request = buildPaidForwardRequest(args);
    await start();
    return client.call(request, callOpts());
  }

  async function destroy() {
    started = null;
    try { await client.destroy(); } catch { /* abaikan */ }
  }

  return {
    client,
    start,
    invokePaidForward,
    destroy,
    ping,
    isStarted,
    resetConnection,
    resolvePaidPeer,
    preparePaidForward,
    peerResolver: resolver,
  };
}

/** Baca file sesi (dibaca sekali, tidak pernah dicatat). */
export function readSessionFile(file) {
  return fs.readFileSync(file, "utf8").trim();
}
