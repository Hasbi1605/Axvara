"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, Copy, Link2 } from "lucide-react";
import OrderDetail from "@/components/console/OrderDetail";
import {
  Badge,
  FieldError,
  SectionLoadingBar,
  Segmented,
  Sheet,
  Skeleton,
  SkeletonRows,
  StatusBadge,
} from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";
import { accountAdapter } from "@/lib/console/auth-adapter";
import {
  formatRp,
  formatWibDateTime,
  orderKindLabel,
  paymentMethodLabel,
  type AccountOrderItem,
  type AccountOrdersResponse,
} from "@/lib/console/orders";

type StatusFilter = "all" | "pending" | "paid" | "failed";
type KindFilter = "all" | "apps" | "games" | "pedia";

const PAGE_LIMIT = 25;

function OrderList({ initialQuery }: { initialQuery: string }) {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [kind, setKind] = useState<KindFilter>("all");
  const [query, setQuery] = useState(initialQuery);
  const [offset, setOffset] = useState(0);
  const [orders, setOrders] = useState<AccountOrderItem[]>([]);
  const [totalOrders, setTotalOrders] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<AccountOrderItem | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Guest order claim modal
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimCode, setClaimCode] = useState("");
  const [claimAccessCode, setClaimAccessCode] = useState("");
  const [claimError, setClaimError] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);
  const fetchControllerRef = useRef<AbortController | null>(null);

  const loadOrders = useCallback(async (nextOffset: number, append: boolean) => {
    fetchControllerRef.current?.abort();
    const controller = new AbortController();
    fetchControllerRef.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const qs = new URLSearchParams({
        limit: String(PAGE_LIMIT + 1),
        offset: String(nextOffset),
      });
      if (kind !== "all") qs.set("kind", kind);
      if (status !== "all") qs.set("status", status);
      const trimmed = query.trim();
      if (trimmed) qs.set("q", trimmed);

      const res = await fetch(`/api/account/orders?${qs.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error("orders_load_failed");
      const data = (await res.json()) as AccountOrdersResponse;
      if (controller.signal.aborted) return;
      const list = Array.isArray(data.orders) ? data.orders : [];
      const more = list.length > PAGE_LIMIT;
      const slice = more ? list.slice(0, PAGE_LIMIT) : list;
      setHasMore(more);
      setTotalOrders(data.summary?.totalOrders ?? slice.length);
      setOrders((prev) => (append ? [...prev, ...slice] : slice));
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [kind, status, query]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setOffset(0);
      void loadOrders(0, false);
    }, query ? 220 : 0);
    return () => {
      window.clearTimeout(timer);
      fetchControllerRef.current?.abort();
    };
  }, [kind, status, query, loadOrders]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyValue = async (key: string, value: string, successMessage: string, failMessage: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCode(key);
      toast.success(successMessage);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCode(null), 1800);
    } catch {
      toast.error(failMessage);
    }
  };

  const hasFilter = query.trim() !== "" || status !== "all" || kind !== "all";
  const resetFilters = () => {
    setQuery("");
    setStatus("all");
    setKind("all");
    setOffset(0);
  };

  const submitClaim = async () => {
    const code = claimCode.trim().toUpperCase();
    if (!/^(?:AXV|AXG|AXP)-\d{8}-[A-Z0-9]{8}$/.test(code)) {
      setClaimError(t("Format kode pesanan harus AXV-/AXG-/AXP-YYYYMMDD-XXXXXXXX.", "Order code must match AXV-/AXG-/AXP-YYYYMMDD-XXXXXXXX."));
      return;
    }
    setClaimBusy(true);
    setClaimError("");
    try {
      const res = await accountAdapter.claimOrder(code, claimAccessCode.trim() || undefined);
      if (res.kind === "error") {
        setClaimError(res.message);
        return;
      }
      setClaimOpen(false);
      setClaimCode("");
      setClaimAccessCode("");
      toast.success(
        (res.autoRefundedAmount ?? 0) > 0
          ? t(
              `Pesanan ${res.code} ditautkan & refund ${formatRp(res.autoRefundedAmount!, "id")} otomatis masuk ke Saldo Belanja.`,
              `Order ${res.code} linked & ${formatRp(res.autoRefundedAmount!, "en")} refunded to Shopping Balance.`,
            )
          : res.alreadyClaimed
            ? t(`Pesanan ${res.code} sudah ada di riwayat akun Anda.`, `Order ${res.code} is already linked to your account.`)
            : t(`Pesanan ${res.code} berhasil ditautkan.`, `Order ${res.code} linked to your account.`),
      );
      void loadOrders(0, false);
    } finally {
      setClaimBusy(false);
    }
  };

  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          {t("Pesanan Saya", "My Orders")}
        </h1>
        <button
          type="button"
          onClick={() => {
            setClaimCode("");
            setClaimAccessCode("");
            setClaimError("");
            setClaimOpen(true);
          }}
          className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-medium text-stone-800 transition hover:bg-stone-100"
        >
          <Link2 size={14} aria-hidden />
          {t("Tautkan pesanan tamu", "Link guest order")}
        </button>
      </div>

      <section aria-labelledby="daftar-transaksi-title" className="mt-5 overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 px-5 py-4 sm:px-6">
          <h2 id="daftar-transaksi-title" className="text-base font-semibold tracking-tight text-stone-900">
            {t("Daftar transaksi", "Transactions")}
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label className="relative block w-full sm:w-[260px]">
              <span className="sr-only">{t("Cari invoice atau produk", "Search invoice or product")}</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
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
              className="min-h-10 rounded-[10px] border border-stone-200 bg-stone-50 pl-3 pr-7 text-[13px] text-stone-900"
              value={status}
              onChange={(event) => setStatus(event.target.value as StatusFilter)}
            >
              <option value="all">{t("Semua status", "All statuses")}</option>
              <option value="pending">{t("Menunggu bayar", "Awaiting payment")}</option>
              <option value="paid">{t("Lunas", "Paid")}</option>
              <option value="failed">{t("Kedaluwarsa / Dibatalkan", "Expired / Cancelled")}</option>
            </select>
          </label>
          <Segmented
            label={t("Filter lini", "Filter store")}
            value={kind}
            onChange={setKind}
            options={[
              { value: "all", label: t("Semua lini", "All stores") },
              { value: "apps", label: "Market" },
              { value: "games", label: "Games" },
              { value: "pedia", label: "Pedia" },
            ]}
          />
          {hasFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-9 cursor-pointer rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-medium text-stone-700 transition hover:bg-stone-100"
            >
              {t("Hapus filter", "Clear filters")}
            </button>
          )}
          <span className="ml-auto hidden items-center text-xs text-stone-500 sm:inline-flex">
            {totalOrders} {t("total pesanan", "total orders")}
          </span>
        </div>

        <SectionLoadingBar active={loading && orders.length > 0} />

        {loading && orders.length === 0 ? (
          <SkeletonRows rows={5} label={t("Memuat daftar pesanan…", "Loading your orders…")} />
        ) : failed ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-stone-900">{t("Gagal memuat pesanan.", "Could not load orders.")}</p>
            <button
              type="button"
              onClick={() => void loadOrders(0, false)}
              className="mt-3 inline-flex min-h-9 cursor-pointer items-center rounded-md border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              {t("Coba lagi", "Try again")}
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-[13px] font-medium text-stone-900">
              {hasFilter
                ? t("Tidak ada transaksi yang cocok", "No matching transactions")
                : t("Belum ada pesanan di akun ini", "No orders on this account yet")}
            </p>
            <p className="mx-auto mt-1 max-w-[380px] text-[13px] text-stone-600">
              {hasFilter
                ? t("Coba ubah kata kunci atau filter.", "Try changing the search or filters.")
                : t(
                    "Pernah checkout sebelum login? Klik 'Tautkan pesanan tamu' untuk memasukkan invoice lama ke riwayat Anda.",
                    "Checked out as a guest before signing in? Use 'Link guest order' to attach past invoices.",
                  )}
            </p>
            {hasFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-4 inline-flex min-h-9 cursor-pointer items-center rounded-md border border-stone-200 px-3 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100"
              >
                {t("Atur ulang filter", "Reset filters")}
              </button>
            )}
          </div>
        ) : (
          <div className={`cx-fade-in transition-opacity duration-150 ${loading ? "opacity-60" : "opacity-100"}`}>
            <ul className="divide-y divide-stone-200 md:hidden">
              {orders.map((order) => (
                <li key={order.code} className="grid gap-1.5 px-5 py-3.5 text-[13px]">
                  <button
                    type="button"
                    onClick={() => setSelected(order)}
                    className="grid w-full cursor-pointer gap-1.5 text-left"
                    aria-label={t("Detail pesanan ", "Order details for ") + order.code}
                  >
                    <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <strong className="text-stone-900">{order.title}</strong>
                      <span className="cx-num font-semibold text-stone-900">{formatRp(order.subtotal, locale)}</span>
                    </span>
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={order.status} fulfillmentStatus={order.fulfillmentStatus} />
                        {(order.refundedAmount ?? 0) > 0 && (
                          <Badge tone="success">
                            Refund {formatRp(order.refundedAmount!, locale)}
                          </Badge>
                        )}
                      </span>
                      <span className="text-xs text-stone-500">{formatWibDateTime(order.createdAt, locale)}</span>
                    </span>
                  </button>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-stone-500">
                    <span className="font-mono break-all text-teal-800">{order.code}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void copyValue(
                          `inv:${order.code}`,
                          order.code,
                          t("Kode invoice tersalin.", "Invoice code copied."),
                          t("Gagal menyalin kode invoice.", "Could not copy invoice code."),
                        )
                      }
                      title={copiedCode === `inv:${order.code}` ? t("Tersalin", "Copied") : t("Salin invoice", "Copy invoice")}
                      aria-label={t(`Salin invoice ${order.code}`, `Copy invoice ${order.code}`)}
                      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
                    >
                      {copiedCode === `inv:${order.code}` ? (
                        <Check size={12} className="text-emerald-600" aria-hidden />
                      ) : (
                        <Copy size={12} aria-hidden />
                      )}
                    </button>
                    {order.accessPin ? (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1">
                          <span>PIN</span>
                          <span className="cx-num font-mono font-semibold tracking-wider text-stone-900">
                            {order.accessPin}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyValue(
                                `pin:${order.code}`,
                                order.accessPin!,
                                t("PIN pesanan tersalin.", "Order PIN copied."),
                                t("Gagal menyalin PIN pesanan.", "Could not copy order PIN."),
                              )
                            }
                            title={copiedCode === `pin:${order.code}` ? t("Tersalin", "Copied") : t("Salin PIN", "Copy PIN")}
                            aria-label={t(`Salin PIN pesanan ${order.code}`, `Copy PIN for order ${order.code}`)}
                            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
                          >
                            {copiedCode === `pin:${order.code}` ? (
                              <Check size={12} className="text-emerald-600" aria-hidden />
                            ) : (
                              <Copy size={12} aria-hidden />
                            )}
                          </button>
                        </span>
                      </>
                    ) : null}
                    <span>· {orderKindLabel(order.orderKind)}</span>
                    <span>· {paymentMethodLabel(order.paymentMethod, locale)}</span>
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[960px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[11px] uppercase tracking-[0.08em] text-stone-500">
                    <th scope="col" className="px-5 py-2.5 font-medium">Invoice</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">PIN</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Produk", "Product")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Lini", "Store")}</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Total</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Metode", "Method")}</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">{t("Tanggal", "Date")}</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">{t("Aksi", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {orders.map((order) => (
                    <tr key={order.code} className="transition hover:bg-stone-50">
                      <td className="cx-num whitespace-nowrap px-5 py-2.5 font-mono text-xs font-medium text-teal-800">
                        <div className="inline-flex items-center gap-1.5">
                          <span>{order.code}</span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyValue(
                                `inv:${order.code}`,
                                order.code,
                                t("Kode invoice tersalin.", "Invoice code copied."),
                                t("Gagal menyalin kode invoice.", "Could not copy invoice code."),
                              )
                            }
                            title={copiedCode === `inv:${order.code}` ? t("Tersalin", "Copied") : t("Salin invoice", "Copy invoice")}
                            aria-label={t(`Salin invoice ${order.code}`, `Copy invoice ${order.code}`)}
                            className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-stone-500 transition hover:border-stone-200 hover:bg-stone-100 hover:text-stone-900"
                          >
                            {copiedCode === `inv:${order.code}` ? (
                              <Check size={13} className="text-emerald-600" aria-hidden />
                            ) : (
                              <Copy size={13} aria-hidden />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="cx-num whitespace-nowrap px-3 py-2.5 font-mono text-xs">
                        {order.accessPin ? (
                          <div className="inline-flex items-center gap-1">
                            <span className="font-semibold tracking-wider text-stone-900">{order.accessPin}</span>
                            <button
                              type="button"
                              onClick={() =>
                                void copyValue(
                                  `pin:${order.code}`,
                                  order.accessPin!,
                                  t("PIN pesanan tersalin.", "Order PIN copied."),
                                  t("Gagal menyalin PIN pesanan.", "Could not copy order PIN."),
                                )
                              }
                              title={copiedCode === `pin:${order.code}` ? t("Tersalin", "Copied") : t("Salin PIN", "Copy PIN")}
                              aria-label={t(`Salin PIN pesanan ${order.code}`, `Copy PIN for order ${order.code}`)}
                              className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-stone-500 transition hover:border-stone-200 hover:bg-stone-100 hover:text-stone-900"
                            >
                              {copiedCode === `pin:${order.code}` ? (
                                <Check size={13} className="text-emerald-600" aria-hidden />
                              ) : (
                                <Copy size={13} aria-hidden />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                      <td className="max-w-[280px] px-3 py-2.5">
                        <p className="truncate font-medium text-stone-900">{order.title}</p>
                        <p className="mt-0.5 text-xs text-stone-500">{order.itemCount} item</p>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-stone-600">{orderKindLabel(order.orderKind)}</td>
                      <td className="cx-num whitespace-nowrap px-3 py-2.5 text-right font-medium text-stone-900">
                        {formatRp(order.subtotal, locale)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-stone-700">
                        {paymentMethodLabel(order.paymentMethod, locale)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge status={order.status} fulfillmentStatus={order.fulfillmentStatus} />
                          {(order.refundedAmount ?? 0) > 0 && (
                            <Badge tone="success">
                              Refund {formatRp(order.refundedAmount!, locale)}
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-stone-600">
                        {formatWibDateTime(order.createdAt, locale)}
                      </td>
                      <td className="whitespace-nowrap px-5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setSelected(order)}
                          className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900"
                          aria-label={`${t("Detail pesanan", "Order details for")} ${order.title}, ${order.code}`}
                        >
                          {t("Detail", "Details")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {hasMore && (
              <div className="border-t border-stone-200 px-5 py-3.5 text-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    const next = offset + PAGE_LIMIT;
                    setOffset(next);
                    void loadOrders(next, true);
                  }}
                  className="inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-stone-200 bg-stone-50 px-4 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-60"
                >
                  {loading ? t("Memuat…", "Loading…") : t("Muat lebih banyak", "Load more")}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {selected && (
        <OrderDetail
          order={selected}
          onClose={() => setSelected(null)}
          onUpdated={() => void loadOrders(0, false)}
        />
      )}

      <Sheet
        open={claimOpen}
        onClose={() => setClaimOpen(false)}
        title={t("Tautkan pesanan tamu", "Link a guest order")}
        desc={t(
          "Pesanan dengan email checkout yang sama dengan email akun ini bisa langsung ditautkan, atau gunakan kode akses pesanan.",
          "Orders matching your account email link automatically, or enter the order access code.",
        )}
        footer={
          <>
            <button type="button" onClick={() => setClaimOpen(false)} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={claimBusy}
              onClick={() => void submitClaim()}
              className="cx-order-action cx-primary cursor-pointer"
            >
              {claimBusy ? t("Memeriksa…", "Checking…") : t("Tautkan pesanan", "Link order")}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="claim-order-code" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Nomor invoice", "Invoice number")}
            </label>
            <input
              id="claim-order-code"
              value={claimCode}
              onChange={(e) => { setClaimCode(e.target.value.toUpperCase()); setClaimError(""); }}
              placeholder="AXV-20261204-XXXXXXXX"
              className={`${inputCls} font-mono uppercase`}
            />
          </div>
          <div>
            <label htmlFor="claim-access-code" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("PIN / Kode akses pesanan (opsional jika email sama)", "Order PIN / access code (optional if email matches)")}
            </label>
            <input
              id="claim-access-code"
              value={claimAccessCode}
              onChange={(e) => { setClaimAccessCode(e.target.value); setClaimError(""); }}
              autoComplete="off"
              placeholder={t("Opsional", "Optional")}
              className={inputCls}
            />
          </div>
          {claimError && <FieldError id="claim-modal-err">{claimError}</FieldError>}
        </div>
      </Sheet>
    </div>
  );
}

function OrdersWithParams() {
  const searchParams = useSearchParams();
  return <OrderList initialQuery={searchParams.get("q") ?? ""} />;
}

export default function ConsoleOrdersPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-5" role="status">
          <span className="sr-only">Memuat pesanan…</span>
          <Skeleton className="h-9 w-44 rounded-lg" />
          <div className="cx-panel overflow-hidden">
            <SkeletonRows rows={5} />
          </div>
        </div>
      }
    >
      <OrdersWithParams />
    </Suspense>
  );
}
