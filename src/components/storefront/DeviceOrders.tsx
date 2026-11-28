"use client";

// "Pesanan di perangkat ini" di /lacak-pesanan, tujuan tab Pesanan bottom nav
// (2026-09-25). Sumbernya salinan lokal checkout (tanpa WA/email). Status
// selalu dari server lewat GET /api/orders?code= (endpoint yang sama dengan
// halaman pesanan, cukup kode), maksimal DEVICE_ORDERS_MAX pesanan terbaru
// agar hemat kuota orders:lookup; yang sudah batal/kedaluwarsa tidak dicek ulang.
import Link from "next/link";
import { useEffect, useState } from "react";
import { formatRupiah, formatWibDateTime } from "@/lib/utils";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { IosIcon } from "@/components/ui/IosIcon";
import { forgetDeviceForOrder } from "@/lib/order-access-client";
import { readLocalOrders, removeLocalOrder, settleLocalOrder, type LocalOrder } from "@/lib/local-orders";
import { asPayLocale, normalizePaymentView, resumeAmount, resumeInfo, type PayLocale, type PaymentView } from "@/lib/payment-ui";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { orderCopy } from "@/lib/i18n/order-copy";
import { productDisplayName } from "@/lib/i18n/product-name";

export const DEVICE_ORDERS_MAX = 5;
const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const FINAL_LOCAL = new Set(["dibatalkan", "kadaluarsa"]);

// `payment`/`locale` hanya untuk rel gateway/crypto (tampilan aman server; tanpa alamat/tautan/kontak).
type Live = { status: string; fulfillment: string | null; total: number | null; payment?: PaymentView | null; locale?: PayLocale; subtotal?: number };
type Row = { local: LocalOrder & { code: string }; live: Live | "loading" | "error" };

const TONE = {
  gold: "border-[#FFB800]/30 bg-[#FFB800]/10 text-[#FFD66B]",
  green: "border-emerald-400/25 bg-emerald-500/10 text-emerald-300",
  cyan: "border-[#00E5FF]/25 bg-[#00E5FF]/10 text-[#5cefff]",
  red: "border-red-400/25 bg-red-500/10 text-red-300",
  muted: "border-white/10 bg-white/[0.05] text-white/55",
} as const;

export function deviceOrderStatus(live: Row["live"], locale: PayLocale = "id"): { label: string; tone: keyof typeof TONE; pay: boolean; cta?: string } {
  const t = orderCopy(locale).device;
  if (live === "loading") return { label: t.checking, tone: "muted", pay: false };
  if (live === "error") return { label: t.loadFailed, tone: "muted", pay: false };
  if (live.payment && live.status === "pending") {
    // Rel non-QRIS: label/CTA sadar penyedia dan mengikuti tahap server (tanpa "QRIS", tanpa tautan langsung).
    const info = resumeInfo(live.payment, live.locale ?? "id");
    return { label: info.label, tone: info.tone, pay: info.actionable, cta: info.cta };
  }
  switch (live.status) {
    case "pending": return { label: t.awaiting, tone: "gold", pay: true };
    case "lunas":
      if (live.fulfillment === "delivered") return { label: t.delivered, tone: "green", pay: false };
      if (live.fulfillment === "failed") return { label: t.deliveryIssue, tone: "red", pay: false };
      if (!live.fulfillment || live.fulfillment === "not_required") return { label: t.paid, tone: "green", pay: false };
      return { label: t.processing, tone: "cyan", pay: false };
    case "dibatalkan": return { label: t.cancelled, tone: "muted", pay: false };
    case "kadaluarsa": return { label: t.expired, tone: "muted", pay: false };
    default: return { label: live.status || t.unknown, tone: "muted", pay: false };
  }
}

function recentLocalOrders(now: number): (LocalOrder & { code: string })[] {
  return readLocalOrders()
    .filter((o): o is LocalOrder & { code: string } => typeof o.code === "string" && o.code.length > 0 && o.status !== "missing")
    .map((o) => ({ order: o, created: Date.parse(String(o.createdAt || "")) }))
    .filter(({ created }) => Number.isFinite(created) && now - created < MAX_AGE_MS)
    .sort((a, b) => b.created - a.created)
    .slice(0, DEVICE_ORDERS_MAX)
    .map(({ order }) => order);
}

