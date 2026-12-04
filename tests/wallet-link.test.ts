import { beforeEach, afterEach, expect, it } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { creditWallet } from "@/lib/wallet";
import { issueWalletLinkRequest, authorizeWalletLink, previewWalletLink, consumeWalletLink, getWalletLinkHint, readBuyerWallet, readLinkedTelegramWallet } from "@/lib/wallet/link";

let f: ReturnType<typeof createD1Fixture>;
const db = () => ({d1:f.db});
const tg = {kind:"telegram",id:"111",chatId:"111"} as const;
const other = {kind:"telegram",id:"222",chatId:"222"} as const;
beforeEach(()=>{
  f=createD1Fixture();
  f.sql.exec(`INSERT INTO buyer_users(id,email,name,referral_code,created_at,updated_at) VALUES
    ('buyer','ayu@example.test','Ayu','r1',datetime('now'),datetime('now')),('other','b@example.test','B','r2',datetime('now'),datetime('now'));
    INSERT INTO telegram_users(user_id,chat_id,username) VALUES ('111','111','ayu'),('222','222','b');`);
});
afterEach(()=>f.close());

it("requires separate one-time consent from each channel; an existing web balance is not copied or reset",async()=>{
  await creditWallet(db(),{identity:{kind:"buyer",id:"buyer"},wallet:"shopping",amount:55000,reason:"topup",idempotencyKey:"test:1"});
  const request=await issueWalletLinkRequest(db(),tg);
  expect(await previewWalletLink(db(),request)).toEqual({id:"111",username:"ayu"});
  const token=await authorizeWalletLink(db(),request,"buyer");
  expect(token).not.toBe(request);
  expect(await readLinkedTelegramWallet(db(),tg)).toBeNull();
  expect(JSON.stringify(f.sql.prepare("SELECT * FROM wallet_link_challenges").all())).not.toContain(token);
  expect(await getWalletLinkHint(db(),tg,token)).toBe("ay•••@example.test");
  await expect(authorizeWalletLink(db(),request,"other")).rejects.toThrow("wallet_link_invalid");
  await expect(consumeWalletLink(db(),other,token)).rejects.toThrow("wallet_link_invalid");
  await expect(consumeWalletLink(db(),{...tg,chatId:"-111"},token)).rejects.toThrow("wallet_invalid_identity");
  const confirmations=await Promise.allSettled([consumeWalletLink(db(),tg,token),consumeWalletLink(db(),tg,token)]);
  expect(confirmations.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const view=await readBuyerWallet(db(),"buyer");
  expect(view).toMatchObject({shopping:55000,affiliate:0,linked:true,history:[{amount:55000}]});
  expect(await readLinkedTelegramWallet(db(),tg)).toEqual(view);
  expect(await readLinkedTelegramWallet(db(),other)).toBeNull();
  expect(await readBuyerWallet(db(),"other")).toEqual({shopping:0,affiliate:0,linked:false,history:[]});
});

it("expires both secrets, rotates stale approvals and never links using the invitation itself",async()=>{
  const a=await issueWalletLinkRequest(db(),tg);
  f.sql.exec("UPDATE wallet_link_requests SET expires_at=datetime('now','-1 minute')");
  await expect(authorizeWalletLink(db(),a,"buyer")).rejects.toThrow("wallet_link_invalid");
  const b=await issueWalletLinkRequest(db(),tg),token=await authorizeWalletLink(db(),b,"buyer");
  const c=await issueWalletLinkRequest(db(),tg);
  await expect(consumeWalletLink(db(),tg,token)).rejects.toThrow("wallet_link_invalid");
  await expect(consumeWalletLink(db(),tg,c)).rejects.toThrow("wallet_link_invalid");
  const latest=await authorizeWalletLink(db(),c,"buyer");
  f.sql.exec("UPDATE wallet_link_challenges SET expires_at=datetime('now')");
  await expect(consumeWalletLink(db(),tg,latest)).rejects.toThrow("wallet_link_invalid");
  expect(await readLinkedTelegramWallet(db(),tg)).toBeNull();
});

it("does not reassign an existing link or silently merge two ledger owners",async()=>{
  f.sql.exec("INSERT INTO wallet_accounts (buyer_id) VALUES ('buyer'); INSERT INTO wallet_accounts (telegram_user_id) VALUES ('111')");
  const request=await issueWalletLinkRequest(db(),tg), token=await authorizeWalletLink(db(),request,"buyer");
  await expect(consumeWalletLink(db(),tg,token)).rejects.toThrow("wallet_link_conflict");
  expect(f.sql.prepare("SELECT used_at FROM wallet_link_challenges").get()).toEqual({used_at:null});
  const token2=await authorizeWalletLink(db(),await issueWalletLinkRequest(db(),other),"buyer");
  await consumeWalletLink(db(),other,token2);
  await expect(consumeWalletLink(db(),tg,token)).rejects.toThrow("wallet_link_conflict");
  expect(await readLinkedTelegramWallet(db(),tg)).toBeNull();
  await expect(issueWalletLinkRequest(db(),other)).rejects.toThrow("wallet_link_conflict");
});

it("rolls back an interrupted approval without losing the invitation",async()=>{
  const request=await issueWalletLinkRequest(db(),tg);
  f.control.fail=sql=>sql.startsWith("DELETE FROM wallet_link_requests");
  await expect(authorizeWalletLink(db(),request,"buyer")).rejects.toThrow();
  f.control.fail=null;
  expect(f.sql.prepare("SELECT * FROM wallet_link_challenges").all()).toEqual([]);
  expect(await authorizeWalletLink(db(),request,"buyer")).toMatch(/^[a-f0-9]{48}$/);
});
