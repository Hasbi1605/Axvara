"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
} from "lucide-react";
import {
  DUMMY_REFERRALS,
  DUMMY_COMMISSION_PENDING,
  DUMMY_DAILY_SPEND,
  DUMMY_ORDERS,
  DUMMY_PRODUCTS,
  DUMMY_USER,
  LINE_META,
  type ConsoleLine,
} from "@/lib/console/dummy";
import { englishFixture, formatRp, ORDER_STATUS_META, sharePercent, sumSpend } from "@/lib/console/dummy-format";
import { walletAmount } from "@/lib/i18n/wallet";
import { Segmented, StatusBadge, cx } from "@/components/console/ui";
import { CxIcon } from "@/components/console/CxIcon";
import styles from "@/components/console/ConsoleHero.module.css";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useConsoleWallet } from "@/components/console/useConsoleWallet";
import { useConsoleProfile } from "@/components/console/useConsoleProfile";
import { useOptionalToast } from "@/components/ui/Toast";

type RangeKey = "7" | "14" | "30";
const RANGES: { value: RangeKey; label: string }[] = [
  { value: "7", label: "7 hari" },
  { value: "14", label: "14 hari" },
  { value: "30", label: "30 hari" },
];

const LINES: ConsoleLine[] = ["market", "games", "pedia"];
const LINE_CLASS: Record<ConsoleLine, string> = {
  market: "bg-teal-700",
  games: "bg-stone-700",
  pedia: "bg-amber-500",
};

function totalOf(day: (typeof DUMMY_DAILY_SPEND)[number]) {
  return day.market + day.games + day.pedia;
}

