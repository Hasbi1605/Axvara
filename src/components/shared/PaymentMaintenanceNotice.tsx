"use client";

import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { PAYMENT_MAINTENANCE_MESSAGE, PAYMENT_MAINTENANCE_MESSAGE_EN, PAYMENT_MANUAL_ORDER_URL } from "@/lib/payment-maintenance";

const linkClass = "inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl bg-white px-5 py-3 text-sm font-semibold text-[#080C1E] transition hover:bg-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300";

export function PaymentMaintenanceNotice() {
  const en = useDisplayLocale() === "en";
  return (
    <aside aria-label={en ? "Payment notice" : "Pemberitahuan pembayaran"} className="relative border-y border-white/10 bg-white/[0.04]">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p className="max-w-3xl text-sm leading-relaxed text-white/80">{en ? PAYMENT_MAINTENANCE_MESSAGE_EN : PAYMENT_MAINTENANCE_MESSAGE}</p>
        <a href={PAYMENT_MANUAL_ORDER_URL} className={linkClass}>{en ? "Contact admin" : "Hubungi admin"}</a>
      </div>
    </aside>
  );
}

export function ManualOrderPanel() {
  const en = useDisplayLocale() === "en";
  return (
    <section className="mx-auto max-w-xl px-4 py-14 sm:py-20" aria-labelledby="payment-maintenance-title">
      <h1 id="payment-maintenance-title" className="text-3xl font-semibold tracking-tight text-white sm:text-4xl">{en ? "Payments are under maintenance" : "Pembayaran sedang maintenance"}</h1>
      <p className="mt-5 text-base leading-relaxed text-white/70">{en ? "Orders are only accepted via the website or the Telegram bot. If you need help, contact the admin." : "Pemesanan hanya lewat website atau bot Telegram. Jika butuh bantuan, hubungi admin."}</p>
      <a href={PAYMENT_MANUAL_ORDER_URL} className={`${linkClass} mt-7 w-full sm:w-auto`}>{en ? "Contact admin" : "Hubungi admin"}</a>
      <p className="mt-6 text-sm leading-relaxed text-white/60">{en ? "Already paid? Keep your proof of payment and contact the admin with your order code." : "Sudah membayar? Simpan bukti pembayaran dan hubungi admin dengan kode pesananmu."}</p>
    </section>
  );
}
