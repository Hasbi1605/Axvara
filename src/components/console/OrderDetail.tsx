"use client";
import Link from "next/link";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { CxIcon } from "./CxIcon";
import { Sheet, StatusBadge } from "./ui";
import { useConsolePreferences } from "./ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";
import {
  formatRp,
  formatWibDateTime,
  orderKindLabel,
  paymentMethodLabel,
  type AccountOrderItem,
} from "@/lib/console/orders";

export default function OrderDetail({
  order,
  onClose,
}: {
  order: AccountOrderItem;
  onClose: () => void;
}) {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const [copied, setCopied] = useState(false);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(order.code);
      setCopied(true);
      toast.success(t("Kode invoice tersalin.", "Invoice code copied."));
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error(t("Gagal menyalin kode invoice.", "Could not copy invoice code."));
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={order.title}
      desc={`${order.code} · ${orderKindLabel(order.orderKind)}`}
      footer={
        <>
          <button type="button" onClick={onClose} className="cx-order-secondary cursor-pointer">
            {t("Tutup", "Close")}
          </button>
          <Link href={order.trackingUrl} className="cx-order-action cx-primary inline-flex items-center justify-center gap-1.5">
            {t("Buka halaman pesanan", "Open order page")}
            <CxIcon icon={ExternalLink} size={14} />
          </Link>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-3">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-[0.06em] text-stone-500">Invoice</p>
            <p className="font-mono text-xs font-semibold text-stone-900 break-all">{order.code}</p>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={order.status} fulfillmentStatus={order.fulfillmentStatus} />
            <button
              type="button"
              onClick={() => void copyCode()}
              aria-label={t("Salin kode invoice", "Copy invoice code")}
              className="grid h-8 w-8 cursor-pointer place-items-center rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-100"
            >
              {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            </button>
          </div>
        </div>

        <dl className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-3.5 text-xs">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Total", "Total")}</dt>
            <dd className="cx-num font-semibold text-stone-900">{formatRp(order.subtotal, locale)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Jumlah item", "Items")}</dt>
            <dd className="cx-num text-stone-800">{order.itemCount}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Metode pembayaran", "Payment method")}</dt>
            <dd className="text-stone-800">{paymentMethodLabel(order.paymentMethod, locale)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Kanal", "Channel")}</dt>
            <dd className="capitalize text-stone-800">{order.salesChannel}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Dibuat", "Created")}</dt>
            <dd className="text-stone-800">{formatWibDateTime(order.createdAt, locale)}</dd>
          </div>
          {order.paidAt ? (
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-stone-500">{t("Dibayar", "Paid at")}</dt>
              <dd className="text-stone-800">{formatWibDateTime(order.paidAt, locale)}</dd>
            </div>
          ) : null}
        </dl>

        <p className="text-xs leading-relaxed text-stone-600">
          {t(
            "Untuk melihat QRIS pembayaran, status pengiriman detail, atau mengambil kredensial produk, buka halaman pelacakan pesanan di tombol bawah.",
            "To view payment QRIS, detailed delivery progress, or retrieve product credentials, open the order tracking page below.",
          )}
        </p>
      </div>
    </Sheet>
  );
}
