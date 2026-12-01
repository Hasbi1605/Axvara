// src/server.mjs — userbot sempit AXVARA: HANYA melayani POST /forward di loopback.
// Tidak membaca chat, tidak mendaftarkan event handler. Allowlist method Telegram:
// (a) getDialogs saat start/reconnect (+ refresh maks 1x/10 menit bila grup tujuan
//     belum ada di cache) untuk cache access hash dan verifikasi megagroup,
// (b) Ping berkala/pre-flight untuk menjaga koneksi MTProto tidak stale,
// (c) messages.ForwardMessages lewat forward.mjs, dan
// (d) channels.GetMessages untuk SATU id (hanya op group_check, baca-saja), dan
// (e) messages.forwardMessages via mtcute (src/paid.mjs) HANYA untuk group_forward
//     berbayar (`allowPaidStars`) bila TG_GROUP_MAX_PAID_STARS > 0; dimuat malas.
//     Klien mtcute memakai sesi login KEDUA (auth key berbeda): peer untuk jalur
//     berbayar selalu di-resolve di sesi itu sendiri (messages.getDialogs /
//     contacts.resolveUsername baca-saja) dan kliennya di-ping (users.getUsers)
//     sebelum pending ditulis serta pada keepalive — access hash gramjs tidak
//     pernah disalin ke mtcute (H-22).
import http from "node:http";
import fs from "node:fs";
import telegram from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { createForwarder, ForwardError, randomLong, withTimeout } from "./forward.mjs";

const { Api, TelegramClient } = telegram;

const MAX_BODY = 4 * 1024;
const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function log(msg, extra = {}) {
  // Tidak pernah mencatat secret/body/chat id; hanya peristiwa + kode.
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
}

function need(name) {
  const v = process.env[name];
  if (!v) {
    log("missing_env", { name });
    process.exit(1);
  }
  return v;
}

