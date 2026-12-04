import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { patchMessagesRecvSource } from "../scripts/patch-baileys-status-ack.js";

const FIXTURE = `
    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([
        ['message', handleMessage],
        ['call', handleCall],
        ['receipt', handleReceipt],
        ['notification', handleNotification]
    ]), {
        isWsOpen: () => ws.isOpen
    });
    ws.on('CB:notification', async (node) => {
        await processNode('notification', node, 'handling notification', handleNotification);
    });
`;

test("patchMessagesRecvSource injects CB:status handler and is idempotent", () => {
  const first = patchMessagesRecvSource(FIXTURE);
  assert.equal(first.changed, true);
  assert.match(first.source, /const handleStatus = async \(node\) => \{/);
  assert.match(first.source, /\['status', handleStatus\]/);
  assert.match(first.source, /ws\.on\('CB:status', async \(node\) => \{/);

  const second = patchMessagesRecvSource(first.source);
  assert.equal(second.changed, false);
  assert.equal(second.source, first.source);
});

test("patchMessagesRecvSource throws on unrecognized Baileys source", () => {
  assert.throws(() => patchMessagesRecvSource("const something = 1;"), /anchor not found/);
});

test("installed Baileys messages-recv.js includes CB:status ack patch from postinstall", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const target = join(root, "node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js");
  const source = readFileSync(target, "utf8");
  assert.ok(source.includes("['status', handleStatus]"), "missing offlineNodeProcessor status entry");
  assert.ok(source.includes("ws.on('CB:status'"), "missing CB:status websocket listener");
});
