import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import {
  cancelWebWalletTopup,
  confirmWebWalletTopupGatewayFee,
  getOrCreateWalletTopup,
  getOrCreateWebWalletTopup,
  isValidWebTopupAmount,
  listRecentWebWalletTopups,
  listWebTopupPaymentCatalog,
  parseTopupMethod,
} from "@/lib/wallet/topups";
import { reconcileSekalipayGatewayPayment } from "@/lib/payments/sekalipay-gateway";
import { readBuyerWallet } from "@/lib/wallet/link";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (file: string) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => { get: (...p: unknown[]) => any; all: (...p: unknown[]) => any[]; run: (...p: unknown[]) => unknown };
    close: () => void;
  };
};

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => {
    throw new Error("No Pages context in fixture");
  },
}));
vi.mock("@/lib/telegram/api", () => ({
  sendMessage: vi.fn(async () => ({ ok: true })),
}));

const ENV_KEYS = [
  "BUYER_ACCOUNT_ENABLED",
  "QRIS_ACTIVE_PROVIDER",
  "GOPAY_STATIC_QRIS",
  "SEKALIPAY_GATEWAY_ENABLED",
  "SEKALIPAY_GATEWAY_API_KEY",
  "SEKALIPAY_GATEWAY_SECRET_KEY",
  "SEKALIPAY_GATEWAY_API_BASE_URL",
  "SEKALIPAY_PROXY_URL",
  "SEKALIPAY_PROXY_TOKEN",
  "NOWPAYMENTS_ENABLED",
  "BINANCE_PAY_ENABLED",
] as const;

let fx: ReturnType<typeof createD1Fixture> | null = null;
const savedEnv = new Map<string, string | undefined>();

function seedGatewayCatalogResponse() {
  return {
    status: true,
    data: [
      {
        payment_code: "BCA",
        payment_name: "BCA Virtual Account",
        payment_type: "va",
        min_amount: 10000,
        max_amount: 10000000,
        fee_info: { type: "flat", amount: 4000, description: "Rp 4.000" },
      },
      {
        payment_code: "DANA_REALTIME",
        payment_name: "DANA Realtime",
        payment_type: "ewallet",
        min_amount: 10000,
        max_amount: 2000000,
        fee_info: { type: "percent", amount: 3, description: "3%" },
      },
    ],
  };
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv.set(k, process.env[k]);
  process.env.BUYER_ACCOUNT_ENABLED = "true";
  process.env.QRIS_ACTIVE_PROVIDER = "gopay";
  process.env.GOPAY_STATIC_QRIS = "00020101021126570011ID.DANA.WWW011893600915312345678902091234567890303UMI51440014ID.CO.QRIS.WWW0215ID10200123456780303UMI5204549953033605802ID5910AXVARA NET6007JAKARTA6105123456304ABCD";
  process.env.SEKALIPAY_GATEWAY_ENABLED = "true";
  process.env.SEKALIPAY_GATEWAY_API_KEY = "skg_test_key";
  process.env.SEKALIPAY_GATEWAY_SECRET_KEY = "skg_test_secret";
  process.env.SEKALIPAY_GATEWAY_API_BASE_URL = "https://gateway.test/api";
  delete process.env.SEKALIPAY_PROXY_URL;
  delete process.env.SEKALIPAY_PROXY_TOKEN;
  delete process.env.NOWPAYMENTS_ENABLED;
  delete process.env.BINANCE_PAY_ENABLED;

  fx = createD1Fixture();
  fx.sql.exec(`
    INSERT INTO buyer_users(id, email, name, whatsapp, referral_code, created_at, updated_at)
    VALUES
      ('buyer_gw_nophone', 'nophone@example.test', 'Raka', '', 'RAKA1001', datetime('now'), datetime('now')),
      ('buyer_gw_phone', 'phone@example.test', 'Dina', '6281234567890', 'DINA1002', datetime('now'), datetime('now'));
    INSERT INTO telegram_users(user_id, chat_id) VALUES ('991122', '991122');
    INSERT INTO wallet_accounts(id, buyer_id, telegram_user_id) VALUES ('wa_phone', 'buyer_gw_phone', '991122');
  `);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    const prev = savedEnv.get(k);
    if (prev === undefined) delete process.env[k];
    else process.env[k] = prev;
  }
  fx?.close();
  fx = null;
});

