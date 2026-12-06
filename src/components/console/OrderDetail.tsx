"use client";
import Link from "next/link";
import { Check, Copy, ExternalLink, RefreshCw, XCircle } from "lucide-react";
import { useState } from "react";
import { CxIcon } from "./CxIcon";
import { Badge, Sheet, StatusBadge } from "./ui";
import { useConsolePreferences } from "./ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";
import {
  formatRp,
  formatWibDateTime,
  orderKindLabel,
  paymentMethodLabel,
  type AccountOrderItem,
} from "@/lib/console/orders";

function pediaItemStatusLabel(status: string, t: (id: string, en: string) => string): string {
  switch (status) {
    case "awaiting_payment":
      return t("Menunggu pembayaran", "Awaiting payment");
    case "queued":
      return t("Antrean kirim", "Queued");
    case "submitting":
    case "submitted":
      return t("Diproses", "Submitted");
    case "in_progress":
      return t("Sedang berjalan", "In progress");
    case "completed":
      return t("Selesai", "Completed");
    case "partial":
      return t("Selesai sebagian", "Partial");
    case "canceled":
      return t("Dibatalkan", "Canceled");
    case "needs_check":
      return t("Dicek admin", "Under review");
    case "expired":
      return t("Kedaluwarsa", "Expired");
    default:
      return status;
  }
}

export default function OrderDetail({
  order,
  onClose,
  onUpdated,
}: {
  order: AccountOrderItem;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const [copied, setCopied] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"refill" | "cancel" | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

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

  const runPediaAction = async (action: "refill" | "cancel") => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await fetch("/api/account/orders/pedia-action", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: order.code, action, locale }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.error || t("Aksi gagal dijalankan.", "Action failed."));
        return;
      }
      toast.success(
        data.message ||
          (action === "refill"
            ? t("Refill berhasil diajukan.", "Refill submitted.")
            : t("Permintaan pembatalan berhasil diproses.", "Cancellation processed.")),
      );
      setConfirmAction(null);
      onUpdated?.();
      onClose();
    } catch {
      toast.error(t("Koneksi gagal. Coba lagi.", "Connection failed. Try again."));
    } finally {
      setActionBusy(false);
    }
  };

  const pedia = order.orderKind === "pedia" ? order.pedia : undefined;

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

        {(order.refundedAmount ?? 0) > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
            <span>{t("Refund masuk ke Saldo Belanja", "Refunded to Shopping Balance")}</span>
            <Badge tone="success" dot>
              +{formatRp(order.refundedAmount!, locale)}
            </Badge>
          </div>
        )}

        <dl className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-3.5 text-xs">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Total", "Total")}</dt>
            <dd className="cx-num font-semibold text-stone-900">{formatRp(order.subtotal, locale)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-500">{t("Jumlah item", "Items")}</dt>
            <dd className="cx-num text-stone-800">{pedia ? `${pedia.quantity.toLocaleString("id-ID")} unit` : order.itemCount}</dd>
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
          {pedia && (
            <>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-stone-500">{t("Progres Pedia", "Pedia status")}</dt>
                <dd className="font-medium text-stone-800">
                  {pediaItemStatusLabel(pedia.itemStatus, t)}
                  {pedia.remains != null ? ` (${t("sisa", "rem.")} ${pedia.remains.toLocaleString("id-ID")})` : ""}
                </dd>
              </div>
              {pedia.refillDays > 0 && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="text-stone-500">{t("Garansi refill", "Refill warranty")}</dt>
                  <dd className="text-stone-800">
                    {pedia.refillDays} {t("hari", "days")}
                    {pedia.refillStatus ? ` · ${pedia.refillStatus}` : ""}
                  </dd>
                </div>
              )}
              {pedia.cancelStatus && (
                <div className="flex items-center justify-between gap-3 py-2.5">
                  <dt className="text-stone-500">{t("Status pembatalan", "Cancel status")}</dt>
                  <dd className="text-stone-800">
                    {pedia.cancelStatus === "submitted"
                      ? t("Menunggu konfirmasi sistem layanan", "Awaiting cancellation confirmation")
                      : pedia.cancelStatus === "needs_check"
                        ? t("Sedang dicek admin", "Checked by admin")
                        : pedia.cancelStatus === "rejected"
                          ? t("Ditolak (sudah berjalan)", "Rejected (already running)")
                          : pedia.cancelStatus === "completed"
                            ? t("Pembatalan selesai", "Cancellation completed")
                            : pedia.cancelStatus}
                  </dd>
                </div>
              )}
            </>
          )}
        </dl>

        {pedia && (pedia.refillEligible || pedia.cancelEligible) && (
          <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50 p-3">
            {confirmAction ? (
              <div className="space-y-2 text-xs">
                <p className="font-medium text-stone-900">
                  {confirmAction === "refill"
                    ? t(
                        `Ajukan refill 1-klik untuk pesanan ${order.code}?`,
                        `Request 1-click refill for order ${order.code}?`,
                      )
                    : pedia.cancelMode === "supplier"
                      ? t(
                          `Teruskan permintaan pembatalan pesanan ${order.code}? Jika disetujui sistem layanan, dana akan masuk otomatis ke Saldo Belanja.`,
                          `Forward cancellation request for ${order.code}? If approved, funds will automatically return to your Shopping Balance.`,
                        )
                      : t(
                          `Batalkan pesanan ${order.code} sekarang?`,
                          `Cancel order ${order.code} now?`,
                        )}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setConfirmAction(null)}
                    className="min-h-8 flex-1 cursor-pointer rounded-lg border border-stone-200 bg-white px-3 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                  >
                    {t("Kembali", "Back")}
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void runPediaAction(confirmAction)}
                    className={`min-h-8 flex-1 cursor-pointer rounded-lg px-3 font-semibold text-white disabled:opacity-50 ${
                      confirmAction === "cancel" ? "bg-red-600 hover:bg-red-500" : "bg-teal-700 hover:bg-teal-600"
                    }`}
                  >
                    {actionBusy
                      ? t("Memproses…", "Processing…")
                      : confirmAction === "refill"
                        ? t("Ya, ajukan refill", "Yes, request refill")
                        : t("Ya, batalkan", "Yes, cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {pedia.refillEligible && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction("refill")}
                    className="inline-flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-teal-600/30 bg-teal-600/10 px-3 text-xs font-semibold text-teal-800 hover:bg-teal-600/15"
                  >
                    <RefreshCw size={13} aria-hidden />
                    {t("Ajukan Refill", "Request Refill")}
                  </button>
                )}
                {pedia.cancelEligible && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction("cancel")}
                    className="inline-flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3 text-xs font-semibold text-red-700 hover:bg-red-100"
                  >
                    <XCircle size={13} aria-hidden />
                    {t("Batalkan Pesanan", "Cancel Order")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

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
