// test/group.test.mjs — op group_forward / group_check dengan fake invoke (tanpa Telegram).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createForwarder } from "../src/forward.mjs";

const STAGING = "-1001111111111";
const CHANNEL = "-1002222222222";
const GROUP = "-1003333333333";
const GROUP2 = "-1004444444444";
const DENIED = "-1005555555555";
const NOT_MEGA = "-1006666666666";

const fwd = (over = {}) => ({ fromChatId: CHANNEL, messageId: 42, toChatId: GROUP, idempotencyKey: "gkey-aaaaaaaa", dropAuthor: false, ...over });
const chk = (over = {}) => ({ chatId: GROUP, messageId: 42, ...over });

function setup({ invoke, groupMinGapMs = 30_000, now, ping, isReady } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-g-"));
  const stateFile = path.join(dir, "state.json");
  const calls = [];
  const fake = invoke ?? (async () => ({ updates: [{ className: "UpdateNewChannelMessage", message: { id: 901 } }] }));
  const members = new Set([GROUP, GROUP2, DENIED]); // NOT_MEGA dan lainnya: bukan megagroup/tidak diikuti
  const f = createForwarder({
    invoke: async (r) => { calls.push(r); return fake(r); },
    resolvePeer: async (id) => ({ peer: id }),
    resolveGroup: async (id) => members.has(id),
    allowFrom: STAGING,
    allowTo: CHANNEL,
    stateFile,
    groupDeny: [DENIED],
    groupMinGapMs,
    now,
    ping,
    isReady,
  });
  const read = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
  return { f, calls, stateFile, read };
}

const rejects = (p, code, status, extra) => assert.rejects(p, (e) => {
  assert.equal(e.code, code);
  assert.equal(e.status, status);
  if (extra) for (const [k, v] of Object.entries(extra)) assert.equal(e[k], v);
  return true;
});

test("group_forward dari channel: dropAuthor false, request benar, state done", async () => {
  const { f, calls, read } = setup();
  assert.deepEqual(await f.groupForward(fwd()), { messageId: 901, replay: false });
  assert.equal(calls.length, 1);
  const a = calls[0];
  assert.equal(a.className, "messages.ForwardMessages");
  assert.equal(a.dropAuthor, false);
  assert.deepEqual(a.id, [42]);
  assert.deepEqual(a.fromPeer, { peer: CHANNEL });
  assert.deepEqual(a.toPeer, { peer: GROUP });
  assert.equal(read().entries["gkey-aaaaaaaa"].status, "done");
});

test("group_forward dari staging dengan dropAuthor true diterima", async () => {
  const { f, calls } = setup();
  await f.groupForward(fwd({ fromChatId: STAGING, dropAuthor: true }));
  assert.equal(calls[0].dropAuthor, true);
  assert.deepEqual(calls[0].fromPeer, { peer: STAGING });
});

test("group_forward dari staging dengan dropAuthor false -> 400 tanpa invoke", async () => {
  const { f, calls } = setup();
  await rejects(f.groupForward(fwd({ fromChatId: STAGING, dropAuthor: false })), "invalid_request", 400);
  assert.equal(calls.length, 0);
});

test("group_forward: validasi input (dropAuthor wajib boolean, id, key)", async () => {
  const { f, calls } = setup();
  const bad = [{ dropAuthor: undefined }, { dropAuthor: "true" }, { messageId: 0 }, { toChatId: "@grup" }, { idempotencyKey: "short" }, { fromChatId: 5 }];
  for (const b of bad) await rejects(f.groupForward(fwd(b)), "invalid_request", 400);
  await rejects(f.groupForward(undefined), "invalid_request", 400);
  assert.equal(calls.length, 0);
});

test("group_forward: fromChatId di luar allowlist -> 403", async () => {
  const { f, calls } = setup();
  await rejects(f.groupForward(fwd({ fromChatId: GROUP2 })), "forbidden_chat", 403);
  assert.equal(calls.length, 0);
});

test("group_forward: tujuan bukan megagroup/tidak dikenal, deny list, atau staging/channel -> 403", async () => {
  const { f, calls } = setup();
  for (const toChatId of [NOT_MEGA, "-1009999999999", DENIED, CHANNEL, STAGING]) {
    await rejects(f.groupForward(fwd({ toChatId, idempotencyKey: `k-${toChatId}-aaaa` })), "forbidden_chat", 403);
  }
  assert.equal(calls.length, 0);
});

