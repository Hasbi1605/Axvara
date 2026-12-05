// Adapter & rekonsiliasi Binance Pay Hybrid (USDT direct C2C/PAY).
//
// Arsitektur & keamanan:
// 1. Pembuatan tagihan (`createBinancePayInvoice`) murni lokal di D1 — mengalokasikan
//    nominal USDT unik 4 desimal (dilindungi UNIQUE INDEX `payment_transactions_active_binance_pay_amount`)
//    tanpa panggilan jaringan ke Binance, sehingga checkout instan dan bebas timeout.
// 2. Pembacaan transaksi (`fetchBinancePayTransactions`) memakai API Read-Only Binance
//    `GET /sapi/v1/pay/transactions` (HMAC-SHA256 Web Crypto). Bila proxy VPS
//    (`BINANCE_PAY_PROXY_URL`/`SEKALIPAY_PROXY_URL` + token) terkonfigurasi, panggilan
//    lewat `${origin}/bnp/sapi/v1/pay/transactions` (IP whitelist tetap, secret tetap di Pages).
//    Konfigurasi proxy parsial/invalid gagal tertutup.
// 3. Dua jalur pelunasan (Hybrid):
//    - Auto-detect (`reconcileDueBinancePayPayments` / `reconcileBinancePayOrder`):
//      1 GET batch untuk semua order pending; hanya cocokkan EXACT nominal unik (BigInt),
//      mata uang USDT, dana masuk (>0), orderType C2C/PAY, dalam jendela [created-2m, deadline].
//    - Fallback "Sudah bayar? Masukkan Order ID" (`verifyBinancePayByOrderId`):
//      mencari exact match `orderId` (18 digit struk pembeli) atau `transactionId`,
//      memastikan belum pernah dipakai order lain (UNIQUE `provider_payment_id` + `provider_signature`
//      + `dana_webhook_events.event_key`), dalam jendela waktu, dan `amount >= price_amount_text`
//      (pokok + biaya layanan — melindungi owner dari kurang bayar sambil menolong pembeli yang
//      membulatkan desimal unik).
// 4. Pelunasan atomik lewat `transitionPendingPaymentToPaid(..., { paymentMethod: 'binance_pay', eventMode: 'binance_pay' })`
//    + `schedulePaidFulfillment(orderCode, orderKind, 'binance_pay')`.

import { execRun, queryAll, queryFirst, transitionPendingPaymentToPaid } from "@/lib/db";
import { createDatabaseAccess, QueryBudgetExceeded, type DatabaseAccess } from "@/lib/db-access";
import { compareDecimalText, isSufficientDecimal, parseDecimalParts } from "./decimal";
function equalDecimal(actual: unknown, expected: unknown): boolean {
  const a = parseDecimalParts(actual);
  const e = parseDecimalParts(expected);
  if (!a || !e) return false;
  return compareDecimalText(a, e) === 0;
}
import { centsToUsdText } from "./crypto-pricing";
import { parseFxTimestamp, type FxSource } from "./fx";
import {
  BINANCE_PAY_ORDER_TTL_MS,
  binancePayPricing,
  formatBinancePayUniqueAmount,
} from "./binance-pay-pricing";
import {
  BINANCE_PAY_PROVIDER,
  binancePayRecipientId,
  binancePayRecipientName,
  isBinancePayConfigured,
  isBinancePayReadable,
} from "./rails";

type Row = Record<string, unknown>;

export const BINANCE_PAY_POLL_COOLDOWN_SECONDS = 15;
export const BINANCE_PAY_ORDER_ID_VERIFY_COOLDOWN_SECONDS = 5;
export const BINANCE_PAY_BACKGROUND_LIMIT = 50;
const BINANCE_PAY_CLOCK_SKEW_MS = 2 * 60_000;
const BINANCE_PAY_LATE_VERIFY_WINDOW_MS = 24 * 60 * 60_000;
const BINANCE_PAY_ORDER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_UNIQUE_ALLOCATION_ATTEMPTS = 16;

export type BinancePayUsdExpected = {
  cents: string;
  priceText: string;
  surchargeCents: string;
  totalCents: string;
  rateText: string;
  rateNum: string;
  rateDen: string;
  effectiveAt: string;
  idrSubtotal: number;
  source?: FxSource;
};

export type BinancePayInvoice = {
  orderCode: string;
  recipientId: string;
  recipientName: string;
  priceAmountText: string;
  payAmountText: string;
  uniqueCode: number;
  expiresAt: string;
  isExisting: boolean;
};

export type BinancePayTransfer = {
  transactionId: string;
  orderId: string;
  transactionTime: number;
  amount: string;
  currency: string;
  orderType: string;
};

export type BinancePayVerifyResult =
  | { ok: true; status: "paid" | "already_paid"; amount: string }
  | {
      ok: false;
      status:
        | "invalid_order_id"
        | "order_not_found"
        | "expired"
        | "manual_review"
        | "not_found"
        | "already_used"
        | "underpaid"
        | "rate_limited"
        | "unavailable";
      received?: string;
      expected?: string;
      minimum?: string;
    };

