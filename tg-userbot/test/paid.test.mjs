// test/paid.test.mjs — group_forward berbayar (allowPaidStars) dengan fake invokePaidForward
// + modul src/paid.mjs (tanpa jaringan/Telegram).
//
// H-22: peer jalur berbayar WAJIB hasil resolusi Session #2 (mtcute), bukan peer
// gramjs (Session #1). Helper `setup` di bawah mensimulasikan tepat kontrak itu:
// `resolvePeer` gramjs sengaja mengembalikan penanda yang mudah dikenali dan
// TIDAK PERNAH boleh muncul di argumen invokePaidForward; `preparePaid` palsu
// memberikan kembali peer Session #2 yang berbeda.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import telegram from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import bigInt from "big-integer";
import { createForwarder, extractMessageId } from "../src/forward.mjs";

const STAGING = "-1001111111111";
const CHANNEL = "-1002222222222";
const GROUP = "-1003333333333";
const GROUP2 = "-1004444444444";

const fwd = (over = {}) => ({ fromChatId: CHANNEL, messageId: 42, toChatId: GROUP, idempotencyKey: "pkey-aaaaaaaa", dropAuthor: false, allowPaidStars: 5, ...over });

const mtUpdates = (id = 777) => ({ _: "updates", updates: [{ _: "updateNewChannelMessage", message: { id }, pts: 1, ptsCount: 1 }] });

// Peer Session #2 (mtcute) palsu: channelId sama, accessHash SENGAJA berbeda
// dari apa pun yang bisa dihasilkan gramjs di test ini.
const paidPeer = (chatId) => ({
  _: "inputPeerChannel",
  channelId: Number(chatId.replace("-100", "")),
  accessHash: `S2HASH:${chatId}`,
});

function setup({ invokePaid, invoke, maxPaidStars = 10, groupMinGapMs = 0, preparePaid, noPaid = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  const stateFile = path.join(dir, "state.json");
  const gramCalls = [];
  const paidCalls = [];
  const prepareCalls = [];
  const defaultPrepare = async ({ fromChatId, toChatId } = {}) => {
    prepareCalls.push({ fromChatId, toChatId });
    return { fromPeer: paidPeer(fromChatId), toPeer: paidPeer(toChatId) };
  };
  const prepareImpl = preparePaid ?? defaultPrepare;
  const f = createForwarder({
    invoke: async (r) => { gramCalls.push(r); return invoke ? invoke(r) : { updates: [{ className: "UpdateNewChannelMessage", message: { id: 901 } }] }; },
    resolvePeer: async (id) => ({ peer: id, session: 1 }),
    resolveGroup: async (id) => id === GROUP || id === GROUP2,
    allowFrom: STAGING,
    allowTo: CHANNEL,
    stateFile,
    groupMinGapMs,
    maxPaidStars,
    invokePaidForward: noPaid ? null : async (a) => { paidCalls.push(a); return invokePaid ? invokePaid(a) : mtUpdates(); },
    // noPaid mensimulasikan server dengan maxPaidStars=0 di sisi klien: tanpa preparePaid (sengaja).
    preparePaid: noPaid ? null : async (args) => prepareImpl(args),
  });
  const read = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  return { f, gramCalls, paidCalls, prepareCalls, stateFile, read, paidPeer };
}

const rejects = (p, code, status, extra) => assert.rejects(p, (e) => {
  assert.equal(e.code, code);
  assert.equal(e.status, status);
  if (extra) for (const [k, v] of Object.entries(extra)) assert.equal(e[k], v);
  return true;
});

test("paid happy path: invokePaidForward menerima argumen benar, gramjs tidak dipanggil, state done", async () => {
  const { f, gramCalls, paidCalls, read } = setup();
  assert.deepEqual(await f.groupForward(fwd({ dropAuthor: true })), { messageId: 777, replay: false });
  assert.equal(gramCalls.length, 0);
  assert.equal(paidCalls.length, 1);
  const a = paidCalls[0];
  // Peer yang diteruskan = peer Session #2 dari preparePaid, BUKAN { peer } gramjs.
  assert.deepEqual(a.fromPeer, paidPeer(CHANNEL));
  assert.deepEqual(a.toPeer, paidPeer(GROUP));
  assert.equal(a.messageId, 42);
  assert.equal(a.dropAuthor, true);
  assert.equal(a.allowPaidStars, 5);
  assert.ok(a.randomId !== undefined && /^-?\d+$/.test(String(a.randomId)));
  const e = read().entries["pkey-aaaaaaaa"];
  assert.equal(e.status, "done");
  assert.equal(e.messageId, 777);
  assert.match(e.fp, /:paid5$/);
  // replay: tanpa panggilan ulang
  assert.deepEqual(await f.groupForward(fwd({ dropAuthor: true })), { messageId: 777, replay: true });
  assert.equal(paidCalls.length, 1);
});

test("paid: sama dengan max diterima; di atas max -> 400 paid_stars_not_allowed tanpa state/panggilan", async () => {
  const { f, paidCalls, stateFile } = setup({ maxPaidStars: 5 });
  await f.groupForward(fwd({ allowPaidStars: 5 }));
  await assert.rejects(f.groupForward(fwd({ allowPaidStars: 6, idempotencyKey: "pkey-bbbbbbbb" })), (e) => {
    assert.equal(e.status, 400);
    assert.equal(e.code, "invalid_request");
    assert.match(e.message, /paid_stars_not_allowed/);
    return true;
  });
  assert.equal(paidCalls.length, 1);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(stateFile, "utf8")).entries).length, 1);
});

