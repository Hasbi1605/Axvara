// src/lib/console/dummy.ts — DATA DUMMY untuk pratinjau lokal AXVARA Console.
//
// File ini HANYA dipakai route (console) selama fase desain. Semua angka,
// pesanan, mutasi, dan referral di sini fiktif tapi realistis mengikuti
// produk nyata AXVARA (Market/Games/Pedia). Saat backend akun nyata jadi,
// modul ini diganti query D1 tanpa mengubah kontrak tampilan di komponen.
//
// Helper murni (format & agregasi) dipisah ke dummy-format.ts agar bisa
// diuji tanpa menarik ikon Lucide ke test runner.


export type ConsoleLine = "market" | "games" | "pedia";

export type OrderStatus =
  | "terkirim"
  | "diproses"
  | "menunggu_bayar"
  | "perlu_bantuan"
  | "gagal"
  | "pembayaran_diperiksa"
  | "sebagian"
  | "dibatalkan"
  | "kedaluwarsa"
  | "refund_diproses"
  | "dikembalikan";

export interface ConsoleOrder {
  code: string;
  line: ConsoleLine;
  product: string;
  detail: string;
  /** Logo/gambar produk nyata dari katalog (bukan ikon generik). */
  image: string;
  imageAlt: string;
  paidWith: string;
  amount: number;
  status: OrderStatus;
  timeLabel: string;
}

export type WalletKind = "belanja" | "affiliate";

export type LedgerKind =
  | "topup"
  | "belanja"
  | "komisi_masuk"
  | "komisi_pending"
  | "transfer_masuk"
  | "transfer_keluar"
  | "tarik"
  | "refund";

export interface LedgerEntry {
  id: string;
  /** Kantong yang berubah. Komisi pending belum masuk kantong mana pun. */
  wallet: WalletKind;
  kind: LedgerKind;
  title: string;
  note: string;
  amount: number; // rupiah, negatif = keluar dari kantong ini
  balanceAfter: number; // sisa kantong ini setelah transaksi
  timeLabel: string;
  refCode?: string;
}

export interface ReferralRow {
  name: string;
  joinedLabel: string;
  orders: number;
  spent: number;
  commission: number;
  state: "cair" | "menunggu" | "dibatalkan";
}

export interface DailySpend {
  label: string;
  market: number;
  games: number;
  pedia: number;
}

export interface ConsoleProduct {
  name: string;
  line: ConsoleLine;
  price: number;
  note: string;
  /** Logo/gambar produk nyata dari katalog (bukan ikon generik). */
  image: string;
  imageAlt: string;
  tag?: string;
}

export const DUMMY_USER = {
  name: "Terry Delvon",
  email: "terry@example.com",
  wa: "0812-0000-0000",
  initials: "TD",
  memberSince: "Okt 2026",
  referralCode: "TERRY26",
  referralLink: "https://axvara.tech/r/TERRY26",
  telegramLinked: true,
  telegramHandle: "@terrydelvon",
  googleLinked: true,
} as const;

/**
 * Dua kantong terpisah (pola WR):
 * - Saldo Belanja: hasil top up & refund, khusus checkout. Tidak dapat ditarik.
 * - Saldo Affiliate: komisi tersedia. Bisa dipindah ke Belanja atau ditarik.
 */
export const DUMMY_SHOPPING_BALANCE = 184_500;
export const DUMMY_AFFILIATE_BALANCE = 41_950;

/** Alias lama untuk jangkar Saldo Belanja selama migrasi UI dummy. */
export const DUMMY_BALANCE = DUMMY_SHOPPING_BALANCE;


/** Total komisi cair sepanjang waktu pada contoh (termasuk yang sudah dipindah/ditarik). */
export const DUMMY_COMMISSION_EARNED = 96_950;

/** Ambang minimal penarikan saldo (Rp). */
export const WITHDRAW_MIN = 50_000;

/** Batas gratis biaya admin penarikan per bulan (Rp) — dummy kebijakan. */
export const WITHDRAW_FREE_LIMIT = 500_000;

