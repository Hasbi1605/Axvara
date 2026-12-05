// Harga & penawaran Binance Pay Hybrid (USDT direct C2C/PAY).
// Modul MURNI (BigInt, tanpa float, tanpa IO) agar quote, token, create web,
// Telegram, Wallet Top-Up, dan tes memakai satu rumus yang sama.
//
// Keputusan owner 5 Desember 2026:
//  - Hybrid: auto-detect nominal desimal unik (ala TUNVN) + tombol fallback
//    "Sudah bayar? Masukkan Order ID" (ala StoreBat), khusus USDT saja.
//  - Minimal transaksi bebas (mulai $0.01 USDT, tanpa lantai provider).
//  - Masa berlaku 15 menit.
//  - Biaya layanan + kode unik menutup beban tarik/konversi ke Rupiah (~Rp500–Rp1.000
//    untuk order kecil < Rp10.000; ~Rp1.000–Rp2.000 untuk order >= Rp10.000):
//    * Order < Rp10.000: biaya layanan 3¢ ($0.03) + kode unik $0.0001–$0.0299 (total +$0.0301..$0.0599).
//    * Order >= Rp10.000: biaya layanan 6¢ ($0.06) + kode unik $0.0001–$0.0599 (total +$0.0601..$0.1199).
//  - Kode unik selalu menghindari kelipatan 100 (desimal ke-3/4 tak pernah .xx00)
//    agar tidak bertabrakan dengan pembeli yang membulatkan ke 2 desimal.

import { centsToUsdText } from "./crypto-pricing";
import { idrToUsdCents, type FxSnapshot } from "./fx";
import type { CryptoOfferUsd } from "./crypto-preflight";

export const BINANCE_PAY_METHOD_ID = "binance_pay" as const;
export const BINANCE_PAY_LOGO = "/payments/binance-pay.svg" as const;
export const BINANCE_PAY_QR_IMAGE = "/payments/binance-pay-qr.png" as const;
export const BINANCE_PAY_ORDER_TTL_MS = 15 * 60_000;

/** Ambang subtotal IDR untuk tier biaya layanan & kode unik (selaras tier GoPay QRIS). */
export const BINANCE_PAY_SMALL_ORDER_IDR = 10_000;
/** Biaya layanan tetap dalam sen USD: 3¢ (~Rp500) untuk <Rp10.000, 6¢ (~Rp1.000) untuk >=Rp10.000. */
export const BINANCE_PAY_SMALL_FEE_CENTS = 3;
export const BINANCE_PAY_STANDARD_FEE_CENTS = 6;
/** Batas atas kode unik dalam sepersepuluh-ribu USD ($0.0001): 299 ($0.0299) / 599 ($0.0599). */
export const BINANCE_PAY_SMALL_MAX_UNIQUE = 299;
export const BINANCE_PAY_STANDARD_MAX_UNIQUE = 599;

export type BinancePayPricing = {
  baseCents: bigint;
  surchargeCents: bigint;
  totalCents: bigint;
  maxUniqueTenThousandths: number;
  amountText: string;
};

export function binancePayMaxUniqueForSubtotal(idrSubtotal: number): number {
  return idrSubtotal < BINANCE_PAY_SMALL_ORDER_IDR
    ? BINANCE_PAY_SMALL_MAX_UNIQUE
    : BINANCE_PAY_STANDARD_MAX_UNIQUE;
}

export function binancePayFeeCentsForSubtotal(idrSubtotal: number): bigint {
  return BigInt(
    idrSubtotal < BINANCE_PAY_SMALL_ORDER_IDR
      ? BINANCE_PAY_SMALL_FEE_CENTS
      : BINANCE_PAY_STANDARD_FEE_CENTS,
  );
}

/** Hitung rincian USD Binance Pay (base + biaya layanan tetap; minimal base 1¢ untuk subtotal > 0). */
export function binancePayPricing(idrSubtotal: number, fx: FxSnapshot | null): BinancePayPricing | null {
  if (!fx || !Number.isSafeInteger(idrSubtotal) || idrSubtotal <= 0) return null;
  let baseCents: bigint;
  try {
    baseCents = idrToUsdCents(idrSubtotal, fx);
  } catch {
    return null;
  }
  if (baseCents < BigInt(1)) baseCents = BigInt(1);
  const surchargeCents = binancePayFeeCentsForSubtotal(idrSubtotal);
  const totalCents = baseCents + surchargeCents;
  return {
    baseCents,
    surchargeCents,
    totalCents,
    maxUniqueTenThousandths: binancePayMaxUniqueForSubtotal(idrSubtotal),
    amountText: centsToUsdText(totalCents),
  };
}

/** Format totalCents (2dp) + kode unik (1..599 ten-thousandths, bukan kelipatan 100) menjadi teks USDT 4dp eksak. */
export function formatBinancePayUniqueAmount(totalCents: bigint, uniqueTenThousandths: number): string {
  if (totalCents <= BigInt(0)) throw new Error("binance_pay_invalid_total");
  if (!Number.isSafeInteger(uniqueTenThousandths) || uniqueTenThousandths < 1 || uniqueTenThousandths > 999 || uniqueTenThousandths % 100 === 0) {
    throw new Error("binance_pay_invalid_unique_code");
  }
  const scaled = totalCents * BigInt(100) + BigInt(uniqueTenThousandths);
  const whole = scaled / BigInt(10_000);
  const frac = (scaled % BigInt(10_000)).toString().padStart(4, "0");
  return `${whole.toString()}.${frac}`;
}

export type BinancePayOffer = {
  id: typeof BINANCE_PAY_METHOD_ID;
  kind: "binance_pay";
  label: "Binance Pay";
  sublabel: "USDT";
  logo: typeof BINANCE_PAY_LOGO;
  currency: "USD";
  pay_currency: "usdt";
  network: "binance_pay";
  available: true;
  /** Total 2dp sebelum kode unik 4 desimal (base + biaya layanan) — batas minimal fallback Order ID. */
  amount_text: string;
  base_cents: number;
  surcharge_cents: number;
  total_cents: number;
  surcharge_bps: 0;
  fee_payer: "merchant";
  fixed_rate: false;
  sender_gas_extra: false;
  usd: CryptoOfferUsd;
};

/** Bangun penawaran Binance Pay untuk quote web, token bertanda tangan, dan Telegram. */
export function buildBinancePayOffer(idrSubtotal: number, fx: FxSnapshot | null): BinancePayOffer | null {
  const pricing = binancePayPricing(idrSubtotal, fx);
  if (!pricing || !fx) return null;
  return {
    id: BINANCE_PAY_METHOD_ID,
    kind: "binance_pay",
    label: "Binance Pay",
    sublabel: "USDT",
    logo: BINANCE_PAY_LOGO,
    currency: "USD",
    pay_currency: "usdt",
    network: "binance_pay",
    available: true,
    amount_text: pricing.amountText,
    base_cents: Number(pricing.baseCents),
    surcharge_cents: Number(pricing.surchargeCents),
    total_cents: Number(pricing.totalCents),
    surcharge_bps: 0,
    fee_payer: "merchant",
    fixed_rate: false,
    sender_gas_extra: false,
    usd: {
      cents: pricing.baseCents.toString(),
      rate_num: fx.rateNum,
      rate_den: fx.rateDen,
      rate_text: fx.rateText,
      source: fx.source,
      effective_at: fx.effectiveAt,
      idr_subtotal: idrSubtotal,
      pay_currency: "usdt",
      network: "binance_pay",
    },
  };
}