test("paid: max=0 (default) -> 400 paid_stars_not_allowed", async () => {
  const { f, paidCalls, gramCalls, stateFile } = setup({ maxPaidStars: 0 });
  await assert.rejects(f.groupForward(fwd()), (e) => e.status === 400 && /paid_stars_not_allowed/.test(e.message));
  assert.equal(paidCalls.length + gramCalls.length, 0);
  assert.equal(fs.existsSync(stateFile), false);
  // default createForwarder tanpa opsi maxPaidStars juga 0
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  const f2 = createForwarder({ invoke: async () => ({}), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL, stateFile: path.join(dir, "s.json") });
  await rejects(f2.groupForward(fwd()), "invalid_request", 400);
});

test("paid: nilai allowPaidStars tidak valid -> 400", async () => {
  const { f, paidCalls } = setup();
  for (const v of [0, -1, 1.5, "5", null, NaN, Infinity, 2 ** 60]) {
    await rejects(f.groupForward(fwd({ allowPaidStars: v })), "invalid_request", 400);
  }
  assert.equal(paidCalls.length, 0);
});

test("paid: fingerprint memuat allowPaidStars (beda bintang / paid vs unpaid -> 400)", async () => {
  const { f, paidCalls, gramCalls } = setup();
  await f.groupForward(fwd({ allowPaidStars: 5 }));
  await rejects(f.groupForward(fwd({ allowPaidStars: 6 })), "invalid_request", 400);
  const { allowPaidStars, ...unpaid } = fwd();
  await rejects(f.groupForward(unpaid), "invalid_request", 400);
  assert.equal(paidCalls.length, 1);
  assert.equal(gramCalls.length, 0);
  // kebalikan: kunci unpaid dipakai ulang untuk paid
  await f.groupForward({ ...unpaid, idempotencyKey: "pkey-cccccccc" });
  await rejects(f.groupForward(fwd({ idempotencyKey: "pkey-cccccccc" })), "invalid_request", 400);
});

test("paid: RPC error (BALANCE_TOO_LOW / ALLOW_PAYMENT_REQUIRED_5) -> 409 dengan rpc, pending dihapus", async () => {
  for (const msg of ["BALANCE_TOO_LOW", "ALLOW_PAYMENT_REQUIRED_5", "ALLOW_PAYMENT_REQUIRED"]) {
    const { f, read } = setup({ invokePaid: async () => { throw Object.assign(new Error("x"), { errorMessage: msg, code: 400 }); } });
    await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { rpc: msg.replace(/_5$/, "") });
    assert.deepEqual(read().entries, {});
  }
});

test("paid: RpcError bentuk mtcute (text/code, FLOOD_WAIT_%d) diklasifikasi sama", async () => {
  const mtErr = (text, code, extra = {}) => Object.assign(new Error(`Telegram API error ${code}: ${text}`), { code, text, ...extra });
  const a = setup({ invokePaid: async () => { throw mtErr("ALLOW_PAYMENT_REQUIRED_5", 403); } });
  await rejects(a.f.groupForward(fwd()), "telegram_rejected", 409, { rpc: "ALLOW_PAYMENT_REQUIRED" });
  const b = setup({ invokePaid: async () => { throw mtErr("FLOOD_WAIT_%d", 420, { seconds: 60 }); } });
  await rejects(b.f.groupForward(fwd()), "telegram_rejected", 409, { rpc: "FLOOD_WAIT", retryAfter: 60 });
  const c = setup({ invokePaid: async () => { throw mtErr("INTERNAL", 500); } });
  await rejects(c.f.groupForward(fwd()), "outcome_unknown", 502);
});

test("paid: FLOOD_WAIT panjang/PEER_FLOOD menjeda group_forward seperti jalur biasa", async () => {
  const { f, paidCalls } = setup({ invokePaid: async () => { throw Object.assign(new Error("x"), { errorMessage: "PEER_FLOOD", code: 400 }); } });
  await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { rpc: "PEER_FLOOD" });
  await rejects(f.groupForward(fwd({ idempotencyKey: "pkey-bbbbbbbb" })), "group_paused", 429);
  assert.equal(paidCalls.length, 1);
});

test("paid: error non-RPC / timeout -> 502 outcome_unknown, pending tetap", async () => {
  const { f, read } = setup({ invokePaid: async () => { throw new Error("Connection closed"); } });
  await rejects(f.groupForward(fwd()), "outcome_unknown", 502);
  assert.equal(read().entries["pkey-aaaaaaaa"].status, "pending");
  await rejects(f.groupForward(fwd()), "outcome_unknown", 502, {}); // retry kunci sama tetap 502

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  const stateFile = path.join(dir, "s.json");
  const f2 = createForwarder({
    invoke: async () => ({}), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL, stateFile,
    maxPaidStars: 10, invokePaidForward: () => new Promise(() => {}), invokeTimeoutMs: 25, groupMinGapMs: 0,
    preparePaid: async ({ fromChatId, toChatId } = {}) => ({ fromPeer: paidPeer(fromChatId), toPeer: paidPeer(toChatId) }),
  });
  await rejects(f2.groupForward(fwd()), "outcome_unknown", 502);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).entries["pkey-aaaaaaaa"].status, "pending");
});

