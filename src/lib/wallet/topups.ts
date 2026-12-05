import { getD1 } from "@/lib/db/client";
import type { DatabaseAccess } from "@/lib/db-access";
import { generateOrderCode } from "@/lib/security";
import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { assertPaymentsAvailable } from "@/lib/payment-maintenance";
import { createActiveQrisInvoice,isActiveQrisConfigured,QRIS_ORDER_WINDOW_MINUTES } from "@/lib/payments/qris";
import { isNowpaymentsConfigured } from "@/lib/payments/rails";
import { buildCryptoOffer } from "@/lib/payments/crypto-preflight";
import { getCryptoMarketSnapshot } from "@/lib/payments/market-snapshot";
import { createNowpaymentsInvoice,NOWPAYMENTS_ORDER_TTL_MS } from "@/lib/payments/nowpayments";
import { cancelGuardForNowpaymentsRow } from "@/lib/payments/payment-view";
import { ensureBuyerWalletAccount, type TelegramPrincipal } from "./link";

export const TOPUP_AMOUNTS = [10_000,25_000,50_000,100_000,250_000,500_000];
export type TopupMethod = "qris" | "crypto";
export type TopupBill = { code:string; amount:number; method:TopupMethod; status:string; payment_status:string; expires_at:string;
  payable_amount:number|null; tx_status:string|null; pay_currency:string|null; pay_network:string|null; pay_address:string|null;
  pay_amount_text:string|null; qris_url:string|null; qris_payload?:string|null; expired:number; last_error:string|null; provider:string|null };

function requirePrivate(db: DatabaseAccess,tg: TelegramPrincipal) {
  if (!isBuyerAccountEnabled() || !db.d1 || tg.kind!=="telegram" || !/^[1-9]\d{0,15}$/.test(tg.id) || !Number.isSafeInteger(Number(tg.id)) || tg.id!==tg.chatId) throw Error("wallet_unavailable");
  return db.d1;
}

function requireBuyerDb(db: DatabaseAccess, buyerId: string) {
  if (!isBuyerAccountEnabled() || !db.d1 || !buyerId.trim()) throw Error("wallet_unavailable");
  return db.d1;
}

/** Retire genuinely expired or failed non-review top-up orders so users are never locked out. */
export async function retireStaleTopups(d1: NonNullable<DatabaseAccess["d1"]>, ownerCol: "telegram_user_id" | "buyer_user_id", ownerId: string) {
  // 1) Unclaimed expired orders (no payment_transactions row).
  await d1.prepare(`UPDATE orders SET status='kadaluarsa',payment_status='expired',updated_at=datetime('now')
    WHERE ${ownerCol}=? AND order_kind='wallet_topup' AND status='pending'
      AND julianday(expires_at)<=julianday('now')
      AND NOT EXISTS(SELECT 1 FROM payment_transactions WHERE order_code=orders.code)`).bind(ownerId).run();
  // 2) Orders whose provider TX is clearly expired (not manual_review) or terminally failed.
  await d1.prepare(`UPDATE payment_transactions SET status='expired',updated_at=datetime('now')
    WHERE status='pending' AND julianday(expires_at)<=julianday('now')
      AND COALESCE(last_error,'') NOT LIKE '%manual_review%'
      AND order_code IN (SELECT code FROM orders WHERE ${ownerCol}=? AND order_kind='wallet_topup' AND status='pending')`).bind(ownerId).run();
  await d1.prepare(`UPDATE orders SET status='kadaluarsa',payment_status='expired',updated_at=datetime('now')
    WHERE ${ownerCol}=? AND order_kind='wallet_topup' AND status='pending'
      AND EXISTS(SELECT 1 FROM payment_transactions pt WHERE pt.order_code=orders.code
        AND COALESCE(pt.last_error,'') NOT LIKE '%manual_review%'
        AND (pt.status='expired' OR (pt.status='failed' AND COALESCE(pt.provider_payment_id,'')='')))`).bind(ownerId).run();
}

