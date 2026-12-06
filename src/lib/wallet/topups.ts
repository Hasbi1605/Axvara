import { getD1 } from "@/lib/db/client";
import type { DatabaseAccess } from "@/lib/db-access";
import { generateOrderCode } from "@/lib/security";
import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { activeBuyerSqlCondition } from "@/lib/buyer-account/store";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import { assertPaymentsAvailable } from "@/lib/payment-maintenance";
import { createActiveQrisInvoice, isActiveQrisConfigured, QRIS_ORDER_WINDOW_MINUTES } from "@/lib/payments/qris";
import {
  binancePayRecipientId,
  binancePayRecipientName,
  isBinancePayConfigured,
  isNowpaymentsConfigured,
  isSekalipayGatewayConfigured,
} from "@/lib/payments/rails";
import { buildCryptoCatalog, buildCryptoOffer } from "@/lib/payments/crypto-preflight";
import { getCryptoAsset } from "@/lib/payments/crypto-assets";
import { BINANCE_PAY_ORDER_TTL_MS, BINANCE_PAY_QR_IMAGE, buildBinancePayOffer } from "@/lib/payments/binance-pay-pricing";
import { getCryptoMarketSnapshot } from "@/lib/payments/market-snapshot";
import { createNowpaymentsInvoice, NOWPAYMENTS_ORDER_TTL_MS } from "@/lib/payments/nowpayments";
import { createBinancePayInvoice, verifyBinancePayByOrderId, type BinancePayVerifyResult } from "@/lib/payments/binance-pay";
import {
  confirmGatewayFee,
  confirmGatewayInvoiceAbsent,
  createSekalipayGatewayInvoice,
  gatewayDisplayName,
  listSekalipayMethods,
  markGatewayInvoiceCreateRejected,
} from "@/lib/payments/sekalipay-gateway";
import {
  buildMethodCatalog,
  type MethodCatalogOption,
} from "@/lib/payments/method-options";
import { cancelGuardForBinancePayRow, cancelGuardForNowpaymentsRow } from "@/lib/payments/payment-view";
import { SITE } from "@/lib/site";
import { ensureBuyerWalletAccount, type TelegramPrincipal } from "./link";

export const TOPUP_AMOUNTS = [10_000, 25_000, 50_000, 100_000, 250_000, 500_000];
export const WEB_TOPUP_PRESETS = [10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];
export const TOPUP_MIN_AMOUNT = 10_000;
export const TOPUP_MAX_AMOUNT = 10_000_000;
export const TOPUP_STEP_AMOUNT = 1_000;
export const SEKALIPAY_TOPUP_TTL_MINUTES = 30;

export function isValidWebTopupAmount(amount: number): boolean {
  return (
    Number.isSafeInteger(amount) &&
    amount >= TOPUP_MIN_AMOUNT &&
    amount <= TOPUP_MAX_AMOUNT &&
    amount % TOPUP_STEP_AMOUNT === 0
  );
}

export const TOPUP_CRYPTO_METHODS = [
  "nowpayments:usdtbsc",
  "nowpayments:usdtmatic",
  "nowpayments:usdttrc20",
  "nowpayments:usdtton",
] as const;
export type TopupCryptoMethod = (typeof TOPUP_CRYPTO_METHODS)[number];
export type TopupGatewayMethod = `sekalipay_gateway:${string}`;
export type TopupMethod = "qris" | "crypto" | "binance_pay" | TopupCryptoMethod | TopupGatewayMethod;
export type TopupBill = {
  code: string;
  amount: number;
  method: "qris" | "crypto" | "gateway";
  payment_method?: string | null;
  status: string;
  payment_status: string;
  expires_at: string;
  payable_amount: number | null;
  tx_status: string | null;
  pay_currency: string | null;
  pay_network: string | null;
  network_label?: string | null;
  pay_address: string | null;
  pay_amount_text: string | null;
  price_amount_text?: string | null;
  unique_code?: number | null;
  recipient_id?: string | null;
  recipient_name?: string | null;
  qr_image_url?: string | null;
  qris_url: string | null;
  qris_payload?: string | null;
  gateway_channel?: string | null;
  gateway_label?: string | null;
  gateway_fee?: number | null;
  gateway_estimated_fee?: number | null;
  fee_consent_required?: boolean;
  gateway_virtual_account?: string | null;
  gateway_checkout_url?: string | null;
  direct_url?: string | null;
  expired: number;
  last_error: string | null;
  provider: string | null;
};

type RawTopupBill = TopupBill & {
  gateway_fee_consent_required?: number | null;
  gateway_fee_consented_at?: string | null;
};

export type RecentWalletTopupStatus = "lunas" | "pending" | "manual_review" | "dibatalkan" | "kadaluarsa";
export type RecentWalletTopup = {
  code: string;
  amount: number;
  payable_amount: number | null;
  pay_amount_text: string | null;
  pay_currency: string | null;
  method: "qris" | "crypto" | "gateway";
  payment_method: string;
  provider: string | null;
  method_label: string;
  status: RecentWalletTopupStatus;
  created_at: string;
  paid_at: string | null;
  expires_at: string;
};

export type TopupCryptoOption = {
  id: TopupCryptoMethod;
  ticker: string;
  symbol: string;
  network: string;
  network_label: string;
  logo: string;
  available: boolean;
  amount_text: string | null;
  min_total_text: string | null;
  min_idr_subtotal: number | null;
  unavailable_reason: "below_min" | null;
};