test("paid: klien tidak tersedia / preparePaid gagal -> 503 paid_client_unavailable tanpa pending", async () => {
  const a = setup({ noPaid: true });
  await assert.rejects(a.f.groupForward(fwd()), (e) => e.status === 503 && e.code === "userbot_not_ready" && /paid_client_unavailable/.test(e.message));
  assert.equal(fs.existsSync(a.stateFile), false);
  const b = setup({ preparePaid: async () => { throw new Error("init"); } });
  await assert.rejects(b.f.groupForward(fwd()), (e) => e.status === 503 && /paid_client_unavailable/.test(e.message));
  assert.equal(b.paidCalls.length, 0);
  assert.equal(fs.existsSync(b.stateFile), false);
  // preparePaid sukses dipanggil sekali per request berbayar, dengan kedua chat id
  let n = 0;
  let got;
  const c = setup({ preparePaid: async (args) => { n++; got = args; return { fromPeer: paidPeer(CHANNEL), toPeer: paidPeer(GROUP) }; } });
  await c.f.groupForward(fwd());
  assert.equal(n, 1);
  assert.deepEqual(got, { fromChatId: CHANNEL, toChatId: GROUP });
});

test("paid: pacing sama (rate_limited) dan kegagalan prepare tidak menggeser pacing", async () => {
  let t = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  let ok = false;
  const f = createForwarder({
    invoke: async () => ({}), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL,
    stateFile: path.join(dir, "s.json"), groupMinGapMs: 30_000, now: () => t, maxPaidStars: 10,
    invokePaidForward: async () => mtUpdates(5),
    preparePaid: async ({ fromChatId, toChatId } = {}) => {
      if (!ok) throw new Error("x");
      return { fromPeer: paidPeer(fromChatId), toPeer: paidPeer(toChatId) };
    },
  });
  await rejects(f.groupForward(fwd()), "userbot_not_ready", 503);
  ok = true;
  await f.groupForward(fwd()); // langsung boleh
  t += 10_000;
  await rejects(f.groupForward(fwd({ idempotencyKey: "pkey-bbbbbbbb", toChatId: GROUP2 })), "rate_limited", 429, { retryAfter: 20 });
});

test("paid: validasi/403 identik dengan unpaid (tujuan staging, sumber di luar allowlist)", async () => {
  const { f, paidCalls } = setup();
  await rejects(f.groupForward(fwd({ toChatId: CHANNEL })), "forbidden_chat", 403);
  await rejects(f.groupForward(fwd({ fromChatId: GROUP2 })), "forbidden_chat", 403);
  await rejects(f.groupForward(fwd({ fromChatId: STAGING, dropAuthor: false })), "invalid_request", 400);
  assert.equal(paidCalls.length, 0);
});

test("unpaid tanpa allowPaidStars tetap lewat gramjs walau paid aktif", async () => {
  const { f, gramCalls, paidCalls } = setup();
  const { allowPaidStars, ...unpaid } = fwd();
  assert.deepEqual(await f.groupForward(unpaid), { messageId: 901, replay: false });
  assert.equal(gramCalls.length, 1);
  assert.equal(paidCalls.length, 0);
});

test("extractMessageId: bentuk mtcute (updates / update, updateMessageID + randomId)", () => {
  assert.equal(extractMessageId(mtUpdates(55), 1), 55);
  assert.equal(extractMessageId({ _: "updateShort", update: { _: "updateNewChannelMessage", message: { id: 56 } } }, 1), 56);
  const rid = bigInt("-123456789012345678");
  assert.equal(extractMessageId({ updates: [{ _: "updateMessageID", id: 57, randomId: { toString: () => "-123456789012345678" } }] }, rid), 57);
  assert.equal(extractMessageId({ updates: [{ _: "updateMessageID", id: 57, randomId: { toString: () => "1" } }] }, rid), null);
  assert.equal(extractMessageId({ updates: [{ _: "updateNewChannelMessage", message: { _: "messageEmpty" } }] }, rid), null);
  assert.equal(extractMessageId({ _: "updatesTooLong" }, rid), null);
  assert.equal(extractMessageId(undefined, rid), null);
});

// ---------- src/paid.mjs (offline) ----------

const { Api } = telegram;

function fakeGramjsSession() {
  const s = new StringSession("");
  s.setDC(2, "149.154.167.51", 443);
  s.setAuthKey({ getKey: () => Buffer.alloc(256, 7), keyId: Buffer.alloc(8), setKey() {}, } );
  return s;
}

test("paid.mjs: modul dapat dimuat (resolusi dependensi) tanpa koneksi", async () => {
  const m = await import("../src/paid.mjs");
  for (const k of ["createPaidClient", "buildPaidForwardRequest", "convertSession", "toMtInputPeer", "toMtInputPeerRaw", "readSessionFile", "createPaidPeerResolver", "extractDialogChannels", "extractResolvedChannel", "channelIdFromChatId"]) assert.equal(typeof m[k], "function");
});