async function currentBill(db: DatabaseAccess,tg: TelegramPrincipal,intent?: string,code?:string) {
  const d1=requirePrivate(db,tg);
  return await d1.prepare(`SELECT o.code,w.amount,w.method,o.status,o.payment_status,p.payable_amount,p.pay_amount_text,p.pay_network,
    p.pay_address,p.pay_currency,p.qris_url,p.qris_payload,p.status tx_status,p.last_error,p.provider,
    CASE WHEN julianday(p.expires_at)<julianday(o.expires_at) THEN p.expires_at ELSE o.expires_at END expires_at,
    (julianday(o.expires_at)<=julianday('now') OR julianday(COALESCE(p.expires_at,o.expires_at))<=julianday('now')) expired
    FROM wallet_accounts a
    JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
    JOIN wallet_topups w ON w.wallet_account_id=a.id
    JOIN orders o ON o.code=w.order_code
    LEFT JOIN payment_transactions p ON p.order_code=o.code
    WHERE a.telegram_user_id=?
    AND ${code ? 'o.code=?' : `(w.intent=? OR o.status='pending') ORDER BY (w.intent IS ?) DESC,o.id DESC`} LIMIT 1`)
    .bind(tg.id,...(code ? [code] : [intent??null,intent??null])).first() as TopupBill|null;
}

async function currentWebBill(db: DatabaseAccess, buyerId: string, intent?: string, code?: string) {
  const d1 = requireBuyerDb(db, buyerId);
  return await d1.prepare(`SELECT o.code,w.amount,w.method,o.status,o.payment_status,p.payable_amount,p.pay_amount_text,p.pay_network,
    p.pay_address,p.pay_currency,p.qris_url,p.qris_payload,p.status tx_status,p.last_error,p.provider,
    CASE WHEN julianday(p.expires_at)<julianday(o.expires_at) THEN p.expires_at ELSE o.expires_at END expires_at,
    (julianday(o.expires_at)<=julianday('now') OR julianday(COALESCE(p.expires_at,o.expires_at))<=julianday('now')) expired
    FROM wallet_accounts a
    JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
    JOIN wallet_topups w ON w.wallet_account_id=a.id
    JOIN orders o ON o.code=w.order_code
    LEFT JOIN payment_transactions p ON p.order_code=o.code
    WHERE a.buyer_id=?
    AND ${code ? 'o.code=?' : `(w.intent=? OR o.status='pending') ORDER BY (w.intent IS ?) DESC,o.id DESC`} LIMIT 1`)
    .bind(buyerId, ...(code ? [code] : [intent ?? null, intent ?? null])).first() as TopupBill | null;
}

export async function getPendingWalletTopup(db: DatabaseAccess,tg: TelegramPrincipal) {
  const d1 = requirePrivate(db, tg);
  await retireStaleTopups(d1, "telegram_user_id", tg.id);
  const bill = await currentBill(db,tg);
  return bill && bill.status === "pending" && !bill.expired ? bill : (bill?.expired && !bill.tx_status ? null : bill?.status === "pending" ? bill : null);
}

export async function getPendingWebWalletTopup(db: DatabaseAccess, buyerId: string) {
  const d1 = requireBuyerDb(db, buyerId);
  await retireStaleTopups(d1, "buyer_user_id", buyerId);
  const bill = await currentWebBill(db, buyerId);
  return bill && bill.status === "pending" && !bill.expired ? bill : null;
}

async function reconcileSavedTopup(d1: NonNullable<DatabaseAccess["d1"]>, bill: TopupBill, wakeSource: "telegram_check" | "web_check") {
  if (bill.status !== "pending" || bill.expired || !bill.tx_status) return;
  const code = bill.code;
  if (bill.provider === "klikqris") {
    const { claimKlikQrisPollReconcile,createKlikQrisInvoice,reconcileKlikQrisPayment } = await import("@/lib/payments/klikqris");
    if (bill.tx_status === "initializing") {
      const claim = await d1.prepare(`UPDATE payment_transactions SET last_checked_at=datetime('now') WHERE order_code=?
        AND provider='klikqris' AND status='initializing' AND (last_checked_at IS NULL OR julianday(last_checked_at)<=julianday('now','-10 seconds'))`)
        .bind(code).run();
      if (claim.meta.changes) await createKlikQrisInvoice(code,bill.amount); // stored initializing claim → GET only
    } else if (await claimKlikQrisPollReconcile(code)) await reconcileKlikQrisPayment(code);
  } else if (bill.provider === "nowpayments") {
    const { claimNowpaymentsPollReconcile,reconcileNowpaymentsPayment } = await import("@/lib/payments/nowpayments");
    if (await claimNowpaymentsPollReconcile(code)) await reconcileNowpaymentsPayment(code);
  } else if (bill.provider === "gopay" && bill.tx_status === "pending") {
    const { scheduleGopayWake } = await import("@/lib/payments/gopay-wake");
    await scheduleGopayWake(wakeSource);
  }
}

