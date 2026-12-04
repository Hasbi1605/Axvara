// src/lib/console/dummy-format.ts — helper murni format & agregasi konsol pembeli.
// Tanpa JSX/ikon agar aman diuji unit; dipakai semua halaman (console).

import type { DailySpend, LedgerKind, OrderStatus } from "./dummy";

const rpFormatter = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

/** 184500 -> "Rp184.500" (tanpa spasi, mengikuti gaya harga AXVARA). */
export function formatRp(value: number): string {
  return `Rp${rpFormatter.format(value)}`;
}

/** 184500 -> "+Rp184.500" / -42000 -> "-Rp42.000" untuk mutasi ledger. */
export function formatSignedRp(value: number): string {
  if (value > 0) return `+${formatRp(value)}`;
  if (value < 0) return `-${formatRp(Math.abs(value))}`;
  return formatRp(0);
}

/** Sumbu grafik ringkas: 98500 -> "98 rb", 1250000 -> "1,3 jt". */
export function formatAxisRp(value: number): string {
  if (value >= 1_000_000) {
    const jt = value / 1_000_000;
    return `${jt.toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt`;
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)} rb`;
  return `${value}`;
}

export interface SpendTotals {
  market: number;
  games: number;
  pedia: number;
  total: number;
}

export function sumSpend(days: DailySpend[]): SpendTotals {
  const totals: SpendTotals = { market: 0, games: 0, pedia: 0, total: 0 };
  for (const day of days) {
    totals.market += day.market;
    totals.games += day.games;
    totals.pedia += day.pedia;
  }
  totals.total = totals.market + totals.games + totals.pedia;
  return totals;
}

/** Persentase 0–100 satu lini terhadap total (0 bila total 0). */
export function sharePercent(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 100);
}

export type OrderPaymentState = "paid" | "unpaid" | "checking" | "refunded";

type OrderPresentation = {
  label: string;
  english: string;
  tone: "success" | "progress" | "warning" | "danger" | "neutral";
  payment: OrderPaymentState;
  note: [string, string];
};

export const ORDER_STATUS_META: Record<OrderStatus, OrderPresentation> = {
  menunggu_bayar: {
    label: "Menunggu pembayaran",
    english: "Awaiting payment",
    tone: "warning",
    payment: "unpaid",
    note: [
      "Pembayaran belum diterima. Selesaikan transfer sesuai nominal pada invoice sebelum batas waktu berakhir.",
      "Payment has not been received. Complete the transfer matching the invoice amount before the deadline.",
    ],
  },
  pembayaran_diperiksa: {
    label: "Pembayaran diperiksa",
    english: "Checking payment",
    tone: "warning",
    payment: "checking",
    note: [
      "Pembayaran sedang dicocokkan dengan invoice secara otomatis. Simpan bukti transfer dan hindari membayar dua kali.",
      "Your payment is being matched to the invoice automatically. Keep your receipt and avoid paying twice.",
    ],
  },
  diproses: {
    label: "Diproses",
    english: "Processing",
    tone: "progress",
    payment: "paid",
    note: [
      "Pembayaran diterima. Pesanan sedang disiapkan untuk pengiriman.",
      "Payment received. Your order is being prepared for delivery.",
    ],
  },
  terkirim: {
    label: "Selesai",
    english: "Completed",
    tone: "success",
    payment: "paid",
    note: [
      "Pengiriman selesai.",
      "Delivery is complete.",
    ],
  },
  sebagian: {
    label: "Selesai sebagian",
    english: "Partially completed",
    tone: "warning",
    payment: "paid",
    note: [
      "Sebagian jumlah yang dipesan telah terkirim. Hubungi bantuan untuk menindaklanjuti sisa kuantitas.",
      "Only part of the requested quantity was delivered. Contact support to follow up on the remainder.",
    ],
  },
  perlu_bantuan: {
    label: "Perlu bantuan",
    english: "Needs attention",
    tone: "warning",
    payment: "paid",
    note: [
      "Pengiriman memerlukan pemeriksaan admin. Sertakan nomor invoice saat menghubungi tim bantuan.",
      "This delivery requires manual review by support. Include your invoice number when contacting support.",
    ],
  },
  gagal: {
    label: "Gagal",
    english: "Failed",
    tone: "danger",
    payment: "paid",
    note: [
      "Pembayaran diterima, tetapi pengiriman gagal diproses. Hubungi bantuan untuk kirim ulang atau pengembalian ke Saldo Belanja.",
      "Payment was received, but delivery failed. Contact support for a retry or a refund to your Shopping Balance.",
    ],
  },
  dibatalkan: {
    label: "Dibatalkan",
    english: "Cancelled",
    tone: "neutral",
    payment: "unpaid",
    note: [
      "Pesanan dibatalkan sebelum pembayaran. Buat pesanan baru kapan saja bila masih membutuhkan produk ini.",
      "The order was cancelled before payment. Place a new order anytime if you still need this item.",
    ],
  },
  kedaluwarsa: {
    label: "Kedaluwarsa",
    english: "Expired",
    tone: "neutral",
    payment: "unpaid",
    note: [
      "Batas waktu pembayaran telah berakhir. Jika dana sudah terlanjur terdebit, hubungi bantuan dengan bukti bayar.",
      "The payment window has closed. If funds were already debited, contact support with your payment receipt.",
    ],
  },
  refund_diproses: {
    label: "Refund diproses",
    english: "Refund in progress",
    tone: "progress",
    payment: "paid",
    note: [
      "Pengembalian dana sedang diproses ke Saldo Belanja. Kredit akan tercatat di mutasi setelah selesai.",
      "Your refund to Shopping Balance is in progress. The credit will appear in your balance activity once completed.",
    ],
  },
  dikembalikan: {
    label: "Dana dikembalikan",
    english: "Refunded",
    tone: "success",
    payment: "refunded",
    note: [
      "Dana telah dikreditkan ke Saldo Belanja. Lihat mutasi untuk rincian pengembalian.",
      "Funds have been credited to your Shopping Balance. View your balance activity for full details.",
    ],
  },
};

export const ORDER_PAYMENT_TEXT: Record<OrderPaymentState, [string, string]> = {
  paid: ["Lunas", "Paid"],
  unpaid: ["Belum dibayar", "Unpaid"],
  checking: ["Dalam pemeriksaan", "Under review"],
  refunded: ["Dikembalikan", "Refunded"],
};

export function paymentLabel(payment: OrderPaymentState): [string, string] {
  const pair = ORDER_PAYMENT_TEXT[payment];
  return [pair[0], pair[1]];
}

export const LEDGER_KIND_META: Record<
  LedgerKind,
  { label: string; english: string; tone: "in" | "out" | "pending" }
> = {
  topup: { label: "Top up", english: "Top-up", tone: "in" },
  belanja: { label: "Belanja", english: "Shopping", tone: "out" },
  komisi_masuk: { label: "Komisi masuk", english: "Commission received", tone: "in" },
  komisi_pending: { label: "Komisi menunggu", english: "Commission pending", tone: "pending" },
  transfer_masuk: { label: "Pindah dari Affiliate", english: "Transfer from Affiliate", tone: "in" },
  transfer_keluar: { label: "Pindah ke Belanja", english: "Transfer to Shopping", tone: "out" },
  tarik: { label: "Penarikan", english: "Withdrawal", tone: "out" },
  refund: { label: "Refund", english: "Refund", tone: "in" },
};

export function englishFixture(value: string): string {
  return value
    .replaceAll("Hari ini", "Today")
    .replaceAll("Kemarin", "Yesterday")
    .replace(/\bOkt\b/g, "Oct")
    .replace(/\bMei\b/g, "May")
    .replace(/\bAgu\b/g, "Aug")
    .replace(/\bDes\b/g, "Dec")
    .replaceAll("Profil private", "Private profile")
    .replaceAll("Akun pribadi", "Personal account")
    .replaceAll("Invite tim", "Team invite")
    .replaceAll("Membership Mingguan", "Weekly Membership")
    .replaceAll("Garansi", "Warranty")
    .replaceAll("Proses 1–3 menit", "Processing: 1–3 minutes")
    .replaceAll("Mulai ±15 menit", "Starts in ~15 minutes")
    .replaceAll("video publik", "public video")
    .replaceAll("post publik", "public post")
    .replaceAll("channel publik", "public channel")
    .replaceAll("Instan · tanpa biaya admin", "Instant · no admin fee")
    .replaceAll("Pindah ke Belanja", "Transfer to Shopping")
    .replaceAll("Pindah dari Affiliate", "Transfer from Affiliate")
    .replaceAll("Komisi dari", "Commission from")
    .replaceAll("Tarik Saldo Affiliate ke", "Withdraw Affiliate Balance to")
    .replaceAll("Top up via", "Top up via")
    .replaceAll("dibayar pakai saldo", "paid with balance")
    .replaceAll("kode unik", "unique code")
    .replaceAll("lunas & terkirim", "paid & delivered")
    .replaceAll("cair setelah garansi order selesai (±3 hari)", "available after order warranty ends (about 3 days)")
    .replaceAll("selesai · tanpa biaya admin", "completed · no admin fee")
    .replaceAll("diproses · estimasi 1–15 menit", "processing · estimated 1–15 min")
    .replaceAll("Order gagal kirim · kembali ke saldo", "Order delivery failed · returned to balance")
    .replace(/(\d+) (bulan|tahun|hari)/g, (_, count: string, unit: string) => {
      const english = unit === "bulan" ? "month" : unit === "tahun" ? "year" : "day";
      return count + " " + english + (count === "1" ? "" : "s");
    });
}