test("paid.mjs: toMtInputPeer dan buildPaidForwardRequest membentuk TL mentah dengan Long", async () => {
  const { buildPaidForwardRequest, toMtInputPeer } = await import("../src/paid.mjs");
  const from = new Api.InputPeerChannel({ channelId: bigInt("2222222222"), accessHash: bigInt("-9000000000000000001") });
  const to = new Api.InputPeerChannel({ channelId: bigInt("3333333333"), accessHash: bigInt("123456789") });
  const p = toMtInputPeer(from);
  assert.equal(p._, "inputPeerChannel");
  assert.equal(p.channelId, 2222222222);
  assert.equal(p.accessHash.toString(), "-9000000000000000001");
  const req = buildPaidForwardRequest({ fromPeer: from, toPeer: to, messageId: 42, randomId: bigInt("-5000000000000000007"), dropAuthor: true, allowPaidStars: 5 });
  assert.equal(req._, "messages.forwardMessages");
  assert.equal(req.dropAuthor, true);
  assert.deepEqual(req.id, [42]);
  assert.equal(req.randomId.length, 1);
  assert.equal(req.randomId[0].toString(), "-5000000000000000007");
  assert.equal(req.allowPaidStars.toString(), "5");
  assert.equal(req.toPeer.channelId, 3333333333);
  assert.equal(req.toPeer.accessHash.toString(), "123456789");
});

test("paid.mjs: peer non-channel / parameter buruk -> penolakan pra-kirim (errorMessage, bukan unknown)", async () => {
  const { buildPaidForwardRequest } = await import("../src/paid.mjs");
  const ch = new Api.InputPeerChannel({ channelId: bigInt("1"), accessHash: bigInt("1") });
  const user = new Api.InputPeerUser({ userId: bigInt("1"), accessHash: bigInt("1") });
  const base = { fromPeer: ch, toPeer: ch, messageId: 1, randomId: bigInt("1"), dropAuthor: false, allowPaidStars: 1 };
  assert.throws(() => buildPaidForwardRequest({ ...base, toPeer: user }), (e) => e.errorMessage === "PEER_ID_INVALID" && e.code === 400);
  assert.throws(() => buildPaidForwardRequest({ ...base, allowPaidStars: 0 }), (e) => e.errorMessage === "ALLOW_PAID_STARS_INVALID");
});

test("paid.mjs: convertSession mengubah StringSession gramjs jadi data sesi mtcute (DC + authKey)", async () => {
  const { convertSession } = await import("../src/paid.mjs");
  const str = fakeGramjsSession().save();
  const data = convertSession(str);
  assert.equal(data.primaryDcs.main.id, 2);
  assert.equal(data.primaryDcs.main.ipAddress, "149.154.167.51");
  assert.equal(data.authKey.length, 256);
  assert.equal(data.authKey[0], 7);
  assert.throws(() => convertSession("bukan-sesi"));
});

test("paid.mjs: createPaidClient (fake client) impor sesi, connect sekali, call raw dengan opsi tanpa flood-sleep", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  const log = [];
  let opts;
  const fake = {
    importSession: async (data, force) => { log.push(["import", data.primaryDcs.main.id, force]); },
    connect: async () => { log.push(["connect"]); },
    call: async (req, params) => { log.push(["call", req._, params]); return mtUpdates(321); },
    destroy: async () => { log.push(["destroy"]); },
  };
  const p = createPaidClient({
    apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), invokeTimeoutMs: 1234,
    deps: { makeClient: (o) => { opts = o; return fake; } },
  });
  assert.equal(opts.updates, false);
  assert.equal(opts.apiId, 1);
  assert.equal(opts.storage.constructor.name, "MemoryStorage");
  const ch = new Api.InputPeerChannel({ channelId: bigInt("1"), accessHash: bigInt("2") });
  const args = { fromPeer: ch, toPeer: ch, messageId: 9, randomId: bigInt("77"), dropAuthor: false, allowPaidStars: 3 };
  const r1 = await p.invokePaidForward(args);
  await p.invokePaidForward(args);
  assert.equal(extractMessageId(r1, 77), 321);
  assert.equal(log.filter((l) => l[0] === "import").length, 1);
  assert.equal(log.filter((l) => l[0] === "connect").length, 1);
  const call = log.find((l) => l[0] === "call");
  assert.deepEqual(call[2], { floodSleepThreshold: 0, maxRetryCount: 1, timeout: 1234 });
  await p.destroy();
  assert.equal(log.at(-1)[0], "destroy");
});

test("paid.mjs: kegagalan connect bisa dicoba ulang (start tidak menyangkut)", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  let n = 0;
  const fake = { importSession: async () => {}, connect: async () => { if (++n === 1) throw new Error("net"); }, call: async () => mtUpdates(), destroy: async () => {} };
  const p = createPaidClient({ apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), deps: { makeClient: () => fake } });
  await assert.rejects(p.start());
  await p.start();
  assert.equal(n, 2);
});

test("paid.mjs: klien mtcute asli (storage memori) dapat dibuat dan sesi diimpor tanpa jaringan/sqlite", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  const p = createPaidClient({ apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save() });
  await p.client.importSession((await import("../src/paid.mjs")).convertSession(fakeGramjsSession().save()), true);
  await p.destroy();
});

