import { test } from "node:test";
import assert from "node:assert/strict";
import { installSignalLogRedactor, redactSignalConsoleArgs } from "../src/index.js";

test("redacts libsignal SessionEntry objects without suppressing unrelated logs", () => {
  const session = {
    currentRatchet: { ephemeralKeyPair: { privKey: Buffer.from("secret"), pubKey: Buffer.from("pub") } },
    indexInfo: { baseKey: Buffer.from("base") },
  };
  assert.deepEqual(redactSignalConsoleArgs(["Closing session:", session]), ["Closing session:", "[redacted]"]);
  assert.deepEqual(redactSignalConsoleArgs(["Opening session:", session]), ["Opening session:", "[redacted]"]);
  assert.deepEqual(redactSignalConsoleArgs(["Removing old closed session:", session]), ["Removing old closed session:", "[redacted]"]);
  assert.deepEqual(redactSignalConsoleArgs(["Session already closed", session]), ["Session already closed", "[redacted]"]);

  const normal = ["Other log:", { ok: true }];
  assert.deepEqual(redactSignalConsoleArgs(normal), normal);

  const infoCalls: unknown[][] = [];
  const warnCalls: unknown[][] = [];
  const fakeConsole = {
    info: (...args: unknown[]) => infoCalls.push(args),
    warn: (...args: unknown[]) => warnCalls.push(args),
  };
  installSignalLogRedactor(fakeConsole);
  installSignalLogRedactor(fakeConsole); // idempoten

  fakeConsole.info("Closing session:", session);
  fakeConsole.warn("Session already closed", session);
  fakeConsole.info("Connected ok", { connected: true });

  assert.deepEqual(infoCalls, [
    ["Closing session:", "[redacted]"],
    ["Connected ok", { connected: true }],
  ]);
  assert.deepEqual(warnCalls, [["Session already closed", "[redacted]"]]);
});