export const DUMMY_ORDERS: ConsoleOrder[] = [
  {
    code: "AXV-20261203-9K2M4QQ4",
    line: "market",
    product: "Netflix Premium 4K",
    detail: "Profil private · 1 bulan",
    image: "/icons/netflix.svg", imageAlt: "Logo Netflix",
    paidWith: "Saldo",
    amount: 42_000,
    status: "terkirim",
    timeLabel: "Hari ini, 09.41",
  },
  {
    code: "AXG-20261202-7T1P9DQ4",
    line: "games",
    product: "Mobile Legends · 86 Diamond",
    detail: "ID 88412093 (2201) · Server ID",
    image: "/brand/games/mobile-legends-icon.webp", imageAlt: "Logo Mobile Legends",
    paidWith: "Saldo",
    amount: 19_800,
    status: "terkirim",
    timeLabel: "Kemarin, 21.07",
  },
  {
    code: "AXV-20261202-8R3N6WQ4",
    line: "market",
    product: "ChatGPT Plus",
    detail: "Akun pribadi · Garansi 25 hari",
    image: "/icons/openai.svg", imageAlt: "Logo ChatGPT",
    paidWith: "QRIS",
    amount: 79_000,
    status: "diproses",
    timeLabel: "Kemarin, 18.32",
  },
  {
    code: "AXP-20261202-5M8K2LQ4",
    line: "pedia",
    product: "Instagram Followers",
    detail: "1.000 followers · @terry.daily",
    image: "/icons/platforms/instagram.svg", imageAlt: "Logo Instagram",
    paidWith: "Saldo",
    amount: 27_500,
    status: "diproses",
    timeLabel: "Kemarin, 15.20",
  },
  {
    code: "AXV-20261202-6B4X8CQ4",
    line: "market",
    product: "Spotify Premium",
    detail: "Individual · 3 bulan",
    image: "/icons/spotify.svg", imageAlt: "Logo Spotify",
    paidWith: "Saldo",
    amount: 51_000,
    status: "menunggu_bayar",
    timeLabel: "Kemarin, 11.05",
  },
  {
    code: "AXV-20261128-4D9F1HQ4",
    line: "market",
    product: "Canva Pro",
    detail: "Team invite · 1 tahun",
    image: "/icons/canva.svg", imageAlt: "Logo Canva",
    paidWith: "QRIS",
    amount: 38_000,
    status: "terkirim",
    timeLabel: "28 Nov, 20.14",
  },
  {
    code: "AXG-20261127-3W7E5RQ4",
    line: "games",
    product: "Free Fire · Membership Mingguan",
    detail: "ID 55120934",
    image: "/brand/games/free-fire-icon.webp", imageAlt: "Logo Free Fire",
    paidWith: "Saldo",
    amount: 29_000,
    status: "terkirim",
    timeLabel: "27 Nov, 08.52",
  },
  {
    code: "AXV-20261125-2P6L9KQ4",
    line: "market",
    product: "CapCut Pro",
    detail: "Akun pribadi · 1 bulan",
    image: "/icons/capcut.svg", imageAlt: "Logo CapCut",
    paidWith: "QRIS",
    amount: 24_000,
    status: "dikembalikan",
    timeLabel: "25 Nov, 19.40",
  },
  { code: "AXV-20261124-1H8D4FQ4", line: "market", product: "YouTube Premium", detail: "Individual · 1 bulan", image: "/icons/youtube.svg", imageAlt: "Logo YouTube", paidWith: "Saldo", amount: 18_500, status: "terkirim", timeLabel: "24 Nov, 14.18" },
  { code: "AXV-20261124-9S2A7MQ4", line: "market", product: "Spotify Premium", detail: "Individual · 1 bulan", image: "/icons/spotify.svg", imageAlt: "Logo Spotify", paidWith: "QRIS", amount: 17_500, status: "pembayaran_diperiksa", timeLabel: "24 Nov, 09.03" },
  { code: "AXG-20261123-8F3K1PQ4", line: "games", product: "Mobile Legends · 172 Diamond", detail: "ID 88412093 (2201)", image: "/brand/games/mobile-legends-icon.webp", imageAlt: "Logo Mobile Legends", paidWith: "Saldo", amount: 39_500, status: "terkirim", timeLabel: "23 Nov, 22.47" },
  { code: "AXP-20261123-7N4B8VQ4", line: "pedia", product: "TikTok Likes", detail: "500 likes · video publik", image: "/icons/platforms/tiktok.svg", imageAlt: "Logo TikTok", paidWith: "Saldo", amount: 12_000, status: "terkirim", timeLabel: "23 Nov, 17.26" },
  { code: "AXV-20261122-6K9P2DQ4", line: "market", product: "Canva Pro", detail: "Invite tim · 1 bulan", image: "/icons/canva.svg", imageAlt: "Logo Canva", paidWith: "QRIS", amount: 14_000, status: "terkirim", timeLabel: "22 Nov, 20.11" },
  { code: "AXV-20261122-5M1X8QQ4", line: "market", product: "ChatGPT Go", detail: "Akun pribadi · 3 bulan", image: "/icons/openai.svg", imageAlt: "Logo ChatGPT", paidWith: "Saldo", amount: 119_000, status: "terkirim", timeLabel: "22 Nov, 12.38" },
  { code: "AXG-20261121-4R7T2LQ4", line: "games", product: "Free Fire · 70 Diamond", detail: "ID 55120934", image: "/brand/games/free-fire-icon.webp", imageAlt: "Logo Free Fire", paidWith: "QRIS", amount: 9_800, status: "terkirim", timeLabel: "21 Nov, 19.54" },
  { code: "AXV-20261121-3W5E9RQ4", line: "market", product: "Netflix Premium 4K", detail: "Sharing · 1 bulan", image: "/icons/netflix.svg", imageAlt: "Logo Netflix", paidWith: "Saldo", amount: 31_000, status: "terkirim", timeLabel: "21 Nov, 08.29" },
  { code: "AXP-20261120-2D6F4HQ4", line: "pedia", product: "Instagram Likes", detail: "1.000 likes · post publik", image: "/icons/platforms/instagram.svg", imageAlt: "Logo Instagram", paidWith: "Saldo", amount: 9_500, status: "sebagian", timeLabel: "20 Nov, 16.42" },
  { code: "AXV-20261120-1P3L7KQ4", line: "market", product: "Spotify Premium", detail: "Duo · 1 bulan", image: "/icons/spotify.svg", imageAlt: "Logo Spotify", paidWith: "QRIS", amount: 24_500, status: "dibatalkan", timeLabel: "20 Nov, 10.15" },
  { code: "AXG-20261119-9H2K5MQ4", line: "games", product: "PUBG Mobile · 60 UC", detail: "ID 61120948", image: "/brand/games/pubg-mobile-icon.webp", imageAlt: "Logo PUBG Mobile", paidWith: "Saldo", amount: 14_500, status: "kedaluwarsa", timeLabel: "19 Nov, 21.33" },
  { code: "AXV-20261119-8B4N6CQ4", line: "market", product: "CapCut Pro", detail: "Akun pribadi · 1 bulan", image: "/icons/capcut.svg", imageAlt: "Logo CapCut", paidWith: "Saldo", amount: 24_000, status: "refund_diproses", timeLabel: "19 Nov, 13.07" },
  { code: "AXP-20261118-6T8R3EQ4", line: "pedia", product: "YouTube Subscribers", detail: "100 subscribers · channel publik", image: "/icons/platforms/youtube.svg", imageAlt: "Logo YouTube", paidWith: "QRIS", amount: 21_000, status: "perlu_bantuan", timeLabel: "18 Nov, 18.51" },
  { code: "AXV-20261118-7F1D5SQ4", line: "market", product: "Canva Pro", detail: "Team invite · 1 tahun", image: "/icons/canva.svg", imageAlt: "Logo Canva", paidWith: "Saldo", amount: 38_000, status: "terkirim", timeLabel: "18 Nov, 09.24" },
  { code: "AXG-20261117-5P9O2IQ4", line: "games", product: "Genshin Impact · Genesis Crystal 60", detail: "UID 812209345 · Asia", image: "/brand/games/genshin-impact-icon.webp", imageAlt: "Logo Genshin Impact", paidWith: "QRIS", amount: 15_500, status: "terkirim", timeLabel: "17 Nov, 20.46" },
  { code: "AXV-20261117-4X7C1VQ4", line: "market", product: "YouTube Premium", detail: "Family · 1 bulan", image: "/icons/youtube.svg", imageAlt: "Logo YouTube", paidWith: "Saldo", amount: 22_000, status: "gagal", timeLabel: "17 Nov, 11.12" },
];