// ---------- H-22: Session #2 menyelesaikan accessHash-nya sendiri ----------

// Bentuk mentah (TL mtcute) seperti jawaban asli messages.getDialogs:
// dialog.peer = peerChannel, chats[] membawa id + accessHash Session #2.
function mtDialogsPage(pairs, { count } = {}) {
  return {
    _: count !== undefined ? "messages.dialogsSlice" : "messages.dialogs",
    ...(count !== undefined ? { count } : {}),
    dialogs: pairs.map(([channelId, topMessage]) => ({
      _: "dialog",
      peer: { _: "peerChannel", channelId },
      topMessage,
      readInboxMaxId: 0, readOutboxMaxId: 0, unreadCount: 0, unreadMentionsCount: 0,
      unreadReactionsCount: 0, unreadPollVotesCount: 0, notifySettings: { _: "peerNotifySettings" },
    })),
    messages: pairs.map(([, topMessage], i) => ({
      _: "message", id: topMessage, date: 1_700_000_000 - i, peerId: { _: "peerChannel", channelId: pairs[i][0] },
    })),
    chats: pairs.map(([channelId, , accessHash, extra = {}]) => ({
      _: "channel", id: channelId, accessHash, title: "t", ...extra,
    })),
    users: [],
  };
}

const S1_FROM = { _: "inputPeerChannel", channelId: 2222222222, accessHash: "1111111111111111111" }; // hash Session #1
const S1_TO = { _: "inputPeerChannel", channelId: 3333333333, accessHash: "2222222222222222222" }; // hash Session #1
const S2_FROM_HASH = "9000000000000000001"; // hash Session #2 (BERBEDA dari Session #1)
const S2_TO_HASH = "9000000000000000002";

function fakePaidClient({ dialogsImpl, pingImpl, forwardImpl } = {}) {
  const log = [];
  const client = {
    importSession: async () => { log.push(["import"]); },
    connect: async () => { log.push(["connect"]); },
    disconnect: async () => { log.push(["disconnect"]); },
    destroy: async () => { log.push(["destroy"]); },
    call: async (req, params) => {
      log.push(["call", req, params]);
      if (req._ === "messages.getDialogs") return dialogsImpl ? dialogsImpl(req) : mtDialogsPage([]);
      if (req._ === "users.getUsers") return pingImpl ? pingImpl(req) : [{ _: "user", id: 1, firstName: "A" }];
      if (req._ === "messages.forwardMessages") return forwardImpl ? forwardImpl(req) : mtUpdates(4242);
      if (req._ === "contacts.resolveUsername") throw Object.assign(new Error("x"), { errorMessage: "USERNAME_NOT_OCCUPIED", code: 400 });
      throw new Error(`unexpected_call:${req._}`);
    },
  };
  return { client, log };
}

test("H-22 paid.mjs: forward berbayar memakai accessHash Session #2 (getDialogs), BUKAN hash gramjs Session #1", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  const pages = [mtDialogsPage([
    [2222222222, 10, S2_FROM_HASH, { broadcast: true }],
    [3333333333, 20, S2_TO_HASH, { megagroup: true }],
  ])];
  const { client, log } = fakePaidClient({ dialogsImpl: async () => pages.shift() ?? mtDialogsPage([]) });
  const p = createPaidClient({
    apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), invokeTimeoutMs: 999,
    deps: { makeClient: () => client },
  });
  // Preflight (ping + resolusi Session #2) lalu forward memakai peer hasil resolusi itu.
  const { fromPeer, toPeer } = await p.preparePaidForward({ fromChatId: CHANNEL, toChatId: GROUP });
  assert.equal(fromPeer._, "inputPeerChannel");
  assert.equal(fromPeer.accessHash.toString(), S2_FROM_HASH);
  assert.equal(toPeer.accessHash.toString(), S2_TO_HASH);
  assert.notEqual(fromPeer.accessHash.toString(), S1_FROM.accessHash);
  const res = await p.invokePaidForward({ fromPeer, toPeer, messageId: 42, randomId: bigInt("77"), dropAuthor: false, allowPaidStars: 5 });
  assert.equal(extractMessageId(res, 77), 4242);
  const fwdReq = log.filter((l) => l[0] === "call").map((l) => l[1]).find((r) => r._ === "messages.forwardMessages");
  assert.equal(fwdReq.fromPeer.accessHash.toString(), S2_FROM_HASH);
  assert.equal(fwdReq.toPeer.accessHash.toString(), S2_TO_HASH);
  // Urutan: ping (users.getUsers) + getDialogs SEBELUM forwardMessages.
  const kinds = log.filter((l) => l[0] === "call").map((l) => l[1]._);
  assert.ok(kinds.indexOf("users.getUsers") < kinds.indexOf("messages.forwardMessages"));
  assert.ok(kinds.indexOf("messages.getDialogs") < kinds.indexOf("messages.forwardMessages"));
  // Peer gramjs mentah (hash Session #1) TIDAK PERNAH muncul di request mtcute mana pun.
  for (const [, req] of log.filter((l) => l[0] === "call")) {
    assert.notEqual(String(req.fromPeer?.accessHash ?? ""), S1_FROM.accessHash);
    assert.notEqual(String(req.toPeer?.accessHash ?? ""), S1_TO.accessHash);
  }
});