describe("flexible web wallet top-up + Sekalipay Gateway VA/E-Wallet + migration 0189", () => {
  it("validates custom web amounts (Rp10k–Rp10M, step Rp1k) and parses gateway methods safely", () => {
    expect(isValidWebTopupAmount(10_000)).toBe(true);
    expect(isValidWebTopupAmount(75_000)).toBe(true);
    expect(isValidWebTopupAmount(10_000_000)).toBe(true);
    expect(isValidWebTopupAmount(9_000)).toBe(false);
    expect(isValidWebTopupAmount(75_500)).toBe(false);
    expect(isValidWebTopupAmount(10_001_000)).toBe(false);

    expect(parseTopupMethod("sekalipay_gateway:BCA")).toEqual({
      kind: "gateway",
      dbMethod: "gateway",
      orderMethod: "sekalipay_gateway:BCA",
      channel: "BCA",
    });
    expect(parseTopupMethod("sekalipay_gateway:QRIS")).toBeNull();
    expect(parseTopupMethod("sekalipay_gateway:SHOPEEPAY_REALTIME")).toBeNull();
  });

  it("enforces phone requirement for gateway top-up, sets /akun/topup return_url, supports fee consent, settles atomically, and lists all statuses", async () => {
    const capturedPosts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const expiresAtIso = new Date(Date.now() + 25 * 60_000).toISOString();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/payment-methods")) {
          return Response.json(seedGatewayCatalogResponse(), { status: 200 });
        }
        if (method === "POST" && url.endsWith("/payment")) {
          const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          capturedPosts.push({ url, body: parsedBody });
          // Return actual fee different from estimatedFee (4500 vs 4000) to exercise fee consent guard!
          return Response.json(
            {
              status: true,
              data: {
                merchant_ref_id: parsedBody.merchant_ref_id,
                invoice: "INV-SKG-75000",
                payment_code: parsedBody.payment_code,
                amount: parsedBody.amount,
                fee: 4500,
                total: Number(parsedBody.amount) + 4500,
                status: "pending",
                is_sandbox: false,
                payment_link: "https://sekalipay.com/pay/INV-SKG-75000",
                checkout_url: "https://sekalipay.com/checkout/INV-SKG-75000",
                virtual_account: "8077081234567890",
                expired_at: expiresAtIso,
              },
            },
            { status: 201 },
          );
        }
        if (method === "GET" && url.includes("/payment/")) {
          const orderCode = url.split("/payment/")[1].split("?")[0];
          return Response.json(
            {
              status: true,
              data: {
                merchant_ref_id: orderCode,
                invoice: "INV-SKG-75000",
                payment_code: "BCA",
                amount: 75000,
                fee: 4500,
                total: 79500,
                status: "paid",
                paid_at: new Date().toISOString(),
              },
            },
            { status: 200 },
          );
        }
        return new Response(null, { status: 404 });
      }),
    );

    const db = createDatabaseAccess(fx!.db);

    // 1. Catalog includes QRIS + VA + E-Wallet for custom amount Rp75.000
    const catalog = await listWebTopupPaymentCatalog(db, 75_000);
    expect(catalog.some((m) => m.kind === "qris")).toBe(true);
    expect(catalog.some((m) => m.id === "sekalipay_gateway:BCA" && m.available)).toBe(true);
    expect(catalog.some((m) => m.id === "sekalipay_gateway:DANA_REALTIME" && m.label === "DANA")).toBe(true);

    // 2. Member without stored WA gets wallet_phone_required when phone omitted
    await expect(
      getOrCreateWebWalletTopup(db, "buyer_gw_nophone", 75_000, "sekalipay_gateway:BCA", "1111222233334444"),
    ).rejects.toThrow("wallet_phone_required");

    // 3. Providing valid phone succeeds, passes /akun/topup return_url, and hides VA until fee consent
    const bill = await getOrCreateWebWalletTopup(
      db,
      "buyer_gw_nophone",
      75_000,
      "sekalipay_gateway:BCA",
      "1111222233334444",
      "id",
      { phone: "081299998888" },
    );
    expect(capturedPosts).toHaveLength(1);
    expect(capturedPosts[0].body.return_url).toBe("https://axvara.tech/akun/topup");
    expect(capturedPosts[0].body.customer_phone).toBe("6281299998888");
    expect(bill.amount).toBe(75_000);
    expect(bill.payable_amount).toBe(79_500);
    expect(bill.fee_consent_required).toBe(true);
    expect(bill.gateway_virtual_account).toBeNull();
    expect(bill.direct_url).toBeNull();

    // 4. Approve final total unlocks VA & payment URL
    const consent = await confirmWebWalletTopupGatewayFee(db, "buyer_gw_nophone", bill.code, 79_500);
    expect(consent.ok).toBe(true);
    expect(consent.bill?.fee_consent_required).toBe(false);
    expect(consent.bill?.gateway_virtual_account).toBe("8077081234567890");
    expect(consent.bill?.direct_url).toBe("https://sekalipay.com/pay/INV-SKG-75000");

    // 5. Reconcile paid credits exact face value (75.000, not 79.500) with reason topup_gateway
    const outcome = await reconcileSekalipayGatewayPayment(bill.code, db);
    expect(outcome).toBe("paid");
    const wallet = await readBuyerWallet(db, "buyer_gw_nophone");
    expect(wallet.shopping).toBe(75_000);
    expect(wallet.history[0]).toMatchObject({ reference: bill.code, amount: 75_000, reason: "topup_gateway" });

    // 6. Seed cancelled + expired top-ups and verify listRecentWebWalletTopups returns all statuses
    const waRow = fx!.sql.prepare("SELECT id FROM wallet_accounts WHERE buyer_id='buyer_gw_nophone'").get() as { id: string };
    fx!.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_user_id,expires_at)
      VALUES
        ('AXV-20261206-CANC0001','Raka','','[]',25000,'qris','dibatalkan','failed','web','wallet_topup','buyer_gw_nophone',datetime('now','+10 minutes')),
        ('AXV-20261206-EXPI0002','Raka','','[]',50000,'sekalipay_gateway:DANA_REALTIME','kadaluarsa','expired','web','wallet_topup','buyer_gw_nophone',datetime('now','-5 minutes'));
      INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent)
      VALUES
        ('AXV-20261206-CANC0001','${waRow.id}',25000,'qris','aaaa000011112222'),
        ('AXV-20261206-EXPI0002','${waRow.id}',50000,'gateway','bbbb000011112222');
    `);
    const recent = await listRecentWebWalletTopups(db, "buyer_gw_nophone", 15);
    expect(recent.map((r) => [r.code, r.status])).toEqual([
      ["AXV-20261206-EXPI0002", "kadaluarsa"],
      ["AXV-20261206-CANC0001", "dibatalkan"],
      [bill.code, "lunas"],
    ]);
    expect(recent.find((r) => r.code === "AXV-20261206-EXPI0002")?.method_label).toBe("DANA");
  });

  it("cancels cleanly on definitive Sekalipay rejection (absent GET 404), preserves Telegram restrictions, and upgrades legacy wallet_topups via 0189", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/payment-methods")) {
          return Response.json(seedGatewayCatalogResponse(), { status: 200 });
        }
        if (method === "POST" && url.endsWith("/payment")) {
          return Response.json({ status: false, code: "CHANNEL_ERROR", message: "Channel down" }, { status: 500 });
        }
        if (method === "GET" && url.includes("/payment/")) {
          return Response.json({ status: false, message: "Not found" }, { status: 404 });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const db = createDatabaseAccess(fx!.db);
    await expect(
      getOrCreateWebWalletTopup(db, "buyer_gw_phone", 50_000, "sekalipay_gateway:DANA_REALTIME", "cccc111122223333"),
    ).rejects.toThrow("wallet_method_unavailable");

    // Order must be cancelled so buyer is not locked out and can pick another method immediately
    const pendingRow = fx!.sql
      .prepare("SELECT status FROM orders WHERE buyer_user_id='buyer_gw_phone' AND order_kind='wallet_topup' AND status='pending'")
      .get();
    expect(pendingRow).toBeUndefined();

    // Telegram top-up continues to reject Sekalipay gateway and non-preset amounts
    const tg = { kind: "telegram", id: "991122", chatId: "991122" } as const;
    await expect(
      getOrCreateWalletTopup(db, tg, 50_000, "sekalipay_gateway:BCA", "dddd111122223333"),
    ).rejects.toThrow("wallet_invalid_topup");
    await expect(
      getOrCreateWalletTopup(db, tg, 75_000, "qris", "eeee111122223333"),
    ).rejects.toThrow("wallet_invalid_topup");

    // Cancel guard still works cleanly on pending gateway invoice
    const pendingGwCode = "AXV-20261206-ABCDEF09";
    fx!.sql.exec(`
      INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,status,payment_status,sales_channel,order_kind,buyer_user_id,expires_at)
      VALUES ('${pendingGwCode}','Dina','6281234567890','[]',100000,'sekalipay_gateway:BCA','pending','pending','web','wallet_topup','buyer_gw_phone',datetime('now','+30 minutes'));
      INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent)
      VALUES ('${pendingGwCode}','wa_phone',100000,'gateway','ffff111122223333');
      INSERT INTO payment_transactions(order_code,provider,provider_mode,provider_order_id,merchant_id,requested_amount,payable_amount,gateway_channel,gateway_label,status,expires_at)
      VALUES ('${pendingGwCode}','sekalipay_gateway','merchant','${pendingGwCode}','sekalipay_gateway',100000,104000,'BCA','BCA Virtual Account','pending',datetime('now','+30 minutes'));
    `);
    expect(await cancelWebWalletTopup(db, "buyer_gw_phone", pendingGwCode)).toBe(true);

    // Upgrade replay test: apply 0189 on a DB with old 0180 wallet_topups table containing existing rows
    const upgradeDb = new DatabaseSync(":memory:");
    try {
      upgradeDb.exec(`
        CREATE TABLE orders (code TEXT PRIMARY KEY, subtotal INTEGER, payment_method TEXT, status TEXT, payment_status TEXT, sales_channel TEXT, order_kind TEXT, telegram_user_id TEXT, buyer_user_id TEXT);
        CREATE TABLE buyer_users (id TEXT PRIMARY KEY, deleted_at TEXT);
        CREATE TABLE wallet_accounts (id TEXT PRIMARY KEY, buyer_id TEXT, telegram_user_id TEXT);
        CREATE TABLE payment_transactions (order_code TEXT, provider TEXT, requested_amount INTEGER, status TEXT);
        CREATE TABLE operation_guards (operation_id TEXT PRIMARY KEY);
        CREATE TABLE wallet_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_account_id TEXT, wallet_kind TEXT, amount INTEGER, balance_after INTEGER, reason TEXT, reference TEXT, idempotency_key TEXT);
        CREATE TABLE fulfillment_jobs (order_code TEXT);
        CREATE TABLE wallet_topups (
          order_code TEXT PRIMARY KEY NOT NULL REFERENCES orders(code) ON DELETE RESTRICT,
          wallet_account_id TEXT NOT NULL REFERENCES wallet_accounts(id) ON DELETE RESTRICT,
          amount INTEGER NOT NULL CHECK (amount IN (10000,25000,50000,100000,250000,500000)),
          method TEXT NOT NULL CHECK (method IN ('qris','crypto')),
          intent TEXT NOT NULL,
          UNIQUE(wallet_account_id,intent)
        );
        INSERT INTO orders VALUES ('AXV-20261204-OLD00001', 50000, 'qris', 'lunas', 'paid', 'web', 'wallet_topup', NULL, 'b1');
        INSERT INTO buyer_users VALUES ('b1', NULL);
        INSERT INTO wallet_accounts VALUES ('wa1', 'b1', NULL);
        INSERT INTO wallet_topups VALUES ('AXV-20261204-OLD00001', 'wa1', 50000, 'qris', '0011223344556677');
      `);
      const sql0189 = fs.readFileSync(
        path.join(process.cwd(), "drizzle/migrations/0189_wallet_topups_flexible_and_gateway.sql"),
        "utf8",
      );
      upgradeDb.exec(sql0189);
      const preserved = upgradeDb.prepare("SELECT * FROM wallet_topups").all();
      expect(preserved).toHaveLength(1);
      expect(preserved[0]).toMatchObject({ order_code: "AXV-20261204-OLD00001", amount: 50000, method: "qris" });
      // Immutability triggers still active
      expect(() => upgradeDb.exec("DELETE FROM wallet_topups")).toThrow(/wallet_topup_immutable/);
      // New flexible amount & gateway method accepted
      upgradeDb.exec("INSERT INTO orders VALUES ('AXV-20261206-NEW00002', 75000, 'sekalipay_gateway:BCA', 'pending', 'pending', 'web', 'wallet_topup', NULL, 'b1')");
      upgradeDb.exec("INSERT INTO wallet_topups VALUES ('AXV-20261206-NEW00002', 'wa1', 75000, 'gateway', '8899aabbccddeeff')");
      expect(upgradeDb.prepare("SELECT COUNT(*) AS n FROM wallet_topups").get().n).toBe(2);
    } finally {
      upgradeDb.close();
    }
  });
});
