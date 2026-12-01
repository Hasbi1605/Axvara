// src/forward.mjs — logika murni forward `drop_author` (tanpa jaringan sendiri).
// Client Telegram diinjeksi (`invoke`, `resolvePeer`) agar bisa diuji dengan fake.
// Allowlist method Telegram yang dipakai: messages.ForwardMessages, channels.GetMessages
// (hanya op group_check, baca-saja), getDialogs (di server.mjs) dan Ping.
// Forward grup berbayar (`allowPaidStars`) dijalankan lewat `invokePaidForward`
// yang diinjeksi (mtcute, src/paid.mjs); modul ini tetap murni dan bisa diuji.
// Peer untuk jalur berbayar TIDAK PERNAH berasal dari `resolvePeer` gramjs
// (Session #1): `preparePaid({ fromChatId, toChatId })` yang diinjeksi wajib
// me-resolve kedua peer di Session #2 (mtcute) dan me-ping klien berbayar,
// semuanya sebelum state `pending` ditulis (H-22).
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import telegram from "telegram";
import bigInt from "big-integer";

const { Api } = telegram;

const CHAT_ID_RE = /^-100\d{5,20}$/;
const KEY_RE = /^[A-Za-z0-9:_-]{8,128}$/;
const MAX_MESSAGE_ID = 2_147_483_647;
export const STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const STATUS = {
  invalid_request: 400,
  forbidden_chat: 403,
  telegram_rejected: 409,
  rate_limited: 429,
  group_paused: 429,
  outcome_unknown: 502,
  userbot_not_ready: 503,
};

const GROUP_PEER_FLOOD_PAUSE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_GROUP_MIN_GAP_MS = 30_000;

export class ForwardError extends Error {
  constructor(code, { retryAfter, rpc, detail } = {}) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ForwardError";
    this.code = code;
    this.status = STATUS[code] ?? 500;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
    if (rpc !== undefined) this.rpc = rpc;
  }
}

function validate({ fromChatId, messageId, toChatId, idempotencyKey } = {}) {
  if (typeof fromChatId !== "string" || !CHAT_ID_RE.test(fromChatId)) throw new ForwardError("invalid_request", { detail: "fromChatId" });
  if (typeof toChatId !== "string" || !CHAT_ID_RE.test(toChatId)) throw new ForwardError("invalid_request", { detail: "toChatId" });
  if (!Number.isSafeInteger(messageId) || messageId <= 0 || messageId > MAX_MESSAGE_ID) throw new ForwardError("invalid_request", { detail: "messageId" });
  if (typeof idempotencyKey !== "string" || !KEY_RE.test(idempotencyKey)) throw new ForwardError("invalid_request", { detail: "idempotencyKey" });
}

function validateGroupForward(input, maxPaidStars = 0) {
  validate(input);
  if (typeof input.dropAuthor !== "boolean") throw new ForwardError("invalid_request", { detail: "dropAuthor" });
  if (input.allowPaidStars !== undefined) {
    const n = input.allowPaidStars;
    if (!Number.isSafeInteger(n) || n <= 0) throw new ForwardError("invalid_request", { detail: "allowPaidStars" });
    if (!(maxPaidStars > 0) || n > maxPaidStars) throw new ForwardError("invalid_request", { detail: "paid_stars_not_allowed" });
  }
}

function validateGroupCheck({ chatId, messageId } = {}) {
  if (typeof chatId !== "string" || !CHAT_ID_RE.test(chatId)) throw new ForwardError("invalid_request", { detail: "chatId" });
  if (!Number.isSafeInteger(messageId) || messageId <= 0 || messageId > MAX_MESSAGE_ID) throw new ForwardError("invalid_request", { detail: "messageId" });
}

/** Long 64-bit signed acak sebagai BigInteger (format yang dipakai gramjs). */
export function randomLong() {
  const v = bigInt(randomBytes(8).toString("hex"), 16);
  return v.greaterOrEquals(bigInt(2).pow(63)) ? v.subtract(bigInt(2).pow(64)) : v;
}