export type TopupBinancePayOption = {
  id: "binance_pay";
  label: "Binance Pay";
  amount_text: string;
  base_cents: number;
  surcharge_cents: number;
  total_cents: number;
};

export type TopupOptionsSummary = {
  qris: boolean;
  crypto: boolean;
  binance_pay: boolean;
  binance_pay_offer: TopupBinancePayOption | null;
  crypto_options: TopupCryptoOption[];
};

type ParsedTopupMethod =
  | { kind: "qris"; dbMethod: "qris"; orderMethod: "qris" }
  | { kind: "binance_pay"; dbMethod: "crypto"; orderMethod: "binance_pay" }
  | { kind: "crypto"; dbMethod: "crypto"; orderMethod: TopupCryptoMethod; ticker: string }
  | { kind: "gateway"; dbMethod: "gateway"; orderMethod: TopupGatewayMethod; channel: string };

export function parseTopupMethod(raw: string): ParsedTopupMethod | null {
  const trimmed = String(raw || "").trim();
  const clean = trimmed.toLowerCase();
  if (clean === "qris") return { kind: "qris", dbMethod: "qris", orderMethod: "qris" };
  if (clean === "binance_pay") return { kind: "binance_pay", dbMethod: "crypto", orderMethod: "binance_pay" };
  if (clean === "crypto") return { kind: "crypto", dbMethod: "crypto", orderMethod: "nowpayments:usdtbsc", ticker: "usdtbsc" };
  if ((TOPUP_CRYPTO_METHODS as readonly string[]).includes(clean)) {
    const ticker = clean.slice("nowpayments:".length);
    return { kind: "crypto", dbMethod: "crypto", orderMethod: clean as TopupCryptoMethod, ticker };
  }
  if (clean.startsWith("sekalipay_gateway:")) {
    const channel = trimmed.slice("sekalipay_gateway:".length).trim();
    if (!channel || !/^[A-Za-z0-9_-]{1,64}$/.test(channel) || /qris/i.test(channel) || /^SHOPEEPAY_REALTIME$/i.test(channel)) {
      return null;
    }
    return { kind: "gateway", dbMethod: "gateway", orderMethod: `sekalipay_gateway:${channel}`, channel };
  }
  return null;
}

function enrichTopupBill(raw: RawTopupBill | null): TopupBill | null {
  if (!raw) return null;
  const { gateway_fee_consent_required, gateway_fee_consented_at, ...bill } = raw;
  if (bill.provider === "binance_pay") {
    const live = bill.status === "pending" && !bill.expired && bill.payment_status !== "paid" && !bill.last_error;
    return {
      ...bill,
      network_label: "Binance Pay (USDT)",
      recipient_id: live ? binancePayRecipientId() : null,
      recipient_name: binancePayRecipientName(),
      qr_image_url: live ? BINANCE_PAY_QR_IMAGE : null,
      gateway_virtual_account: null,
      gateway_checkout_url: null,
      direct_url: null,
      fee_consent_required: false,
    };
  }
  if (bill.provider === "nowpayments") {
    const asset = getCryptoAsset(bill.pay_currency);
    return {
      ...bill,
      network_label: asset?.networkLabel ?? (bill.pay_network ? bill.pay_network.toUpperCase() : "BNB Smart Chain"),
      gateway_virtual_account: null,
      gateway_checkout_url: null,
      direct_url: null,
      fee_consent_required: false,
    };
  }
  if (bill.provider === "sekalipay_gateway") {
    const live = bill.status === "pending" && !bill.expired && bill.payment_status !== "paid" && !bill.last_error;
    const feeConsentRequired = Number(gateway_fee_consent_required) === 1 && !gateway_fee_consented_at;
    const canShowPay = live && !feeConsentRequired && bill.tx_status === "pending";
    const channel = String(bill.gateway_channel ?? "");
    const label = gatewayDisplayName(channel, String(bill.gateway_label ?? channel));
    return {
      ...bill,
      gateway_label: label || bill.gateway_label || channel || "Gateway",
      fee_consent_required: feeConsentRequired,
      gateway_virtual_account: canShowPay ? (bill.gateway_virtual_account ?? null) : null,
      gateway_checkout_url: canShowPay ? (bill.gateway_checkout_url ?? null) : null,
      direct_url: canShowPay ? (bill.direct_url ?? null) : null,
    };
  }
  return {
    ...bill,
    gateway_virtual_account: null,
    gateway_checkout_url: null,
    direct_url: null,
    fee_consent_required: false,
  };
}

export async function listWebTopupPaymentCatalog(db: DatabaseAccess, amount: number): Promise<MethodCatalogOption[]> {
  if (!db.d1 || !Number.isSafeInteger(amount) || amount < TOPUP_MIN_AMOUNT || amount > TOPUP_MAX_AMOUNT) {
    return [];
  }
  let catalog: MethodCatalogOption[] = [];
  if (getD1() === db.d1) {
    try {
      catalog = await buildMethodCatalog(amount, true);
    } catch {
      catalog = [];
    }
  }
  const hasQris = catalog.some((opt) => opt.kind === "qris");
  if (!hasQris && isActiveQrisConfigured()) {
    catalog = [
      {
        id: "qris",
        kind: "qris",
        label: "QRIS",
        sublabel: null,
        account_number: "",
        account_name: "",
        qris_url: null,
        currency: "IDR",
        available: true,
      },
      ...catalog,
    ];
  }
  // If getD1() !== db.d1 (isolated unit fixture), fallback to crypto + binance options directly on db.d1.
  if (getD1() !== db.d1) {
    const needNow = isNowpaymentsConfigured();
    const needBinance = isBinancePayConfigured();
    if (needNow || needBinance) {
      try {
        const market = await getCryptoMarketSnapshot(db.d1);
        if (needBinance) {
          const bp = buildBinancePayOffer(amount, market.fx);
          if (bp) catalog.push({ ...bp, account_number: "" });
        }
        if (needNow) {
          for (const entry of buildCryptoCatalog(amount, market.fx, market.coins)) {
            catalog.push({ ...entry, account_number: "" });
          }
        }
      } catch {
        // Isolate crypto fallback failure from QRIS/gateway.
      }
    }
  }
  return catalog;
}