export const DUMMY_LEDGER: LedgerEntry[] = [
  {
    id: "led-01",
    wallet: "belanja",
    kind: "belanja",
    title: "Netflix Premium 4K",
    note: "Market · dibayar pakai saldo",
    amount: -42_000,
    balanceAfter: 184500,
    timeLabel: "Hari ini, 09.41",
    refCode: "AXV-20261203-9K2M4QQ4",
  },
  {
    id: "led-02",
    wallet: "belanja",
    kind: "topup",
    title: "Top up via QRIS",
    note: "DANA · kode unik 142",
    amount: 150_000,
    balanceAfter: 226500,
    timeLabel: "Hari ini, 09.12",
  },
  {
    id: "led-03",
    wallet: "affiliate",
    kind: "komisi_masuk",
    title: "Komisi dari Rizky Pratama",
    note: "Affiliate · order AXV-8H2K1P lunas & terkirim",
    amount: 6_300,
    balanceAfter: 41950,
    timeLabel: "Kemarin, 22.18",
  },
  {
    id: "led-04",
    wallet: "belanja",
    kind: "belanja",
    title: "Mobile Legends · 86 Diamond",
    note: "Games · dibayar pakai saldo",
    amount: -19_800,
    balanceAfter: 161800,
    timeLabel: "Kemarin, 21.07",
    refCode: "AXG-20261202-7T1P9DQ4",
  },
  {
    id: "led-05",
    wallet: "belanja",
    kind: "belanja",
    title: "Instagram Followers 1.000",
    note: "Pedia · dibayar pakai saldo",
    amount: -27_500,
    balanceAfter: 172300,
    timeLabel: "Kemarin, 15.20",
    refCode: "AXP-20261202-5M8K2LQ4",
  },
  {
    id: "led-06",
    wallet: "affiliate",
    kind: "komisi_pending",
    title: "Komisi dari Salsa Nabila",
    note: "Affiliate · cair setelah garansi order selesai (±3 hari)",
    amount: 4_750,
    balanceAfter: 37200,
    timeLabel: "Kemarin, 13.02",
  },
  {
    id: "led-07",
    wallet: "affiliate",
    kind: "tarik",
    title: "Tarik Saldo Affiliate ke DANA",
    note: "0838•••9171 · selesai · tanpa biaya admin",
    amount: -100_000,
    balanceAfter: 31950,
    timeLabel: "28 Nov, 10.26",
  },
  {
    id: "led-08",
    wallet: "belanja",
    kind: "topup",
    title: "Top up via BCA Virtual Account",
    note: "Sekalipay Gateway",
    amount: 200_000,
    balanceAfter: 210000,
    timeLabel: "27 Nov, 19.03",
  },
  {
    id: "led-09",
    wallet: "belanja",
    kind: "belanja",
    title: "Free Fire · Membership Mingguan",
    note: "Games · dibayar pakai saldo",
    amount: -29_000,
    balanceAfter: 148500,
    timeLabel: "27 Nov, 08.52",
    refCode: "AXG-20261127-3W7E5RQ4",
  },
  {
    id: "led-10",
    wallet: "belanja",
    kind: "refund",
    title: "Refund CapCut Pro",
    note: "Order gagal kirim · kembali ke saldo",
    amount: 24_000,
    balanceAfter: 172500,
    timeLabel: "25 Nov, 20.02",
    refCode: "AXV-20261125-2P6L9KQ4",
  },
  {
    id: "led-11",
    wallet: "affiliate",
    kind: "komisi_masuk",
    title: "Komisi dari Dimas Arya",
    note: "Affiliate · order AXV-5T9R2M lunas & terkirim",
    amount: 8_150,
    balanceAfter: 35650,
    timeLabel: "24 Nov, 16.44",
  },
];

