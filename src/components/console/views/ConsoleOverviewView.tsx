"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, Copy } from "lucide-react";
import OrderDetail from "@/components/console/OrderDetail";
import { walletAmount } from "@/lib/i18n/wallet";
import {
  formatRp,
  formatShortDay,
  formatWibDateTime,
  orderKindLabel,
  type AccountOrderItem,
  type AccountOrdersResponse,
  type DailySpendPoint,
} from "@/lib/console/orders";
import { Segmented, Skeleton, SkeletonRows, StatusBadge, cx } from "@/components/console/ui";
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

function buildDaySeries(dailySpend: DailySpendPoint[], daysCount: number): Array<{ day: string; amount: number; count: number }> {
  const byDay = new Map(dailySpend.map((d) => [d.day, d]));
  const result: Array<{ day: string; amount: number; count: number }> = [];
  const nowWib = Date.now() + 7 * 3600 * 1000;
  for (let i = daysCount - 1; i >= 0; i--) {
    const iso = new Date(nowWib - i * 86400 * 1000).toISOString().slice(0, 10);
    const hit = byDay.get(iso);
    result.push({ day: iso, amount: hit?.amount ?? 0, count: hit?.count ?? 0 });
  }
  return result;
}

function DailyBars({ days }: { days: Array<{ day: string; amount: number; count: number }> }) {
  const { t, locale } = useConsolePreferences();
  const max = Math.max(...days.map((d) => d.amount), 1);
  const totalPeriod = days.reduce((s, d) => s + d.amount, 0);
  const [activeDayKey, setActiveDayKey] = useState<string | null>(null);
  const activeDay =
    days.find((d) => d.day === activeDayKey) ??
    [...days].reverse().find((d) => d.amount > 0) ??
    days[days.length - 1];

  if (totalPeriod === 0) {
    return (
      <div className="rounded-lg border border-dashed border-stone-200 px-4 py-10 text-center text-xs text-stone-500">
        {t(
          "Belum ada transaksi lunas pada rentang waktu ini.",
          "No paid orders recorded in this date range yet.",
        )}
      </div>
    );
  }

  return (
    <div>
      {activeDay && (
        <div
          aria-live="polite"
          className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs"
        >
          <span className="font-semibold text-stone-900">
            {formatShortDay(activeDay.day, locale)} · <span className="cx-num">{formatRp(activeDay.amount, locale)}</span>
          </span>
          <span className="text-stone-600">
            {activeDay.count} {t("pesanan lunas", "paid orders")}
          </span>
        </div>
      )}
      <div
        className="relative flex h-[190px] items-end gap-1.5 sm:gap-2"
        role="group"
        aria-label={t("Grafik batang belanja harian AXVARA", "AXVARA daily spending bar chart")}
      >
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-full bg-[linear-gradient(to_top,var(--cx-line)_1px,transparent_1px)] bg-[size:100%_25%]"
        />
        {days.map((day) => {
          const selected = activeDay?.day === day.day;
          return (
            <button
              key={day.day}
              type="button"
              onClick={() => setActiveDayKey(day.day)}
              onFocus={() => setActiveDayKey(day.day)}
              onMouseEnter={() => setActiveDayKey(day.day)}
              aria-pressed={selected}
              aria-label={`${formatShortDay(day.day, locale)}: ${formatRp(day.amount, locale)}`}
              className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm focus-visible:outline-offset-0"
            >
              <div
                className={cx(
                  "w-full max-w-[34px] overflow-hidden rounded-t-[5px] transition-opacity",
                  day.amount > 0 ? "bg-teal-700" : "bg-stone-200",
                  selected
                    ? "ring-2 ring-stone-500 ring-offset-1 ring-offset-transparent opacity-100"
                    : "opacity-85 group-hover:opacity-100",
                )}
                style={{ height: `${Math.max((day.amount / max) * 100, day.amount > 0 ? 5 : 2)}%` }}
              />
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-stone-200 pt-3 text-[11px] text-stone-500">
        <span>{days[0] ? formatShortDay(days[0].day, locale) : ""}</span>
        <span className="hidden sm:block">
          {t("Puncak", "Peak")} {formatRp(max, locale)} {t("dalam satu hari", "in one day")}
        </span>
        <span>{days[days.length - 1] ? formatShortDay(days[days.length - 1].day, locale) : ""}</span>
      </div>
    </div>
  );
}

const CHART_SKELETON_HEIGHTS = [38, 62, 46, 84, 52, 28, 70, 92, 48, 64, 34, 76, 58, 42];

function DailyBarsSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <Skeleton className="mb-4 h-9 w-full rounded-lg" />
      <div className="flex h-[190px] items-end gap-1.5 sm:gap-2" aria-hidden="true">
        {CHART_SKELETON_HEIGHTS.map((pct, i) => (
          <div key={i} className="flex h-full min-w-0 flex-1 items-end justify-center">
            <span
              className="cx-skeleton block w-full max-w-[34px] rounded-t-[5px] rounded-b-none"
              style={{ height: `${pct}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-stone-200 pt-3">
        <Skeleton className="h-3 w-14 rounded-md" />
        <Skeleton className="h-3 w-14 rounded-md" />
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  note,
  href,
  loading = false,
  children,
}: {
  label: string;
  value: string;
  note: string;
  href: string;
  loading?: boolean;
  children?: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="cx-panel relative flex min-w-0 flex-col p-4 transition-colors hover:border-stone-400 first:col-span-2 sm:p-5 sm:first:col-span-1"
    >
      <span className="flex items-center justify-between gap-2 text-sm font-medium text-stone-700">
        <span>{label}</span>
        <CxIcon icon={ArrowUpRight} size={14} className="shrink-0 text-stone-500" />
      </span>
      {loading ? (
        <div className="mt-2 space-y-2.5" aria-hidden="true">
          <Skeleton className="h-7 w-28 rounded-md sm:h-9 sm:w-32" />
          <Skeleton className="h-3.5 w-36 max-w-full rounded-md" />
        </div>
      ) : (
        <>
          <strong className="cx-num cx-fade-in mt-2 font-display text-[21px] font-semibold tracking-tight text-stone-900 sm:text-[30px]">
            {value}
          </strong>
          <span className="cx-fade-in mt-2 text-xs leading-relaxed text-stone-600">{note}</span>
        </>
      )}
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

  const [ordersData, setOrdersData] = useState<AccountOrdersResponse | null>(null);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState<AccountOrderItem | null>(null);

  const loadRecentOrders = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/account/orders?limit=7", {
        cache: "no-store",
        credentials: "same-origin",
        signal,
      });
      if (signal?.aborted) return;
      const data = res.ok ? ((await res.json()) as AccountOrdersResponse | null) : null;
      if (!signal?.aborted && data?.ok) setOrdersData(data);
    } catch {
      /* ignore */
    } finally {
      if (!signal?.aborted) setOrdersLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadRecentOrders(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadRecentOrders]);

  const days = useMemo(
    () => buildDaySeries(ordersData?.summary.dailySpend ?? [], Number(range)),
    [ordersData, range],
  );
  const rangeTotal = useMemo(() => days.reduce((s, d) => s + d.amount, 0), [days]);
  const summary = ordersData?.summary ?? {
    totalOrders: 0,
    activeOrders: 0,
    paidOrders: 0,
    totalSpend: 0,
    dailySpend: [],
  };
  const recentOrders: AccountOrderItem[] = ordersData?.orders ?? [];

  const firstName = profile?.name?.trim().split(/\s+/)[0] || "";
  const referralCode = profile?.referralCode || "";
  const referralLink = referralCode ? `https://axvara.tech/r/${encodeURIComponent(referralCode)}` : "";

  const copyReferral = async () => {
    if (!referralLink) return;
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
      toast.success(t("Link referral tersalin.", "Referral link copied."));
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("Gagal menyalin. Salin manual: ", "Could not copy. Copy manually: ") + referralLink);
    }
  };

  return (
    <div className="space-y-5">
      <section className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/console/axvara-mascot.webp" alt="" aria-hidden="true" className={styles.mascot} />
        <div className={styles.content}>
          <h1 className="font-display text-xl font-medium tracking-tight text-white sm:text-2xl">
            {firstName ? `${t("Halo", "Hello")}, ${firstName}.` : t("Selamat datang di AXVARA.", "Welcome to AXVARA.")}
          </h1>
          <p className="mt-4 text-[13px] text-stone-300">{t("Saldo Belanja", "Shopping Balance")}</p>
          {wallet ? (
            <p className="cx-num cx-fade-in mt-1 font-display text-[36px] font-semibold leading-none tracking-tight sm:text-[48px]">
              {walletAmount(wallet.shopping, locale)}
            </p>
          ) : (
            <div className="mt-2" role="status" aria-label={t("Memuat saldo…", "Loading balance…")}>
              <Skeleton hero className="h-9 w-44 rounded-lg sm:h-12 sm:w-56" />
            </div>
          )}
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
          <h2 id="summary-title" className="text-base font-semibold tracking-tight text-stone-900">
            {t("Ringkasan akun", "Account summary")}
          </h2>
          <Segmented
            label={t("Rentang ringkasan", "Summary range")}
            value={range}
            onChange={setRange}
            options={RANGES.map((o) => ({ ...o, label: locale === "en" ? `${o.value} days` : o.label }))}
          />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Metric
            label={t(`Belanja ${range} hari`, `${range}-day spending`)}
            value={formatRp(rangeTotal, locale)}
            note={`${t("Total sepanjang waktu:", "All-time:")} ${formatRp(summary.totalSpend, locale)}`}
            href="#daily-title"
            loading={ordersLoading}
          />
          <Metric
            label={t("Pesanan saya", "My orders")}
            value={String(summary.totalOrders)}
            note={`${summary.activeOrders} ${t("menunggu", "pending")} · ${summary.paidOrders} ${t("lunas", "paid")}`}
            href="/akun/pesanan"
            loading={ordersLoading}
          />
          <Metric
            label={t("Saldo Affiliate", "Affiliate Balance")}
            value={wallet ? walletAmount(wallet.affiliate, locale) : "—"}
            note={t("Bisa dipindah ke Saldo Belanja", "Transferable to Shopping Balance")}
            href="/akun/affiliate"
            loading={!wallet}
          />
        </div>
      </section>

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(250px,1fr)]">
        <div className="min-w-0 space-y-4">
          <section aria-labelledby="recent-title" className="cx-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-6">
              <h2 id="recent-title" className="text-base font-semibold tracking-tight text-stone-900">
                {t("Pesanan terbaru", "Recent orders")}
              </h2>
              <Link
                href="/akun/pesanan"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900"
              >
                {t("Lihat semua", "View all")} <CxIcon icon={ArrowRight} size={14} />
              </Link>
            </div>

            {ordersLoading ? (
              <SkeletonRows
                rows={4}
                label={t("Memuat pesanan…", "Loading orders…")}
                className="border-t border-stone-200"
              />
            ) : recentOrders.length === 0 ? (
              <div className="cx-fade-in border-t border-stone-200 px-6 py-10 text-center">
                <p className="text-sm font-medium text-stone-900">
                  {t("Belum ada pesanan tertaut ke akun ini.", "No orders linked to this account yet.")}
                </p>
                <p className="mx-auto mt-1 max-w-[380px] text-xs text-stone-600">
                  {t(
                    "Belanja di Market/Games/Pedia atau tautkan pesanan tamu lama melalui halaman Pesanan Saya.",
                    "Shop on Market, Games, or Pedia, or link a previous guest order from My Orders.",
                  )}
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Link href="/" className="inline-flex min-h-9 items-center rounded-lg cx-primary px-3.5 text-xs font-semibold text-white">
                    {t("Mulai belanja", "Browse store")}
                  </Link>
                  <Link
                    href="/akun/pesanan"
                    className="inline-flex min-h-9 items-center rounded-lg border border-stone-200 bg-stone-50 px-3.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  >
                    {t("Tautkan pesanan tamu", "Link guest order")}
                  </Link>
                </div>
              </div>
            ) : (
              <div className="cx-fade-in overflow-x-auto border-t border-stone-200">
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
                    {recentOrders.map((order) => (
                      <tr key={order.code} className="transition hover:bg-stone-50">
                        <td className="max-w-[200px] px-6 py-3.5">
                          <button
                            type="button"
                            onClick={() => setSelectedOrder(order)}
                            className="block w-full cursor-pointer truncate text-left font-medium text-stone-900 hover:underline"
                          >
                            {order.title}
                          </button>
                          <p className="mt-0.5 truncate text-xs text-stone-500">
                            {orderKindLabel(order.orderKind)} · {order.itemCount} item
                          </p>
                        </td>
                        <td className="cx-num hidden whitespace-nowrap px-3 py-3.5 2xl:table-cell font-mono text-xs text-stone-600">
                          {order.code}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3.5 text-xs text-stone-600">
                          {formatWibDateTime(order.createdAt, locale)}
                        </td>
                        <td className="cx-num whitespace-nowrap px-3 py-3.5 text-right font-medium text-stone-900">
                          {formatRp(order.subtotal, locale)}
                        </td>
                        <td className="whitespace-nowrap px-6 py-3.5">
                          <StatusBadge status={order.status} fulfillmentStatus={order.fulfillmentStatus} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="daily-title" className="cx-panel p-5 sm:p-6">
            <h2 id="daily-title" className="mb-4 text-base font-semibold tracking-tight text-stone-900">
              {t(`Belanja harian (${range} hari terakhir)`, `Daily spending (last ${range} days)`)}
            </h2>
            {ordersLoading ? (
              <DailyBarsSkeleton label={t("Memuat grafik belanja…", "Loading spending chart…")} />
            ) : (
              <div className="cx-fade-in">
                <DailyBars days={days} />
              </div>
            )}
          </section>
        </div>

        <aside className="min-w-0 space-y-4">
          <section aria-labelledby="ref-card-title" className="cx-panel p-5">
            <h2 id="ref-card-title" className="text-base font-semibold tracking-tight text-stone-900">
              {t("Link referral Anda", "Your referral link")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-stone-600">
              {t(
                "Bagikan link referral unik Anda. Setiap pengguna baru yang mendaftar lewat link ini tercatat di halaman Affiliate.",
                "Share your unique referral link. New members signing up through this link appear in your Affiliate dashboard.",
              )}
            </p>
            <div className="mt-3 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 font-mono text-xs text-stone-800 break-all">
              {referralLink || "—"}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!referralLink}
                onClick={() => void copyReferral()}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg cx-primary px-3.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                {copied ? t("Tersalin", "Copied") : t("Salin link", "Copy link")}
              </button>
              <Link
                href="/akun/affiliate"
                className="inline-flex min-h-9 items-center rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                {t("Buka Affiliate", "Open Affiliate")}
              </Link>
            </div>
          </section>

          <section aria-labelledby="quick-links-title" className="cx-panel p-5">
            <h2 id="quick-links-title" className="text-base font-semibold tracking-tight text-stone-900">
              {t("Akses cepat", "Quick actions")}
            </h2>
            <ul className="mt-3 divide-y divide-stone-200 text-[13px]">
              <li className="py-2 first:pt-0">
                <Link href="/akun/topup" className="flex items-center justify-between text-stone-700 hover:text-stone-900">
                  <span>{t("Top Up Saldo", "Top Up Balance")}</span>
                  <CxIcon icon={ArrowRight} size={14} />
                </Link>
              </li>
              <li className="py-2">
                <Link href="/akun/keamanan" className="flex items-center justify-between text-stone-700 hover:text-stone-900">
                  <span>{t("Atur PIN & Keamanan", "Manage PIN & Security")}</span>
                  <CxIcon icon={ArrowRight} size={14} />
                </Link>
              </li>
              <li className="py-2 last:pb-0">
                <Link href="/lacak-pesanan" className="flex items-center justify-between text-stone-700 hover:text-stone-900">
                  <span>{t("Lacak pesanan publik", "Public order tracker")}</span>
                  <CxIcon icon={ArrowRight} size={14} />
                </Link>
              </li>
            </ul>
          </section>
        </aside>
      </div>
      {selectedOrder && (
        <OrderDetail
          order={selectedOrder}
          onClose={() => setSelectedOrder(null)}
          onUpdated={() => void loadRecentOrders()}
        />
      )}
    </div>
  );
}