function isLoopbackRequest(req) {
  if (!LOOPBACK_ADDRS.has(req.socket.remoteAddress ?? "")) return false;
  const host = String(req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_HOSTS.has(host);
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (c) => {
      if (over) return; // buang sisa body tanpa menimbun memori
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        chunks.length = 0;
        reject(Object.assign(new Error("too_large"), { tooLarge: true }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => over || resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createServer({ forwarder, isReady }) {
  return http.createServer(async (req, res) => {
    try {
      if (!isLoopbackRequest(req)) return send(res, 403, { ok: false, error: "forbidden" });
      const url = (req.url ?? "").split("?")[0];
      if (req.method === "GET" && url === "/health") return send(res, 200, { ok: true, ready: Boolean(isReady()) });
      if (url !== "/forward") return send(res, 404, { ok: false, error: "not_found" });
      if (req.method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });

      let input;
      try {
        input = JSON.parse(await readBody(req));
      } catch (e) {
        if (e?.tooLarge) {
          res.shouldKeepAlive = false;
          res.on("finish", () => req.destroy());
          return send(res, 413, { ok: false, error: "payload_too_large" });
        }
        return send(res, 400, { ok: false, error: "invalid_request" });
      }
      if (input === null || typeof input !== "object" || Array.isArray(input)) {
        return send(res, 400, { ok: false, error: "invalid_request" });
      }
      try {
        if (input.op === "group_check") {
          const out = await forwarder.groupCheck(input);
          log("group_check", { status: 200 });
          return send(res, 200, { ok: true, exists: out.exists });
        }
        let out;
        if (input.op === "group_forward") out = await forwarder.groupForward(input);
        else if (input.op === undefined) out = await forwarder.forward(input);
        else return send(res, 400, { ok: false, error: "invalid_request" });
        log(input.op === undefined ? "forward" : "group_forward", { status: 200, replay: out.replay });
        return send(res, 200, { ok: true, messageId: out.messageId, replay: out.replay });
      } catch (err) {
        if (err instanceof ForwardError) {
          log("forward", { status: err.status, error: err.code, rpc: err.rpc });
          return send(res, err.status, {
            ok: false,
            error: err.code,
            ...(err.rpc !== undefined ? { rpc: err.rpc } : {}),
            ...(err.retryAfter !== undefined ? { retryAfter: err.retryAfter } : {}),
          });
        }
        log("forward", { status: 500, error: "internal" });
        return send(res, 500, { ok: false, error: "internal" });
      }
    } catch {
      if (!res.headersSent) send(res, 500, { ok: false, error: "internal" });
    }
  });
}

async function main() {
  const apiId = Number(need("TG_API_ID"));
  const apiHash = need("TG_API_HASH");
  const sessionFile = need("TG_SESSION_FILE");
  const allowFrom = need("TG_ALLOW_FROM_CHAT");
  const allowTo = need("TG_ALLOW_TO_CHAT");
  const stateFile = need("TG_STATE_FILE");
  const groupDeny = String(process.env.TG_GROUP_DENY ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const groupMinGapMs = Number.isFinite(Number(process.env.TG_GROUP_MIN_GAP_MS)) && process.env.TG_GROUP_MIN_GAP_MS
    ? Math.max(0, Number(process.env.TG_GROUP_MIN_GAP_MS))
    : 30_000;
  const port = Number(process.env.TG_USERBOT_PORT || 8791);
  const rawMaxPaid = process.env.TG_GROUP_MAX_PAID_STARS;
  const maxPaidStars = rawMaxPaid === undefined || rawMaxPaid === "" ? 0 : Number(rawMaxPaid);
  if (!Number.isSafeInteger(maxPaidStars) || maxPaidStars < 0) {
    log("invalid_env", { name: "TG_GROUP_MAX_PAID_STARS" });
    process.exit(1);
  }
  // Jalur berbayar WAJIB memakai sesi login kedua: auth key yang sama dipakai dua
  // klien bersamaan berisiko AUTH_KEY_DUPLICATED (Telegram mematikan sesi utama).
  const paidSessionFile = (process.env.TG_PAID_SESSION_FILE || "").trim();
  if (maxPaidStars > 0) {
    let samePaidSession = !paidSessionFile;
    try {
      if (!samePaidSession) samePaidSession = fs.realpathSync(paidSessionFile) === fs.realpathSync(sessionFile)
        || fs.readFileSync(paidSessionFile, "utf8").trim() === fs.readFileSync(sessionFile, "utf8").trim();
    } catch {
      samePaidSession = true;
    }
    if (samePaidSession) {
      log("invalid_env", { name: "TG_PAID_SESSION_FILE", reason: "must_be_separate_session" });
      process.exit(1);
    }
  }
  // Sesi kedua boleh dibuat dengan aplikasi (api_id/hash) lain: pakai pasangan yang sama dengan saat login.
  const paidApiId = process.env.TG_PAID_API_ID ? Number(process.env.TG_PAID_API_ID) : apiId;
  const paidApiHash = (process.env.TG_PAID_API_HASH || "").trim() || apiHash;
  if (!Number.isInteger(paidApiId) || paidApiId <= 0) {
    log("invalid_env", { name: "TG_PAID_API_ID" });
    process.exit(1);
  }
  if (!Number.isInteger(apiId) || apiId <= 0) {
    log("invalid_env", { name: "TG_API_ID" });
    process.exit(1);
  }

  const sessionString = fs.readFileSync(sessionFile, "utf8").trim(); // dibaca sekali, tidak pernah dicatat
  const client = new TelegramClient(new StringSession(sessionString), apiId, apiHash, {
    connectionRetries: 3,
    requestRetries: 3,
    floodSleepThreshold: 0, // FLOOD_WAIT dikembalikan ke pemanggil, bukan ditidurkan
    useWSS: false,
    autoReconnect: true,
  });
  client.setLogLevel("error");

  let ready = false;
  let reconnecting = null;
  let shuttingDown = false;
  const peers = new Map();
  let dialogs = [];
  let dialogsAt = 0;
  let dialogsRefresh = null;
  const DIALOG_REFRESH_MIN_MS = 10 * 60 * 1000;
  const keepaliveMs = Math.max(15_000, Number(process.env.TG_KEEPALIVE_MS) || 120_000);
  const pingTimeoutMs = Math.max(1_000, Number(process.env.TG_PING_TIMEOUT_MS) || 3_000);

  const resolvePeer = async (chatId) => {
    const cached = peers.get(chatId);
    if (cached) return cached;
    // ID "-100…" sebagai string dibaca gramjs sebagai username → cari dari dialog (id bertanda).
    const dialog = dialogs.find((d) => String(d.id) === chatId);
    const peer = dialog?.inputEntity ?? (await client.getInputEntity(Number(chatId)));
    peers.set(chatId, peer);
    return peer;
  };

  const isMemberMegagroup = (chatId) => {
    const d = dialogs.find((x) => String(x.id) === chatId);
    const e = d?.entity;
    return { found: Boolean(d), ok: Boolean(e) && e.className === "Channel" && e.megagroup === true && e.left !== true };
  };

  // Grup tujuan harus megagroup yang diikuti akun, dari cache dialog. Bila belum
  // ada di cache, refresh getDialogs paling sering 1x / 10 menit (single-flight).
  const resolveGroup = async (chatId) => {
    let r = isMemberMegagroup(chatId);
    if (r.found) return r.ok;
    if (Date.now() - dialogsAt < DIALOG_REFRESH_MIN_MS) return false;
    if (!dialogsRefresh) {
      dialogsAt = Date.now(); // tandai sebelum fetch agar kegagalan tidak memicu badai refresh
      dialogsRefresh = client.getDialogs({ limit: 500 }).then((d) => { dialogs = d; }).finally(() => { dialogsRefresh = null; });
    }
    await dialogsRefresh;
    r = isMemberMegagroup(chatId);
    return r.found && r.ok;
  };

  async function connectAndPrime() {
    await client.connect();
    if (!(await client.checkAuthorization())) {
      ready = false;
      log("not_authorized");
      return;
    }
    dialogsAt = Date.now();
    dialogs = await client.getDialogs({ limit: 500 }); // mengisi cache access hash; staging bisa jauh di bawah (akun owner ramai)
    await resolvePeer(allowFrom);
    await resolvePeer(allowTo);
    ready = true;
    log("ready");
  }

  function scheduleReconnect(reason) {
    if (shuttingDown || reconnecting) return reconnecting;
    ready = false;
    log("reconnect_start", { reason });
    reconnecting = (async () => {
      try {
        try { await withTimeout(client.disconnect(), 5_000, "disconnect_timeout"); } catch { /* abaikan */ }
        await connectAndPrime();
      } catch (e) {
        ready = false;
        log("reconnect_failed", { reason, error: String(e?.errorMessage ?? e?.name ?? "error").slice(0, 60) });
      } finally {
        reconnecting = null;
      }
    })();
    return reconnecting;
  }

  async function pingSession(timeoutMs = pingTimeoutMs) {
    if (!ready || client.connected !== true) throw new Error("not_connected");
    try {
      await withTimeout(client.invoke(new Api.Ping({ pingId: randomLong() })), timeoutMs, "ping_timeout");
    } catch (e) {
      log("ping_failed", { error: String(e?.code ?? e?.errorMessage ?? e?.name ?? "error").slice(0, 60) });
      void scheduleReconnect("ping_failed");
      throw e;
    }
  }

  // Klien berbayar (mtcute): dimuat malas pada request berbayar pertama; kegagalan init
  // TIDAK memengaruhi jalur gramjs (request berbayar dijawab 503 paid_client_unavailable).
  const PAID_INIT_TIMEOUT_MS = 8_000;
  const PAID_RETRY_COOLDOWN_MS = 60_000;
  let paid = null; // { invokePaidForward, preparePaidForward, ping, isStarted, destroy }
  let paidInit = null;
  let paidFailedAt = 0;
  const ensurePaidClient = async () => {
    if (paid) return paid;
    if (Date.now() - paidFailedAt < PAID_RETRY_COOLDOWN_MS) throw new Error("paid_cooldown");
    paidInit ??= (async () => {
      const mod = await import("./paid.mjs");
      const p = mod.createPaidClient({
        apiId: paidApiId,
        apiHash: paidApiHash,
        sessionString: mod.readSessionFile(paidSessionFile),
        invokeTimeoutMs: 15_000,
        pingTimeoutMs,
      });
      try {
        await p.start();
      } catch (e) {
        await p.destroy();
        throw e;
      }
      paid = p;
      return p;
    })().catch((e) => {
      paidFailedAt = Date.now();
      log("paid_init_failed", { error: String(e?.text ?? e?.errorMessage ?? e?.name ?? "error").slice(0, 60) });
      throw e;
    }).finally(() => { paidInit = null; });
    await withTimeout(paidInit, PAID_INIT_TIMEOUT_MS, "paid_init_timeout");
    if (!paid) throw new Error("paid_cooldown");
    return paid;
  };
  // Preflight jalur berbayar (dipanggil forward.mjs SEBELUM pending ditulis):
  // pastikan klien mtcute hidup, ping Session #2, lalu resolve kedua peer di
  // Session #2. Mengembalikan { fromPeer, toPeer } TL mtcute; kegagalan apa pun
  // di sini berarti belum ada kiriman (503/409, bukan outcome_unknown).
  const preparePaid = async ({ fromChatId, toChatId } = {}) => {
    const p = await ensurePaidClient();
    return p.preparePaidForward({ fromChatId, toChatId });
  };

  const isReady = () => ready && client.connected === true;
  const forwarder = createForwarder({
    invoke: (request) => client.invoke(request),
    resolvePeer,
    allowFrom,
    allowTo,
    stateFile,
    isReady,
    ping: () => pingSession(pingTimeoutMs),
    pingTimeoutMs,
    resolveGroup,
    groupDeny,
    groupMinGapMs,
    maxPaidStars,
    invokePaidForward: maxPaidStars > 0
      ? async (args) => (await ensurePaidClient()).invokePaidForward(args)
      : null,
    preparePaid: maxPaidStars > 0 ? preparePaid : null,
  });

  const server = createServer({ forwarder, isReady });
  server.listen(port, "127.0.0.1", () => log("listening", { port }));

  connectAndPrime().catch((e) => {
    ready = false;
    log("startup_failed", { error: String(e?.errorMessage ?? e?.name ?? "error").slice(0, 60) });
  });

  // Keepalive berkala mencegah soket MTProto menjadi half-open saat idle berjam-jam
  // di antara slot promo (09:00 → 13:00 → 15:00 → 17:00 WIB).
  const keepaliveTimer = setInterval(() => {
    if (shuttingDown) return;
    if (isReady()) {
      pingSession(Math.max(pingTimeoutMs, 5_000)).catch(() => { /* sudah dicatat & dijadwalkan reconnect */ });
    } else if (!reconnecting) {
      void scheduleReconnect("keepalive_unready");
    }
    // Klien berbayar (Session #2) yang sudah pernah dimulai ikut di-ping: soket
    // mtcute yang idle/half-open harus didaur ulang di sini (ping() internal
    // paid.mjs mengosongkan koneksi mati; start berikutnya reconnect bersih),
    // bukan ditemukan nanti sebagai 502 outcome_unknown saat forward berbayar.
    // Klien yang belum pernah dimulai TIDAK dibangun oleh keepalive.
    if (paid && paid.isStarted()) {
      paid.ping().catch((e) => {
        log("paid_ping_failed", { error: String(e?.code ?? e?.text ?? e?.errorMessage ?? e?.name ?? "error").slice(0, 60) });
      });
    }
  }, keepaliveMs);
  if (typeof keepaliveTimer.unref === "function") keepaliveTimer.unref();

  const shutdown = async () => {
    shuttingDown = true;
    clearInterval(keepaliveTimer);
    server.close();
    try { await client.disconnect(); } catch { /* abaikan */ }
    if (paid) await paid.destroy();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    log("fatal", { error: String(e?.name ?? "error").slice(0, 60) });
    process.exit(1);
  });
}
