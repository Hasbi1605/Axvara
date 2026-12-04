import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("main bot retries transient 500s, resets on open, blocks after 5 consecutive 500s with relink + status error, and keeps 403/440 locked", async (t) => {
  const phone = "6283181632507";
  const nextPhone = "628111111111";
  const groupId = "120363412672344593@g.us";
  let identity = { botNumber: phone, botRevision: "initial" };
  const sockets: Array<{
    open: () => void;
    close: (statusCode: number) => void;
    qr: () => void;
    ended: number;
    requestPairingCode: string[];
  }> = [];
  let clearAuthCount = 0;

  const fixture = {
    get BOT_NUMBER() { return identity.botNumber; },
    botIdentity: () => identity,
    matchesBotIdentity: (input: typeof identity) => input.botNumber === identity.botNumber && input.botRevision === identity.botRevision,
    validBotNumber: () => true,
    persistBotNumber: async (number: string) => {
      identity = { botNumber: number, botRevision: "rev-next" };
      return identity;
    },
    pool: { query: async (sql: string) => ({ rows: sql.includes("SELECT group_id") ? [{ group_id: groupId }] : [{}] }) },
    deliveryClaim: async () => ({ claimed: true }),
    settleDelivery: async () => {},
    pauseOutbound: async () => {},
    requiresManualReconnect: (code: number | undefined) => [401, 403, 440].includes(code ?? 0),
    MAX_CONSECUTIVE_500_DISCONNECTS: 5,
    isRestriction: () => false,
    groupAllowsBotSend: () => true,
    usePostgresAuthState: async () => ({
      state: {},
      saveCreds: async () => {},
      clearAuth: async () => { clearAuthCount += 1; },
    }),
    registerPromoBot: () => ({ onMainBotNumberChanged: () => {}, stop: async () => {}, health: () => ({ configured: false, connected: false, blocked: false }) }),
    fetchVersion: async () => ({ version: [2, 3000, 123456], isLatest: true }),
    Browsers: { macOS: () => [] },
    socket: () => {
      const listeners = new Map<string, (event: unknown) => void>();
      const mock = {
        ended: 0,
        requestPairingCode: [] as string[],
        open: () => listeners.get("connection.update")?.({ connection: "open" }),
        close: (statusCode: number) => listeners.get("connection.update")?.({ connection: "close", lastDisconnect: { error: { output: { statusCode } } } }),
        qr: () => listeners.get("connection.update")?.({ qr: "dummy-qr" }),
      };
      sockets.push(mock);
      return {
        user: { id: `${identity.botNumber}:1@s.whatsapp.net` },
        end: async () => { mock.ended += 1; },
        requestPairingCode: async (num: string) => { mock.requestPairingCode.push(num); return "MAIN-PAIR"; },
        ev: {
          on: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
          removeAllListeners: (name: string) => listeners.delete(name),
        },
        groupMetadata: async () => ({ id: groupId, subject: "AXVARA'S" }),
        sendMessage: async () => ({ key: { id: "ok" } }),
      };
    },
  };

  const fixtureSymbol = Symbol.for("axvara.main.reconnect.fixture");
  Object.defineProperty(globalThis, fixtureSymbol, { value: fixture, configurable: true });
  const sources: Record<string, string> = {
    "./durable.js": `export let BOT_NUMBER=s.BOT_NUMBER; export async function persistBotNumber(...args){const id=await s.persistBotNumber(...args);BOT_NUMBER=s.BOT_NUMBER;return id;}
      export const {botIdentity,matchesBotIdentity,validBotNumber,pool,deliveryClaim,settleDelivery,pauseOutbound,requiresManualReconnect,MAX_CONSECUTIVE_500_DISCONNECTS,isRestriction,groupAllowsBotSend}=s;
      export const reloadBotIdentity=()=>{},initializeDurable=()=>{},releaseUnsentDelivery=()=>{},fingerprint=()=>{};`,
    "./pg-auth.js": "export const {usePostgresAuthState}=s;",
    "./promo-bot.js": "export const {registerPromoBot}=s;",
    "@whiskeysockets/baileys": "export default s.socket; export const fetchLatestWaWebVersion=s.fetchVersion; export const {Browsers}=s; export const proto={},downloadMediaMessage=()=>{},normalizeMessageContent=()=>{};",
  };
  const stubs = new Map<string, string>();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/gateway/src/") && sources[specifier]) {
        const url = `mock:main-reconnect:${specifier}`;
        stubs.set(url, sources[specifier]);
        return { url, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (stubs.has(url)) {
        return { format: "module", source: `const s=globalThis[Symbol.for("axvara.main.reconnect.fixture")];\n${stubs.get(url)}`, shortCircuit: true };
      }
      return next(url, context);
    },
  });

  const oldToken = process.env.AXVARA_WEBHOOK_TOKEN;
  const oldTarget = process.env.TARGET_GROUP_ID;
  process.env.AXVARA_WEBHOOK_TOKEN = "fixture";
  process.env.TARGET_GROUP_ID = groupId;
  t.after(() => {
    hooks.deregister();
    Reflect.deleteProperty(globalThis, fixtureSymbol);
    if (oldToken === undefined) delete process.env.AXVARA_WEBHOOK_TOKEN; else process.env.AXVARA_WEBHOOK_TOKEN = oldToken;
    if (oldTarget === undefined) delete process.env.TARGET_GROUP_ID; else process.env.TARGET_GROUP_ID = oldTarget;
  });

  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  t.mock.method(Math, "random", () => 0);

  const { app, startWhatsApp } = await import("../src/index.js");
  const getStatus = () => app.inject({ method: "GET", url: "/notification-status", headers: { "x-gateway-token": "fixture" } });
  const pair = () => app.inject({ method: "POST", url: "/notification-pair", headers: { "x-gateway-token": "fixture" }, payload: identity });
  const drain = async () => { for (let i = 0; i < 6; i++) await new Promise<void>(r => setImmediate(r)); };

  try {
    await startWhatsApp();
    assert.equal(sockets.length, 1);
    sockets[0].open();

    // 1..4 transient 500s do not block and reconnect automatically without clearing auth
    for (let attempt = 1; attempt <= 4; attempt++) {
      const current = sockets[sockets.length - 1];
      current.close(500);
      const status = (await getStatus()).json();
      assert.equal(status.blocked, false);
      assert.equal(clearAuthCount, 0);
      t.mock.timers.tick(65_000);
      await drain();
      assert.equal(sockets.length, attempt + 1);
    }

    // Successful open resets the consecutive 500 counter
    sockets[sockets.length - 1].open();
    for (let i = 0; i < 4; i++) {
      const current = sockets[sockets.length - 1];
      current.close(500);
      assert.equal((await getStatus()).json().blocked, false);
      t.mock.timers.tick(65_000);
      await drain();
    }

    // 5th consecutive 500 without open stops and exposes error + allows /notification-pair relink
    const lastBeforeBlock = sockets[sockets.length - 1];
    lastBeforeBlock.close(500);
    const blockedStatus = (await getStatus()).json();
    assert.equal(blockedStatus.blocked, true);
    assert.match(blockedStatus.error, /error 500/);
    assert.equal(clearAuthCount, 0);

    const countBeforeTick = sockets.length;
    t.mock.timers.tick(65_000);
    await drain();
    assert.equal(sockets.length, countBeforeTick, "blocked session must not reconnect automatically");

    const pairPromise = pair();
    await drain();
    sockets[sockets.length - 1].qr();
    t.mock.timers.tick(250);
    const pairRes = await pairPromise;
    assert.equal(pairRes.statusCode, 200);
    assert.equal(pairRes.json().pairingCode, "MAIN-PAIR");
    assert.equal(clearAuthCount, 1);

    // 403 immediately blocks, exposes error, and denies /notification-pair with 409 without clearing auth
    {
      const s = sockets[sockets.length - 1];
      s.open();
      s.close(403);
      const status = (await getStatus()).json();
      assert.equal(status.blocked, true);
      assert.match(status.error, /kode 403/);
      const denied = await pair();
      assert.equal(denied.statusCode, 409);
      assert.equal(clearAuthCount, 1);
    }

    // Switching number clears blocked state; 440 also blocks immediately and denies /notification-pair
    {
      const numRes = await app.inject({
        method: "POST",
        url: "/notification-number",
        headers: { "x-gateway-token": "fixture" },
        payload: { ...identity, newBotNumber: nextPhone },
      });
      assert.equal(numRes.statusCode, 200);
      const s = sockets[sockets.length - 1];
      s.open();
      s.close(440);
      const status = (await getStatus()).json();
      assert.equal(status.blocked, true);
      assert.match(status.error, /kode 440/);
      const denied = await pair();
      assert.equal(denied.statusCode, 409);
      assert.equal(clearAuthCount, 1);
    }
  } finally {
    await drain();
    t.mock.timers.tick(65_000);
    await app.close();
  }
});
