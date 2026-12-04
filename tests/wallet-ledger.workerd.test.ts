import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import type { D1 } from "@/lib/db/types";
import { creditWallet, debitWallet, getWalletSnapshot, type WalletPosting } from "@/lib/wallet";
import { createD1Fixture } from "./helpers/d1-fixture";
import { issueWalletLinkRequest, authorizeWalletLink, getWalletLinkHint, consumeWalletLink, readLinkedTelegramWallet } from "@/lib/wallet/link";

it("native D1 serializes replayed credits and competing debits", async () => {
  const mf = new Miniflare({ modules: true, compatibilityDate: "2026-08-06", script: "export default {}", d1Databases: ["DB"] });
  const fixture = createD1Fixture();
  try {
    const db = await mf.getD1Database("DB");
    const ddl = fixture.sql.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND
      (name IN ('buyer_users','telegram_users') OR tbl_name IN ('wallet_accounts','wallet_ledger','wallet_link_requests','wallet_link_challenges')) ORDER BY rowid`).all();
    await db.batch(ddl.map(({ sql }) => db.prepare(String(sql))));
    await db.prepare("INSERT INTO telegram_users(user_id,chat_id) VALUES ('101','101')").run();
    const access = { d1: db as unknown as D1 };
    const identity = { kind: "telegram", id: "101", chatId: "101" } as const;
    const credit: WalletPosting = { identity, amount: 10000, wallet: "shopping", reason: "topup", idempotencyKey: "topup:A" };
    expect((await Promise.all([creditWallet(access, credit), creditWallet(access, credit)])).sort()).toEqual(["applied", "replayed"]);
    const results = await Promise.allSettled(["B", "C"].map(ref => debitWallet(access, { ...credit, amount: 7000, reason: "purchase", idempotencyKey: `order:${ref}` })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(String(results.find(r => r.status === "rejected")?.reason)).toContain("wallet_insufficient_funds");
    expect(await getWalletSnapshot(access, identity)).toEqual({ shopping: 3000, affiliate: 0 });
    expect(await db.prepare("SELECT COUNT(*) AS entries FROM wallet_ledger").first()).toEqual({ entries: 2 });
    await db.prepare(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at)
      VALUES ('buyer','a@example.test','A','workerd',datetime('now'),datetime('now'))`).run();
    const request = await issueWalletLinkRequest(access,identity);
    const token = await authorizeWalletLink(access,request,"buyer");
    expect(await getWalletLinkHint(access,identity,token)).toBe("a•••@example.test");
    await consumeWalletLink(access,identity,token);
    await expect(consumeWalletLink(access,identity,token)).rejects.toThrow("wallet_link_invalid");
    expect(await readLinkedTelegramWallet(access,identity)).toMatchObject({shopping:3000,linked:true,history:[{amount:-7000},{amount:10000}]});
  } finally { fixture.close(); await mf.dispose(); }
}, 30000);