/** An explicit refresh checks only the saved charge owned by this chat. No create on a missing TX. */
export async function refreshWalletTopup(db: DatabaseAccess,tg: TelegramPrincipal,code:string) {
  const d1 = requirePrivate(db,tg);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentBill(db,tg,undefined,code);
  if (!bill || bill.status !== "pending" || bill.expired || !bill.tx_status) return bill;
  await reconcileSavedTopup(d1, bill, "telegram_check");
  return currentBill(db,tg,undefined,code);
}

export async function refreshWebWalletTopup(db: DatabaseAccess, buyerId: string, code: string) {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentWebBill(db, buyerId, undefined, code);
  if (!bill || bill.status !== "pending" || bill.expired || !bill.tx_status) return bill;
  await reconcileSavedTopup(d1, bill, "web_check");
  return currentWebBill(db, buyerId, undefined, code);
}

export async function cancelWebWalletTopup(db: DatabaseAccess, buyerId: string, code: string): Promise<boolean> {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code)) return false;
  const row = await d1
    .prepare(
      `SELECT o.code, o.status, o.payment_status, p.provider, p.status AS tx_status,
              p.last_error, p.paid_at, p.provider_status_text, p.actually_paid_text, p.pay_amount_text
         FROM wallet_accounts a
         JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
         JOIN wallet_topups w ON w.wallet_account_id=a.id
         JOIN orders o ON o.code=w.order_code
         LEFT JOIN payment_transactions p ON p.order_code=o.code
        WHERE a.buyer_id=? AND o.code=?`,
    )
    .bind(buyerId, code)
    .first() as Record<string, unknown> | null;
  if (
    !row ||
    String(row.status) !== "pending" ||
    String(row.payment_status) === "paid" ||
    String(row.tx_status ?? "") === "paid" ||
    row.paid_at
  ) {
    return false;
  }
  if (String(row.last_error ?? "").includes("manual_review")) return false;
  if (String(row.provider ?? "") === "nowpayments") {
    const guard = cancelGuardForNowpaymentsRow({
      provider: row.provider,
      provider_status_text: row.provider_status_text,
      actually_paid_text: row.actually_paid_text,
      pay_amount_text: row.pay_amount_text,
      last_error: row.last_error,
    });
    if (guard.cancelBlocked) return false;
  }
  if (
    String(row.provider ?? "") === "sekalipay_gateway" &&
    (row.last_error ||
      row.paid_at ||
      ["paid", "completed"].includes(String(row.provider_status_text ?? "").toLowerCase()))
  ) {
    return false;
  }

  const guardId = `${code}:topup-cancel:${crypto.randomUUID()}`;
  try {
    const result = await d1.batch([
      d1
        .prepare(
          `INSERT INTO operation_guards(operation_id, valid)
           SELECT ?, CASE WHEN EXISTS (
             SELECT 1 FROM orders
             WHERE code=? AND buyer_user_id=? AND order_kind='wallet_topup'
               AND status='pending' AND payment_status IN ('unpaid','pending')
           ) AND NOT EXISTS (
             SELECT 1 FROM payment_transactions
             WHERE order_code=? AND (status='paid' OR paid_at IS NOT NULL)
           ) THEN 1 ELSE 0 END`,
        )
        .bind(guardId, code, buyerId, code),
      d1
        .prepare(
          `UPDATE payment_transactions SET status='cancelled', updated_at=datetime('now')
           WHERE order_code=? AND status IN ('pending','initializing')`,
        )
        .bind(code),
      d1
        .prepare(
          `UPDATE orders SET status='dibatalkan', payment_status='failed', updated_at=datetime('now')
           WHERE code=? AND buyer_user_id=? AND order_kind='wallet_topup'
             AND status='pending' AND payment_status IN ('unpaid','pending')`,
        )
        .bind(code, buyerId),
      d1.prepare("DELETE FROM operation_guards WHERE operation_id=?").bind(guardId),
    ]);
    return Number(result[2]?.meta?.changes ?? 0) === 1;
  } catch {
    return false;
  }
}