export async function listWalletTopupOptions(db: DatabaseAccess, amount: number): Promise<TopupOptionsSummary> {
  const qris = isActiveQrisConfigured();
  const needNow = isNowpaymentsConfigured();
  const needBinance = isBinancePayConfigured();
  let binanceOffer: TopupBinancePayOption | null = null;
  let cryptoOptions: TopupCryptoOption[] = [];
  if ((needNow || needBinance) && db.d1 && Number.isSafeInteger(amount) && amount > 0) {
    try {
      const market = await getCryptoMarketSnapshot(db.d1);
      if (needBinance) {
        const bp = buildBinancePayOffer(amount, market.fx);
        if (bp) {
          binanceOffer = {
            id: "binance_pay",
            label: "Binance Pay",
            amount_text: bp.amount_text,
            base_cents: bp.base_cents,
            surcharge_cents: bp.surcharge_cents,
            total_cents: bp.total_cents,
          };
        }
      }
      if (needNow) {
        const catalog = buildCryptoCatalog(amount, market.fx, market.coins);
        cryptoOptions = catalog.flatMap((entry): TopupCryptoOption[] => {
          if (!(TOPUP_CRYPTO_METHODS as readonly string[]).includes(entry.id)) return [];
          const asset = getCryptoAsset(entry.pay_currency);
          return [{
            id: entry.id as TopupCryptoMethod,
            ticker: entry.pay_currency,
            symbol: asset?.symbol ?? "USDT",
            network: entry.network,
            network_label: asset?.networkLabel ?? entry.network.toUpperCase(),
            logo: asset?.logo ?? `/payments/coins/${entry.pay_currency}.svg`,
            available: entry.available,
            amount_text: entry.available ? entry.amount_text : null,
            min_total_text: !entry.available ? `${Math.floor(entry.min_total_cents / 100)}.${String(entry.min_total_cents % 100).padStart(2, "0")}` : null,
            min_idr_subtotal: !entry.available ? entry.min_idr_subtotal : null,
            unavailable_reason: !entry.available ? entry.unavailable_reason : null,
          }];
        });
      }
    } catch {
      binanceOffer = null;
      cryptoOptions = [];
    }
  }
  return {
    qris,
    crypto: needNow && cryptoOptions.some((c) => c.available),
    binance_pay: needBinance && binanceOffer !== null,
    binance_pay_offer: binanceOffer,
    crypto_options: cryptoOptions,
  };
}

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
  // 2) Orders whose provider TX is clearly expired (not manual_review and not binance_pay with claimed transfer) or terminally failed.
  await d1.prepare(`UPDATE payment_transactions SET status='expired',updated_at=datetime('now')
    WHERE status='pending' AND julianday(expires_at)<=julianday('now')
      AND COALESCE(last_error,'') NOT LIKE '%manual_review%'
      AND NOT (provider='binance_pay' AND (provider_payment_id IS NOT NULL OR COALESCE(last_error,'')!=''))
      AND NOT (provider='sekalipay_gateway' AND (COALESCE(last_error,'')!='' OR LOWER(COALESCE(provider_status_text,'')) IN ('paid','completed')))
      AND order_code IN (SELECT code FROM orders WHERE ${ownerCol}=? AND order_kind='wallet_topup' AND status='pending')`).bind(ownerId).run();
  await d1.prepare(`UPDATE orders SET status='kadaluarsa',payment_status='expired',updated_at=datetime('now')
    WHERE ${ownerCol}=? AND order_kind='wallet_topup' AND status='pending'
      AND EXISTS(SELECT 1 FROM payment_transactions pt WHERE pt.order_code=orders.code
        AND COALESCE(pt.last_error,'') NOT LIKE '%manual_review%'
        AND NOT (pt.provider='binance_pay' AND (pt.provider_payment_id IS NOT NULL OR COALESCE(pt.last_error,'')!=''))
        AND NOT (pt.provider='sekalipay_gateway' AND (COALESCE(pt.last_error,'')!='' OR LOWER(COALESCE(pt.provider_status_text,'')) IN ('paid','completed')))
        AND (pt.status='expired' OR (pt.status='failed' AND COALESCE(pt.provider_payment_id,'')='')))`).bind(ownerId).run();
}