test("H-22 paid.mjs: buildPaidForwardRequest meneruskan TL mtcute apa adanya dan tetap kompatibel gramjs", async () => {
  const { buildPaidForwardRequest } = await import("../src/paid.mjs");
  const raw = buildPaidForwardRequest({
    fromPeer: { _: "inputPeerChannel", channelId: 2222222222, accessHash: S2_FROM_HASH },
    toPeer: { _: "inputPeerChannel", channelId: 3333333333, accessHash: S2_TO_HASH },
    messageId: 1, randomId: bigInt("1"), dropAuthor: true, allowPaidStars: 2,
  });
  assert.equal(raw.fromPeer.accessHash.toString(), S2_FROM_HASH);
  assert.equal(raw.toPeer.channelId, 3333333333);
});

test("H-22 paid.mjs: peer hilang di Session #2 -> refresh dialog ter-throttle lalu penolakan pra-kirim (BUKAN unknown)", async () => {
  const { createPaidPeerResolver } = await import("../src/paid.mjs");
  let t = 1_000_000;
  let fetches = 0;
  const resolver = createPaidPeerResolver({
    now: () => t,
    dialogRefreshMinMs: 600_000,
    fetchDialogsPage: async () => { fetches++; return mtDialogsPage([[2222222222, 10, S2_FROM_HASH]]); },
  });
  // Ada di cache setelah muat pertama.
  const hit = await resolver.resolve(CHANNEL);
  assert.equal(hit.accessHash.toString(), S2_FROM_HASH);
  assert.equal(fetches, 1);
  // Grup tujuan tidak ada di dialog Session #2: penolakan pra-kirim, tanpa fetch ulang (throttle).
  await assert.rejects(resolver.resolve(GROUP), (e) => e.errorMessage === "PEER_ID_INVALID" && e.code === 400);
  assert.equal(fetches, 1);
  // Setelah jendela refresh: SATU fetch lagi (tetap ter-batas), tetap penolakan pra-kirim.
  t += 600_001;
  await assert.rejects(resolver.resolve(GROUP), (e) => e.errorMessage === "PEER_ID_INVALID");
  assert.equal(fetches, 2);
  // Cache tidak pernah berisi hash Session #1.
  for (const e of resolver._cache.values()) assert.notEqual(e.accessHash.toString(), S1_FROM.accessHash);
});

test("H-22 paid.mjs: dialog paging ter-batas (maks halaman) dan username resolveUsername jadi fallback", async () => {
  const { createPaidPeerResolver, PAID_DIALOG_MAX_PAGES } = await import("../src/paid.mjs");
  let fetches = 0;
  const paging = createPaidPeerResolver({
    pageSize: 1,
    fetchDialogsPage: async () => { fetches++; return mtDialogsPage([[1000 + fetches, fetches, "12345"]], { count: 99 }); },
  });
  await assert.rejects(paging.resolve(GROUP), (e) => e.errorMessage === "PEER_ID_INVALID");
  assert.equal(fetches, PAID_DIALOG_MAX_PAGES); // berhenti di batas, tidak memindai tanpa batas

  const { toLong } = await import("../src/paid.mjs");
  const byName = createPaidPeerResolver({
    fetchDialogsPage: async () => mtDialogsPage([]),
    resolveUsername: async (name) => {
      assert.equal(name, "AxvaraGroup"); // diteruskan apa adanya; Telegram yang menormalisasi kapitalisasi
      return { channelId: 3333333333, accessHash: toLong(S2_TO_HASH), megagroup: true, username: "axvaragroup" };
    },
  });
  const peer = await byName.resolve("@AxvaraGroup");
  assert.equal(peer._, "inputPeerChannel");
  assert.equal(peer.accessHash.toString(), S2_TO_HASH);
});

test("H-22 paid.mjs: ping Session #2 sukses, dan ping mati -> koneksi direset lalu reconnect bersih", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  const okFake = fakePaidClient();
  const okClient = createPaidClient({ apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), deps: { makeClient: () => okFake.client } });
  assert.equal(await okClient.ping(), true);
  assert.equal(okClient.isStarted(), true);
  assert.equal(okFake.log.filter((l) => l[0] === "call" && l[1]._ === "users.getUsers").length, 1);

  // Ping pertama melempar (soket mati): started dikosongkan + disconnect dicoba,
  // ping berikutnya reconnect (import+connect ulang) dan berhasil.
  let usersCalls = 0;
  const flaky = fakePaidClient({
    pingImpl: async () => {
      usersCalls++;
      if (usersCalls === 1) throw new Error("Connection closed");
      return [{ _: "user", id: 1 }];
    },
  });
  const flakyClient = createPaidClient({ apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), deps: { makeClient: () => flaky.client } });
  await assert.rejects(flakyClient.ping(), /Connection closed/);
  assert.equal(flakyClient.isStarted(), false);
  assert.ok(flaky.log.some((l) => l[0] === "disconnect"));
  assert.equal(flaky.log.some((l) => l[0] === "destroy"), false);
  assert.equal(await flakyClient.ping(), true);
  assert.equal(flaky.log.filter((l) => l[0] === "connect").length, 2);
});

