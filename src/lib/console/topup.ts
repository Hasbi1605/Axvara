import { listCryptoAssets, type CryptoAssetGroup } from "@/lib/payments/crypto-assets";
import { methodLogo } from "@/lib/payments/method-logos";
import type { PayOption } from "@/lib/payment-ui";

export type TopupGroup = "qris" | "va" | "ewallet" | "crypto";
export type TopupMethod = {
  id: string;
  label: string;
  group: TopupGroup;
  logo: string;
  network?: string;
  ticker?: string;
  cryptoGroup?: CryptoAssetGroup;
  darken?: boolean;
  flatFee?: number;
  rateFee?: number;
  min?: number;
  max?: number;
};

const brands: Array<{
  group: TopupGroup;
  label: string;
  flatFee?: number;
  rateFee?: number;
  min?: number;
  max?: number;
}> = [
  { group: "qris", label: "QRIS Dinamis", flatFee: 0, min: 10_000, max: 10_000_000 },
  { group: "va", label: "BRI Virtual Account", flatFee: 3_500, min: 10_000, max: 10_000_000 },
  { group: "va", label: "BCA Virtual Account", flatFee: 4_700, min: 10_000, max: 10_000_000 },
  { group: "va", label: "BNI Virtual Account", flatFee: 4_000, min: 10_000, max: 50_000_000 },
  { group: "va", label: "Mandiri Virtual Account", flatFee: 4_000, min: 10_000, max: 50_000_000 },
  { group: "va", label: "Permata Virtual Account", flatFee: 2_500, min: 10_000, max: 50_000_000 },
  { group: "va", label: "CIMB Niaga Virtual Account", flatFee: 3_000, min: 10_000, max: 50_000_000 },
  { group: "va", label: "Danamon Virtual Account", flatFee: 3_000, min: 10_000, max: 50_000_000 },
  { group: "va", label: "BSI Virtual Account", flatFee: 4_000, min: 10_000, max: 2_000_000 },
  { group: "va", label: "BNC Virtual Account (NEO)", flatFee: 3_500, min: 10_000, max: 50_000_000 },
  { group: "va", label: "Permata VA Alternative", flatFee: 3_500, min: 1_000, max: 1_000_000 },
  { group: "ewallet", label: "ShopeePay", rateFee: 0.03, min: 100, max: 2_000_000 },
  { group: "ewallet", label: "GoPay", rateFee: 0.035, min: 10, max: 2_000_000 },
  { group: "ewallet", label: "OVO", rateFee: 0.03, min: 100, max: 10_000_000 },
  { group: "ewallet", label: "LinkAja", rateFee: 0.035, min: 10, max: 2_000_000 },
  { group: "ewallet", label: "Virgo", rateFee: 0.025, min: 1_000, max: 10_000_000 },
];

const CURATED_TICKERS = [
  "btc", "eth", "bnbbsc", "trx", "ltc", "ton",
  "usdtbsc", "usdttrc20", "usdterc20", "usdtmatic", "usdtarb", "usdtop", "usdtton", "usdtarc20",
  "usdc", "usdcbsc", "usdcsol", "usdcmatic", "usdcarb", "usdcop", "usdcarc20", "daiarb", "pyusd",
];

const HIGH_MIN_TICKERS = new Set(["usdttrc20", "usdtop", "usdtarc20", "usdcarc20"]);

export const TOPUP_METHODS: readonly TopupMethod[] = [
  ...brands.map(({ group, label, flatFee, rateFee, min, max }) => {
    const option = group === "qris"
      ? { id: "qris", kind: "qris", label, available: true }
      : { kind: "gateway", label };
    const logo = methodLogo(option as PayOption);
    return {
      id: `${group}:${label}`,
      label,
      group,
      logo: logo?.src ?? "",
      darken: logo?.darken,
      flatFee,
      rateFee,
      min,
      max,
    };
  }),
  ...listCryptoAssets()
    .filter((asset) => CURATED_TICKERS.includes(asset.ticker))
    .map((asset) => ({
      id: `crypto:${asset.ticker}`,
      label: asset.symbol,
      group: "crypto" as const,
      network: asset.networkLabel,
      ticker: asset.ticker,
      cryptoGroup: asset.group,
      logo: asset.logo,
      rateFee: 0.01,
      min: HIGH_MIN_TICKERS.has(asset.ticker) ? 35_000 : 15_000,
    })),
];