export async function getOrCreateWalletTopup(
  db: DatabaseAccess,
  tg: TelegramPrincipal,
  amount: number,
  method: TopupMethod,
  intent: string,
  locale: "id" | "en" = "id",
) {
  const d1=requirePrivate(db,tg);
  assertPaymentsAvailable();
  if (!TOPUP_AMOUNTS.includes(amount) || !["qris","crypto"].includes(method) || !/^[a-f0-9]{16}$/.test(intent)) throw Error("wallet_invalid_topup");
  const owner=await d1.prepare("SELECT a.id FROM wallet_accounts a JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL WHERE a.telegram_user_id=?").bind(tg.id).first() as {id:string}|null;
  if (!owner) throw Error("wallet_not_linked");
  await retireStaleTopups(d1, "telegram_user_id", tg.id);
  const existing=await currentBill(db,tg,intent);
  if(existing) return existing;
  if (getD1()!==d1) throw Error("wallet_provider_binding_mismatch"); // adapters use request-local binding
  const market=method==="crypto" && isNowpaymentsConfigured() ? await getCryptoMarketSnapshot(d1):null;
  const coin=market?.coins.find(c=>c.ticker==="usdtbsc");
  const offer=coin && market ? buildCryptoOffer(amount,market.fx,coin):null;
  if (method==="crypto" ? !offer : !isActiveQrisConfigured()) throw Error("wallet_method_unavailable");
  const code=generateOrderCode();
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,sales_channel,order_kind,locale,telegram_user_id,
        telegram_chat_id,expires_at,telegram_invoice_sent_at,telegram_order_notified_at,telegram_paid_notified_at,telegram_paid_admin_notified_at,
        supplier_purchase_disabled,buyer_access_version,buyer_access_format)
         VALUES (?,'Wallet AXVARA','','[]',?,?,'telegram','wallet_topup',?,?,?,datetime('now',?),datetime('now'),datetime('now'),datetime('now'),datetime('now'),1,1,'pin6')`)
         .bind(code,amount,method==="crypto"?"nowpayments:usdtbsc":"qris",locale==="en"?"en":"id",tg.id,tg.id,`+${method==="crypto"?NOWPAYMENTS_ORDER_TTL_MS/60_000:QRIS_ORDER_WINDOW_MINUTES} minutes`),
      d1.prepare(`INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent) VALUES(?,?,?,?,?)`).bind(code,owner.id,amount,method,intent),
    ]);
  } catch (err) {
    const winner=await currentBill(db,tg,intent);
    if(winner) return winner;
    throw err;
  }
  // Never send a new provider POST on replay or after an ambiguous response.
  let createFailed = false;
  try {
    if (method==="qris") await createActiveQrisInvoice(code,amount);
    else if (offer) await createNowpaymentsInvoice(code,amount,offer.pay_currency,{payNetwork:offer.network,priceCurrency:"usd",feePayer:"merchant",fixedRate:false,
      expectedUsd:{cents:offer.usd.cents,priceText:offer.amount_text,surchargeBps:offer.surcharge_bps,surchargeCents:String(offer.surcharge_cents),
        totalCents:String(offer.total_cents),rateText:offer.usd.rate_text,rateNum:offer.usd.rate_num,rateDen:offer.usd.rate_den,
        effectiveAt:offer.usd.effective_at,idrSubtotal:amount,payCurrency:offer.pay_currency,network:offer.network}});
  } catch { createFailed = true; }
  if (createFailed) {
    // Only auto-cancel if NO payment_transactions row was claimed (definitive pre-claim failure).
    const cancelRes = await d1.prepare(`UPDATE orders SET status='dibatalkan',payment_status='failed',updated_at=datetime('now')
      WHERE code=? AND status='pending' AND NOT EXISTS(SELECT 1 FROM payment_transactions WHERE order_code=orders.code)`).bind(code).run();
    if (Number(cancelRes.meta?.changes ?? 0) > 0) throw Error("wallet_method_unavailable");
  }
  const bill=await currentBill(db,tg,intent);
  if(!bill) throw Error("wallet_invoice_unavailable");
  return bill;
}

export async function getOrCreateWebWalletTopup(
  db: DatabaseAccess,
  buyerId: string,
  amount: number,
  method: TopupMethod,
  intent: string,
  locale: "id" | "en" = "id",
) {
  const d1 = requireBuyerDb(db, buyerId);
  assertPaymentsAvailable();
  if (!TOPUP_AMOUNTS.includes(amount) || !["qris", "crypto"].includes(method) || !/^[a-f0-9]{16}$/.test(intent)) {
    throw Error("wallet_invalid_topup");
  }
  const walletAccountId = await ensureBuyerWalletAccount(db, buyerId);
  await retireStaleTopups(d1, "buyer_user_id", buyerId);
  const existing = await currentWebBill(db, buyerId, intent);
  if (existing) return existing;
  if (getD1() !== d1) throw Error("wallet_provider_binding_mismatch");
  const market = method === "crypto" && isNowpaymentsConfigured() ? await getCryptoMarketSnapshot(d1) : null;
  const coin = market?.coins.find((c) => c.ticker === "usdtbsc");
  const offer = coin && market ? buildCryptoOffer(amount, market.fx, coin) : null;
  if (method === "crypto" ? !offer : !isActiveQrisConfigured()) throw Error("wallet_method_unavailable");
  const code = generateOrderCode();
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,sales_channel,order_kind,locale,buyer_user_id,
        expires_at,telegram_invoice_sent_at,telegram_order_notified_at,telegram_paid_notified_at,telegram_paid_admin_notified_at,
        supplier_purchase_disabled,buyer_access_version,buyer_access_format)
         VALUES (?,'Wallet AXVARA','','[]',?,?,'web','wallet_topup',?,?,datetime('now',?),datetime('now'),datetime('now'),datetime('now'),datetime('now'),1,1,'pin6')`)
         .bind(code, amount, method === "crypto" ? "nowpayments:usdtbsc" : "qris", locale === "en" ? "en" : "id", buyerId, `+${method === "crypto" ? NOWPAYMENTS_ORDER_TTL_MS / 60_000 : QRIS_ORDER_WINDOW_MINUTES} minutes`),
      d1.prepare(`INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent) VALUES(?,?,?,?,?)`)
         .bind(code, walletAccountId, amount, method, intent),
    ]);
  } catch (err) {
    const winner = await currentWebBill(db, buyerId, intent);
    if (winner) return winner;
    throw err;
  }
  let createFailed = false;
  try {
    if (method === "qris") await createActiveQrisInvoice(code, amount);
    else if (offer) await createNowpaymentsInvoice(code, amount, offer.pay_currency, {
      payNetwork: offer.network,
      priceCurrency: "usd",
      feePayer: "merchant",
      fixedRate: false,
      expectedUsd: {
        cents: offer.usd.cents,
        priceText: offer.amount_text,
        surchargeBps: offer.surcharge_bps,
        surchargeCents: String(offer.surcharge_cents),
        totalCents: String(offer.total_cents),
        rateText: offer.usd.rate_text,
        rateNum: offer.usd.rate_num,
        rateDen: offer.usd.rate_den,
        effectiveAt: offer.usd.effective_at,
        idrSubtotal: amount,
        payCurrency: offer.pay_currency,
        network: offer.network,
      },
    });
  } catch { createFailed = true; }
  if (createFailed) {
    const cancelRes = await d1.prepare(`UPDATE orders SET status='dibatalkan',payment_status='failed',updated_at=datetime('now')
      WHERE code=? AND status='pending' AND NOT EXISTS(SELECT 1 FROM payment_transactions WHERE order_code=orders.code)`).bind(code).run();
    if (Number(cancelRes.meta?.changes ?? 0) > 0) throw Error("wallet_method_unavailable");
  }
  const bill = await currentWebBill(db, buyerId, intent);
  if (!bill) throw Error("wallet_invoice_unavailable");
  return bill;
}
