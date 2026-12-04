import { afterEach, beforeEach, expect, it } from "vitest";
import { creditWallet, debitWallet, getWalletSnapshot, walletPostingStatements, type WalletPosting } from "@/lib/wallet";
import { createD1Fixture } from "./helpers/d1-fixture";

let f: ReturnType<typeof createD1Fixture>;
const access = () => ({ d1: f.db });
const identity = { kind: "buyer", id: "101" } as const;
const tg = { kind: "telegram", id: "101", chatId: "101" } as const;
const credit: WalletPosting = { identity, amount: 10000, wallet: "shopping", reason: "topup", idempotencyKey: "topup:A", reference: "A" };
const spend: WalletPosting = { ...credit, amount: 7000, reason: "order", idempotencyKey: "order:B", reference: "B" };
const ledger = () => f.sql.prepare("SELECT amount,balance_after FROM wallet_ledger ORDER BY id").all();

beforeEach(() => {
  f = createD1Fixture();
  f.sql.exec(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at)
    VALUES ('101','a@example.test','A','test-a',datetime('now'),datetime('now'));
    INSERT INTO telegram_users(user_id,chat_id,buyer_email) VALUES ('101','101','a@example.test');`);
});
afterEach(() => f.close());

it("posts one credit for simultaneous retries and does not restore spent funds on later replay", async () => {
  expect((await Promise.all([creditWallet(access(), credit), creditWallet(access(), credit)])).sort()).toEqual(["applied", "replayed"]);
  expect(await debitWallet(access(), spend)).toBe("applied");
  expect(await debitWallet(access(), spend)).toBe("replayed"); // Insufficient for another debit now.
  expect(await creditWallet(access(), credit)).toBe("replayed");
  expect(ledger()).toEqual([{ amount: 10000, balance_after: 10000 }, { amount: -7000, balance_after: 3000 }]);
});

it("rejects reuse of a receipt for a different posting or principal", async () => {
  await creditWallet(access(), credit);
  for (const change of [{ identity: tg }, { wallet: "affiliate" as const }, { amount: 9000 }, { reference: "B" }, { reason: "refund" }]) {
    await expect(creditWallet(access(), { ...credit, ...change })).rejects.toThrow("wallet_idempotency_conflict");
  }
  await expect(debitWallet(access(), credit)).rejects.toThrow("wallet_idempotency_conflict");
  expect(ledger()).toHaveLength(1);
});

it("only one competing debit can spend the available balance", async () => {
  await creditWallet(access(), credit);
  const results = await Promise.allSettled(["B", "C"].map(ref => debitWallet(access(), { ...spend, reference: ref, idempotencyKey: `order:${ref}` })));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining("wallet_insufficient_funds") }) });
  expect(await getWalletSnapshot(access(), identity)).toEqual({ shopping: 3000, affiliate: 0 });
  expect(ledger()).toHaveLength(2);
});

it("never matches by contact or the same textual ID across channels, or exposes a wallet in a group", async () => {
  await creditWallet(access(), credit);
  expect(await getWalletSnapshot(access(), tg)).toEqual({ shopping: 0, affiliate: 0 });
  await creditWallet(access(), { ...credit, identity: tg, wallet: "affiliate", idempotencyKey: "affiliate:A" });
  expect(await getWalletSnapshot(access(), tg)).toEqual({ shopping: 0, affiliate: 10000 });
  expect(await getWalletSnapshot(access(), identity)).toEqual({ shopping: 10000, affiliate: 0 });
  await expect(getWalletSnapshot(access(), { ...tg, chatId: "-100" })).rejects.toThrow("wallet_invalid_identity");
  await expect(debitWallet(access(), { ...spend, identity: { ...tg, chatId: "102" } })).rejects.toThrow("wallet_invalid_identity");
});

it("rejects missing owners, missing D1, invalid amounts and overflow without new entries", async () => {
  const unknown = { ...identity, id: "unknown" };
  await expect(getWalletSnapshot(access(), unknown)).rejects.toThrow("wallet_unknown_owner");
  await expect(creditWallet(access(), { ...credit, identity: unknown })).rejects.toThrow(/foreign key/i);
  await expect(getWalletSnapshot({ d1: null }, identity)).rejects.toThrow("wallet_database_unavailable");
  await expect(creditWallet({ d1: null }, credit)).rejects.toThrow("wallet_database_unavailable");
  for (const amount of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(creditWallet(access(), { ...credit, amount })).rejects.toThrow("wallet_invalid_posting");
  }
  await creditWallet(access(), { ...credit, amount: Number.MAX_SAFE_INTEGER });
  await expect(creditWallet(access(), { ...credit, amount: 1, idempotencyKey: "extra" })).rejects.toThrow(/constraint/i);
  expect(ledger()).toHaveLength(1);
});

it("rolls back a business operation on insufficient funds, and the debit on downstream failure", async () => {
  const sideEffect = f.db.prepare("INSERT INTO operation_guards (operation_id, valid) VALUES ('operation',1)");
  const debit = () => walletPostingStatements(f.db, "debit", spend);
  await expect(f.db.batch([sideEffect, ...debit()])).rejects.toThrow("wallet_insufficient_funds");
  expect(f.sql.prepare("SELECT * FROM operation_guards").all()).toEqual([]);
  await creditWallet(access(), credit);
  await expect(f.db.batch([...debit(), sideEffect, sideEffect])).rejects.toThrow(/unique/i);
  expect(ledger()).toHaveLength(1);
  expect(await debitWallet(access(), spend)).toBe("applied");
});

it("survives a lost post-commit acknowledgement and fails closed on a failed receipt read", async () => {
  f.control.afterBatch = async () => { throw Error("ack lost"); };
  await expect(creditWallet(access(), credit)).rejects.toThrow("ack lost");
  f.control.afterBatch = null;
  f.control.fail = sql => sql.includes("SELECT l.id FROM wallet_ledger");
  await expect(creditWallet(access(), credit)).rejects.toThrow("Injected database interruption");
  f.control.fail = null;
  expect(await creditWallet(access(), credit)).toBe("replayed");
  expect(ledger()).toHaveLength(1);
});

it("protects the running balance and immutable receipts in SQL", async () => {
  await creditWallet(access(), credit);
  expect(() => f.sql.exec("UPDATE wallet_ledger SET amount=2")).toThrow("wallet_ledger_immutable");
  expect(() => f.sql.exec("DELETE FROM wallet_ledger")).toThrow("wallet_ledger_immutable");
  expect(() => f.sql.exec(`INSERT INTO wallet_ledger(wallet_account_id,wallet_kind,amount,balance_after,reason,idempotency_key)
    SELECT id,'shopping',1,999,'bad','bogus' FROM wallet_accounts`)).toThrow("wallet_balance_mismatch");
  expect(ledger()).toEqual([{ amount: 10000, balance_after: 10000 }]);
});