test("H-15 paid.mjs: ping timeout tidak memanggil client.destroy(), getDialogs menyertakan pinned, dan paginasi melewati halaman DM/peerUser", async () => {
  const { createPaidClient, createPaidPeerResolver } = await import("../src/paid.mjs");
  const dialogCalls = [];
  const timedOut = fakePaidClient({
    pingImpl: async () => {
      if (dialogCalls.length === 0) return new Promise(() => {});
      return [{ _: "user", id: 1 }];
    },
    dialogsImpl: async (req) => {
      dialogCalls.push(req);
      return mtDialogsPage([[2222222222, 10, S2_FROM_HASH], [3333333333, 20, S2_TO_HASH]]);
    },
  });
  const c = createPaidClient({
    apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), pingTimeoutMs: 20,
    deps: { makeClient: () => timedOut.client },
  });
  await assert.rejects(c.ping(), /paid_ping_timeout/);
  assert.equal(timedOut.log.some((l) => l[0] === "destroy"), false);
  assert.ok(timedOut.log.some((l) => l[0] === "disconnect"));

  // Setelah ping berikutnya sukses, getDialogs dipanggil dengan excludePinned: false.
  dialogCalls.push("ready");
  dialogCalls.length = 0;
  const okClient = fakePaidClient({
    dialogsImpl: async (req) => {
      dialogCalls.push(req);
      return mtDialogsPage([[2222222222, 10, S2_FROM_HASH], [3333333333, 20, S2_TO_HASH]]);
    },
  });
  const c2 = createPaidClient({
    apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(),
    deps: { makeClient: () => okClient.client },
  });
  await c2.preparePaidForward({ fromChatId: CHANNEL, toChatId: GROUP });
  assert.equal(dialogCalls.length, 1);
  assert.equal(dialogCalls[0].excludePinned, false);

  // Halaman 1 berisi DM user (tanpa channel sama sekali) dengan urutan messages acak -> lanjut halaman 2 dan temukan channel!
  const offsetsSeen = [];
  const pages = [
    {
      _: "messages.dialogsSlice",
      count: 3,
      dialogs: [
        { _: "dialog", peer: { _: "peerUser", userId: 7001 }, topMessage: 501 },
        { _: "dialog", peer: { _: "peerUser", userId: 7002 }, topMessage: 502 },
      ],
      // Sengaja pesan milik dialog terakhir (502) diletakkan di awal array messages, bukan elemen terakhir!
      messages: [
        { _: "message", id: 502, date: 1_700_000_111, peerId: { _: "peerUser", userId: 7002 } },
        { _: "message", id: 501, date: 1_700_000_999, peerId: { _: "peerUser", userId: 7001 } },
      ],
      chats: [],
      users: [
        { _: "user", id: 7001, accessHash: "88001" },
        { _: "user", id: 7002, accessHash: "88002" },
      ],
    },
    mtDialogsPage([[3333333333, 20, S2_TO_HASH, { megagroup: true }]], { count: 3 }),
  ];
  const pagedResolver = createPaidPeerResolver({
    pageSize: 2,
    fetchDialogsPage: async (offset) => {
      offsetsSeen.push(offset);
      return pages.shift() ?? mtDialogsPage([]);
    },
  });
  const resolvedGroup = await pagedResolver.resolve(GROUP);
  assert.equal(resolvedGroup.accessHash.toString(), S2_TO_HASH);
  assert.equal(offsetsSeen.length, 2);
  assert.equal(offsetsSeen[0], null);
  assert.equal(offsetsSeen[1].offsetDate, 1_700_000_111);
  assert.equal(offsetsSeen[1].offsetId, 502);
  assert.equal(offsetsSeen[1].offsetPeer._, "inputPeerUser");
  assert.equal(offsetsSeen[1].offsetPeer.userId, 7002);
  assert.equal(offsetsSeen[1].offsetPeer.accessHash.toString(), "88002");
});

test("H-22 paid.mjs: ping timeout (soket half-open menggantung) -> reset + error, bukan menggantung selamanya", async () => {
  const { createPaidClient } = await import("../src/paid.mjs");
  const hanging = fakePaidClient({ pingImpl: () => new Promise(() => {}) });
  const p = createPaidClient({
    apiId: 1, apiHash: "h", sessionString: fakeGramjsSession().save(), pingTimeoutMs: 25,
    deps: { makeClient: () => hanging.client },
  });
  await assert.rejects(p.ping(), (e) => /paid_ping_timeout/.test(String(e.code ?? e.message)));
  assert.equal(p.isStarted(), false);
});

