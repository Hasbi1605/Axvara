"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Clock3, Copy, RotateCcw, CircleAlert, ReceiptText } from "lucide-react";
import { LINE_META, type ConsoleOrder } from "@/lib/console/dummy";
import { englishFixture, formatRp, ORDER_STATUS_META, paymentLabel } from "@/lib/console/dummy-format";
import { supportTelegramLink, waHubLink } from "@/lib/site";
import { useOptionalToast } from "@/components/ui/Toast";
import { useConsolePreferences } from "./ConsolePreferences";
import { Sheet, StatusBadge } from "./ui";

const track = { market: "/lacak-pesanan", games: "/games/lacak", pedia: "/pedia/lacak" };

export default function OrderDetail({
  order,
  onClose,
  onCancelOrder,
}: {
  order: ConsoleOrder;
  onClose: () => void;
  onCancelOrder?: (code: string) => void;
}) {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const [copiedCode, setCopiedCode] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const meta = ORDER_STATUS_META[order.status];
  const [payId, payEn] = paymentLabel(meta.payment);
  const payment = t(payId, payEn);
  const translate = (value: string) => (locale === "en" ? englishFixture(value) : value);
  const contact = waHubLink(t("Halo AXVARA, saya perlu bantuan untuk pesanan ", "Hello AXVARA, I need help with order ") + order.code);
  const trackingUrl = track[order.line] + (order.line === "market" ? "?code=" + order.code : "");

  const paid = meta.payment === "paid" || meta.payment === "refunded";
  const credited = order.status === "dikembalikan";
  const closed = order.status === "dibatalkan" || order.status === "kedaluwarsa";
  const support = ["gagal", "perlu_bantuan", "sebagian"].includes(order.status);
  const isComplete = order.status === "terkirim";
  const Icon =
    credited || order.status === "refund_diproses"
      ? RotateCcw
      : support
        ? CircleAlert
        : isComplete
          ? Check
          : closed
            ? ReceiptText
            : Clock3;
  const store = LINE_META[order.line];

  const action = credited
    ? { href: "/akun/saldo?wallet=belanja&kind=refund#mutasi-title", label: t("Lihat mutasi refund", "View refund credit") }
    : closed
      ? { href: store.href, label: t("Pesan lagi", "Order again") }
      : support
        ? { href: contact, label: t("Hubungi bantuan", "Contact support") }
        : order.status === "menunggu_bayar"
          ? { href: trackingUrl, label: t("Lanjutkan pembayaran", "Continue payment") }
          : order.status === "refund_diproses"
            ? { href: "/akun/saldo?wallet=belanja#mutasi-title", label: t("Cek mutasi saldo", "View balance activity") }
            : {
                href: trackingUrl,
                label:
                  isComplete && order.line === "market"
                    ? t("Buka akses pesanan", "Access order")
                    : t("Lacak di toko", "Track in store"),
              };

  const deliveryNote = {
    market: t("Buka akses pesanan untuk melihat kredensial dan PIN akun Anda.", "Open order access to view your credentials and account PIN."),
    games: t("Item telah dikirim ke ID pemain pada rincian pesanan. Periksa kotak masuk atau inventaris game.", "Items were delivered to the player ID in your order details. Check your in-game mail or inventory."),
    pedia: t("Layanan telah selesai untuk target yang tercantum pada pesanan.", "The service is complete for the target listed in your order."),
  };
  const processingNote = {
    market: t("Pembayaran diterima. Kredensial dan pengiriman sedang disiapkan.", "Payment received. Credentials and delivery are being prepared."),
    games: t("Pembayaran diterima. Top up sedang dikirim ke ID pemain.", "Payment received. Your top-up is being delivered to the player ID."),
    pedia: t("Pembayaran diterima. Biarkan akun/target tetap publik selama layanan berjalan.", "Payment received. Keep your account/target public while the service runs."),
  };

  const nextStep = isComplete
    ? deliveryNote[order.line]
    : order.status === "diproses"
      ? processingNote[order.line]
      : t(meta.note[0], meta.note[1]);

  const copyInvoice = async () => {
    try {
      await navigator.clipboard.writeText(order.code);
      setCopiedCode(true);
      toast.success(t("Nomor invoice tersalin.", "Invoice number copied."));
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      toast.error(t("Gagal menyalin nomor invoice.", "Could not copy invoice number."));
    }
  };

  const toneBoxClass =
    order.status === "terkirim" || order.status === "dikembalikan"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : order.status === "gagal"
        ? "border-rose-200 bg-rose-50 text-rose-800"
        : order.status === "menunggu_bayar" || order.status === "pembayaran_diperiksa" || order.status === "sebagian" || order.status === "perlu_bantuan"
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : order.status === "diproses" || order.status === "refund_diproses"
            ? "border-teal-200 bg-teal-50 text-teal-800"
            : "border-stone-200 bg-stone-50 text-stone-700";

  return (
    <Sheet
      open
      onClose={onClose}
      title={translate(order.product)}
      desc={store.label}
      footer={
        <>
          <button type="button" onClick={onClose} className="cx-order-secondary">{t("Tutup", "Close")}</button>
          {isComplete && (
            <Link href={store.href} className="cx-order-secondary">
              {t("Beli lagi", "Buy again")}
            </Link>
          )}
          <Link prefetch={false} href={action.href} className="cx-order-action cx-primary">
            {action.label}
            <ArrowUpRight size={15} aria-hidden />
          </Link>
        </>
      }
    >
      <div className="cx-receipt">
        <div className="cx-receipt-amount">
          <span className="text-xs text-stone-600">{t("Nilai pesanan", "Order amount")}</span>
          <strong className="cx-num font-display text-[28px] font-semibold tracking-tight">{formatRp(order.amount)}</strong>
          <StatusBadge status={order.status} />
        </div>
        <dl className="cx-receipt-rows">
          <div>
            <dt>Invoice</dt>
            <dd className="flex items-center justify-end gap-1.5">
              <span className="font-mono text-xs">{order.code}</span>
              <button
                type="button"
                onClick={() => void copyInvoice()}
                aria-label={t("Salin nomor invoice", "Copy invoice number")}
                className="inline-flex h-6 w-6 items-center justify-center rounded border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100"
              >
                {copiedCode ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
              </button>
            </dd>
          </div>
          <div>
            <dt>{t("Dipesan", "Placed")}</dt>
            <dd>{translate(order.timeLabel)} WIB</dd>
          </div>
          <div>
            <dt>{t("Rincian", "Details")}</dt>
            <dd>{translate(order.detail)}</dd>
          </div>
          <div>
            <dt>{t("Pembayaran", "Payment")}</dt>
            <dd>{payment} · {order.paidWith === "Saldo" ? t("Saldo Belanja", "Shopping Balance") : order.paidWith}</dd>
          </div>
        </dl>
      </div>

      <div className={`mt-4 rounded-xl border p-3.5 text-xs leading-relaxed ${toneBoxClass}`} role="status">
        <p className="font-semibold">
          {credited
            ? `+${formatRp(order.amount)} ${t("telah dikreditkan ke Saldo Belanja", "credited to Shopping Balance")}`
            : t(meta.label, meta.english)}
        </p>
        <p className="mt-1 opacity-90">{nextStep}</p>
        {order.status === "gagal" && (
          <p className="mt-1.5 font-medium">
            {t("Dana pembayaran belum dikreditkan otomatis. Tim bantuan akan memproses kirim ulang atau refund.", "Payment has not been refunded automatically yet. Support will arrange a retry or refund.")}
          </p>
        )}
        {order.status === "menunggu_bayar" && onCancelOrder && (
          <div className="mt-3 border-t border-amber-200 pt-2.5">
            {!confirmCancel ? (
              <button
                type="button"
                onClick={() => setConfirmCancel(true)}
                className="font-semibold underline hover:opacity-80"
              >
                {t("Batalkan pesanan ini", "Cancel this order")}
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{t("Yakin batalkan pesanan?", "Cancel this order?")}</span>
                <button
                  type="button"
                  onClick={() => {
                    onCancelOrder(order.code);
                    setConfirmCancel(false);
                  }}
                  className="rounded-md border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                >
                  {t("Ya, batalkan", "Yes, cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmCancel(false)}
                  className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700"
                >
                  {t("Kembali", "Back")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <section className="mt-5" aria-label={t("Riwayat pesanan", "Order history")}>
        <h4 className="text-sm font-semibold text-stone-900">{t("Riwayat pesanan", "Order history")}</h4>
        <ol className="cx-order-history">
          <li data-tone="success"><span><Check size={13} aria-hidden /></span><div>{t("Pesanan dibuat", "Order placed")}</div></li>
          {paid && <li data-tone="success"><span><Check size={13} aria-hidden /></span><div>{t("Pembayaran diterima", "Payment received")}</div></li>}
          <li data-tone={meta.tone}>
            <span><Icon size={14} aria-hidden /></span>
            <div>
              <strong>{t(meta.label, meta.english)}</strong>
              <p>{translate(order.timeLabel)} WIB · {payment}</p>
            </div>
          </li>
        </ol>
      </section>

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3 text-xs text-stone-600">
        <span>{t("Bantuan pesanan", "Order support")}</span>
        <Link href={contact} className="cx-support-link hover:underline">
          <img src="/brand/whatsapp-circle.svg" alt="" width="16" height="16" />WhatsApp
        </Link>
        <a href={supportTelegramLink()} target="_blank" rel="noopener noreferrer" className="cx-support-link hover:underline">
          <img src="/brand/telegram.svg" alt="" width="16" height="16" />Telegram
        </a>
      </div>
    </Sheet>
  );
}
