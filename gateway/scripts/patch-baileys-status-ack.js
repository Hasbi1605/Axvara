#!/usr/bin/env node
/**
 * Patch Baileys 7.0.0-rc14: acknowledge top-level `<status>` stanzas (`CB:status`)
 * so WhatsApp does not drop the socket after ~50 minutes with `Stream Errored (ack)`
 * (WhiskeySockets/Baileys#2858).
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const OFFLINE_MAP_TARGET = `    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([
        ['message', handleMessage],
        ['call', handleCall],
        ['receipt', handleReceipt],
        ['notification', handleNotification]
    ]), {`;

const OFFLINE_MAP_REPLACEMENT = `    const handleStatus = async (node) => {
        try {
            await sendMessageAck(node);
        }
        catch (error) {
            onUnexpectedError(error, 'acking status stanza');
        }
    };
    const offlineNodeProcessor = makeOfflineNodeProcessor(new Map([
        ['message', handleMessage],
        ['call', handleCall],
        ['receipt', handleReceipt],
        ['notification', handleNotification],
        ['status', handleStatus]
    ]), {`;

const LISTENER_TARGET = `    ws.on('CB:notification', async (node) => {
        await processNode('notification', node, 'handling notification', handleNotification);
    });`;

const LISTENER_REPLACEMENT = `    ws.on('CB:notification', async (node) => {
        await processNode('notification', node, 'handling notification', handleNotification);
    });
    ws.on('CB:status', async (node) => {
        await processNode('status', node, 'acking status stanza', handleStatus);
    });`;

export function patchMessagesRecvSource(src) {
  if (src.includes("ws.on('CB:status'") && src.includes("['status', handleStatus]")) {
    return { changed: false, source: src };
  }
  if (!src.includes(OFFLINE_MAP_TARGET)) {
    throw new Error("[patch-baileys-status-ack] offlineNodeProcessor anchor not found");
  }
  if (!src.includes(LISTENER_TARGET)) {
    throw new Error("[patch-baileys-status-ack] CB:notification listener anchor not found");
  }
  const patched = src
    .replace(OFFLINE_MAP_TARGET, OFFLINE_MAP_REPLACEMENT)
    .replace(LISTENER_TARGET, LISTENER_REPLACEMENT);
  return { changed: true, source: patched };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const target = join(root, "node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js");

  if (!existsSync(target)) {
    console.warn("[patch-baileys-status-ack] messages-recv.js not found — skip");
    process.exit(0);
  }

  try {
    const src = readFileSync(target, "utf8");
    const result = patchMessagesRecvSource(src);
    if (!result.changed) {
      console.log("[patch-baileys-status-ack] already applied");
      process.exit(0);
    }
    writeFileSync(target, result.source);
    console.log("[patch-baileys-status-ack] applied OK →", target);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
