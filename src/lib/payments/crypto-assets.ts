// Katalog koin crypto yang BOLEH pernah ditawarkan AXVARA.
// Sumber kebenaran tunggal: koin di luar peta ini tidak pernah tampil walau
// diaktifkan di dashboard NOWPayments. Daftar aktif/minimum realtime berasal
// dari snapshot D1 (market-snapshot.ts), bukan dari file ini.
//
// Keputusan owner 5 Desember 2026:
//   NOWPayments dipangkas khusus stablecoin USDT pada 4 jaringan pilihan
//   (BNB Smart Chain BEP20, Polygon, Tron TRC20, TON) agar menu ringkas,
//   refresh snapshot bebas 429, dan menghindari salah ketik 8 desimal pada
//   koin volatil bernilai tinggi (kasus AXP-20261205-9213A13F BNB 0,0011 vs 0,00110028).
//   Invoice lama di D1 (BTC/ETH/BNB/TRX/USDC/dll.) tetap aman dibaca/direkonsiliasi
//   lewat fallback ticker pada read path (payment-view.ts) & nowpayments.ts.
//
// Sengaja DIKECUALIKAN:
//   btclightning — alamat bayar berupa invoice sekali pakai (kompatibilitas wallet).
//   usddtrc20, tusdtrc20 — riwayat de-peg; owner menyarankan dinonaktifkan.
//   Koin volatil (btc, eth, bnbbsc, trx, ltc, ton) & stablecoin non-USDT (usdc*, dai, pyusd, fdusd, usdp).
//   Semua aset yang butuh memo / extra id (tidak ada di daftar kurasi ini).

export type CryptoAssetGroup = "popular" | "stable";

export type CryptoAsset = {
  ticker: string; // kode NOWPayments lowercase
  symbol: string;
  name: string;
  network: string; // kode jaringan NOWPayments
  networkLabel: string;
  group: CryptoAssetGroup;
  order: number;
  logo: string;
};

type Seed = [ticker: string, symbol: string, name: string, network: string, networkLabel: string];

const POPULAR: Seed[] = [];

const STABLE: Seed[] = [
  ["usdtbsc", "USDT", "Tether USD", "bsc", "BNB Smart Chain"],
  ["usdtmatic", "USDT", "Tether USD", "matic", "Polygon"],
  ["usdttrc20", "USDT", "Tether USD", "trx", "Tron (TRC20)"],
  ["usdtton", "USDT", "Tether USD", "ton", "TON"],
];

function build(seeds: Seed[], group: CryptoAssetGroup, startOrder: number): CryptoAsset[] {
  return seeds.map(([ticker, symbol, name, network, networkLabel], index) => ({
    ticker, symbol, name, network, networkLabel, group, order: startOrder + index,
    logo: `/payments/coins/${ticker}.svg`,
  }));
}

/** Urutan tampil: populer dulu, lalu stablecoin. */
export const CRYPTO_ASSETS: readonly CryptoAsset[] = Object.freeze([
  ...build(POPULAR, "popular", 1),
  ...build(STABLE, "stable", 101),
]);

const BY_TICKER: ReadonlyMap<string, CryptoAsset> = new Map(CRYPTO_ASSETS.map((asset) => [asset.ticker, asset]));

export function getCryptoAsset(ticker: unknown): CryptoAsset | null {
  if (typeof ticker !== "string") return null;
  return BY_TICKER.get(ticker.trim().toLowerCase()) ?? null;
}

export function isCuratedCryptoTicker(ticker: unknown): boolean {
  return getCryptoAsset(ticker) !== null;
}

export function listCryptoAssets(): readonly CryptoAsset[] {
  return CRYPTO_ASSETS;
}