export function DeviceOrders() {
  const locale = useDisplayLocale();
  const t = orderCopy(locale).device;
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    let cancelled = false;
    const list = recentLocalOrders(Date.now());
    setRows(list.map((local) => ({
      local,
      live: FINAL_LOCAL.has(String(local.status)) ? { status: String(local.status), fulfillment: null, total: null } : "loading",
    })));
    const update = (code: string, live: Row["live"]) => {
      if (!cancelled) setRows((current) => current.map((row) => (row.local.code === code ? { ...row, live } : row)));
    };
    for (const local of list) {
      if (FINAL_LOCAL.has(String(local.status))) continue;
      void (async () => {
        try {
          const response = await fetchWithTimeout(`/api/orders?code=${encodeURIComponent(local.code)}`, { cache: "no-store" }, 15_000);
          if (response.status === 404) {
            settleLocalOrder(local.code, "missing");
            if (!cancelled) setRows((current) => current.filter((row) => row.local.code !== local.code));
            return;
          }
          // 429/5xx: tampilkan data lokal apa adanya, tanpa klaim status.
          if (!response.ok) { update(local.code, "error"); return; }
          const { order } = (await response.json()) as { order?: Record<string, unknown> };
          if (!order) { update(local.code, "error"); return; }
          const qris = order.qris as { payable_amount?: unknown } | null | undefined;
          const total = Number(qris?.payable_amount ?? order.subtotal);
          const status = String(order.status ?? "");
          if (status && status !== "pending") settleLocalOrder(local.code, status);
          update(local.code, {
            status,
            fulfillment: order.fulfillment_status ? String(order.fulfillment_status) : null,
            total: Number.isFinite(total) ? total : null,
            payment: normalizePaymentView(order.payment),
            locale: asPayLocale(order.locale),
            subtotal: Number(order.subtotal),
          });
        } catch {
          update(local.code, "error");
        }
      })();
    }
    return () => { cancelled = true; };
  }, []);

  if (!rows.length) return null;

  const pendingCount = rows.filter(({ live }) => live !== "loading" && live !== "error" && live.status === "pending").length;

  return (
    <details className="ax-glass-card group mt-4 rounded-[24px] p-4 sm:p-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden" aria-label={t.aria(rows.length)}>
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="text-sm font-semibold text-white">{t.title}</span>
          {pendingCount > 0 && (
            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[#FFB800]/30 bg-[#FFB800]/10 px-2 py-0.5 text-[10px] font-bold text-[#FFD66B]">{t.unpaid(pendingCount)}</span>
          )}
        </span>
        <span className="shrink-0 text-white/40 transition-transform group-open:rotate-180">
          <IosIcon name="chevron" size={14} tint="white" className="opacity-40" />
        </span>
      </summary>
      <div role="region" aria-label={t.region}>
      <ul className="mt-3 space-y-2.5">
        {rows.map(({ local, live }) => {
          const liveOk = live !== "loading" && live !== "error" ? live : null;
          const view = deviceOrderStatus(live, liveOk?.locale ?? locale);
          const items = (local.items ?? []).map((item) => `${productDisplayName({ name: item.name ?? (locale === "en" ? "Product" : "Produk"), nameEn: (item as { nameEn?: string | null }).nameEn }, locale)} ×${Math.max(1, Number(item.qty ?? 1) || 1)}`).join(", ") || t.itemFallback;
          const total = liveOk && liveOk.total != null ? liveOk.total : Number(local.subtotal ?? 0);
          // Jumlah dalam mata uang ASLI pesanan: crypto = USD server (teks persis), gateway = total akhir bila ada; QRIS tetap Rupiah.
          const amountText = liveOk?.payment ? resumeAmount(liveOk.payment, Number(liveOk.subtotal ?? local.subtotal ?? 0), liveOk.locale ?? "id").text : formatRupiah(total);
          const created = formatWibDateTime(local.createdAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
          return (
            <li key={local.code} className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-white">{items}</p>
                  <p className="mt-0.5 font-mono text-[11px] font-bold text-[#00E5FF]/85">{local.code}</p>
                  <p className="mt-0.5 text-[11px] text-white/40">{created ? `${created} · ` : ""}{amountText}</p>
                </div>
                <button
                  type="button"
                  onClick={() => { removeLocalOrder(local.code); void forgetDeviceForOrder(local.code); setRows((current) => current.filter((row) => row.local.code !== local.code)); }}
                  aria-label={t.hide(local.code)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/40 transition hover:bg-white/10 hover:text-white"
                >
                  <IosIcon name="close" size={14} tint="white" />
                </button>
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <span className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${TONE[view.tone]}`}>{view.label}</span>
                <Link prefetch={false}
                  href={`/pesanan/${encodeURIComponent(local.code)}`}
                  className={view.pay
                    ? "inline-flex h-9 items-center rounded-full bg-[#00E5FF] px-4 text-xs font-bold text-[#080C1E] transition hover:bg-[#00D0E8]"
                    : "inline-flex h-9 items-center rounded-full border border-white/10 bg-white/[0.05] px-4 text-xs font-semibold text-white/80 transition hover:bg-white/10"}
                >
                  {view.pay ? (view.cta ?? t.payNow) : (view.cta ?? t.viewOrder)}
                </Link>
              </div>
          </li>
        );
        })}
      </ul>
      </div>
    </details>
  );
}