async function currentBill(db: DatabaseAccess,tg: TelegramPrincipal,intent?: string,code?:string) {
  const d1=requirePrivate(db,tg);
  const row = await d1.prepare(`SELECT o.code,w.amount,w.method,o.payment_method,o.status,o.payment_status,p.payable_amount,p.pay_amount_text,p.price_amount_text,p.unique_code,p.pay_network,
    p.pay_address,p.pay_currency,p.qris_url,p.qris_payload,p.status tx_status,p.last_error,p.provider,
    p.gateway_channel,p.gateway_label,p.gateway_fee,p.gateway_estimated_fee,p.gateway_fee_consent_required,p.gateway_fee_consented_at,
    p.gateway_virtual_account,p.gateway_checkout_url,p.direct_url,
    CASE WHEN p.expires_at IS NOT NULL AND julianday(p.expires_at)<julianday(o.expires_at) THEN p.expires_at ELSE o.expires_at END expires_at,
    (julianday(o.expires_at)<=julianday('now') OR julianday(COALESCE(p.expires_at,o.expires_at))<=julianday('now')) expired
    FROM wallet_accounts a
    JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
    JOIN wallet_topups w ON w.wallet_account_id=a.id
    JOIN orders o ON o.code=w.order_code
    LEFT JOIN payment_transactions p ON p.order_code=o.code
    WHERE a.telegram_user_id=?
    AND ${code ? 'o.code=?' : `(w.intent=? OR o.status='pending') ORDER BY (w.intent IS ?) DESC,o.id DESC`} LIMIT 1`)
    .bind(tg.id,...(code ? [code] : [intent??null,intent??null])).first() as RawTopupBill|null;
  return enrichTopupBill(row);
}

async function currentWebBill(db: DatabaseAccess, buyerId: string, intent?: string, code?: string) {
  const d1 = requireBuyerDb(db, buyerId);
  const row = await d1.prepare(`SELECT o.code,w.amount,w.method,o.payment_method,o.status,o.payment_status,p.payable_amount,p.pay_amount_text,p.price_amount_text,p.unique_code,p.pay_network,
    p.pay_address,p.pay_currency,p.qris_url,p.qris_payload,p.status tx_status,p.last_error,p.provider,
    p.gateway_channel,p.gateway_label,p.gateway_fee,p.gateway_estimated_fee,p.gateway_fee_consent_required,p.gateway_fee_consented_at,
    p.gateway_virtual_account,p.gateway_checkout_url,p.direct_url,
    CASE WHEN p.expires_at IS NOT NULL AND julianday(p.expires_at)<julianday(o.expires_at) THEN p.expires_at ELSE o.expires_at END expires_at,
    (julianday(o.expires_at)<=julianday('now') OR julianday(COALESCE(p.expires_at,o.expires_at))<=julianday('now')) expired
    FROM wallet_accounts a
    JOIN buyer_users b ON b.id=a.buyer_id AND b.deleted_at IS NULL
    JOIN wallet_topups w ON w.wallet_account_id=a.id
    JOIN orders o ON o.code=w.order_code
    LEFT JOIN payment_transactions p ON p.order_code=o.code
    WHERE a.buyer_id=?
    AND ${code ? 'o.code=?' : `(w.intent=? OR o.status='pending') ORDER BY (w.intent IS ?) DESC,o.id DESC`} LIMIT 1`)
    .bind(buyerId, ...(code ? [code] : [intent ?? null, intent ?? null])).first() as RawTopupBill | null;
  return enrichTopupBill(row);
}

function resolveRecentMethodLabel(row: {
  method: string;
  payment_method: string;
  provider: string | null;
  gateway_channel: string | null;
  gateway_label: string | null;
  pay_currency: string | null;
  pay_network: string | null;
}): string {
  const pm = String(row.payment_method ?? "").trim();
  const pmLower = pm.toLowerCase();
  if (row.provider === "sekalipay_gateway" || pmLower.startsWith("sekalipay_gateway:")) {
    const channel = row.gateway_channel || pm.slice("sekalipay_gateway:".length);
    return gatewayDisplayName(channel, row.gateway_label || channel) || "Gateway";
  }
  if (row.provider === "binance_pay" || pmLower === "binance_pay") {
    return "Binance Pay · USDT";
  }
  if (row.method === "crypto" || pmLower.startsWith("nowpayments:")) {
    const ticker = row.pay_currency || (pmLower.startsWith("nowpayments:") ? pmLower.slice("nowpayments:".length) : "");
    const asset = getCryptoAsset(ticker);
    if (asset) return `${asset.symbol} · ${asset.networkLabel}`;
    if (row.pay_network) return `USDT · ${row.pay_network.toUpperCase()}`;
    return "Crypto · USDT";
  }
  return "QRIS";
}