function dbTime(value: unknown): number {
  const raw = String(value ?? "").trim();
  if (!raw) return NaN;
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(raw) ? `${raw.replace(" ", "T")}Z` : raw;
  return Date.parse(normalized);
}

function asText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function isUniqueConstraintError(error: unknown): boolean {
  const msg = String(error ?? "");
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT/i.test(msg);
}

/** Resolusi proxy VPS (pola identik `sekalipay-gateway.ts`): prioritas BINANCE_PAY_PROXY_*, fallback SEKALIPAY_PROXY_*. */
export function binancePayProxy(): { origin: string; token: string } | null {
  const ownUrl = process.env.BINANCE_PAY_PROXY_URL?.trim();
  const ownToken = process.env.BINANCE_PAY_PROXY_TOKEN?.trim();
  const hasOwn = Boolean(ownUrl || ownToken);
  const rawUrl = hasOwn ? ownUrl : process.env.SEKALIPAY_PROXY_URL?.trim();
  const token = hasOwn ? ownToken : process.env.SEKALIPAY_PROXY_TOKEN?.trim();
  if (!rawUrl && !token) return null;
  if (!rawUrl || !token) throw new Error("binance_pay_proxy_config_error");
  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.port ||
      url.pathname.replace(/\/+$/, "") ||
      url.search ||
      url.hash
    ) {
      throw new Error("binance_pay_proxy_config_error");
    }
    return { origin: url.origin, token };
  } catch {
    throw new Error("binance_pay_proxy_config_error");
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function eventHash(eventKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(eventKey));
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
}

/**
 * Baca daftar transaksi masuk USDT dari Binance Pay API Read-Only (`GET /sapi/v1/pay/transactions`).
 * Hanya mengembalikan transfer masuk positif (`amount > 0`), mata uang `USDT`, `orderType` `C2C`/`PAY`.
 */
