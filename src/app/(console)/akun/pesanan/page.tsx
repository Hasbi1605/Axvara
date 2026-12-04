"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import OrderDetail from "@/components/console/OrderDetail";
import { DUMMY_ORDERS, LINE_META, type ConsoleLine, type ConsoleOrder, type OrderStatus } from "@/lib/console/dummy";
import { englishFixture, formatRp, ORDER_STATUS_META, paymentLabel } from "@/lib/console/dummy-format";
import { Segmented, StatusBadge } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";

type StatusFilter = "semua" | OrderStatus;
type LineFilter = "semua" | ConsoleLine;
type PageSize = "10" | "25" | "50";

const OVERRIDES_KEY = "axvara-console-order-overrides";

const LINE_OPTIONS: Array<{ value: LineFilter; label: string }> = [
  { value: "semua", label: "Semua lini" },
  { value: "market", label: "Market" },
  { value: "games", label: "Games" },
  { value: "pedia", label: "Pedia" },
];

function OrderList({ initialQuery }: { initialQuery: string }) {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const [status, setStatus] = useState<StatusFilter>("semua");
  const [line, setLine] = useState<LineFilter>("semua");
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>("10");
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, OrderStatus>>({});

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(OVERRIDES_KEY) || "null");
      if (saved && typeof saved === "object") setOverrides(saved);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const orders: ConsoleOrder[] = useMemo(
    () =>
      DUMMY_ORDERS.map((order) =>
        overrides[order.code] ? { ...order, status: overrides[order.code] } : order,
      ),
    [overrides],
  );

  const selected = useMemo(
    () => (selectedCode ? orders.find((o) => o.code === selectedCode) ?? null : null),
    [orders, selectedCode],
  );

  const cancelOrder = (code: string) => {
    const next = { ...overrides, [code]: "dibatalkan" as const };
    setOverrides(next);
    try {
      sessionStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
    toast.success(t(`Pesanan ${code} dibatalkan.`, `Order ${code} cancelled.`));
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (status !== "semua" && o.status !== status) return false;
      if (line !== "semua" && o.line !== line) return false;
      if (q && !`${o.code} ${o.product} ${o.detail} ${englishFixture(o.product)} ${englishFixture(o.detail)}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [orders, status, line, query]);

  const hasFilter = query.trim() !== "" || status !== "semua" || line !== "semua";
  const resetFilters = () => {
    setQuery("");
    setStatus("semua");
    setLine("semua");
    setPage(1);
  };

  const limit = Number(pageSize);
  const pages = Math.max(1, Math.ceil(filtered.length / limit));
  const current = Math.min(page, pages);
  const offset = (current - 1) * limit;
  const visible = filtered.slice(offset, offset + limit);
  const translated = (text: string) => (locale === "en" ? englishFixture(text) : text);

  return (
    <div className="min-w-0">
      <div className="pb-1">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">{t("Pesanan Saya", "My Orders")}</h1>
      </div>

      <section aria-labelledby="daftar-transaksi-title" className="mt-5 overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 px-5 py-4 sm:px-6">
          <h2 id="daftar-transaksi-title" className="text-base font-semibold tracking-tight text-stone-900">{t("Daftar transaksi", "Transactions")}</h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-stone-500">
              <span className="sr-only">{t("Jumlah baris per halaman", "Rows per page")}</span>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(e.target.value as PageSize); setPage(1); }}
                className="h-10 rounded-[10px] border border-stone-200 bg-stone-50 px-2.5 text-[13px] text-stone-900"
                aria-label={t("Jumlah baris", "Number of rows")}
              >
                <option value="10">10</option>
                <option value="25">25</option>
                <option value="50">50</option>
              </select>
            </label>
            <label className="relative block w-full sm:w-[260px]">
              <span className="sr-only">{t("Cari invoice atau produk", "Search invoice or product")}</span>
              <input
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(1); }}
                type="search"
                placeholder={t("Cari invoice / produk…", "Search invoice / product…")}
                className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500"
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-5 py-3.5 sm:px-6">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-stone-600">
            Status
            <select
              aria-label={t("Filter status pesanan", "Filter order status")}
              className="min-h-10 rounded-[10px] border border-stone-200 bg-stone-50 pl-3 text-[13px] text-stone-900"
              value={status}
              onChange={(event) => { setStatus(event.target.value as StatusFilter); setPage(1); }}
            >
              <option value="semua">{t("Semua status", "All statuses")}</option>
              {Object.entries(ORDER_STATUS_META).map(([value, meta]) => (
                <option key={value} value={value}>{t(meta.label, meta.english)}</option>
              ))}
            </select>
          </label>
          <Segmented
            label={t("Filter lini", "Filter store")}
            value={line}
            onChange={(value) => { setLine(value); setPage(1); }}
            options={LINE_OPTIONS.map((o) => ({
              ...o,
              label: locale === "en" && o.value === "semua" ? "All stores" : o.label,
            }))}
          />
          {hasFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-9 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium text-stone-700 transition hover:bg-stone-100"
            >
              {t("Hapus filter", "Clear filters")}
            </button>
          )}
          <span className="ml-auto hidden items-center text-xs text-stone-500 sm:inline-flex">
            {filtered.length} {t("transaksi", "transactions")}
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-[13px] font-medium text-stone-900">{t("Tidak ada transaksi yang cocok", "No matching transactions")}</p>
            <p className="mx-auto mt-1 max-w-[380px] text-[13px] text-stone-600">{t("Coba ubah kata kunci atau filter.", "Try changing the search or filters.")}</p>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 inline-flex min-h-9 items-center rounded-md border border-stone-200 px-3 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 active:translate-y-px"
            >
              {t("Atur ulang filter", "Reset filters")}
            </button>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-stone-200 md:hidden">
              {visible.map((order) => {
                const [payId, payEn] = paymentLabel(ORDER_STATUS_META[order.status].payment);
                return (
                  <li key={order.code}>
                    <button
                      type="button"
                      onClick={() => setSelectedCode(order.code)}
                      className="cx-mobile-order"
                      aria-label={t("Detail pesanan ", "Order details for ") + order.code}
                    >
                      <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                        <strong className="text-stone-900">{translated(order.product)}</strong>
                        <span className="cx-num font-semibold text-stone-900">{formatRp(order.amount)}</span>
                      </span>
                      <span className="text-xs text-stone-600">{translated(order.detail)}</span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-stone-500">
                        <span className="font-mono break-all">{order.code}</span>
                        <span>· {LINE_META[order.line].short}</span>
                        <span>· {t(payId, payEn)} ({order.paidWith === "Saldo" ? t("Saldo", "Balance") : order.paidWith})</span>
                      </span>
                      <span className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <StatusBadge status={order.status} />
                        <span className="text-xs text-stone-500">{translated(order.timeLabel)} WIB</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[920px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[11px] uppercase tracking-[0.08em] text-stone-500">
                    <th scope="col" className="px-5 py-2.5 font-medium">Invoice</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Produk", "Product")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Lini", "Store")}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Total</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Pembayaran", "Payment")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Tanggal", "Date")}</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">{t("Aksi", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {visible.map((order) => {
                    const [payId, payEn] = paymentLabel(ORDER_STATUS_META[order.status].payment);
                    return (
                      <tr key={order.code} className="transition hover:bg-stone-50">
                        <td className="cx-num whitespace-nowrap px-5 py-2.5 font-mono text-xs font-medium text-teal-800">{order.code}</td>
                        <td className="max-w-[300px] px-3 py-2.5">
                          <p className="truncate font-medium text-stone-900">{translated(order.product)}</p>
                          <p className="mt-0.5 truncate text-xs text-stone-500">{translated(order.detail)}</p>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-stone-600">{LINE_META[order.line].short}</td>
                        <td className="cx-num whitespace-nowrap px-3 py-2.5 text-right font-medium text-stone-900">{formatRp(order.amount)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <span className="font-medium text-stone-700">{t(payId, payEn)}</span>
                          <span className="mt-0.5 block text-[11px] text-stone-500">{order.paidWith === "Saldo" ? t("Saldo", "Balance") : order.paidWith}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5"><StatusBadge status={order.status} /></td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-stone-600">{translated(order.timeLabel)} WIB</td>
                        <td className="whitespace-nowrap px-5 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedCode(order.code)}
                            className="inline-flex min-h-8 items-center rounded-md px-2 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900"
                            aria-label={`${t("Detail pesanan", "Order details for")} ${translated(order.product)}, ${order.code}`}
                          >
                            {t("Detail", "Details")}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-stone-200 px-4 py-3 text-xs text-stone-500 sm:px-5">
          <span role="status">
            {filtered.length > 0 ? offset + 1 : 0}–{offset + visible.length} {t("dari", "of")} {filtered.length} {t("transaksi", "transactions")}
          </span>
          {pages > 1 && (
            <div className="ml-auto flex gap-2">
              <button className="cx-order-secondary" disabled={current === 1} onClick={() => setPage(current - 1)}>{t("Sebelumnya", "Previous")}</button>
              <button className="cx-order-secondary" disabled={current === pages} onClick={() => setPage(current + 1)}>{t("Berikutnya", "Next")}</button>
            </div>
          )}
        </div>
      </section>

      {selected && <OrderDetail order={selected} onClose={() => setSelectedCode(null)} onCancelOrder={cancelOrder} />}
    </div>
  );
}

function OrdersFromSearch() {
  const search = useSearchParams();
  const query = search.get("q")?.trim() ?? "";
  return <OrderList key={query} initialQuery={query} />;
}

export default function ConsoleOrdersPage() {
  return <Suspense fallback={<OrderList initialQuery="" />}><OrdersFromSearch /></Suspense>;
}
