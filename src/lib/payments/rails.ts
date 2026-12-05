// Public rails default off; saved-invoice reads remain independent of creation flags.
export const NOWPAYMENTS_PROVIDER = "nowpayments" as const;
export const SEKALIPAY_GATEWAY_PROVIDER = "sekalipay_gateway" as const;
export const BINANCE_PAY_PROVIDER = "binance_pay" as const;

export function isNowpaymentsEnabled(): boolean {
  return process.env.NOWPAYMENTS_ENABLED === "true";
}

export function isNowpaymentsConfigured(): boolean {
  return (
    isNowpaymentsEnabled() &&
    Boolean(process.env.NOWPAYMENTS_API_KEY?.trim()) &&
    Boolean(process.env.NOWPAYMENTS_IPN_SECRET?.trim())
  );
}

// Read path untuk invoice TERSIMPAN (reconcile/IPN GET): tetap jalan walau
// flag pembuatan baru off — hanya butuh API key, bukan enabled. Creation
// gate (isNowpaymentsConfigured) tidak tersentuh.
export function isNowpaymentsReadable(): boolean {
  return Boolean(process.env.NOWPAYMENTS_API_KEY?.trim());
}

export function isBinancePayEnabled(): boolean {
  return process.env.BINANCE_PAY_ENABLED === "true";
}

export function binancePayRecipientId(): string | null {
  const id = process.env.BINANCE_PAY_RECIPIENT_ID?.trim() ?? "";
  return /^[0-9]{6,20}$/.test(id) ? id : null;
}

export function binancePayRecipientName(): string {
  const name = process.env.BINANCE_PAY_RECIPIENT_NAME?.trim() ?? "";
  return name && name.length <= 40 ? name : "AXVARA";
}

/** Read path untuk tagihan Binance Pay tersimpan: tetap bisa poll/verifikasi Order ID walau flag create off. */
export function isBinancePayReadable(): boolean {
  return (
    Boolean(process.env.BINANCE_PAY_API_KEY?.trim()) &&
    Boolean(process.env.BINANCE_PAY_API_SECRET?.trim())
  );
}

export function isBinancePayConfigured(): boolean {
  return isBinancePayEnabled() && isBinancePayReadable() && binancePayRecipientId() !== null;
}

export function isSekalipayGatewayConfigured(): boolean {
  return (
    isSekalipayGatewayEnabled() &&
    Boolean(process.env.SEKALIPAY_GATEWAY_API_KEY?.trim()) &&
    Boolean(process.env.SEKALIPAY_GATEWAY_SECRET_KEY?.trim())
  );
}

export function isSekalipayGatewayEnabled(): boolean {
  return process.env.SEKALIPAY_GATEWAY_ENABLED === "true";
}