export async function listRecentWebWalletTopups(
  db: DatabaseAccess,
  buyerId: string,
  limit = 15,
): Promise<RecentWalletTopup[]> {
  const d1 = requireBuyerDb(db, buyerId);
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 30);
  const { results } = await d1
    .prepare(
      `SELECT o.code, w.amount, w.method, o.payment_method, o.status, o.payment_status,
              o.created_at, o.paid_at,
              CASE WHEN p.expires_at IS NOT NULL AND julianday(p.expires_at) < julianday(o.expires_at) THEN p.expires_at ELSE o.expires_at END AS expires_at,
              (julianday(o.expires_at) <= julianday('now') OR julianday(COALESCE(p.expires_at, o.expires_at)) <= julianday('now')) AS expired,
              p.payable_amount, p.pay_amount_text, p.pay_currency, p.pay_network, p.provider,
              p.gateway_channel, p.gateway_label, p.last_error
         FROM wallet_accounts a
         JOIN buyer_users b ON b.id = a.buyer_id AND b.deleted_at IS NULL
         JOIN wallet_topups w ON w.wallet_account_id = a.id
         JOIN orders o ON o.code = w.order_code
         LEFT JOIN payment_transactions p ON p.order_code = o.code
        WHERE a.buyer_id = ?
        ORDER BY o.id DESC
        LIMIT ?`,
    )
    .bind(buyerId, safeLimit)
    .all();

  const rows = (results ?? []) as Array<{
    code: string;
    amount: number;
    method: "qris" | "crypto" | "gateway";
    payment_method: string;
    status: string;
    payment_status: string;
    created_at: string;
    paid_at: string | null;
    expires_at: string;
    expired: number;
    payable_amount: number | null;
    pay_amount_text: string | null;
    pay_currency: string | null;
    pay_network: string | null;
    provider: string | null;
    gateway_channel: string | null;
    gateway_label: string | null;
    last_error: string | null;
  }>;

  return rows.map((r) => {
    const hasReviewError = /manual_review|partial|underpaid|late|unknown|race/i.test(String(r.last_error ?? ""));
    let derivedStatus: RecentWalletTopupStatus;
    if (r.payment_status === "paid" || r.status === "lunas") {
      derivedStatus = "lunas";
    } else if (hasReviewError) {
      derivedStatus = "manual_review";
    } else if (r.status === "dibatalkan") {
      derivedStatus = "dibatalkan";
    } else if (r.status === "kadaluarsa" || r.payment_status === "expired" || Boolean(r.expired)) {
      derivedStatus = "kadaluarsa";
    } else {
      derivedStatus = "pending";
    }
    return {
      code: String(r.code),
      amount: Number(r.amount),
      payable_amount: r.payable_amount == null ? null : Number(r.payable_amount),
      pay_amount_text: r.pay_amount_text ?? null,
      pay_currency: r.pay_currency ?? null,
      method: r.method,
      payment_method: String(r.payment_method ?? r.method),
      provider: r.provider ?? null,
      method_label: resolveRecentMethodLabel(r),
      status: derivedStatus,
      created_at: String(r.created_at),
      paid_at: r.paid_at ?? null,
      expires_at: String(r.expires_at ?? ""),
    };
  });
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
  return bill && bill.status === "pending" && !bill.expired
    ? bill
    : bill?.expired && !bill.tx_status
      ? null
      : bill?.status === "pending"
        ? bill
        : null;
}

async function reconcileSavedTopup(db: DatabaseAccess, bill: TopupBill, wakeSource: "telegram_check" | "web_check") {
  const d1 = db.d1;
  if (!d1 || bill.status !== "pending" || bill.expired || !bill.tx_status) return;
  const code = bill.code;
  if (bill.provider === "klikqris") {
    const { claimKlikQrisPollReconcile, createKlikQrisInvoice, reconcileKlikQrisPayment } = await import("@/lib/payments/klikqris");
    if (bill.tx_status === "initializing") {
      const claim = await d1.prepare(`UPDATE payment_transactions SET last_checked_at=datetime('now') WHERE order_code=?
        AND provider='klikqris' AND status='initializing' AND (last_checked_at IS NULL OR julianday(last_checked_at)<=julianday('now','-10 seconds'))`)
        .bind(code).run();
      if (claim.meta.changes) await createKlikQrisInvoice(code, bill.amount); // stored initializing claim → GET only
    } else if (await claimKlikQrisPollReconcile(code)) await reconcileKlikQrisPayment(code);
  } else if (bill.provider === "nowpayments") {
    const { claimNowpaymentsPollReconcile, reconcileNowpaymentsPayment } = await import("@/lib/payments/nowpayments");
    if (await claimNowpaymentsPollReconcile(code)) await reconcileNowpaymentsPayment(code);
  } else if (bill.provider === "binance_pay") {
    const { claimBinancePayPollReconcile, reconcileBinancePayOrder } = await import("@/lib/payments/binance-pay");
    if (await claimBinancePayPollReconcile(code)) await reconcileBinancePayOrder(code);
  } else if (bill.provider === "sekalipay_gateway") {
    const { claimSekalipayGatewayPoll } = await import("@/lib/payments/payment-view");
    const { reconcileSekalipayGatewayPayment } = await import("@/lib/payments/sekalipay-gateway");
    if (await claimSekalipayGatewayPoll(code, false, db)) {
      await reconcileSekalipayGatewayPayment(code, db).catch(() => undefined);
    }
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
  await reconcileSavedTopup(db, bill, "telegram_check");
  return currentBill(db,tg,undefined,code);
}

export async function refreshWebWalletTopup(db: DatabaseAccess, buyerId: string, code: string) {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentWebBill(db, buyerId, undefined, code);
  if (!bill || bill.status !== "pending" || bill.expired || !bill.tx_status) return bill;
  await reconcileSavedTopup(db, bill, "web_check");
  return currentWebBill(db, buyerId, undefined, code);
}

export async function confirmWebWalletTopupGatewayFee(
  db: DatabaseAccess,
  buyerId: string,
  code: string,
  expectedFinalTotal: number,
): Promise<{ ok: boolean; bill: TopupBill | null }> {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentWebBill(db, buyerId, undefined, code);
  if (!bill || bill.provider !== "sekalipay_gateway" || bill.status !== "pending" || bill.expired) {
    return { ok: false, bill };
  }
  const confirmed = await confirmGatewayFee(code, expectedFinalTotal);
  const updated = await currentWebBill(db, buyerId, undefined, code);
  return { ok: confirmed, bill: updated };
}

export async function verifyWebWalletTopupBinanceOrderId(
  db: DatabaseAccess,
  buyerId: string,
  code: string,
  binanceOrderId: string,
): Promise<{ result: BinancePayVerifyResult; bill: TopupBill | null }> {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentWebBill(db, buyerId, undefined, code);
  if (!bill || bill.provider !== "binance_pay") {
    return { result: { ok: false, status: "order_not_found" }, bill: null };
  }
  const result = await verifyBinancePayByOrderId(code, binanceOrderId);
  const updated = await currentWebBill(db, buyerId, undefined, code);
  return { result, bill: updated };
}

export async function verifyTelegramWalletTopupBinanceOrderId(
  db: DatabaseAccess,
  tg: TelegramPrincipal,
  code: string,
  binanceOrderId: string,
): Promise<{ result: BinancePayVerifyResult; bill: TopupBill | null }> {
  const d1 = requirePrivate(db, tg);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code) || d1 !== getD1()) throw Error("wallet_invoice_unavailable");
  const bill = await currentBill(db, tg, undefined, code);
  if (!bill || bill.provider !== "binance_pay") {
    return { result: { ok: false, status: "order_not_found" }, bill: null };
  }
  const result = await verifyBinancePayByOrderId(code, binanceOrderId);
  const updated = await currentBill(db, tg, undefined, code);
  return { result, bill: updated };
}