test("group_forward: resolveGroup melempar -> 503; tanpa resolveGroup -> 403", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-g-"));
  const base = { invoke: async () => ({}), resolvePeer: async () => ({}), allowFrom: STAGING, allowTo: CHANNEL, stateFile: path.join(dir, "s.json") };
  const f1 = createForwarder({ ...base, resolveGroup: async () => { throw new Error("net"); } });
  await rejects(f1.groupForward(fwd()), "userbot_not_ready", 503);
  const f2 = createForwarder(base);
  await rejects(f2.groupForward(fwd()), "forbidden_chat", 403);
});

test("group_forward: pacing global -> 429 rate_limited dengan retryAfter (ceil), tanpa pending", async () => {
  let t = 1_000_000;
  const { f, calls, read } = setup({ now: () => t, groupMinGapMs: 30_000 });
  await f.groupForward(fwd());
  t += 10_500;
  await rejects(f.groupForward(fwd({ idempotencyKey: "gkey-bbbbbbbb", toChatId: GROUP2 })), "rate_limited", 429, { retryAfter: 20 });
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(read().entries), ["gkey-aaaaaaaa"]);
  t += 19_500; // total 30 dtk
  await f.groupForward(fwd({ idempotencyKey: "gkey-bbbbbbbb", toChatId: GROUP2 }));
  assert.equal(calls.length, 2);
});

test("pacing hanya untuk percobaan yang benar-benar invoke (gagal validasi/ping tidak menggeser)", async () => {
  let t = 1_000_000;
  let pingOk = false;
  const { f, calls } = setup({ now: () => t, ping: async () => { if (!pingOk) throw new Error("stale"); } });
  await rejects(f.groupForward(fwd()), "userbot_not_ready", 503); // ping gagal
  await rejects(f.groupForward(fwd({ toChatId: NOT_MEGA })), "forbidden_chat", 403);
  pingOk = true;
  await f.groupForward(fwd()); // langsung boleh, tanpa menunggu gap
  assert.equal(calls.length, 1);
});

test("replay done tetap dijawab walau pacing aktif", async () => {
  let t = 1_000_000;
  const { f, calls } = setup({ now: () => t });
  await f.groupForward(fwd());
  t += 1000;
  assert.deepEqual(await f.groupForward(fwd()), { messageId: 901, replay: true });
  assert.equal(calls.length, 1);
});

test("PEER_FLOOD -> pause 24 jam: group_forward 429 group_paused, channel op tetap jalan", async () => {
  let t = 1_000_000;
  let n = 0;
  const { f, calls, read } = setup({
    now: () => t,
    groupMinGapMs: 0,
    invoke: async (r) => {
      n++;
      if (r.toPeer.peer === GROUP && n === 1) throw Object.assign(new Error("x"), { errorMessage: "PEER_FLOOD", code: 400 });
      return { updates: [{ className: "UpdateNewChannelMessage", message: { id: 5 } }] };
    },
  });
  await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { rpc: "PEER_FLOOD" });
  assert.deepEqual(read().entries, {});
  t += 1000;
  await rejects(f.groupForward(fwd({ idempotencyKey: "gkey-bbbbbbbb" })), "group_paused", 429, { retryAfter: 86_399 });
  assert.equal(calls.length, 1);
  // op channel tidak terpengaruh
  assert.deepEqual(await f.forward({ fromChatId: STAGING, messageId: 7, toChatId: CHANNEL, idempotencyKey: "chan-aaaaaaaa" }), { messageId: 5, replay: false });
  // group_check tidak terkena pause
  await f.groupCheck(chk()).catch(() => {});
  // setelah 24 jam pause berakhir
  t += 24 * 60 * 60 * 1000;
  assert.deepEqual(await f.groupForward(fwd({ idempotencyKey: "gkey-cccccccc" })), { messageId: 5, replay: false });
});

test("FLOOD_WAIT_600 -> pause 600 dtk; FLOOD_WAIT_120 tidak pause", async () => {
  let t = 1_000_000;
  let wait = 600;
  const { f } = setup({
    now: () => t,
    groupMinGapMs: 0,
    invoke: async () => { throw Object.assign(new Error("x"), { errorMessage: `FLOOD_WAIT_${wait}`, code: 420 }); },
  });
  await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { rpc: "FLOOD_WAIT", retryAfter: 600 });
  t += 100_000;
  await rejects(f.groupForward(fwd()), "group_paused", 429, { retryAfter: 500 });
  t += 500_000; // pause habis
  wait = 120;
  await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { retryAfter: 120 });
  await rejects(f.groupForward(fwd()), "telegram_rejected", 409, { retryAfter: 120 }); // tidak paused
});