export const DUMMY_REFERRALS: ReferralRow[] = [
  { name: "Rizky Pratama", joinedLabel: "30 Nov", orders: 3, spent: 186_000, commission: 12_650, state: "cair" },
  { name: "Salsa Nabila", joinedLabel: "29 Nov", orders: 1, spent: 79_000, commission: 4_750, state: "menunggu" },
  { name: "Dimas Arya", joinedLabel: "24 Nov", orders: 5, spent: 342_500, commission: 21_400, state: "cair" },
  { name: "Putri Maharani", joinedLabel: "21 Nov", orders: 2, spent: 118_000, commission: 7_900, state: "cair" },
  { name: "Fajar Nugroho", joinedLabel: "18 Nov", orders: 1, spent: 42_000, commission: 2_500, state: "dibatalkan" },
];

export const DUMMY_COMMISSION_PENDING = DUMMY_REFERRALS
  .filter(row => row.state === "menunggu")
  .reduce((sum, row) => sum + row.commission, 0);

/** Belanja 30 hari terakhir (Rp) per lini untuk semua rentang grafik Overview. */
export const DUMMY_DAILY_SPEND: DailySpend[] = [
  { label: "3 Nov", market: 0, games: 19_800, pedia: 0 },
  { label: "4 Nov", market: 42_000, games: 0, pedia: 0 },
  { label: "5 Nov", market: 0, games: 0, pedia: 0 },
  { label: "6 Nov", market: 0, games: 0, pedia: 12_000 },
  { label: "7 Nov", market: 38_000, games: 29_000, pedia: 0 },
  { label: "8 Nov", market: 0, games: 0, pedia: 0 },
  { label: "9 Nov", market: 24_000, games: 0, pedia: 18_000 },
  { label: "10 Nov", market: 0, games: 59_000, pedia: 0 },
  { label: "11 Nov", market: 79_000, games: 0, pedia: 0 },
  { label: "12 Nov", market: 0, games: 0, pedia: 0 },
  { label: "13 Nov", market: 0, games: 0, pedia: 27_500 },
  { label: "14 Nov", market: 38_000, games: 19_800, pedia: 0 },
  { label: "15 Nov", market: 0, games: 0, pedia: 0 },
  { label: "16 Nov", market: 0, games: 29_000, pedia: 0 },
  { label: "17 Nov", market: 24_000, games: 0, pedia: 12_000 },
  { label: "18 Nov", market: 0, games: 19_800, pedia: 0 },
  { label: "19 Nov", market: 24_000, games: 0, pedia: 0 },
  { label: "20 Nov", market: 0, games: 19_800, pedia: 12_000 },
  { label: "21 Nov", market: 38_000, games: 0, pedia: 0 },
  { label: "22 Nov", market: 15_500, games: 29_000, pedia: 0 },
  { label: "23 Nov", market: 0, games: 0, pedia: 27_500 },
  { label: "24 Nov", market: 64_000, games: 33_500, pedia: 0 },
  { label: "25 Nov", market: 24_000, games: 0, pedia: 18_000 },
  { label: "26 Nov", market: 0, games: 59_000, pedia: 0 },
  { label: "27 Nov", market: 41_000, games: 29_000, pedia: 22_500 },
  { label: "28 Nov", market: 38_000, games: 0, pedia: 0 },
  { label: "29 Nov", market: 79_000, games: 48_800, pedia: 31_000 },
  { label: "30 Nov", market: 52_000, games: 27_500, pedia: 0 },
  { label: "1 Des", market: 98_500, games: 19_800, pedia: 27_500 },
  { label: "2 Des", market: 42_000, games: 0, pedia: 0 },
];