export async function fetchBinancePayTransactions(opts: {
  startTimeMs?: number;
  endTimeMs?: number;
  limit?: number;
} = {}): Promise<BinancePayTransfer[]> {
  const apiKey = process.env.BINANCE_PAY_API_KEY?.trim() ?? "";
  const apiSecret = process.env.BINANCE_PAY_API_SECRET?.trim() ?? "";
  if (!apiKey || !apiSecret) throw new Error("binance_pay_not_configured");
  const proxy = binancePayProxy();
  const baseUrl = (process.env.BINANCE_PAY_API_BASE_URL?.trim() || "https://api.binance.com").replace(/\/+$/, "");
  const limit = Math.min(100, Math.max(1, Math.trunc(opts.limit ?? 100)));
  const params: string[] = [`limit=${limit}`];
  if (opts.startTimeMs && Number.isFinite(opts.startTimeMs) && opts.startTimeMs > 0) {
    params.push(`startTime=${Math.trunc(opts.startTimeMs)}`);
  }
  if (opts.endTimeMs && Number.isFinite(opts.endTimeMs) && opts.endTimeMs > 0) {
    params.push(`endTime=${Math.trunc(opts.endTimeMs)}`);
  }
  params.push("recvWindow=15000");
  params.push(`timestamp=${Date.now()}`);
  const queryString = params.join("&");
  const signature = await hmacSha256Hex(apiSecret, queryString);
  const url = proxy
    ? `${proxy.origin}/bnp/sapi/v1/pay/transactions?${queryString}&signature=${signature}`
    : `${baseUrl}/sapi/v1/pay/transactions?${queryString}&signature=${signature}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-MBX-APIKEY": apiKey,
    ...(proxy ? { "x-proxy-token": proxy.token } : {}),
  };
  const response = await fetch(url, {
    method: "GET",
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers,
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("binance_pay_redirect_rejected");
  }
  if (proxy && (response.status === 401 || response.status === 404)) {
    const errBody = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
    if (
      (response.status === 401 && errBody?.status === false && errBody?.reason === "unauthorized") ||
      (response.status === 404 && JSON.stringify(errBody ?? "").includes("unknown_bnp_path"))
    ) {
      throw new Error("binance_pay_proxy_config_error");
    }
  }
  if (!response.ok) {
    throw new Error(`binance_pay_http_${response.status}`);
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!payload || payload.code !== "000000" || !Array.isArray(payload.data)) {
    throw new Error("binance_pay_invalid_response");
  }
  const out: BinancePayTransfer[] = [];
  for (const raw of payload.data) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const orderType = String(item.orderType ?? "").trim().toUpperCase();
    if (orderType !== "C2C" && orderType !== "PAY") continue;
    const currency = String(item.currency ?? "").trim().toUpperCase();
    if (currency !== "USDT") continue;
    const amountRaw = asText(item.amount);
    if (!amountRaw || amountRaw.startsWith("-")) continue;
    const amountParts = parseDecimalParts(amountRaw);
    if (!amountParts || amountParts.scaled <= BigInt(0)) continue;
    const transactionId = asText(item.transactionId);
    const orderId = asText(item.orderId);
    const transactionTime = Number(item.transactionTime);
    if (!transactionId || !orderId || !Number.isFinite(transactionTime) || transactionTime <= 0) continue;
    if (transactionId.length > 64 || orderId.length > 64) continue;
    out.push({
      transactionId,
      orderId,
      transactionTime,
      amount: amountRaw,
      currency,
      orderType,
    });
  }
  return out;
}

function randomInt(min: number, max: number): number {
  const range = max - min + 1;
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return min + (buf[0] % range);
}

function pickUniqueTenThousandth(totalCents: bigint, maxUnique: number, usedAmounts: Set<string>): number {
  const candidates: number[] = [];
  for (let code = 1; code <= maxUnique; code++) {
    if (code % 100 === 0) continue; // hindari .xx00 agar tidak bentrok pembulatan 2 desimal
    const amountText = formatBinancePayUniqueAmount(totalCents, code);
    if (!usedAmounts.has(amountText)) candidates.push(code);
  }
  if (candidates.length === 0) throw new Error("binance_pay_unique_slot_exhausted");
  return candidates[randomInt(0, candidates.length - 1)];
}

/**
 * Buat (atau kembalikan yang sudah tersimpan) tagihan Binance Pay untuk sebuah order.
 * Murni lokal di D1 — tidak ada panggilan API keluar saat create.
 */
export async function createBinancePayInvoice(
  orderCode: string,
  idrSubtotal: number,
  expectedUsd: BinancePayUsdExpected,
): Promise<BinancePayInvoice> {
  if (!isBinancePayConfigured()) throw new Error("binance_pay_not_configured");
  const recipientId = binancePayRecipientId();
  if (!recipientId) throw new Error("binance_pay_not_configured");
  const recipientName = binancePayRecipientName();
  if (!Number.isSafeInteger(idrSubtotal) || idrSubtotal <= 0) throw new Error("binance_pay_invalid_amount");

  const order = (await queryFirst(
    "SELECT code,subtotal,status,payment_status,expires_at FROM orders WHERE code=?",
    orderCode,
  )) as Row | undefined;
  if (!order) throw new Error("binance_pay_order_missing");
  if (Number(order.subtotal) !== idrSubtotal) throw new Error("binance_pay_invoice_mismatch");

  const existing = (await queryFirst(
    `SELECT provider,merchant_id,requested_amount,price_amount_text,pay_amount_text,unique_code,expires_at,status
     FROM payment_transactions WHERE order_code=?`,
    orderCode,
  )) as Row | undefined;
  if (existing) {
    if (String(existing.provider) !== BINANCE_PAY_PROVIDER) throw new Error("binance_pay_invoice_mismatch");
    return {
      orderCode,
      recipientId: String(existing.merchant_id || recipientId),
      recipientName,
      priceAmountText: String(existing.price_amount_text ?? ""),
      payAmountText: String(existing.pay_amount_text ?? ""),
      uniqueCode: Number(existing.unique_code ?? 0),
      expiresAt: String(existing.expires_at ?? order.expires_at ?? ""),
      isExisting: true,
    };
  }

  if (String(order.status) !== "pending" || !["unpaid", "pending"].includes(String(order.payment_status ?? "unpaid"))) {
    throw new Error("binance_pay_order_not_pending");
  }

  // Validasi ulang snapshot USD server-side (anti-tamper).
  const eff = parseFxTimestamp(expectedUsd.effectiveAt);
  if (!eff || expectedUsd.idrSubtotal !== idrSubtotal) throw new Error("binance_pay_invoice_mismatch");
  const fx = {
    rateNum: expectedUsd.rateNum,
    rateDen: expectedUsd.rateDen,
    rateText: expectedUsd.rateText,
    effectiveAt: eff,
    source: expectedUsd.source ?? ("nowpayments-estimate" as const),
  };
  const pricing = binancePayPricing(idrSubtotal, fx);
  if (
    !pricing ||
    expectedUsd.cents !== pricing.baseCents.toString() ||
    expectedUsd.surchargeCents !== pricing.surchargeCents.toString() ||
    expectedUsd.totalCents !== pricing.totalCents.toString() ||
    expectedUsd.priceText !== centsToUsdText(pricing.totalCents)
  ) {
    throw new Error("binance_pay_invoice_mismatch");
  }

  const nowMs = Date.now();
  const orderExpMs = dbTime(order.expires_at);
  const cappedMs = Number.isFinite(orderExpMs) && orderExpMs > nowMs
    ? Math.min(orderExpMs, nowMs + BINANCE_PAY_ORDER_TTL_MS)
    : nowMs + BINANCE_PAY_ORDER_TTL_MS;
  const expiresAtIso = new Date(cappedMs).toISOString();
  const fxRateAudit = `${fx.rateNum}/${fx.rateDen}@${fx.source}`;

  const activeRows = await queryAll(
    `SELECT pay_amount_text FROM payment_transactions
     WHERE provider='binance_pay' AND status IN ('initializing','pending') AND pay_amount_text IS NOT NULL`,
  );
  const usedAmounts = new Set(activeRows.map((r) => String(r.pay_amount_text)));

  for (let attempt = 0; attempt < MAX_UNIQUE_ALLOCATION_ATTEMPTS; attempt++) {
    const uniqueCode = pickUniqueTenThousandth(pricing.totalCents, pricing.maxUniqueTenThousandths, usedAmounts);
    const payAmountText = formatBinancePayUniqueAmount(pricing.totalCents, uniqueCode);
    usedAmounts.add(payAmountText);
    try {
      await execRun(
        `INSERT INTO payment_transactions(
          order_code,provider,provider_mode,provider_order_id,merchant_id,requested_amount,
          unique_code,status,invoice_issued_at,expires_at,currency,pay_currency,pay_network,
          price_amount_text,price_currency,pay_amount_text,pay_address,fee_paid_by_user,fixed_rate,
          fx_rate_text,fx_effective_at,crypto_base_usd_cents,crypto_surcharge_usd_cents,crypto_surcharge_bps,
          provider_status_text,created_at,updated_at
        ) VALUES (?,'binance_pay','direct-c2c',?,?,?,?, 'pending', datetime('now'), ?, 'IDR', 'usdt', 'binance_pay',
          ?, 'usd', ?, ?, 0, 0, ?, ?, ?, ?, 0, 'waiting', datetime('now'), datetime('now'))`,
        orderCode,
        orderCode,
        recipientId,
        idrSubtotal,
        uniqueCode,
        expiresAtIso,
        pricing.amountText,
        payAmountText,
        recipientId,
        fxRateAudit,
        eff,
        Number(pricing.baseCents),
        Number(pricing.surchargeCents),
      );
      await execRun(
        `UPDATE orders SET expires_at=CASE WHEN expires_at IS NULL OR julianday(expires_at)>julianday(?) THEN ? ELSE expires_at END,
          updated_at=datetime('now') WHERE code=? AND status='pending'`,
        expiresAtIso,
        expiresAtIso,
        orderCode,
      );
      return {
        orderCode,
        recipientId,
        recipientName,
        priceAmountText: pricing.amountText,
        payAmountText,
        uniqueCode,
        expiresAt: expiresAtIso,
        isExisting: false,
      };
    } catch (error) {
      // Bisa race insert order yang sama atau tabrakan nominal unik aktif — cek apakah baris order ini sudah menang.
      const raced = (await queryFirst(
        `SELECT provider,merchant_id,price_amount_text,pay_amount_text,unique_code,expires_at
         FROM payment_transactions WHERE order_code=?`,
        orderCode,
      )) as Row | undefined;
      if (raced && String(raced.provider) === BINANCE_PAY_PROVIDER) {
        return {
          orderCode,
          recipientId: String(raced.merchant_id || recipientId),
          recipientName,
          priceAmountText: String(raced.price_amount_text ?? ""),
          payAmountText: String(raced.pay_amount_text ?? ""),
          uniqueCode: Number(raced.unique_code ?? 0),
          expiresAt: String(raced.expires_at ?? expiresAtIso),
          isExisting: true,
        };
      }
      if (!isUniqueConstraintError(error)) throw error;
    }
  }
  throw new Error("binance_pay_unique_slot_exhausted");
}

async function manualReview(
  orderCode: string,
  reason: string,
  extra?: { txId?: string; orderId?: string; amount?: string },
  db: DatabaseAccess = createDatabaseAccess(),
): Promise<boolean> {
  const alertRow = (await db.queryFirst(
    "SELECT last_admin_alert_at FROM payment_transactions WHERE order_code=? AND provider='binance_pay'",
    orderCode,
  ).catch((err) => {
    if (err instanceof QueryBudgetExceeded) throw err;
    return null;
  })) as Row | null;
  const lastAlert = alertRow?.last_admin_alert_at ? Date.parse(String(alertRow.last_admin_alert_at)) : NaN;
  const shouldAlert = !Number.isFinite(lastAlert) || Date.now() - lastAlert > 6 * 60 * 60_000;
  let changed = 0;
  try {
    const res = await db.execRun(
      `UPDATE payment_transactions
       SET last_error=COALESCE(last_error,?),
           provider_payment_id=COALESCE(provider_payment_id,?),
           provider_signature=COALESCE(provider_signature,?),
           actually_paid_text=COALESCE(?, actually_paid_text),
           provider_status_text=CASE WHEN ? IS NOT NULL THEN 'manual_review' ELSE provider_status_text END,
           ${shouldAlert ? "last_admin_alert_at=datetime('now')," : ""}
           updated_at=datetime('now')
       WHERE order_code=? AND provider='binance_pay' AND status!='paid'`,
      reason,
      extra?.txId ?? null,
      extra?.orderId ?? null,
      extra?.amount ?? null,
      extra?.amount ?? null,
      orderCode,
    );
    changed = Number(res.changes ?? 0);
  } catch (error) {
    if (error instanceof QueryBudgetExceeded) throw error;
    if (isUniqueConstraintError(error)) return false;
    return true;
  }
  if (!shouldAlert || changed === 0) return true;
  if (process.env.TELEGRAM_ADMIN_CHAT_ID) {
    try {
      const { sendMessage } = await import("@/lib/telegram/api");
      await sendMessage({
        chat_id: process.env.TELEGRAM_ADMIN_CHAT_ID,
        text: `Pembayaran Binance Pay perlu diperiksa manual.\nPesanan: ${orderCode}\nAlasan: ${reason}${extra?.orderId ? `\nBinance Order ID: ${extra.orderId}` : ""}${extra?.amount ? `\nJumlah masuk: ${extra.amount} USDT` : ""}. Produk tidak dikirim otomatis.`,
      });
    } catch { /* Durable last_error remains visible in admin. */ }
  }
  return true;
}

async function settleBinancePayTransfer(
  txRow: Row,
  transfer: BinancePayTransfer,
  mode: "auto_exact" | "order_id_manual",
  db: DatabaseAccess = createDatabaseAccess(),
): Promise<"paid" | "already_paid" | "already_used" | "underpaid" | "manual_review"> {
  const orderCode = String(txRow.order_code);
  if (String(txRow.status) === "paid" || String(txRow.order_payment_status) === "paid") {
    return "already_paid";
  }
  if (txRow.last_error) return "manual_review";

  // Anti-replay dijalankan LEBIH DULU sebelum pemeriksaan deadline/manualReview
  // agar transfer milik order lain tidak pernah memicu false late_manual_review,
  // sekaligus mengizinkan re-entry idempoten jika settlement order yang sama terputus di tengah jalan.
  const claimedByOther = (await db.queryFirst(
    `SELECT order_code, status FROM payment_transactions
     WHERE provider='binance_pay' AND (provider_payment_id=? OR provider_signature=?)`,
    transfer.transactionId,
    transfer.orderId,
  )) as Row | undefined;
  if (claimedByOther) {
    if (String(claimedByOther.order_code) !== orderCode) return "already_used";
    if (String(claimedByOther.status) === "paid") return "already_paid";
  }

  const eventKey = `binance_pay:${transfer.transactionId}`;
  const existingEvent = (await db.queryFirst(
    "SELECT id,status,order_code FROM dana_webhook_events WHERE event_key=?",
    eventKey,
  )) as Row | undefined;
  if (existingEvent && String(existingEvent.status) === "matched") {
    return String(existingEvent.order_code) === orderCode ? "already_paid" : "already_used";
  }

  const createdMs = dbTime(txRow.invoice_issued_at ?? txRow.created_at ?? txRow.order_created_at);
  const deadlineMs = Math.min(dbTime(txRow.expires_at), dbTime(txRow.order_expires_at));
  if (Number.isFinite(createdMs) && transfer.transactionTime < createdMs - BINANCE_PAY_CLOCK_SKEW_MS) {
    return "manual_review";
  }

  const expectedExact = String(txRow.pay_amount_text ?? "");
  const minimumRequired = String(txRow.price_amount_text ?? "");
  if (mode === "auto_exact") {
    if (!equalDecimal(transfer.amount, expectedExact)) return "underpaid";
  } else {
    if (!minimumRequired || !isSufficientDecimal(transfer.amount, minimumRequired)) {
      return "underpaid";
    }
  }

  if (
    String(txRow.order_status) !== "pending" ||
    !Number.isFinite(deadlineMs) ||
    Date.now() > deadlineMs ||
    transfer.transactionTime > deadlineMs
  ) {
    const held = await manualReview(orderCode, "binance_pay_late_manual_review", {
      txId: transfer.transactionId,
      orderId: transfer.orderId,
      amount: transfer.amount,
    }, db);
    return held ? "manual_review" : "already_used";
  }

  // Klaim pasangan (provider_payment_id, provider_signature) secara atomik di payment_transactions
  // dengan re-entry idempoten untuk pasangan transfer yang sama bila request sebelumnya terputus.
  let attachChanges = 0;
  try {
    const res = await db.execRun(
      `UPDATE payment_transactions
       SET provider_payment_id=?, provider_signature=?, actually_paid_text=?, outcome_amount_text=?,
           outcome_currency='usdt', provider_status_text='paid', last_reconciled_at=datetime('now'),
           last_checked_at=datetime('now'), updated_at=datetime('now')
       WHERE order_code=? AND provider='binance_pay' AND status='pending' AND last_error IS NULL
         AND (provider_payment_id IS NULL OR (provider_payment_id=? AND provider_signature=?))`,
      transfer.transactionId,
      transfer.orderId,
      transfer.amount,
      transfer.amount,
      orderCode,
      transfer.transactionId,
      transfer.orderId,
    );
    attachChanges = Number(res.changes ?? 0);
  } catch (error) {
    if (error instanceof QueryBudgetExceeded) throw error;
    if (isUniqueConstraintError(error)) return "already_used";
    throw error;
  }
  if (attachChanges === 0) {
    const recheck = (await db.queryFirst("SELECT status FROM payment_transactions WHERE order_code=?", orderCode)) as Row | undefined;
    return recheck?.status === "paid" ? "already_paid" : "manual_review";
  }

  await db.execRun(
    `INSERT OR IGNORE INTO dana_webhook_events(event_key,payload_hash,amount,raw_text,provider,status,order_code)
     VALUES(?,?,?,?,'binance_pay','received',?)`,
    eventKey,
    await eventHash(eventKey),
    Number(txRow.requested_amount),
    JSON.stringify({
      transaction_id: transfer.transactionId,
      order_id: transfer.orderId,
      amount: transfer.amount,
      currency: transfer.currency,
      order_type: transfer.orderType,
      mode,
    }),
    orderCode,
  );
  const event = (await db.queryFirst("SELECT id,status,order_code FROM dana_webhook_events WHERE event_key=?", eventKey)) as Row | undefined;
  if (!event) throw new Error("binance_pay_event_missing");
  if (String(event.status) === "matched") {
    return String(event.order_code) === orderCode ? "already_paid" : "already_used";
  }

  const paidAtIso = new Date(transfer.transactionTime).toISOString();
  const amtParts = parseDecimalParts(transfer.amount);
  const expParts = parseDecimalParts(expectedExact);
  const cmp = amtParts && expParts ? compareDecimalText(amtParts, expParts) : 0;
  const reviewNote =
    mode === "order_id_manual"
      ? cmp === 0
        ? `binance_pay_manual_order_id:${transfer.orderId}`
        : cmp > 0
          ? `binance_pay_manual_overpaid:${transfer.amount}`
          : `binance_pay_manual_rounded:${transfer.amount}`
      : undefined;

  const changed = await transitionPendingPaymentToPaid(
    orderCode,
    paidAtIso,
    ["pedia", "games", "wallet_topup"].includes(String(txRow.order_kind))
      ? null
      : {
          variantId: txRow.variant_id == null ? null : Number(txRow.variant_id),
          inventoryId: txRow.inventory_id == null ? null : Number(txRow.inventory_id),
          salesChannel: String(txRow.sales_channel),
        },
    { id: Number(event.id), reviewNote },
    { paymentMethod: "binance_pay", eventMode: "binance_pay" },
    db.d1,
  );

  if (!changed) {
    const paidRow = (await db.queryFirst("SELECT status FROM payment_transactions WHERE order_code=?", orderCode)) as Row | undefined;
    if (paidRow?.status === "paid") return "already_paid";
    const held = await manualReview(orderCode, "binance_pay_payment_race_manual_review", {
      txId: transfer.transactionId,
      orderId: transfer.orderId,
      amount: transfer.amount,
    }, db);
    return held ? "manual_review" : "already_used";
  }

  const { schedulePaidFulfillment } = await import("./paid-fulfillment");
  await schedulePaidFulfillment(orderCode, txRow.order_kind, "binance_pay", "order_paid", undefined, db);
  return "paid";
}

/** Klaim cooldown poll per-order agar tombol Cek Pembayaran tidak membanjiri API Binance. */
export async function claimBinancePayPollReconcile(
  orderCode: string,
  cooldownSeconds = BINANCE_PAY_POLL_COOLDOWN_SECONDS,
  allowExpired = false,
): Promise<boolean> {
  if (!isBinancePayReadable()) return false;
  const statusCond = allowExpired ? "status IN ('pending','expired')" : "status='pending'";
  const res = await execRun(
    `UPDATE payment_transactions SET last_checked_at=datetime('now')
     WHERE order_code=? AND provider='binance_pay' AND ${statusCond} AND last_error IS NULL
       AND (last_checked_at IS NULL OR julianday(last_checked_at)<=julianday('now',?))`,
    orderCode,
    `-${cooldownSeconds} seconds`,
  );
  return Number(res.changes ?? 0) === 1;
}

/** Cek satu order Binance Pay secara on-demand (auto-detect exact nominal). */
export async function reconcileBinancePayOrder(orderCode: string): Promise<"pending" | "paid" | "already_paid" | "manual_review"> {
  if (!isBinancePayReadable()) return "pending";
  const row = (await queryFirst(
    `SELECT pt.*, o.status AS order_status, o.payment_status AS order_payment_status, o.expires_at AS order_expires_at,
            o.created_at AS order_created_at, o.order_kind, o.variant_id, (SELECT id FROM fulfillment_inventory fi WHERE fi.order_code=o.code AND fi.status='reserved' LIMIT 1) AS inventory_id, o.sales_channel
     FROM payment_transactions pt JOIN orders o ON o.code=pt.order_code
     WHERE pt.order_code=? AND pt.provider='binance_pay'`,
    orderCode,
  )) as Row | undefined;
  if (!row) return "pending";
  if (String(row.status) === "paid" || String(row.order_payment_status) === "paid") return "already_paid";
  if (row.last_error) return "manual_review";
  if (String(row.status) !== "pending" || String(row.order_status) !== "pending") return "pending";

  const createdMs = dbTime(row.invoice_issued_at ?? row.created_at ?? row.order_created_at);
  const startTimeMs = Number.isFinite(createdMs) ? Math.max(0, createdMs - BINANCE_PAY_CLOCK_SKEW_MS) : Date.now() - 30 * 60_000;
  const transfers = await fetchBinancePayTransactions({ startTimeMs, limit: 100 });
  const expectedExact = String(row.pay_amount_text ?? "");
  const matches = transfers.filter(
    (t) =>
      equalDecimal(t.amount, expectedExact) &&
      (!Number.isFinite(createdMs) || t.transactionTime >= createdMs - BINANCE_PAY_CLOCK_SKEW_MS),
  );
  for (const match of matches) {
    const settled = await settleBinancePayTransfer(row, match, "auto_exact");
    if (settled === "already_used") continue;
    if (settled === "paid" || settled === "already_paid" || settled === "manual_review") return settled;
  }
  return "pending";
}

/**
 * Jalur Hybrid fallback: verifikasi instan dengan Binance Order ID (18 digit struk) atau Transaction ID.
 * Menerima nominal `>= price_amount_text` (pokok + biaya layanan), sehingga pembeli yang tidak sengaja
 * membulatkan desimal unik tetap bisa langsung diverifikasi aman tanpa merugikan merchant.
 */
export async function verifyBinancePayByOrderId(
  orderCode: string,
  rawOrderId: string,
): Promise<BinancePayVerifyResult> {
  const cleanId = rawOrderId.trim();
  if (!BINANCE_PAY_ORDER_ID_RE.test(cleanId)) {
    return { ok: false, status: "invalid_order_id" };
  }
  if (!isBinancePayReadable()) {
    return { ok: false, status: "unavailable" };
  }

  const row = (await queryFirst(
    `SELECT pt.*, o.status AS order_status, o.payment_status AS order_payment_status, o.expires_at AS order_expires_at,
            o.created_at AS order_created_at, o.order_kind, o.variant_id, (SELECT id FROM fulfillment_inventory fi WHERE fi.order_code=o.code AND fi.status='reserved' LIMIT 1) AS inventory_id, o.sales_channel
     FROM payment_transactions pt JOIN orders o ON o.code=pt.order_code
     WHERE pt.order_code=? AND pt.provider='binance_pay'`,
    orderCode,
  )) as Row | undefined;
  if (!row) return { ok: false, status: "order_not_found" };
  if (String(row.status) === "paid" || String(row.order_payment_status) === "paid") {
    return { ok: true, status: "already_paid", amount: String(row.actually_paid_text ?? row.pay_amount_text ?? "") };
  }
  if (row.last_error) return { ok: false, status: "manual_review" };

  const createdMs = dbTime(row.invoice_issued_at ?? row.created_at ?? row.order_created_at);
  const deadlineMs = Math.min(dbTime(row.expires_at), dbTime(row.order_expires_at));
  const isPastDeadline =
    String(row.status) !== "pending" ||
    String(row.order_status) !== "pending" ||
    !Number.isFinite(deadlineMs) ||
    Date.now() > deadlineMs;
  const withinLateWindow =
    ["pending", "expired"].includes(String(row.status)) &&
    ["pending", "kadaluarsa"].includes(String(row.order_status)) &&
    Number.isFinite(createdMs) &&
    Date.now() <= createdMs + BINANCE_PAY_LATE_VERIFY_WINDOW_MS;
  if (isPastDeadline && !withinLateWindow) {
    return { ok: false, status: "expired" };
  }

  // Cek anti-replay lokal lebih dulu sebelum panggil Binance API.
  const used = (await queryFirst(
    `SELECT order_code, status FROM payment_transactions
     WHERE provider='binance_pay' AND (provider_payment_id=? OR provider_signature=?)`,
    cleanId,
    cleanId,
  )) as Row | undefined;
  if (used) {
    if (String(used.order_code) !== orderCode) {
      return { ok: false, status: "already_used" };
    }
    if (String(used.status) === "paid") {
      return { ok: true, status: "already_paid", amount: String(row.actually_paid_text ?? row.pay_amount_text ?? "") };
    }
  }

  // Cooldown 5 detik per order untuk mencegah spam API Binance.
  const claimed = await claimBinancePayPollReconcile(
    orderCode,
    BINANCE_PAY_ORDER_ID_VERIFY_COOLDOWN_SECONDS,
    withinLateWindow,
  );
  if (!claimed) return { ok: false, status: "rate_limited" };

  const startTimeMs = Number.isFinite(createdMs) ? Math.max(0, createdMs - 5 * 60_000) : Date.now() - 60 * 60_000;
  let transfers: BinancePayTransfer[];
  try {
    transfers = await fetchBinancePayTransactions({ startTimeMs, limit: 100 });
  } catch {
    return { ok: false, status: "unavailable" };
  }

  const found = transfers.find((t) => t.orderId === cleanId || t.transactionId === cleanId);
  if (!found || (Number.isFinite(createdMs) && found.transactionTime < createdMs - BINANCE_PAY_CLOCK_SKEW_MS)) {
    return { ok: false, status: isPastDeadline ? "expired" : "not_found" };
  }

  const expectedExact = String(row.pay_amount_text ?? "");
  const minimumRequired = String(row.price_amount_text ?? "");
  if (!minimumRequired || !isSufficientDecimal(found.amount, minimumRequired)) {
    return {
      ok: false,
      status: "underpaid",
      received: found.amount,
      expected: expectedExact,
      minimum: minimumRequired,
    };
  }

  const settled = await settleBinancePayTransfer(row, found, "order_id_manual");
  if (settled === "paid" || settled === "already_paid") {
    return { ok: true, status: settled, amount: found.amount };
  }
  if (settled === "already_used") return { ok: false, status: "already_used" };
  if (settled === "underpaid") {
    return { ok: false, status: "underpaid", received: found.amount, expected: expectedExact, minimum: minimumRequired };
  }
  return { ok: false, status: "manual_review" };
}

/**
 * Background poller untuk `cron/lite?job=payments`:
 * - 0 panggilan API bila tidak ada order Binance Pay pending.
 * - 1 panggilan GET batch untuk mencocokkan seluruh order pending sekaligus via nominal unik eksak.
 */
export async function reconcileDueBinancePayPayments(
  db: DatabaseAccess = createDatabaseAccess(),
  admit: (remaining: number) => boolean = () => true,
): Promise<{
  binance_pay_checked: number;
  binance_pay_confirmed: number;
  binance_pay_failed: number;
  binance_pay_manual_review: number;
}> {
  const out = { binance_pay_checked: 0, binance_pay_confirmed: 0, binance_pay_failed: 0, binance_pay_manual_review: 0 };
  if (!isBinancePayReadable()) return out;

  const due = (await db.queryAll(
    `SELECT pt.*, o.status AS order_status, o.payment_status AS order_payment_status, o.expires_at AS order_expires_at,
            o.created_at AS order_created_at, o.order_kind, o.variant_id, (SELECT id FROM fulfillment_inventory fi WHERE fi.order_code=o.code AND fi.status='reserved' LIMIT 1) AS inventory_id, o.sales_channel
     FROM payment_transactions pt JOIN orders o ON o.code=pt.order_code
     WHERE pt.provider='binance_pay' AND pt.status='pending' AND pt.last_error IS NULL
       AND o.status='pending' AND o.payment_status IN ('unpaid','pending')
       AND julianday(pt.expires_at)>julianday('now') AND (o.expires_at IS NULL OR julianday(o.expires_at)>julianday('now'))
       AND (pt.last_checked_at IS NULL OR julianday(pt.last_checked_at)<=julianday('now',?))
     ORDER BY COALESCE(pt.last_checked_at,pt.created_at) ASC, pt.id ASC LIMIT ?`,
    `-${BINANCE_PAY_POLL_COOLDOWN_SECONDS} seconds`,
    BINANCE_PAY_BACKGROUND_LIMIT,
  )) as Row[];

  if (due.length === 0 || !admit(due.length)) return out;

  const oldestMs = due.reduce((min, r) => {
    const t = dbTime(r.invoice_issued_at ?? r.created_at ?? r.order_created_at);
    return Number.isFinite(t) && t < min ? t : min;
  }, Date.now());
  const startTimeMs = Math.max(0, oldestMs - BINANCE_PAY_CLOCK_SKEW_MS);

  let transfers: BinancePayTransfer[];
  try {
    transfers = await fetchBinancePayTransactions({ startTimeMs, limit: 100 });
  } catch (error) {
    if (error instanceof QueryBudgetExceeded) throw error;
    out.binance_pay_failed = due.length;
    return out;
  }

  const usedTxIds = new Set<string>();
  const unresolvedCodes: string[] = [];
  for (const row of due) {
    const code = String(row.order_code);
    out.binance_pay_checked++;
    const createdMs = dbTime(row.invoice_issued_at ?? row.created_at ?? row.order_created_at);
    const expectedExact = String(row.pay_amount_text ?? "");
    const matches = transfers.filter(
      (t) =>
        !usedTxIds.has(t.transactionId) &&
        equalDecimal(t.amount, expectedExact) &&
        (!Number.isFinite(createdMs) || t.transactionTime >= createdMs - BINANCE_PAY_CLOCK_SKEW_MS),
    );
    let resolved = false;
    for (const match of matches) {
      try {
        const settled = await settleBinancePayTransfer(row, match, "auto_exact", db);
        if (settled === "already_used") {
          usedTxIds.add(match.transactionId);
          continue;
        }
        usedTxIds.add(match.transactionId);
        if (settled === "paid" || settled === "already_paid") {
          out.binance_pay_confirmed++;
          resolved = true;
          break;
        }
        if (settled === "manual_review") {
          out.binance_pay_manual_review++;
          resolved = true;
          break;
        }
      } catch (error) {
        if (error instanceof QueryBudgetExceeded) throw error;
        out.binance_pay_failed++;
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      unresolvedCodes.push(code);
    }
  }
  if (unresolvedCodes.length > 0) {
    const placeholders = unresolvedCodes.map(() => "?").join(",");
    await db.execRun(
      `UPDATE payment_transactions SET last_checked_at=datetime('now')
       WHERE provider='binance_pay' AND status='pending' AND order_code IN (${placeholders})`,
      ...unresolvedCodes,
    );
  }
  return out;
}