export async function cancelWebWalletTopup(db: DatabaseAccess, buyerId: string, code: string): Promise<boolean> {
  const d1 = requireBuyerDb(db, buyerId);
  if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(code)) return false;
  const row = await d1
    .prepare(
      `SELECT o.code, o.status, o.payment_status, p.provider, p.status AS tx_status,
              p.last_error, p.paid_at, p.provider_status_text, p.actually_paid_text, p.pay_amount_text, p.provider_payment_id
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
  if (String(row.provider ?? "") === "binance_pay") {
    const guard = cancelGuardForBinancePayRow({
      provider: row.provider,
      provider_payment_id: row.provider_payment_id,
      last_error: row.last_error,
      paid_at: row.paid_at,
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
             SELECT 1 FROM payment_transactions pt
             WHERE pt.order_code=? AND (
               pt.status='paid'
               OR pt.paid_at IS NOT NULL
               OR COALESCE(pt.last_error,'') LIKE '%manual_review%'
               OR (pt.provider='nowpayments' AND (
                 LOWER(COALESCE(pt.provider_status_text,'')) NOT IN ('','waiting','expired')
                 OR COALESCE(pt.last_error,'') != ''
                 OR trim(COALESCE(pt.actually_paid_text,''),'0. ') != ''
               ))
               OR (pt.provider='binance_pay' AND (
                 pt.provider_payment_id IS NOT NULL
                 OR COALESCE(pt.last_error,'') != ''
               ))
               OR (pt.provider='sekalipay_gateway' AND (
                 COALESCE(pt.last_error,'') != ''
                 OR LOWER(COALESCE(pt.provider_status_text,'')) IN ('paid','completed')
               ))
             )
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
  const parsedMethod = parseTopupMethod(method);
  // Telegram bot intentionally stays on preset amounts + QRIS/Crypto/Binance Pay only (never Sekalipay gateway).
  if (!TOPUP_AMOUNTS.includes(amount) || !parsedMethod || parsedMethod.kind === "gateway" || !/^[a-f0-9]{16}$/.test(intent)) throw Error("wallet_invalid_topup");
  const owner=await d1.prepare(`SELECT a.id FROM wallet_accounts a JOIN buyer_users b ON b.id=a.buyer_id AND ${activeBuyerSqlCondition("b")} WHERE a.telegram_user_id=?`).bind(tg.id).first() as {id:string}|null;
  if (!owner) throw Error("wallet_not_linked");
  await retireStaleTopups(d1, "telegram_user_id", tg.id);
  const existing=await currentBill(db,tg,intent);
  if(existing) return existing;
  if (getD1()!==d1) throw Error("wallet_provider_binding_mismatch"); // adapters use request-local binding
  const market = (parsedMethod.kind === "crypto" && isNowpaymentsConfigured()) || (parsedMethod.kind === "binance_pay" && isBinancePayConfigured())
    ? await getCryptoMarketSnapshot(d1)
    : null;
  const coin = parsedMethod.kind === "crypto" ? market?.coins.find((c) => c.ticker === parsedMethod.ticker) : null;
  const offer = parsedMethod.kind === "crypto" && coin && market ? buildCryptoOffer(amount, market.fx, coin) : null;
  const binanceOffer = parsedMethod.kind === "binance_pay" && market ? buildBinancePayOffer(amount, market.fx) : null;
  if (
    (parsedMethod.kind === "qris" && !isActiveQrisConfigured()) ||
    (parsedMethod.kind === "crypto" && !offer) ||
    (parsedMethod.kind === "binance_pay" && !binanceOffer)
  ) {
    throw Error("wallet_method_unavailable");
  }
  const ttlMinutes = parsedMethod.kind === "crypto"
    ? NOWPAYMENTS_ORDER_TTL_MS / 60_000
    : parsedMethod.kind === "binance_pay"
      ? BINANCE_PAY_ORDER_TTL_MS / 60_000
      : QRIS_ORDER_WINDOW_MINUTES;
  const code=generateOrderCode();
  try {
    await d1.batch([
      d1.prepare(`INSERT INTO orders(code,customer_name,customer_wa,items,subtotal,payment_method,sales_channel,order_kind,locale,telegram_user_id,
        telegram_chat_id,expires_at,telegram_invoice_sent_at,telegram_order_notified_at,telegram_paid_notified_at,telegram_paid_admin_notified_at,
        supplier_purchase_disabled,buyer_access_version,buyer_access_format)
         VALUES (?,'Wallet AXVARA','','[]',?,?,'telegram','wallet_topup',?,?,?,datetime('now',?),datetime('now'),datetime('now'),datetime('now'),datetime('now'),1,1,'pin6')`)
         .bind(code,amount,parsedMethod.orderMethod,locale==="en"?"en":"id",tg.id,tg.id,`+${ttlMinutes} minutes`),
      d1.prepare(`INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent) VALUES(?,?,?,?,?)`).bind(code,owner.id,amount,parsedMethod.dbMethod,intent),
    ]);
  } catch (err) {
    const winner=await currentBill(db,tg,intent);
    if(winner) return winner;
    throw err;
  }
  // Never send a new provider POST on replay or after an ambiguous response.
  let createFailed = false;
  try {
    if (parsedMethod.kind === "qris") await createActiveQrisInvoice(code, amount);
    else if (parsedMethod.kind === "binance_pay" && binanceOffer) {
      await createBinancePayInvoice(code, amount, {
        cents: binanceOffer.usd.cents,
        priceText: binanceOffer.amount_text,
        surchargeCents: String(binanceOffer.surcharge_cents),
        totalCents: String(binanceOffer.total_cents),
        rateText: binanceOffer.usd.rate_text,
        rateNum: binanceOffer.usd.rate_num,
        rateDen: binanceOffer.usd.rate_den,
        effectiveAt: binanceOffer.usd.effective_at,
        source: binanceOffer.usd.source,
        idrSubtotal: amount,
      });
    } else if (offer) {
      await createNowpaymentsInvoice(code,amount,offer.pay_currency,{payNetwork:offer.network,priceCurrency:"usd",feePayer:"merchant",fixedRate:false,
        expectedUsd:{cents:offer.usd.cents,priceText:offer.amount_text,surchargeBps:offer.surcharge_bps,surchargeCents:String(offer.surcharge_cents),
          totalCents:String(offer.total_cents),rateText:offer.usd.rate_text,rateNum:offer.usd.rate_num,rateDen:offer.usd.rate_den,
          effectiveAt:offer.usd.effective_at,idrSubtotal:amount,payCurrency:offer.pay_currency,network:offer.network}});
    }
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
  opts?: { phone?: string | null },
) {
  const d1 = requireBuyerDb(db, buyerId);
  assertPaymentsAvailable();
  const parsedMethod = parseTopupMethod(method);
  if (!isValidWebTopupAmount(amount) || !parsedMethod || !/^[a-f0-9]{16}$/.test(intent)) {
    throw Error("wallet_invalid_topup");
  }
  const walletAccountId = await ensureBuyerWalletAccount(db, buyerId);
  await retireStaleTopups(d1, "buyer_user_id", buyerId);
  const existing = await currentWebBill(db, buyerId, intent);
  if (existing) return existing;
  if (getD1() !== d1) throw Error("wallet_provider_binding_mismatch");

  const market =
    (parsedMethod.kind === "crypto" && isNowpaymentsConfigured()) ||
    (parsedMethod.kind === "binance_pay" && isBinancePayConfigured())
      ? await getCryptoMarketSnapshot(d1)
      : null;
  const coin = parsedMethod.kind === "crypto" ? market?.coins.find((c) => c.ticker === parsedMethod.ticker) : null;
  const offer = parsedMethod.kind === "crypto" && coin && market ? buildCryptoOffer(amount, market.fx, coin) : null;
  const binanceOffer = parsedMethod.kind === "binance_pay" && market ? buildBinancePayOffer(amount, market.fx) : null;

  let gatewayChannel: { code: string; name: string; estimatedFee: number } | null = null;
  let gatewayCustomer: { name: string; email: string; phone: string } | null = null;

  if (parsedMethod.kind === "gateway") {
    if (!isSekalipayGatewayConfigured()) throw Error("wallet_method_unavailable");
    const buyerRow = (await d1
      .prepare(`SELECT name, email, whatsapp FROM buyer_users b WHERE b.id=? AND ${activeBuyerSqlCondition("b")}`)
      .bind(buyerId)
      .first()) as { name?: string | null; email?: string | null; whatsapp?: string | null } | null;
    if (!buyerRow?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(buyerRow.email).trim())) {
      throw Error("wallet_unknown_owner");
    }
    const providedPhone = typeof opts?.phone === "string" && opts.phone.trim() ? opts.phone.trim() : "";
    const storedPhone = typeof buyerRow.whatsapp === "string" && buyerRow.whatsapp.trim() ? buyerRow.whatsapp.trim() : "";
    let resolvedPhone = "";
    if (providedPhone) {
      if (!isValidWaNumber(providedPhone)) throw Error("wallet_phone_required");
      resolvedPhone = normalizeWa(providedPhone);
    } else if (storedPhone && isValidWaNumber(storedPhone)) {
      resolvedPhone = normalizeWa(storedPhone);
    } else {
      throw Error("wallet_phone_required");
    }
    const methods = await listSekalipayMethods(amount).catch(() => []);
    const matched = methods.find((m) => m.code.toUpperCase() === parsedMethod.channel.toUpperCase());
    if (!matched) throw Error("wallet_method_unavailable");
    const cleanName = String(buyerRow.name ?? "").trim().slice(0, 100) || "Member AXVARA";
    gatewayChannel = { code: matched.code, name: matched.name, estimatedFee: matched.estimatedFee };
    gatewayCustomer = { name: cleanName, email: String(buyerRow.email).trim().slice(0, 100), phone: resolvedPhone };
  }

  if (
    (parsedMethod.kind === "qris" && !isActiveQrisConfigured()) ||
    (parsedMethod.kind === "crypto" && !offer) ||
    (parsedMethod.kind === "binance_pay" && !binanceOffer) ||
    (parsedMethod.kind === "gateway" && (!gatewayChannel || !gatewayCustomer))
  ) {
    throw Error("wallet_method_unavailable");
  }

  const orderMethod =
    parsedMethod.kind === "gateway" && gatewayChannel
      ? `sekalipay_gateway:${gatewayChannel.code}`
      : parsedMethod.orderMethod;
  const ttlMinutes =
    parsedMethod.kind === "crypto"
      ? NOWPAYMENTS_ORDER_TTL_MS / 60_000
      : parsedMethod.kind === "binance_pay"
        ? BINANCE_PAY_ORDER_TTL_MS / 60_000
        : parsedMethod.kind === "gateway"
          ? SEKALIPAY_TOPUP_TTL_MINUTES
          : QRIS_ORDER_WINDOW_MINUTES;

  const code = generateOrderCode();
  const orderCustomerName = gatewayCustomer?.name ?? "Wallet AXVARA";
  const orderCustomerWa = gatewayCustomer?.phone ?? "";
  const orderCustomerEmail = gatewayCustomer?.email ?? null;
  try {
    await d1.batch([
      d1
        .prepare(
          `INSERT INTO orders(code,customer_name,customer_wa,customer_email,items,subtotal,payment_method,sales_channel,order_kind,locale,buyer_user_id,
        expires_at,telegram_invoice_sent_at,telegram_order_notified_at,telegram_paid_notified_at,telegram_paid_admin_notified_at,
        supplier_purchase_disabled,buyer_access_version,buyer_access_format)
         VALUES (?,?,?,?,'[]',?,?,'web','wallet_topup',?,?,datetime('now',?),datetime('now'),datetime('now'),datetime('now'),datetime('now'),1,1,'pin6')`,
        )
        .bind(
          code,
          orderCustomerName,
          orderCustomerWa,
          orderCustomerEmail,
          amount,
          orderMethod,
          locale === "en" ? "en" : "id",
          buyerId,
          `+${ttlMinutes} minutes`,
        ),
      d1
        .prepare(`INSERT INTO wallet_topups(order_code,wallet_account_id,amount,method,intent) VALUES(?,?,?,?,?)`)
        .bind(code, walletAccountId, amount, parsedMethod.dbMethod, intent),
    ]);
  } catch (err) {
    const winner = await currentWebBill(db, buyerId, intent);
    if (winner) return winner;
    throw err;
  }

  let createError: unknown = null;
  try {
    if (parsedMethod.kind === "qris") {
      await createActiveQrisInvoice(code, amount);
    } else if (parsedMethod.kind === "gateway" && gatewayChannel && gatewayCustomer) {
      await createSekalipayGatewayInvoice(
        code,
        amount,
        gatewayChannel.code,
        gatewayCustomer,
        gatewayChannel.estimatedFee,
        `${SITE.webUrl}/akun/topup`,
      );
    } else if (parsedMethod.kind === "binance_pay" && binanceOffer) {
      await createBinancePayInvoice(code, amount, {
        cents: binanceOffer.usd.cents,
        priceText: binanceOffer.amount_text,
        surchargeCents: String(binanceOffer.surcharge_cents),
        totalCents: String(binanceOffer.total_cents),
        rateText: binanceOffer.usd.rate_text,
        rateNum: binanceOffer.usd.rate_num,
        rateDen: binanceOffer.usd.rate_den,
        effectiveAt: binanceOffer.usd.effective_at,
        source: binanceOffer.usd.source,
        idrSubtotal: amount,
      });
    } else if (offer) {
      await createNowpaymentsInvoice(code, amount, offer.pay_currency, {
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
    }
  } catch (err) {
    createError = err;
  }

  if (createError) {
    const errMsg = createError instanceof Error ? createError.message : String(createError);
    if (parsedMethod.kind === "gateway" && errMsg === "sekalipay_gateway_create_rejected") {
      const tx = await d1
        .prepare("SELECT id FROM payment_transactions WHERE order_code=? AND provider='sekalipay_gateway'")
        .bind(code)
        .first();
      if (tx) {
        const absence = await confirmGatewayInvoiceAbsent(code, db).catch(() => "unknown" as const);
        if (absence === "absent") {
          const marked = await markGatewayInvoiceCreateRejected(code, db).catch(() => false);
          if (marked) {
            await d1
              .prepare(
                `UPDATE orders SET status='dibatalkan',payment_status='failed',updated_at=datetime('now')
                 WHERE code=? AND status='pending'`,
              )
              .bind(code)
              .run();
            throw Error("wallet_method_unavailable");
          }
        }
      }
    }
    // Pre-claim definitive failure (no payment_transactions row created): cancel cleanly so user can switch method.
    const cancelRes = await d1
      .prepare(
        `UPDATE orders SET status='dibatalkan',payment_status='failed',updated_at=datetime('now')
         WHERE code=? AND status='pending' AND NOT EXISTS(SELECT 1 FROM payment_transactions WHERE order_code=orders.code)`,
      )
      .bind(code)
      .run();
    if (Number(cancelRes.meta?.changes ?? 0) > 0) throw Error("wallet_method_unavailable");
  }
  const bill = await currentWebBill(db, buyerId, intent);
  if (!bill) throw Error("wallet_invoice_unavailable");
  return bill;
}