test("H-22 forward: forward berbayar memakai peer Session #2 untuk from DAN to; peer gramjs tidak pernah diteruskan", async () => {
  const gramPeers = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-h22-"));
  const stateFile = path.join(dir, "s.json");
  const paidArgs = [];
  const f = createForwarder({
    invoke: async () => { throw new Error("gramjs tidak boleh dipanggil"); },
    resolvePeer: async (id) => { gramPeers.push(id); return { className: "InputPeerChannel", channelId: id, accessHash: `S1:${id}` }; },
    resolveGroup: async () => true,
    allowFrom: STAGING, allowTo: CHANNEL, stateFile, groupMinGapMs: 0, maxPaidStars: 10,
    invokePaidForward: async (a) => { paidArgs.push(a); return mtUpdates(31337); },
    preparePaid: async ({ fromChatId, toChatId }) => ({
      fromPeer: { _: "inputPeerChannel", channelId: 2222222222, accessHash: S2_FROM_HASH },
      toPeer: { _: "inputPeerChannel", channelId: 3333333333, accessHash: S2_TO_HASH },
    }),
  });
  assert.deepEqual(await f.groupForward(fwd()), { messageId: 31337, replay: false });
  assert.deepEqual(gramPeers, []); // jalur berbayar tidak me-resolve peer lewat gramjs sama sekali
  assert.equal(paidArgs.length, 1);
  assert.equal(paidArgs[0].fromPeer.accessHash, S2_FROM_HASH);
  assert.equal(paidArgs[0].toPeer.accessHash, S2_TO_HASH);
});

test("H-22 forward: peer Session #2 hilang -> 409 telegram_rejected pra-kirim, tanpa pending dan tanpa forwardMessages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-h22-"));
  const stateFile = path.join(dir, "s.json");
  let paidCalls = 0;
  const f = createForwarder({
    invoke: async () => ({}),
    resolvePeer: async (id) => ({ peer: id }),
    resolveGroup: async () => true,
    allowFrom: STAGING, allowTo: CHANNEL, stateFile, groupMinGapMs: 0, maxPaidStars: 10,
    invokePaidForward: async () => { paidCalls++; return mtUpdates(); },
    preparePaid: async () => { throw Object.assign(new Error("PEER_ID_INVALID"), { errorMessage: "PEER_ID_INVALID", code: 400 }); },
  });
  await assert.rejects(f.groupForward(fwd()), (e) => {
    assert.equal(e.code, "telegram_rejected");
    assert.equal(e.status, 409);
    assert.equal(e.rpc, "PEER_ID_INVALID");
    return true;
  });
  assert.equal(paidCalls, 0);
  assert.equal(fs.existsSync(stateFile), false); // tidak ada pending yang ditulis
});

test("H-22 forward: urutan preflight berbayar SEBELUM tulis pending; ping berbayar gagal -> 503 retryable bersih", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-h22-"));
  const stateFile = path.join(dir, "s.json");
  const events = [];
  let pingOk = false;
  const f = createForwarder({
    invoke: async () => ({}),
    resolvePeer: async (id) => ({ peer: id }),
    resolveGroup: async () => true,
    allowFrom: STAGING, allowTo: CHANNEL, stateFile, groupMinGapMs: 0, maxPaidStars: 10,
    ping: async () => { events.push("gramjs-ping"); },
    invokePaidForward: async () => { events.push("forwardMessages"); return mtUpdates(1); },
    preparePaid: async () => {
      events.push("paid-preflight");
      // Bukti urutan: pada saat preflight berbayar berjalan, pending BELUM ditulis.
      assert.equal(fs.existsSync(stateFile), false);
      if (!pingOk) throw new Error("paid socket dead");
      return { fromPeer: paidPeer(CHANNEL), toPeer: paidPeer(GROUP) };
    },
  });
  // Ping berbayar gagal: 503 userbot_not_ready, tanpa pending, tanpa forwardMessages.
  await assert.rejects(f.groupForward(fwd()), (e) => e.code === "userbot_not_ready" && e.status === 503);
  assert.deepEqual(events, ["gramjs-ping", "paid-preflight"]);
  assert.equal(fs.existsSync(stateFile), false);
  // Retry dengan kunci sama setelah socket pulih: berhasil (bukan outcome_unknown 502).
  pingOk = true;
  assert.deepEqual(await f.groupForward(fwd()), { messageId: 1, replay: false });
  assert.deepEqual(events, ["gramjs-ping", "paid-preflight", "gramjs-ping", "paid-preflight", "forwardMessages"]);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).entries["pkey-aaaaaaaa"].status, "done");
});

test("H-22 forward: forward GRATIS tidak menyentuh klien berbayar sama sekali (walau klien berbayar mati)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-h22-"));
  const stateFile = path.join(dir, "s.json");
  let paidTouched = 0;
  const gramCalls = [];
  const f = createForwarder({
    invoke: async (r) => { gramCalls.push(r); return { updates: [{ className: "UpdateNewChannelMessage", message: { id: 901 } }] }; },
    resolvePeer: async (id) => ({ peer: id }),
    resolveGroup: async () => true,
    allowFrom: STAGING, allowTo: CHANNEL, stateFile, groupMinGapMs: 0, maxPaidStars: 10,
    invokePaidForward: async () => { paidTouched++; throw new Error("tidak boleh"); },
    preparePaid: async () => { paidTouched++; throw new Error("paid down"); },
  });
  const { allowPaidStars, ...unpaid } = fwd();
  assert.deepEqual(await f.groupForward(unpaid), { messageId: 901, replay: false });
  assert.equal(gramCalls.length, 1);
  assert.equal(paidTouched, 0);
  // Op channel pun tidak menyentuh klien berbayar.
  assert.deepEqual(await f.forward({ fromChatId: STAGING, messageId: 7, toChatId: CHANNEL, idempotencyKey: "h22-chan-001" }), { messageId: 901, replay: false });
  assert.equal(paidTouched, 0);
});
