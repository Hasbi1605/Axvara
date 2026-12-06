import type { Locale } from "./locale";

// Wallet balances are always whole IDR, even when catalog prices are displayed in USD.
export function walletAmount(amount: number, locale: Locale): string {
  return locale === "en" ? `IDR ${amount.toLocaleString("en-GB")}` : `Rp${amount.toLocaleString("id-ID")}`;
}

export function walletActivityLabel(reason: string, locale: Locale): string {
  const en = locale === "en";
  switch (reason) {
    case "topup": case "topup_qris": case "topup_crypto": case "topup_gateway": return en ? "Top up" : "Isi Saldo";
    case "order": case "purchase": return en ? "Purchase" : "Pembelian";
    case "refund": return en ? "Refund" : "Pengembalian dana";
    case "affiliate_commission": return en ? "Affiliate commission" : "Komisi Affiliate";
    case "affiliate_transfer": return en ? "Transfer to Shopping" : "Pindah ke Saldo Belanja";
    case "admin_adjustment": return en ? "Admin adjustment" : "Penyesuaian Admin";
    case "bonus": return en ? "Balance bonus" : "Bonus Saldo";
    case "penalty_deduction": return en ? "Admin deduction" : "Pemotongan Admin";
    case "withdrawal": return en ? "Withdrawal" : "Penarikan Saldo";
    case "withdrawal_refund": return en ? "Withdrawal refund" : "Pengembalian Penarikan";
    default: return en ? "Wallet transaction" : "Transaksi Wallet";
  }
}

export function privateWalletMessage(locale: Locale): string {
  return locale === "en" ? "Open a private chat with the bot and send /wallet." : "Buka Wallet di chat pribadi bot dengan /saldo.";
}
