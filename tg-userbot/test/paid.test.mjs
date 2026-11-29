// test/paid.test.mjs — group_forward berbayar (allowPaidStars) dengan fake invokePaidForward
// + modul src/paid.mjs (tanpa jaringan/Telegram).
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

function setup({ invokePaid, invoke, maxPaidStars = 10, groupMinGapMs = 0, preparePaid, noPaid = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  const stateFile = path.join(dir, "state.json");
  const gramCalls = [];
  const paidCalls = [];
  const f = createForwarder({
    invoke: async (r) => { gramCalls.push(r); return invoke ? invoke(r) : { updates: [{ className: "UpdateNewChannelMessage", message: { id: 901 } }] }; },
    resolvePeer: async (id) => ({ peer: id }),
    resolveGroup: async (id) => id === GROUP || id === GROUP2,
    allowFrom: STAGING,
    allowTo: CHANNEL,
    stateFile,
    groupMinGapMs,
    maxPaidStars,
    invokePaidForward: noPaid ? null : async (a) => { paidCalls.push(a); return invokePaid ? invokePaid(a) : mtUpdates(); },
    preparePaid,
  });
  const read = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  return { f, gramCalls, paidCalls, stateFile, read };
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
  assert.deepEqual(a.fromPeer, { peer: CHANNEL });
  assert.deepEqual(a.toPeer, { peer: GROUP });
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
  // preparePaid sukses dipanggil sekali per request berbayar
  let n = 0;
  const c = setup({ preparePaid: async () => { n++; } });
  await c.f.groupForward(fwd());
  assert.equal(n, 1);
});

test("paid: pacing sama (rate_limited) dan kegagalan prepare tidak menggeser pacing", async () => {
  let t = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-p-"));
  let ok = false;
  const f = createForwarder({
    invoke: async () => ({}), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL,
    stateFile: path.join(dir, "s.json"), groupMinGapMs: 30_000, now: () => t, maxPaidStars: 10,
    invokePaidForward: async () => mtUpdates(5),
    preparePaid: async () => { if (!ok) throw new Error("x"); },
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
  for (const k of ["createPaidClient", "buildPaidForwardRequest", "convertSession", "toMtInputPeer", "readSessionFile"]) assert.equal(typeof m[k], "function");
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