function DailyBars({ days }: { days: typeof DUMMY_DAILY_SPEND }) {
  const { t } = useConsolePreferences();
  const max = Math.max(...days.map(totalOf), 1);
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const activeDay =
    days.find((d) => d.label === activeLabel) ??
    [...days].reverse().find((d) => totalOf(d) > 0) ??
    days[days.length - 1];

  return (
    <div>
      {activeDay && (
        <div
          aria-live="polite"
          className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs"
        >
          <span className="font-semibold text-stone-900">
            {activeDay.label} · <span className="cx-num">{formatRp(totalOf(activeDay))}</span>
          </span>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-stone-600">
            <span>Market <strong className="cx-num text-stone-900">{formatRp(activeDay.market)}</strong></span>
            <span>Games <strong className="cx-num text-stone-900">{formatRp(activeDay.games)}</strong></span>
            <span>Pedia <strong className="cx-num text-stone-900">{formatRp(activeDay.pedia)}</strong></span>
          </span>
        </div>
      )}
      <div className="relative flex h-[210px] items-end gap-1.5 sm:gap-2" role="group" aria-label={t("Grafik batang belanja harian AXVARA", "AXVARA daily spending bar chart")}>
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-full bg-[linear-gradient(to_top,var(--cx-line)_1px,transparent_1px)] bg-[size:100%_25%]" />
        {days.map((day) => {
          const total = totalOf(day);
          const selected = activeDay?.label === day.label;
          return (
            <button
              key={day.label}
              type="button"
              onClick={() => setActiveLabel(day.label)}
              onFocus={() => setActiveLabel(day.label)}
              onMouseEnter={() => setActiveLabel(day.label)}
              aria-pressed={selected}
              aria-label={`${day.label}: ${formatRp(total)}`}
              className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm focus-visible:outline-offset-0"
            >
              <div
                className={cx(
                  "flex w-full max-w-[34px] flex-col-reverse overflow-hidden rounded-t-[5px] transition-opacity",
                  selected ? "ring-2 ring-stone-500 ring-offset-1 ring-offset-transparent opacity-100" : "opacity-85 group-hover:opacity-100",
                )}
                style={{ height: `${Math.max((total / max) * 100, total > 0 ? 4 : 2)}%` }}
              >
                {day.market > 0 ? <div className="bg-teal-700" style={{ height: `${(day.market / total) * 100}%` }} /> : null}
                {day.games > 0 ? <div className="bg-stone-700" style={{ height: `${(day.games / total) * 100}%` }} /> : null}
                {day.pedia > 0 ? <div className="bg-amber-500" style={{ height: `${(day.pedia / total) * 100}%` }} /> : null}
                {total === 0 ? <div className="h-full bg-stone-200" /> : null}
              </div>
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-stone-200 pt-3 text-[11px] text-stone-500">
        <span>{days[0]?.label}</span>
        <span className="hidden sm:block">{t("Puncak", "Peak")} {formatRp(max)} {t("dalam satu hari", "in one day")}</span>
        <span>{days[days.length - 1]?.label}</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-stone-600">
        {LINES.map((line) => (
          <span key={line} className="inline-flex items-center gap-2">
            <span aria-hidden className={cx("h-[3px] w-5 rounded-full", LINE_CLASS[line])} />
            {LINE_META[line].label}
          </span>
        ))}
      </div>
    </div>
  );
}

function Metric({ label, value, note, href, children }: {
  label: string;
  value: string;
  note: string;
  href: string;
  children?: ReactNode;
}) {
  return (
    <Link href={href} className="cx-panel relative flex min-w-0 flex-col p-4 transition-colors hover:border-stone-400 first:col-span-2 sm:p-5 sm:first:col-span-1">
      <span className="flex items-center justify-between gap-2 text-sm font-medium text-stone-700">
        <span>{label}</span>
        <CxIcon icon={ArrowUpRight} size={14} className="shrink-0 text-stone-500" />
      </span>
      <strong className="cx-num mt-2 font-display text-[21px] font-semibold tracking-tight text-stone-900 sm:text-[30px]">{value}</strong>
      <span className="mt-2 text-xs leading-relaxed text-stone-600">{note}</span>
      {children}
    </Link>
  );
}

export default function ConsoleOverviewPage() {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const { wallet } = useConsoleWallet();
  const { profile } = useConsoleProfile();
  const [range, setRange] = useState<RangeKey>("14");
  const [copied, setCopied] = useState(false);

  const days = useMemo(
    () =>
      DUMMY_DAILY_SPEND.slice(-Number(range)).map((day) => ({
        ...day,
        label: locale === "en" ? englishFixture(day.label) : day.label,
      })),
    [range, locale],
  );
  const totals = useMemo(() => sumSpend(days), [days]);
  const peak = Math.max(1, ...days.map(totalOf));
  const delivered = DUMMY_ORDERS.filter((o) => o.status === "terkirim").length;
  const active = DUMMY_ORDERS.filter((o) =>
    ["diproses", "menunggu_bayar", "pembayaran_diperiksa", "perlu_bantuan", "refund_diproses"].includes(o.status),
  ).length;
  const attentionOrders = useMemo(
    () =>
      DUMMY_ORDERS.filter((o) =>
        ["menunggu_bayar", "perlu_bantuan", "gagal"].includes(o.status),
      ).slice(0, 3),
    [],
  );

  const copyReferral = async () => {
    try {
      await navigator.clipboard.writeText(DUMMY_USER.referralLink);
      setCopied(true);
      toast.success(t("Link referral tersalin.", "Referral link copied."));
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("Gagal menyalin. Salin manual: ", "Could not copy. Copy manually: ") + DUMMY_USER.referralLink);
    }
  };

  return (
    <div className="space-y-5">
      <section className={styles.hero}>
        <img src="/console/axvara-mascot.webp" alt="" aria-hidden="true" className={styles.mascot} />
        <div className={styles.content}>
          <h1 className="font-display text-xl font-medium tracking-tight text-white sm:text-2xl">{t("Halo", "Hello")}, {profile.name.split(" ")[0]}.</h1>
          <p className="mt-4 text-[13px] text-stone-300">{t("Saldo Belanja", "Shopping Balance")}</p>
          <p className="cx-num mt-1 font-display text-[36px] font-semibold leading-none tracking-tight sm:text-[48px]">{wallet ? walletAmount(wallet.shopping, locale) : "—"}</p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Link href="/akun/topup" className={styles.heroPrimary}>
              Top up <CxIcon icon={ArrowRight} size={14} />
            </Link>
            <Link href="/akun/saldo" className={styles.heroSecondary}>
              {t("Lihat mutasi", "View activity")}
            </Link>
          </div>
        </div>
      </section>

      <section aria-labelledby="summary-title">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="summary-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Ringkasan akun", "Account summary")}</h2>
          <Segmented label={t("Rentang ringkasan", "Summary range")} value={range} onChange={setRange} options={RANGES.map(o => ({ ...o, label: locale === "en" ? `${o.value} days` : o.label }))} />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Metric label={t("Total belanja", "Total spending")} value={formatRp(totals.total)} note={`${days[0].label} – ${days[days.length - 1].label} 2026`} href="#daily-title">
            <span aria-hidden className="absolute bottom-4 right-4 flex h-7 w-16 items-end gap-[2px] sm:hidden xl:flex">
              {days.map((day) => (
                <span key={day.label} className="min-w-0 flex-1 rounded-t-sm bg-teal-700/65" style={{ height: `${totalOf(day) / peak * 100}%` }} />
              ))}
            </span>
          </Metric>
          <Metric label={t("Pesanan saya", "My orders")} value={String(DUMMY_ORDERS.length)} note={`${active} ${t("berjalan", "active")} · ${delivered} ${t("terkirim", "delivered")}`} href="/akun/pesanan" />
          <Metric label={t("Saldo Affiliate", "Affiliate Balance")} value={wallet ? walletAmount(wallet.affiliate, locale) : "—"} note={`${formatRp(DUMMY_COMMISSION_PENDING)} ${t("menunggu garansi", "pending warranty")}`} href="/akun/affiliate" />
        </div>
      </section>

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(250px,1fr)]">
        <div className="min-w-0 space-y-4">
          <section aria-labelledby="recent-title" className="cx-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-6">
              <div>
                <h2 id="recent-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Aktivitas terbaru", "Recent activity")}</h2>
              </div>
              <Link href="/akun/pesanan" className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900">
                {t("Lihat semua", "View all")} <CxIcon icon={ArrowRight} size={14} />
              </Link>
            </div>
            <div className="overflow-x-auto border-t border-stone-200">
              <table className="w-full min-w-[500px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-stone-200 text-[11px] uppercase tracking-[0.08em] text-stone-500">
                    <th scope="col" className="px-6 py-3 font-medium">{t("Produk", "Product")}</th>
                    <th scope="col" className="hidden px-3 py-3 font-medium 2xl:table-cell">Invoice</th>
                    <th scope="col" className="px-3 py-3 font-medium">{t("Tanggal", "Date")}</th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">Total</th>
                    <th scope="col" className="px-6 py-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {DUMMY_ORDERS.slice(0, 7).map((order) => (
                    <tr key={order.code} className="transition hover:bg-stone-50">
                      <td className="max-w-[180px] px-6 py-3.5">
                        <Link href={"/akun/pesanan?q=" + order.code} className="block truncate font-medium text-stone-900 hover:underline">{locale === "en" ? englishFixture(order.product) : order.product}</Link>
                        <p className="mt-0.5 truncate text-xs text-stone-500">{locale === "en" ? englishFixture(order.detail) : order.detail}</p>
                      </td>
                      <td className="cx-num hidden whitespace-nowrap px-3 py-3.5 2xl:table-cell font-mono text-xs text-stone-600">{order.code}</td>
                      <td className="whitespace-nowrap px-3 py-3.5 text-stone-600">{locale === "en" ? englishFixture(order.timeLabel) : order.timeLabel}</td>
                      <td className="cx-num whitespace-nowrap px-3 py-3.5 text-right font-medium text-stone-900">{formatRp(order.amount)}</td>
                      <td className="whitespace-nowrap px-6 py-3.5"><StatusBadge status={order.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section aria-labelledby="daily-title" className="cx-panel p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 id="daily-title" className="scroll-mt-24 text-base font-semibold tracking-tight text-stone-900">{t("Belanja harian", "Daily spending")}</h2>
              <span className="text-xs text-stone-600">{days[0].label} – {days[days.length - 1].label}</span>
            </div>
            <DailyBars days={days} />
            <dl className="mt-5 space-y-3 border-t border-stone-200 pt-4">
              {LINES.map((line) => (
                <div key={line} className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 text-xs">
                  <dt>{LINE_META[line].short}</dt>
                  <dd className="h-1.5 overflow-hidden rounded-full bg-stone-100">
                    <span className={cx("block h-full", LINE_CLASS[line])} style={{ width: `${sharePercent(totals[line], totals.total)}%` }} />
                  </dd>
                  <dd className="cx-num text-right text-stone-600">{formatRp(totals[line])}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>

        <aside className="min-w-0 space-y-4">
          <section aria-labelledby="affiliate-title" className="cx-affiliate-surface p-5 sm:p-6">
            <p className="text-[13px] font-medium text-amber-800">{t("Kode referral", "Referral code")}</p>
            <h2 id="affiliate-title" className="cx-num mt-3 font-mono text-[26px] font-semibold tracking-wide text-stone-900">{DUMMY_USER.referralCode}</h2>
            <p className="mt-3 text-[13px] text-stone-600">{t("Komisi masuk ke Saldo Affiliate setelah garansi selesai.", "Commission enters Affiliate Balance after the warranty period.")}</p>
            <dl className="mt-5 divide-y divide-stone-200 border-y border-stone-200">
              <div className="flex items-baseline justify-between gap-4 py-3">
                <dt className="text-[13px] text-stone-600">{t("Saldo Affiliate", "Affiliate Balance")}</dt>
                <dd className="cx-num font-medium text-stone-900">{wallet ? walletAmount(wallet.affiliate, locale) : "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-3">
                <dt className="text-[13px] text-stone-600">{t("Menunggu", "Pending")}</dt>
                <dd className="cx-num font-medium text-amber-800">{formatRp(DUMMY_COMMISSION_PENDING)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-3">
                <dt className="text-[13px] text-stone-600">Referral</dt>
                <dd className="cx-num font-medium text-stone-900">{DUMMY_REFERRALS.length} {t("orang", "people")}</dd>
              </div>
            </dl>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button type="button" onClick={copyReferral} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] bg-amber-800 px-3 text-[13px] font-semibold text-white transition hover:bg-amber-900 active:translate-y-px">
                <CxIcon icon={Copy} size={14} /> {copied ? t("Tersalin", "Copied") : t("Salin link", "Copy link")}
              </button>
              <Link href="/akun/affiliate" className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[10px] border border-stone-200 px-3 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100">
                {t("Detail", "Details")} <CxIcon icon={ArrowUpRight} size={14} />
              </Link>
            </div>
          </section>

          <section aria-labelledby="attention-title" className="cx-panel p-5 sm:p-6">
            <h2 id="attention-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Perlu perhatian", "Needs attention")}</h2>
            <ul className="mt-4 divide-y divide-stone-200">
              {attentionOrders.map((order) => {
                const statusMeta = ORDER_STATUS_META[order.status];
                return (
                  <li key={order.code}>
                    <Link href={"/akun/pesanan?q=" + order.code} className="group block py-3.5 first:pt-0">
                      <span className="flex items-start justify-between gap-3">
                        <span className="text-[13px] font-medium text-stone-900">{t(statusMeta.label, statusMeta.english)}</span>
                        <CxIcon icon={ArrowRight} size={14} className="mt-0.5 shrink-0 text-stone-500 transition group-hover:text-stone-900" />
                      </span>
                      <span className="mt-1 block truncate text-xs leading-relaxed text-stone-500">
                        {(locale === "en" ? englishFixture(order.product) : order.product)} · {order.code} · {formatRp(order.amount)}
                      </span>
                    </Link>
                  </li>
                );
              })}
              <li className="py-3.5 last:pb-0">
                <Link href="/akun/affiliate" className="group block">
                  <span className="flex items-start justify-between gap-3">
                    <span className="text-[13px] font-medium text-stone-900">{t("Komisi menunggu garansi", "Commission awaiting warranty")}</span>
                    <CxIcon icon={ArrowRight} size={14} className="mt-0.5 shrink-0 text-stone-500 transition group-hover:text-stone-900" />
                  </span>
                  <span className="mt-1 block text-xs text-stone-500">{formatRp(DUMMY_COMMISSION_PENDING)} {t("masih dalam masa garansi.", "is still in the warranty period.")}</span>
                </Link>
              </li>
            </ul>
          </section>

          <section aria-labelledby="again-title" className="cx-panel p-5 sm:p-6">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 id="again-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Beli lagi", "Buy again")}</h2>
              <Link href="/" className="text-[13px] font-medium text-teal-800 hover:text-stone-900">{t("Katalog", "Catalog")}</Link>
            </div>
            <ul className="divide-y divide-stone-200">
              {DUMMY_PRODUCTS.slice(0, 4).map((product) => (
                <li key={product.name}>
                  <Link href={LINE_META[product.line].href} className="group flex items-center gap-3 py-3.5">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-stone-900">{product.name}</span>
                      <span className="mt-0.5 block truncate text-xs text-stone-500">{locale === "en" ? englishFixture(product.note) : product.note}</span>
                    </span>
                    <span className="cx-num shrink-0 text-[13px] font-medium text-stone-900">{formatRp(product.price)}</span>
                    <CxIcon icon={ArrowUpRight} size={14} className="text-stone-500 transition group-hover:text-stone-900" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