export const MIN_TOPUP = 10_000;
export const MAX_TOPUP = 100_000_000;

export function parseTopupAmount(raw: string): number {
  const input = raw.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(input)) return 0;
  return Number(input.replace(/\./g, ""));
}

export function validTopupAmount(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount >= MIN_TOPUP && amount <= MAX_TOPUP;
}

export function methodAvailable(amount: number, method: TopupMethod): boolean {
  return (!method.min || amount >= method.min) && (!method.max || amount <= method.max);
}

export function selectedMethod(id: string | null, group: TopupGroup | null, coin: string | null): TopupMethod | null {
  const method = TOPUP_METHODS.find((entry) => entry.id === id);
  if (!method || method.group !== group) return null;
  const networks = TOPUP_METHODS.filter((entry) => entry.group === "crypto" && entry.label === method.label);
  if (method.group === "crypto" && networks.length > 1 && method.label !== coin) return null;
  return method;
}

export function calculateTopupFee(amount: number, method: TopupMethod): number {
  if (typeof method.flatFee === "number") return method.flatFee;
  if (typeof method.rateFee === "number") return Math.round(amount * method.rateFee);
  return 0;
}

export type TopupQuote = {
  amount: number;
  method: TopupMethod;
  fee: number;
  total: number;
};

export function buildTopupQuote(amount: number, method: TopupMethod): TopupQuote | null {
  if (!validTopupAmount(amount) || !methodAvailable(amount, method)) return null;
  const fee = calculateTopupFee(amount, method);
  return { amount, method: { ...method }, fee, total: amount + fee };
}

const REFERENCE_USD_IDR = 16_000;
const SYMBOL_USD_PRICE: Record<string, { price: number; decimals: number }> = {
  BTC: { price: 96_500, decimals: 8 },
  ETH: { price: 3_620, decimals: 6 },
  BNB: { price: 650, decimals: 5 },
  TRX: { price: 0.24, decimals: 2 },
  LTC: { price: 118, decimals: 5 },
  TON: { price: 6.4, decimals: 4 },
  USDT: { price: 1, decimals: 4 },
  USDC: { price: 1, decimals: 4 },
  DAI: { price: 1, decimals: 4 },
  PYUSD: { price: 1, decimals: 4 },
};

export function estimateCryptoAmount(totalIdr: number, symbol: string): string {
  const rate = SYMBOL_USD_PRICE[symbol.toUpperCase()] ?? { price: 1, decimals: 4 };
  const raw = totalIdr / REFERENCE_USD_IDR / rate.price;
  return raw.toFixed(rate.decimals);
}

const VA_PREFIX: Record<string, string> = {
  "BRI Virtual Account": "88810",
  "BCA Virtual Account": "39012",
  "BNI Virtual Account": "88088",
  "Mandiri Virtual Account": "89508",
  "Permata Virtual Account": "85280",
  "CIMB Niaga Virtual Account": "80590",
  "Danamon Virtual Account": "85770",
  "BSI Virtual Account": "90018",
  "BNC Virtual Account (NEO)": "88601",
  "Permata VA Alternative": "85289",
};

export function formatVaNumber(label: string, seedDigits: string): string {
  const prefix = VA_PREFIX[label] ?? "88000";
  const tail = seedDigits.replace(/\D/g, "").padEnd(11, "4").slice(0, 11);
  return `${prefix}${tail}`;
}

export function formatCryptoAddress(ticker: string, code: string): string {
  const suffix = code.replace(/[^A-Z0-9]/gi, "").slice(-8).toLowerCase().padEnd(8, "7");
  if (ticker === "btc") return `bc1qaxv92m8k4r7p3n6w${suffix}z5x`;
  if (ticker === "ltc") return `ltc1qaxv74k2m9p5r3n8w${suffix}t4y`;
  if (ticker === "trx" || ticker === "usdttrc20") return `TAxvara9K2m4R7p8N6w3Q${suffix.slice(0, 6).toUpperCase()}`;
  if (ticker === "ton" || ticker === "usdtton") return `UQAxvara9K2m4R7p8N6w3Q5z${suffix.toUpperCase()}8M`;
  if (ticker === "usdcsol") return `Axv9K2m4R7p8N6w3Q5z1H4L${suffix.toUpperCase()}9P`;
  return `0xA94f3E82c1D5b70A41f92B${suffix}E348`;
}
