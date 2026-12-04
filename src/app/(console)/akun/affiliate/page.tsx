"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, Copy, Link2, Wallet } from "lucide-react";
import { CxIcon } from "@/components/console/CxIcon";
import styles from "@/components/console/AffiliateHero.module.css";
import { DUMMY_REFERRALS, DUMMY_USER, type ReferralRow } from "@/lib/console/dummy";
import { englishFixture, formatRp } from "@/lib/console/dummy-format";
import { walletAmount } from "@/lib/i18n/wallet";
import { Badge, Segmented } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useConsoleWallet } from "@/components/console/useConsoleWallet";
import { useOptionalToast } from "@/components/ui/Toast";

type StateFilter = "semua" | ReferralRow["state"];

const STATE_META = {
  cair: { label: ["Sudah cair", "Paid out"], tone: "success" as const },
  menunggu: { label: ["Menunggu garansi", "Awaiting warranty"], tone: "gold" as const },
  dibatalkan: { label: ["Dibatalkan", "Cancelled"], tone: "danger" as const },
};

function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
}

export default function ConsoleAffiliatePage() {
  const { t, locale } = useConsolePreferences();
  const { wallet } = useConsoleWallet();
  const toast = useOptionalToast();
  const [copied, setCopied] = useState<"link" | "code" | null>(null);
  const [stateFilter, setStateFilter] = useState<StateFilter>("semua");

  const totals = useMemo(() => {
    const cair = DUMMY_REFERRALS.filter((r) => r.state === "cair").reduce((s, r) => s + r.commission, 0);
    const spent = DUMMY_REFERRALS.reduce((s, r) => s + r.spent, 0);
    const orders = DUMMY_REFERRALS.reduce((s, r) => s + r.orders, 0);
    const pending = DUMMY_REFERRALS.filter((r) => r.state === "menunggu").reduce((s, r) => s + r.commission, 0);
    return { cair, pending, spent, orders, people: DUMMY_REFERRALS.length };
  }, []);

  const referrals = useMemo(
    () => (stateFilter === "semua" ? DUMMY_REFERRALS : DUMMY_REFERRALS.filter((row) => row.state === stateFilter)),
    [stateFilter],
  );

  const translated = (value: string) => (locale === "en" ? englishFixture(value) : value);

  const copy = async (kind: "link" | "code") => {
    const text = kind === "link" ? DUMMY_USER.referralLink : DUMMY_USER.referralCode;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      toast.success(kind === "link" ? t("Link referral tersalin.", "Referral link copied.") : t("Kode referral tersalin.", "Referral code copied."));
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error(t("Gagal menyalin. Salin manual: ", "Copy failed. Copy manually: ") + text);
    }
  };

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">Affiliate</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/akun/saldo?wallet=affiliate" className="inline-flex min-h-10 items-center gap-2 rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700">
            <CxIcon icon={Wallet} size={14} /> {t("Kelola Saldo Affiliate", "Manage Affiliate Balance")}
          </Link>
          <Link href="/akun/saldo?wallet=affiliate#mutasi-title" className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 hover:text-stone-900">
            {t("Lihat mutasi komisi", "View commission activity")} <CxIcon icon={ArrowRight} size={14} />
          </Link>
        </div>
      </div>

      <section aria-labelledby="affiliate-code-title" className={styles.hero}>
        <img src="/console/axvara-mascot-affiliate.webp" alt="" aria-hidden="true" className={styles.mascot} />
        <div className={styles.content}>
          <div className={styles.heroHeader}>
            <p className={styles.eyebrow}>{t("Program referral AXVARA", "AXVARA referral program")}</p>
            <h2 id="affiliate-code-title" className="mt-2 font-display text-xl font-medium tracking-tight text-white sm:text-2xl">
              {t("Kode referral kamu", "Your referral code")}
            </h2>

            <div className={styles.codeRow}>
              <span className={`${styles.codeValue} cx-num`}>{DUMMY_USER.referralCode}</span>
              <button
                type="button"
                onClick={() => void copy("code")}
                className={styles.codeCopy}
              >
                {copied === "code" ? <CxIcon icon={Check} size={14} /> : <CxIcon icon={Copy} size={14} />}
                {copied === "code" ? t("Kode tersalin", "Code copied") : t("Salin kode", "Copy code")}
              </button>
            </div>
          </div>

          <p className="mt-3.5 max-w-[520px] text-[13px] leading-relaxed text-[#dfd5c8]">
            {t("Komisi masuk ke Saldo Affiliate setelah masa garansi pesanan selesai.", "Commission enters your Affiliate Balance after the order warranty period ends.")}
          </p>

          <div className={styles.linkBar}>
            <div className={styles.linkInput}>
              <CxIcon icon={Link2} className="shrink-0 text-[#e5cca8]" />
              <span className={`${styles.linkText} cx-num`}>{DUMMY_USER.referralLink}</span>
            </div>
            <button type="button" onClick={() => void copy("link")} className={styles.heroPrimary}>
              {copied === "link" ? <CxIcon icon={Check} size={16} /> : <CxIcon icon={Copy} size={16} />}
              {copied === "link" ? t("Tersalin", "Copied") : t("Salin link", "Copy link")}
            </button>
          </div>
        </div>
      </section>

      <section aria-label={t("Ringkasan affiliate", "Affiliate summary")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Link href="/akun/saldo?wallet=affiliate" className="cx-panel flex min-w-0 flex-col p-4 transition-colors hover:border-stone-400 sm:p-5">
          <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-stone-700">
            <span>{t("Saldo Affiliate tersedia", "Available Affiliate Balance")}</span>
            <CxIcon icon={ArrowUpRight} size={14} className="shrink-0 text-stone-500" />
          </span>
          <strong className="cx-num mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">{wallet ? walletAmount(wallet.affiliate, locale) : "—"}</strong>
          <span className="mt-1.5 text-xs text-stone-600">{t("Siap dipindah atau ditarik", "Ready to transfer or withdraw")}</span>
        </Link>

        <div className="cx-panel flex min-w-0 flex-col p-4 sm:p-5">
          <span className="text-[13px] font-medium text-stone-700">{t("Menunggu garansi", "Awaiting warranty")}</span>
          <strong className="cx-num mt-2 font-display text-[22px] font-semibold tracking-tight text-amber-800 sm:text-[26px]">{formatRp(totals.pending)}</strong>
          <span className="mt-1.5 text-xs text-stone-600">{t("Otomatis cair usai garansi", "Released after warranty")}</span>
        </div>

        <div className="cx-panel flex min-w-0 flex-col p-4 sm:p-5">
          <span className="text-[13px] font-medium text-stone-700">{t("Teman bergabung", "Friends joined")}</span>
          <strong className="cx-num mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">{totals.people} {t("orang", "people")}</strong>
          <span className="mt-1.5 text-xs text-stone-600">{totals.orders} {t("pesanan referral tercatat", "referral orders recorded")}</span>
        </div>

        <div className="cx-panel flex min-w-0 flex-col p-4 sm:p-5">
          <span className="text-[13px] font-medium text-stone-700">{t("Belanja referral", "Referral spending")}</span>
          <strong className="cx-num mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">{formatRp(totals.spent)}</strong>
          <span className="mt-1.5 text-xs text-stone-600">{t("Komisi cair", "Paid out commissions")} {formatRp(totals.cair)}</span>
        </div>
      </section>

      <div className="grid min-w-0 gap-4 2xl:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="referral-title" className="overflow-hidden rounded-xl border border-stone-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-6">
            <div>
              <h2 id="referral-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Referral terakhir", "Recent referrals")}</h2>
            </div>
            <Segmented
              label={t("Filter status referral", "Filter referral status")}
              value={stateFilter}
              onChange={setStateFilter}
              options={[
                { value: "semua", label: t("Semua", "All") },
                { value: "cair", label: t("Sudah cair", "Paid out") },
                { value: "menunggu", label: t("Menunggu garansi", "Awaiting warranty") },
                { value: "dibatalkan", label: t("Dibatalkan", "Cancelled") },
              ]}
            />
          </div>

          {referrals.length === 0 ? (
            <div className="border-t border-stone-200 px-6 py-12 text-center">
              <p className="text-[13px] font-medium text-stone-900">{t("Belum ada referral pada status ini.", "No referrals with this status.")}</p>
              <button
                type="button"
                onClick={() => setStateFilter("semua")}
                className="mt-3 inline-flex min-h-9 items-center rounded-md border border-stone-200 bg-stone-50 px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                {t("Atur ulang filter", "Reset filters")}
              </button>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-stone-200 border-t border-stone-200 md:hidden">
                {referrals.map((row) => {
                  const meta = STATE_META[row.state];
                  return (
                    <li key={row.name} className="px-5 py-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-700">
                            {initialsOf(row.name)}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-stone-900">{row.name}</p>
                            <p className="mt-0.5 text-xs text-stone-500">
                              {t("Bergabung", "Joined")} {translated(row.joinedLabel)} · {row.orders} {t("order", "orders")}
                            </p>
                          </div>
                        </div>
                        <Badge tone={meta.tone}>{t(meta.label[0], meta.label[1])}</Badge>
                      </div>
                      <div className="mt-3 flex items-baseline justify-between border-t border-stone-200 pt-2.5 text-xs">
                        <span className="text-stone-600">{t("Belanja", "Spending")}: <strong className="cx-num text-stone-900">{formatRp(row.spent)}</strong></span>
                        <span className="text-stone-600">{t("Komisi", "Commission")}: <strong className="cx-num text-stone-900">{formatRp(row.commission)}</strong></span>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className="hidden overflow-x-auto border-t border-stone-200 md:block">
                <table className="w-full min-w-[680px] text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-stone-200 text-[11px] uppercase tracking-[0.08em] text-stone-500">
                      <th scope="col" className="px-6 py-3 font-medium">{t("Teman", "Friend")}</th>
                      <th scope="col" className="px-3 py-3 font-medium">{t("Order", "Orders")}</th>
                      <th scope="col" className="px-3 py-3 font-medium">{t("Belanja", "Spending")}</th>
                      <th scope="col" className="px-3 py-3 text-right font-medium">{t("Komisi", "Commission")}</th>
                      <th scope="col" className="px-6 py-3 font-medium">{t("Status", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200">
                    {referrals.map((row) => {
                      const meta = STATE_META[row.state];
                      return (
                        <tr key={row.name} className="transition hover:bg-stone-50">
                          <td className="px-6 py-3.5">
                            <div className="flex items-center gap-3">
                              <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-700">
                                {initialsOf(row.name)}
                              </span>
                              <div>
                                <p className="font-medium text-stone-900">{row.name}</p>
                                <p className="mt-0.5 text-xs text-stone-500">{t("Bergabung", "Joined")} {translated(row.joinedLabel)}</p>
                              </div>
                            </div>
                          </td>
                          <td className="cx-num px-3 py-3.5 text-stone-700">{row.orders}</td>
                          <td className="cx-num px-3 py-3.5 text-stone-700">{formatRp(row.spent)}</td>
                          <td className="cx-num px-3 py-3.5 text-right font-semibold text-stone-900">{formatRp(row.commission)}</td>
                          <td className="px-6 py-3.5"><Badge tone={meta.tone}>{t(meta.label[0], meta.label[1])}</Badge></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <p className="border-t border-stone-200 px-6 py-3.5 text-xs text-stone-500">{t("Total belanja referral", "Total referral spending")} {formatRp(totals.spent)} {t("dari", "from")} {totals.orders} {t("pesanan", "orders")}.</p>
        </section>

        <section aria-labelledby="cara-title" className="cx-panel p-5 sm:p-6">
          <h2 id="cara-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Cara kerja", "How it works")}</h2>
          <ol className="relative mt-5 space-y-5 before:absolute before:bottom-3 before:left-[11px] before:top-3 before:w-px before:bg-stone-200">
            {[
              {
                title: t("Bagikan link atau kode", "Share your link or code"),
                body: t(`Teman daftar melalui link atau kode ${DUMMY_USER.referralCode}.`, `Friends sign up through your link or the code ${DUMMY_USER.referralCode}.`),
              },
              {
                title: t("Teman belanja", "Friends shop"),
                body: t("Semua lini tercatat sebagai referral.", "Purchases across all stores count as referrals."),
              },
              {
                title: t("Komisi masuk Saldo Affiliate", "Commission enters Affiliate Balance"),
                body: t("Saat ini saldo hanya dapat dilihat. Saldo tidak bisa dipindah atau ditarik.", "Your balance is currently read-only. It cannot be transferred or withdrawn."),
              },
            ].map((step, i) => (
              <li key={step.title} className="relative flex gap-3.5">
                <span aria-hidden className="cx-num relative z-[1] grid h-6 w-6 shrink-0 place-items-center rounded-full border border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-700">
                  {i + 1}
                </span>
                <div className="min-w-0 pt-0.5">
                  <p className="text-sm font-medium text-stone-900">{step.title}</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-stone-600">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-6 border-t border-stone-200 pt-4">
            <p className="text-[13px] leading-relaxed text-stone-600">{t("Persentase mengikuti margin produk. Rincian ada di mutasi Affiliate.", "The percentage follows the product margin. Details are in Affiliate transactions.")}</p>
            <Link href="/akun/saldo?wallet=affiliate#mutasi-title" className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-[8px] px-2 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900">
              {t("Buka mutasi saldo", "View balance activity")} <CxIcon icon={ArrowRight} size={14} />
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