test("idempotensi: replay done, fingerprint beda (messageId/dropAuthor/tujuan) -> 400, pending -> 502", async () => {
  const { f, calls, stateFile } = setup({ groupMinGapMs: 0 });
  await f.groupForward(fwd());
  assert.deepEqual(await f.groupForward(fwd()), { messageId: 901, replay: true });
  await rejects(f.groupForward(fwd({ messageId: 43 })), "invalid_request", 400);
  await rejects(f.groupForward(fwd({ dropAuthor: true })), "invalid_request", 400);
  await rejects(f.groupForward(fwd({ toChatId: GROUP2 })), "invalid_request", 400);
  assert.equal(calls.length, 1);

  // kunci channel yang sama dipakai ulang untuk group op -> 400
  await f.forward({ fromChatId: STAGING, messageId: 42, toChatId: CHANNEL, idempotencyKey: "chan-aaaaaaaa" });
  await rejects(f.groupForward(fwd({ idempotencyKey: "chan-aaaaaaaa" })), "invalid_request", 400);

  // pending dari proses sebelumnya
  const raw = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  raw.entries["gkey-pending1"] = { status: "pending", at: Date.now(), fp: `group_forward:${CHANNEL}:42:${GROUP}:false` };
  fs.writeFileSync(stateFile, JSON.stringify(raw), { mode: 0o600 });
  const f2 = createForwarder({ invoke: async () => assert.fail("tidak boleh"), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL, stateFile });
  await rejects(f2.groupForward(fwd({ idempotencyKey: "gkey-pending1" })), "outcome_unknown", 502);
});

test("timeout invoke group_forward -> 502 outcome_unknown, pending tetap", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgu-g-"));
  const stateFile = path.join(dir, "s.json");
  const f = createForwarder({ invoke: () => new Promise(() => {}), resolvePeer: async () => ({}), resolveGroup: async () => true, allowFrom: STAGING, allowTo: CHANNEL, stateFile, invokeTimeoutMs: 25 });
  await rejects(f.groupForward(fwd()), "outcome_unknown", 502);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).entries["gkey-aaaaaaaa"].status, "pending");
});

test("group_forward: sesi belum siap -> 503 tanpa state; ping gagal -> 503 tanpa pending", async () => {
  const a = setup({ isReady: () => false });
  await rejects(a.f.groupForward(fwd()), "userbot_not_ready", 503);
  assert.equal(fs.existsSync(a.stateFile), false);
  const b = setup({ ping: async () => { throw new Error("stale"); } });
  await rejects(b.f.groupForward(fwd()), "userbot_not_ready", 503);
  assert.equal(b.calls.length, 0);
  assert.equal(fs.existsSync(b.stateFile), false);
});

test("group_check: exists true/false dan request channels.GetMessages", async () => {
  const { f, calls, stateFile } = setup({ invoke: async (r) => ({ messages: [r.id[0].id === 42 ? { className: "Message", id: 42 } : { className: "MessageEmpty", id: r.id[0].id }] }) });
  assert.deepEqual(await f.groupCheck(chk()), { exists: true });
  assert.deepEqual(await f.groupCheck(chk({ messageId: 43 })), { exists: false });
  const a = calls[0];
  assert.equal(a.className, "channels.GetMessages");
  assert.deepEqual(a.channel, { peer: GROUP });
  assert.equal(a.id.length, 1);
  assert.equal(a.id[0].className, "InputMessageID");
  assert.equal(a.id[0].id, 42);
  assert.equal(fs.existsSync(stateFile), false); // tanpa state
});

test("group_check: tidak kena pacing; RPC error -> 409; non-RPC -> 503; validasi grup", async () => {
  let mode = "ok";
  const { f, calls } = setup({
    invoke: async () => {
      if (mode === "rpc") throw Object.assign(new Error("x"), { errorMessage: "CHANNEL_PRIVATE", code: 400 });
      if (mode === "net") throw new Error("Connection closed");
      return { messages: [{ className: "Message" }] };
    },
  });
  await f.groupCheck(chk());
  await f.groupCheck(chk()); // beruntun tanpa gap
  mode = "rpc";
  await rejects(f.groupCheck(chk()), "telegram_rejected", 409, { rpc: "CHANNEL_PRIVATE" });
  mode = "net";
  await rejects(f.groupCheck(chk()), "userbot_not_ready", 503);
  const n = calls.length;
  for (const chatId of [NOT_MEGA, DENIED, CHANNEL, STAGING]) await rejects(f.groupCheck(chk({ chatId })), "forbidden_chat", 403);
  await rejects(f.groupCheck(chk({ messageId: 0 })), "invalid_request", 400);
  await rejects(f.groupCheck(chk({ chatId: "grup" })), "invalid_request", 400);
  assert.equal(calls.length, n);
});

test("group_check: hasil tak terduga -> 503", async () => {
  const { f } = setup({ invoke: async () => ({}) });
  await rejects(f.groupCheck(chk()), "userbot_not_ready", 503);
});