/** Batasi eksekusi promise dengan batas waktu agar soket stale tidak menggantung. */
export function withTimeout(promise, ms, label = "timeout") {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(label), { code: label })), ms);
    if (typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Ambil id pesan baru di channel dari hasil Updates; null bila tak ditemukan. */
export function extractMessageId(result, randomId) {
  // Mendukung bentuk gramjs (`className`) dan mtcute (`_` camelCase, TL mentah).
  const updates = Array.isArray(result?.updates) ? result.updates : result?.update ? [result.update] : [];
  for (const u of updates) {
    if ((u?.className === "UpdateNewChannelMessage" || u?._ === "updateNewChannelMessage") && Number.isInteger(u.message?.id)) return u.message.id;
  }
  for (const u of updates) {
    if ((u?.className === "UpdateMessageID" || u?._ === "updateMessageID") && Number.isInteger(u.id) && String(u.randomId) === String(randomId)) return u.id;
  }
  return null;
}

/** Klasifikasi error invoke: { rpc, retryAfter } bila RPC error pasti-ditolak, else null. */
function classifyRpcError(err) {
  if (!err || typeof err !== "object") return null;
  // RpcError mtcute: { code, text } (mis. text "FLOOD_WAIT_%d" + seconds); samakan ke bentuk gramjs.
  if (typeof err.errorMessage !== "string" && typeof err.text === "string" && typeof err.code === "number"
    && /^Telegram API error/.test(String(err.message ?? ""))) {
    const amount = [err.seconds, err.duration].find((v) => typeof v === "number");
    const text = err.text.includes("%d")
      ? (amount !== undefined ? err.text.replace("%d", String(amount)) : err.text.replace(/_?%d/, ""))
      : err.text;
    err = { errorMessage: text, code: err.code };
  }
  const isRpc = typeof err.errorMessage === "string" || (typeof err.seconds === "number" && err.name?.includes("Flood"));
  if (!isRpc) return null; // bukan jawaban RPC (jaringan/timeout/internal) → hasil tak pasti
  if (typeof err.code === "number" && err.code >= 500) return null; // server error: tak pasti
  let name = "RPC_ERROR";
  let retryAfter;
  const m = typeof err.errorMessage === "string" ? err.errorMessage.match(/^([A-Z][A-Z0-9_]*?)(?:_(\d+))?$/) : null;
  if (m) {
    name = m[1];
    if (m[2] !== undefined && /FLOOD|SLOWMODE/.test(name)) retryAfter = Number(m[2]);
  }
  // gramjs memetakan FLOOD_WAIT_X ke FloodWaitError{seconds}; errorMessage berisi teks manusia.
  if (typeof err.seconds === "number") {
    retryAfter = err.seconds;
    // gramjs memakai errorMessage generik "FLOOD" untuk SlowModeWaitError DAN FloodWaitError:
    // bedakan dari kelas/pesan agar pemanggil tahu ini "tunggu X dtk", bukan penolakan.
    if (!m || name === "FLOOD") {
      const slow = /slow/i.test(`${err.name || ""} ${err.constructor?.name || ""}`) || /in this chat/i.test(String(err.message || ""));
      name = slow ? "SLOWMODE_WAIT" : "FLOOD_WAIT";
    }
  }
  return { rpc: name, retryAfter };
}

function loadState(stateFile) {
  const map = new Map();
  let raw;
  try {
    raw = fs.readFileSync(stateFile, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return map;
    throw e;
  }
  const parsed = JSON.parse(raw); // rusak → lempar: fail closed, jangan mulai dengan state kosong
  if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object" || parsed.entries === null) {
    throw new Error("state_file_invalid");
  }
  for (const [k, v] of Object.entries(parsed.entries)) {
    if (v && (v.status === "pending" || v.status === "done")) map.set(k, v);
  }
  return map;
}

export function createForwarder({
  invoke,
  resolvePeer,
  allowFrom,
  allowTo,
  stateFile,
  now = Date.now,
  isReady = () => true,
  ping = null,
  pingTimeoutMs = 3_000,
  invokeTimeoutMs = 15_000,
  resolveGroup = null,
  groupDeny = [],
  groupMinGapMs = DEFAULT_GROUP_MIN_GAP_MS,
  maxPaidStars = 0,
  invokePaidForward = null,
  preparePaid = null,
}) {
  if (typeof invoke !== "function" || typeof resolvePeer !== "function") throw new Error("invoke_and_resolvePeer_required");
  if (!CHAT_ID_RE.test(String(allowFrom)) || !CHAT_ID_RE.test(String(allowTo))) throw new Error("allow_chat_invalid");
  if (!stateFile) throw new Error("state_file_required");

  const state = loadState(stateFile);

  function persist() {
    const cutoff = now() - STATE_TTL_MS;
    for (const [k, v] of state) if (!(typeof v.at === "number" && v.at >= cutoff)) state.delete(k);
    const tmp = `${stateFile}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify({ version: 1, entries: Object.fromEntries(state) }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, stateFile);
    fs.chmodSync(stateFile, 0o600);
  }

  const denySet = new Set((groupDeny ?? []).map(String));
  let lastGroupAttemptAt = null; // waktu percobaan group_forward terakhir yang benar-benar memanggil Telegram
  let groupPausedUntil = 0;

  async function preflightPing({ paid = false, fromChatId, toChatId } = {}) {
    // Pre-flight ping SEBELUM menulis pending/memanggil Telegram: bila soket MTProto
    // sedang stale/half-open, kembalikan 503 (pasti tidak ada post di channel)
    // agar worker bisa fallback bersih ke bot daripada terjebak outcome_unknown.
    if (typeof ping === "function") {
      try {
        await withTimeout(Promise.resolve().then(() => ping()), pingTimeoutMs, "ping_timeout");
      } catch {
        throw new ForwardError("userbot_not_ready", { detail: "ping_failed" });
      }
    }
    if (paid) {
      // Jalur berbayar (Session #2, mtcute): ping klien berbayar DAN resolve kedua
      // peer di Session #2 — SEMUA sebelum pending ditulis. Access hash Session #1
      // (gramjs) tidak pernah dipakai di sini (terikat auth_key sesi lain, H-22).
      if (typeof invokePaidForward !== "function") {
        throw new ForwardError("userbot_not_ready", { detail: "paid_client_unavailable" });
      }
      if (typeof preparePaid !== "function") {
        throw new ForwardError("userbot_not_ready", { detail: "paid_client_unavailable" });
      }
      let resolved;
      try {
        resolved = await preparePaid({ fromChatId, toChatId });
      } catch (err) {
        // Penolakan pra-kirim dari resolusi Session #2 (peer tak ditemukan di sesi
        // itu) adalah penolakan pasti SEBELUM kirim: petakan seperti RPC reject.
        const rejected = classifyRpcError(err);
        if (rejected) throw new ForwardError("telegram_rejected", { rpc: rejected.rpc, retryAfter: rejected.retryAfter });
        throw new ForwardError("userbot_not_ready", { detail: "paid_client_unavailable" });
      }
      if (!resolved || resolved.fromPeer === undefined || resolved.toPeer === undefined) {
        throw new ForwardError("userbot_not_ready", { detail: "paid_client_unavailable" });
      }
      return resolved;
    }
    return null;
  }

  /** Jeda grup (PEER_FLOOD) lalu pacing global; lempar 429 bila belum boleh. */
  function groupGate() {
    const t = now();
    if (groupPausedUntil > t) throw new ForwardError("group_paused", { retryAfter: Math.ceil((groupPausedUntil - t) / 1000) });
    if (lastGroupAttemptAt !== null && t - lastGroupAttemptAt < groupMinGapMs) {
      throw new ForwardError("rate_limited", { retryAfter: Math.ceil((groupMinGapMs - (t - lastGroupAttemptAt)) / 1000) });
    }
  }

  function maybePauseGroup(rejected) {
    // Hanya PEER_FLOOD (akun ditandai spam) yang menjeda SEMUA grup. FLOOD_WAIT bisa berlaku per
    // grup (produksi 1 Des 2026: satu grup ±8 jam, grup lain normal); keputusan jeda global untuk
    // FLOOD_WAIT ada di Pages (grup berbeda dalam 15 menit = batasan akun).
    if (rejected.rpc === "PEER_FLOOD") {
      groupPausedUntil = now() + GROUP_PEER_FLOOD_PAUSE_MS;
    }
  }

  /** Validasi tujuan grup: bukan staging/channel, tidak di deny list, megagroup yang diikuti akun. */
  async function assertGroupTarget(chatId) {
    if (chatId === allowFrom || chatId === allowTo || denySet.has(chatId)) throw new ForwardError("forbidden_chat");
    if (typeof resolveGroup !== "function") throw new ForwardError("forbidden_chat");
    if (!isReady()) throw new ForwardError("userbot_not_ready");
    let ok;
    try {
      ok = await resolveGroup(chatId);
    } catch {
      throw new ForwardError("userbot_not_ready", { detail: "group_unresolved" });
    }
    if (!ok) throw new ForwardError("forbidden_chat");
  }

  /** Bagian bersama: tulis pending, panggil ForwardMessages, catat done. */
  async function runForward({ dropAuthor, fromPeer, toPeer, messageId, idempotencyKey, fingerprint, gate, onAttempt, onRejected, allowPaidStars }) {
    // Server tidak boleh memproses dua request kunci sama bersamaan: cek ulang
    // setelah await (resolvePeer/ping) sebelum menulis pending.
    if (state.has(idempotencyKey)) throw new ForwardError("outcome_unknown", { detail: "concurrent_attempt" });
    if (gate) gate(); // sinkron dengan penulisan pending/invoke: tidak ada await di antaranya

    state.set(idempotencyKey, { status: "pending", at: now(), fp: fingerprint });
    try {
      persist(); // pending WAJIB tersimpan sebelum Telegram dipanggil
    } catch {
      state.delete(idempotencyKey);
      throw new ForwardError("userbot_not_ready", { detail: "state_unwritable" }); // belum ada yang terkirim
    }

    const randomId = randomLong();
    let result;
    if (onAttempt) onAttempt();
    try {
      const call = allowPaidStars !== undefined
        ? Promise.resolve().then(() => invokePaidForward({ fromPeer, toPeer, messageId, randomId, dropAuthor, allowPaidStars }))
        : invoke(new Api.messages.ForwardMessages({
          dropAuthor,
          fromPeer,
          toPeer,
          id: [messageId],
          randomId: [randomId],
        }));
      result = await withTimeout(call, invokeTimeoutMs, "invoke_timeout");
    } catch (err) {
      const rejected = classifyRpcError(err);
      if (rejected) {
        state.delete(idempotencyKey);
        try { persist(); } catch { /* pending basi tersisa di disk = konservatif (outcome_unknown) */ }
        if (onRejected) onRejected(rejected);
        throw new ForwardError("telegram_rejected", { rpc: rejected.rpc, retryAfter: rejected.retryAfter });
      }
      throw new ForwardError("outcome_unknown"); // pending tetap tersimpan
    }

    // Request sukses diterima Telegram: pesan SUDAH dibuat. Bila id tak bisa
    // dibaca, tetap catat done (messageId null) agar tidak pernah forward ulang.
    const newId = extractMessageId(result, randomId);
    state.set(idempotencyKey, { status: "done", at: now(), fp: fingerprint, messageId: newId });
    try { persist(); } catch { /* memori tetap done; disk masih pending = konservatif */ }
    return { messageId: newId, replay: false };
  }

  async function forward(input) {
    validate(input);
    const { fromChatId, messageId, toChatId, idempotencyKey } = input;
    if (fromChatId !== allowFrom || toChatId !== allowTo) throw new ForwardError("forbidden_chat");

    const fingerprint = `${fromChatId}:${messageId}:${toChatId}`;
    const prior = state.get(idempotencyKey);
    if (prior) {
      if (prior.fp !== fingerprint) throw new ForwardError("invalid_request", { detail: "idempotencyKey_reused" });
      if (prior.status === "done") return { messageId: prior.messageId ?? null, replay: true };
      throw new ForwardError("outcome_unknown", { detail: "previous_attempt_pending" });
    }

    if (!isReady()) throw new ForwardError("userbot_not_ready");
    let fromPeer;
    let toPeer;
    try {
      fromPeer = await resolvePeer(fromChatId);
      toPeer = await resolvePeer(toChatId);
    } catch {
      throw new ForwardError("userbot_not_ready", { detail: "peer_unresolved" });
    }
    await preflightPing();
    return runForward({ dropAuthor: true, fromPeer, toPeer, messageId, idempotencyKey, fingerprint });
  }

  async function groupForward(input) {
    validateGroupForward(input, maxPaidStars);
    const { fromChatId, messageId, toChatId, idempotencyKey, dropAuthor, allowPaidStars } = input;
    if (fromChatId !== allowFrom && fromChatId !== allowTo) throw new ForwardError("forbidden_chat");
    if (fromChatId === allowFrom && dropAuthor !== true) throw new ForwardError("invalid_request", { detail: "dropAuthor_required_from_staging" });
    if (toChatId === allowFrom || toChatId === allowTo || denySet.has(toChatId)) throw new ForwardError("forbidden_chat");

    const fingerprint = `group_forward:${fromChatId}:${messageId}:${toChatId}:${dropAuthor}${allowPaidStars !== undefined ? `:paid${allowPaidStars}` : ""}`;
    const prior = state.get(idempotencyKey);
    if (prior) {
      if (prior.fp !== fingerprint) throw new ForwardError("invalid_request", { detail: "idempotencyKey_reused" });
      if (prior.status === "done") return { messageId: prior.messageId ?? null, replay: true };
      throw new ForwardError("outcome_unknown", { detail: "previous_attempt_pending" });
    }

    await assertGroupTarget(toChatId); // juga memeriksa isReady
    groupGate(); // cepat, sebelum ping; dicek ulang sinkron sebelum pending
    let fromPeer;
    let toPeer;
    if (allowPaidStars !== undefined) {
      // Berbayar: JANGAN resolve peer lewat gramjs (Session #1) — accessHash-nya
      // tidak berlaku di Session #2. Ping gramjs + ping/resolusi Session #2
      // semuanya sebelum pending; hasilnya (peer Session #2) yang diteruskan.
      const resolved = await preflightPing({ paid: true, fromChatId, toChatId });
      fromPeer = resolved.fromPeer;
      toPeer = resolved.toPeer;
    } else {
      // Gratis: klien berbayar tidak disentuh sama sekali.
      try {
        fromPeer = await resolvePeer(fromChatId);
        toPeer = await resolvePeer(toChatId);
      } catch {
        throw new ForwardError("userbot_not_ready", { detail: "peer_unresolved" });
      }
      await preflightPing();
    }
    return runForward({
      allowPaidStars,
      dropAuthor,
      fromPeer,
      toPeer,
      messageId,
      idempotencyKey,
      fingerprint,
      gate: groupGate,
      onAttempt: () => { lastGroupAttemptAt = now(); },
      onRejected: maybePauseGroup,
    });
  }

  async function groupCheck(input) {
    validateGroupCheck(input);
    const { chatId, messageId } = input;
    await assertGroupTarget(chatId);
    let peer;
    try {
      peer = await resolvePeer(chatId);
    } catch {
      throw new ForwardError("userbot_not_ready", { detail: "peer_unresolved" });
    }
    await preflightPing();
    let result;
    try {
      result = await withTimeout(
        invoke(new Api.channels.GetMessages({ channel: peer, id: [new Api.InputMessageID({ id: messageId })] })),
        invokeTimeoutMs,
        "invoke_timeout",
      );
    } catch (err) {
      const rejected = classifyRpcError(err);
      if (rejected) throw new ForwardError("telegram_rejected", { rpc: rejected.rpc, retryAfter: rejected.retryAfter });
      throw new ForwardError("userbot_not_ready", { detail: "check_failed" }); // baca-saja: aman dicoba ulang
    }
    if (!Array.isArray(result?.messages)) throw new ForwardError("userbot_not_ready", { detail: "check_bad_result" });
    const first = result.messages[0];
    return { exists: Boolean(first) && first.className !== "MessageEmpty" };
  }

  return { forward, groupForward, groupCheck };
}