export const DUMMY_PRODUCTS: ConsoleProduct[] = [
  { name: "ChatGPT Plus", line: "market", price: 79_000, note: "Garansi 25 hari", image: "/icons/openai.svg", imageAlt: "Logo ChatGPT", tag: "Terlaris" },
  { name: "Netflix Premium 4K", line: "market", price: 42_000, note: "Profil private", image: "/icons/netflix.svg", imageAlt: "Logo Netflix" },
  { name: "Mobile Legends · 86 DM", line: "games", price: 19_800, note: "Proses 1–3 menit", image: "/brand/games/mobile-legends-icon.webp", imageAlt: "Logo Mobile Legends" },
  { name: "IG Followers 1.000", line: "pedia", price: 27_500, note: "Mulai ±15 menit", image: "/icons/platforms/instagram.svg", imageAlt: "Logo Instagram" },
  { name: "Canva Pro 1 Tahun", line: "market", price: 38_000, note: "Invite tim", image: "/icons/canva.svg", imageAlt: "Logo Canva" },
  { name: "Spotify Premium", line: "market", price: 51_000, note: "Individual · 3 bulan", image: "/icons/spotify.svg", imageAlt: "Logo Spotify" },
];

export const LINE_META: Record<ConsoleLine, { label: string; short: string; href: string }> = {
  market: { label: "AXVARA Market", short: "Market", href: "/" },
  games: { label: "AXVARA Games", short: "Games", href: "/games" },
  pedia: { label: "AXVARA Pedia", short: "Pedia", href: "/pedia" },
};

