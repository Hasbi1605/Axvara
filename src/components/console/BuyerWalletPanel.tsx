"use client";
import { useConsoleWallet } from "./useConsoleWallet";
import { useConsolePreferences } from "./ConsolePreferences";
import { WalletCard } from "./WalletCard";
import { Panel, GhostLink } from "./ui";
import { walletActivityLabel, walletAmount } from "@/lib/i18n/wallet";

export function BuyerWalletPanel({ botUrl, topup = false }: { botUrl: string | null; topup?: boolean }) {
  const { wallet,failed,refresh } = useConsoleWallet();
  const { t, locale } = useConsolePreferences();
  const amount = (value: number) => walletAmount(value, locale);
  const title = topup ? t("Isi Saldo Belanja", "Top up Shopping Balance") : t("Saldo & Mutasi", "Wallet & Activity");
  return <div className="min-w-0 space-y-5">
    <h1 className="font-display text-[28px] font-semibold tracking-tight text-stone-900">{title}</h1>
    {!wallet ? <Panel><p role="status">{failed ? t("Saldo belum bisa dimuat.", "Could not load your balance.") : t("Memuat saldo…", "Loading balance…")}</p>{failed && <button className="min-h-11 underline" onClick={refresh}>{t("Coba lagi", "Try again")}</button>}</Panel> : <>
      <div className="grid min-w-0 gap-5 md:grid-cols-2">
        <WalletCard tag={t("BELANJA", "SHOPPING")} title={t("Saldo Belanja","Shopping Balance")} amount={amount(wallet.shopping)} description={t("Bertambah setelah pembayaran terkonfirmasi.","Top-ups appear after payment is confirmed.")}>{null}</WalletCard>
        {!topup && <WalletCard bronze title={t("Saldo Affiliate","Affiliate Balance")} amount={amount(wallet.affiliate)} description={t("Dicatat terpisah dari Saldo Belanja.","Recorded separately from your Shopping Balance.")}>{null}</WalletCard>}
      </div>
      <Panel labelledBy="telegram-wallet"><h2 id="telegram-wallet" className="text-base font-semibold">{wallet.linked ? t("Telegram terhubung", "Telegram linked") : t("Telegram belum terhubung", "Telegram not linked")}</h2>
        <p className="my-3 text-sm">{wallet.linked ? t("Buka Wallet → Isi Saldo di chat pribadi untuk memilih nominal dan metode pembayaran.","Open Wallet → Top up in your private chat to choose an amount and payment method.") : t("Untuk isi saldo dari bot, buka Wallet → Hubungkan akun di chat pribadi Telegram. Belanja langsung tidak memerlukan penautan.","To top up from the bot, open Wallet → Link account in your private Telegram chat. Linking is optional for direct purchases.")}</p>
        {botUrl ? <a className="inline-flex min-h-11 items-center rounded-[10px] cx-primary px-4 text-sm font-semibold text-white" href={botUrl} rel="noreferrer">{t("Buka Wallet di Telegram","Open Wallet in Telegram")}</a> : <p className="text-sm">{t("Bot uji lokal:","Local test bot:")} <code>{t("/saldo","/wallet")}</code></p>}
      </Panel>
      {!topup ? <Panel labelledBy="mutasi-title"><h2 id="mutasi-title" className="text-base font-semibold">{t("Mutasi terbaru", "Recent activity")}</h2>
        {wallet.history.length === 0 ? <p className="mt-3 text-sm">{t("Belum ada transaksi.","No transactions yet.")}</p> : <ul className="mt-3 divide-y divide-stone-200">
          {wallet.history.map(entry => <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm"><div className="min-w-0"><strong>{walletActivityLabel(entry.reason,locale)}</strong><p className="break-all text-xs">{entry.reference} · {entry.created_at} UTC</p></div>
            <div className="text-right"><strong>{entry.amount>0?"+":entry.amount<0?"−":""}{amount(Math.abs(entry.amount))}</strong><p className="text-xs">{entry.wallet_kind === "shopping" ? t("Belanja","Shopping") : "Affiliate"} · {amount(entry.balance_after)}</p></div></li>)}
        </ul>}<button className="mt-3 min-h-11 text-sm underline" onClick={refresh}>{t("Perbarui saldo", "Refresh balance")}</button></Panel> : <GhostLink href="/akun/saldo">{t("Lihat mutasi", "View activity")}</GhostLink>}
    </>}
  </div>;
}
