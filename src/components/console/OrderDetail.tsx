"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  ExternalLink,
  KeyRound,
  Package,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import { Collapse } from "@/components/ui/Collapse";
import { CxIcon } from "./CxIcon";
import { Badge, Skeleton, StatusBadge, cx, useConsoleDialog } from "./ui";
import { useConsolePreferences } from "./ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";
import { parseExpiry } from "@/lib/expiry";
import { displayCryptoAmount } from "@/lib/payments/crypto-display";
import { normalizePaymentView, type BinancePayView, type CryptoView, type GatewayView } from "@/lib/payment-ui";
import { copySectionTitles, type VariantCopy } from "@/lib/product-copy/format";
import { linkifySegments } from "@/lib/product-copy/text";
import {
  formatRp,
  formatWibDateTime,
  orderKindLabel,
  paymentMethodLabel,
  type AccountOrderCredential,
  type AccountOrderDetail,
  type AccountOrderDetailResponse,
  type AccountOrderItem,
} from "@/lib/console/orders";
import styles from "./OrderDetail.module.css";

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

function gamesStatusLabel(status: string, t: (id: string, en: string) => string): {
  label: string;
  tone: "success" | "progress" | "warning" | "danger" | "neutral" | "gold";
} {
  switch (status) {
    case "success":
      return { label: t("Top up berhasil", "Top-up succeeded"), tone: "success" };
    case "processing":
      return { label: t("Sedang diproses", "Processing"), tone: "progress" };
    case "awaiting_payment":
      return { label: t("Menunggu pembayaran", "Awaiting payment"), tone: "gold" };
    case "failed":
      return { label: t("Perlu tindakan admin", "Needs admin attention"), tone: "warning" };
    case "cancelled":
      return { label: t("Dibatalkan", "Cancelled"), tone: "danger" };
    case "expired":
      return { label: t("Kedaluwarsa", "Expired"), tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}

function formatCountdown(expiresAt: string | null | undefined, now: number): string | null {
  if (!expiresAt) return null;
  const target = parseExpiry(expiresAt);
  if (target === null) return null;
  const seconds = Math.max(0, Math.floor((target - now) / 1000));
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatWibClock(expiresAt: string | null | undefined, locale: "id" | "en"): string | null {
  if (!expiresAt) return null;
  const target = parseExpiry(expiresAt);
  if (target === null) return null;
  try {
    return `${new Date(target).toLocaleTimeString(locale === "en" ? "en-GB" : "id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Jakarta",
    })} WIB`;
  } catch {
    return null;
  }
}

function useAddressQrSvg(address: string): string | null {
  const [qr, setQr] = useState<{ address: string; src: string } | null>(null);
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    void import("qrcode")
      .then((mod) => mod.toString(address, { type: "svg", margin: 1, errorCorrectionLevel: "M" }))
      .then((svg) => {
        if (!cancelled) {
          setQr({ address, src: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` });
        }
      })
      .catch(() => {
        if (!cancelled) setQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [address]);
  return qr && qr.address === address ? qr.src : null;
}

function ConsoleCredentialText({ text }: { text: string }) {
  const segments = linkifySegments(text);
  if (segments.length === 1 && segments[0].href === null) return <>{text}</>;
  return (
    <>
      {segments.map((segment, i) => {
        if (segment.href === null) return <span key={i}>{segment.text}</span>;
        if (segment.href.startsWith("/")) {
          return (
            <a key={i} href={segment.href} className={styles.credLink}>
              {segment.text}
            </a>
          );
        }
        return (
          <a key={i} href={segment.href} target="_blank" rel="noopener noreferrer" className={styles.credLink}>
            {segment.text}
          </a>
        );
      })}
    </>
  );
}

function TermsDisclosure({ terms, locale }: { terms: VariantCopy; locale: "id" | "en" }) {
  const { t } = useConsolePreferences();
  const [openKey, setOpenKey] = useState<"activation" | "terms" | null>(null);
  const hasActivation = terms.activation.length > 0 || terms.notes.length > 0;
  const hasSections = terms.sections.length > 0;
  if (!hasActivation && !hasSections) return null;
  const titles = copySectionTitles(locale);

  return (
    <div className="mt-2.5 divide-y divide-stone-200 overflow-hidden rounded-xl border border-stone-200 bg-white">
      {hasActivation && (
        <div>
          <button
            type="button"
            aria-expanded={openKey === "activation"}
            onClick={() => setOpenKey((prev) => (prev === "activation" ? null : "activation"))}
            className={styles.accordionBtn}
          >
            <span>{t("Cara aktivasi & catatan", "Activation guide & notes")}</span>
            <ChevronDown
              size={15}
              aria-hidden
              className={cx("shrink-0 text-stone-500 transition-transform", openKey === "activation" && "rotate-180")}
            />
          </button>
          <Collapse open={openKey === "activation"}>
            <div className="space-y-3 border-t border-stone-200 px-3.5 py-3 text-xs leading-relaxed text-stone-700">
              {terms.activation.map((group, gIdx) => (
                <div key={gIdx}>
                  {group.title && <p className="font-semibold text-stone-900">{group.title}</p>}
                  {group.steps.length === 1 ? (
                    <p className={group.title ? "mt-1" : ""}>
                      <ConsoleCredentialText text={group.steps[0]} />
                    </p>
                  ) : (
                    <ol className={cx("list-decimal space-y-1.5 pl-4", group.title && "mt-1.5")}>
                      {group.steps.map((step, sIdx) => (
                        <li key={sIdx}>
                          <ConsoleCredentialText text={step} />
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
              {terms.notes.length > 0 && (
                <ul className="list-disc space-y-1 pl-4 text-stone-600">
                  {terms.notes.map((note, nIdx) => (
                    <li key={nIdx}>
                      <ConsoleCredentialText text={note} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Collapse>
        </div>
      )}
      {hasSections && (
        <div>
          <button
            type="button"
            aria-expanded={openKey === "terms"}
            onClick={() => setOpenKey((prev) => (prev === "terms" ? null : "terms"))}
            className={styles.accordionBtn}
          >
            <span>{t("Syarat & ketentuan produk", "Product terms & warranty")}</span>
            <ChevronDown
              size={15}
              aria-hidden
              className={cx("shrink-0 text-stone-500 transition-transform", openKey === "terms" && "rotate-180")}
            />
          </button>
          <Collapse open={openKey === "terms"}>
            <div className="space-y-3 border-t border-stone-200 px-3.5 py-3 text-xs leading-relaxed text-stone-700">
              {terms.sections.map((section) => (
                <div key={section.kind}>
                  <p className="font-semibold text-stone-900">{titles[section.kind]}</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {section.items.map((item, idx) => (
                      <li key={idx}>
                        <ConsoleCredentialText text={item} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Collapse>
        </div>
      )}
    </div>
  );
}

function CryptoPendingBlock({
  view,
  now,
  locale,
  copiedKey,
  onCopy,
}: {
  view: CryptoView;
  now: number;
  locale: "id" | "en";
  copiedKey: string | null;
  onCopy: (key: string, value: string, label: string) => void;
}) {
  const { t } = useConsolePreferences();
  const qrSrc = useAddressQrSvg(view.state === "pending" ? view.payAddress : "");
  const countdown = formatCountdown(view.expiresAt, now);
  const clock = formatWibClock(view.expiresAt, locale);

  if (view.state === "confirming") {
    return (
      <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs text-stone-700">
        <p className="font-semibold text-stone-900">
          {t("Pembayaran terdeteksi di blockchain", "Payment detected on-chain")}
        </p>
        <p className="mt-1 text-stone-600">
          {t(
            "Menunggu konfirmasi jaringan. Status pesanan akan otomatis diperbarui setelah selesai.",
            "Waiting for network confirmations. Order status updates automatically once finalized.",
          )}
        </p>
      </div>
    );
  }

  if (view.state === "manual_review") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs text-amber-900">
        <p className="font-semibold">{t("Pembayaran sedang diperiksa", "Payment under review")}</p>
        <p className="mt-1">
          {t(
            "Dana tercatat dan sedang ditinjau oleh admin. Tidak perlu mengirim ulang transfer.",
            "Transfer is recorded and under admin review. Do not send funds again.",
          )}
        </p>
      </div>
    );
  }

  if (view.state !== "pending" || !view.payAddress || !view.payAmountText) {
    return (
      <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs text-stone-600">
        {t("Menyiapkan alamat pembayaran crypto…", "Preparing crypto payment address…")}
      </div>
    );
  }

  const symbol = view.symbol || view.payCurrency.toUpperCase();
  const network = view.networkLabel || (view.network ? view.network.toUpperCase() : "");
  const amount = displayCryptoAmount(view.payAmountText, view.usdText || null);

  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50 p-4">
      <div className={styles.qrSplit}>
        <div className={styles.qrFrame}>
          {qrSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qrSrc} alt={t("QR alamat crypto", "Crypto address QR")} draggable={false} />
          ) : (
            <span className="text-[11px] text-stone-500">QR</span>
          )}
        </div>
        <div className="min-w-0 space-y-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-stone-500">
              {symbol} {network ? `· ${network}` : ""}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <p className="font-display text-xl font-semibold tabular-nums text-stone-900">
                {amount} {symbol}
              </p>
              <button
                type="button"
                onClick={() => onCopy("crypto-amt", amount, t("Nominal crypto", "Crypto amount"))}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
              >
                {copiedKey === "crypto-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                {copiedKey === "crypto-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
              </button>
            </div>
            {countdown && (
              <p className="mt-1 text-xs font-medium text-amber-800">
                {t("Sisa waktu", "Time left")} {countdown}
                {clock ? ` · ${t("sebelum", "before")} ${clock}` : ""}
              </p>
            )}
          </div>
          <div>
            <p className="text-[11px] font-medium text-stone-500">{t("Alamat tujuan", "Destination address")}</p>
            <div className="mt-1 flex items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg border border-stone-200 bg-white px-2.5 py-2 font-mono text-[11.5px] text-stone-900">
                {view.payAddress}
              </code>
              <button
                type="button"
                onClick={() => onCopy("crypto-addr", view.payAddress, t("Alamat crypto", "Crypto address"))}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                {copiedKey === "crypto-addr" ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                {copiedKey === "crypto-addr" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
              </button>
            </div>
          </div>
          <p className="text-[11.5px] leading-relaxed text-stone-600">
            {t(
              `Pastikan kirim lewat jaringan ${network || symbol} sesuai nominal agar otomatis terverifikasi.`,
              `Send over ${network || symbol} with the exact amount for automatic confirmation.`,
            )}
          </p>
        </div>
      </div>
    </div>
  );
}

function BinancePayPendingBlock({
  view,
  now,
  locale,
  copiedKey,
  onCopy,
  onVerifyOrderId,
}: {
  view: BinancePayView;
  now: number;
  locale: "id" | "en";
  copiedKey: string | null;
  onCopy: (key: string, value: string, label: string) => void;
  onVerifyOrderId: (id: string) => Promise<{ ok: boolean; message: string }>;
}) {
  const { t } = useConsolePreferences();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [binanceIdInput, setBinanceIdInput] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const countdown = formatCountdown(view.expiresAt, now);
  const clock = formatWibClock(view.expiresAt, locale);

  if (view.state === "manual_review") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs text-amber-900">
        <p className="font-semibold">{t("Transfer Binance Pay sedang ditinjau", "Binance Pay transfer under review")}</p>
        <p className="mt-1">
          {t(
            "Tim kami sedang memverifikasi transfer Anda. Tidak perlu mengirim ulang dana.",
            "Our team is verifying your transfer. Please do not resend funds.",
          )}
        </p>
      </div>
    );
  }

  if (view.state !== "pending") return null;

  const submitVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = binanceIdInput.trim();
    if (clean.length < 8 || verifying) return;
    setVerifying(true);
    setVerifyMsg(null);
    try {
      const res = await onVerifyOrderId(clean);
      setVerifyMsg({ ok: res.ok, text: res.message });
      if (res.ok) setBinanceIdInput("");
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
      <div className={styles.qrSplit}>
        <div className={styles.qrFrame}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={view.qrImageUrl || "/payments/binance-pay-qr.png"}
            alt={t("QR Binance Pay AXVARA", "AXVARA Binance Pay QR")}
            draggable={false}
          />
        </div>
        <div className="min-w-0 space-y-2.5">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-stone-500">
              Binance Pay · USDT
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <p className="font-display text-xl font-semibold tabular-nums text-stone-900">
                {view.payAmountText} USDT
              </p>
              <button
                type="button"
                onClick={() => onCopy("bnp-amt", view.payAmountText, t("Nominal USDT", "USDT amount"))}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
              >
                {copiedKey === "bnp-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                {copiedKey === "bnp-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
              </button>
            </div>
            {countdown && (
              <p className="mt-1 text-xs font-medium text-amber-800">
                {t("Sisa waktu", "Time left")} {countdown}
                {clock ? ` · ${t("sebelum", "before")} ${clock}` : ""}
              </p>
            )}
          </div>
          {view.recipientId && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs">
              <div>
                <p className="text-[10.5px] text-stone-500">Binance ID</p>
                <p className="font-mono font-semibold text-stone-900">{view.recipientId}</p>
              </div>
              <button
                type="button"
                onClick={() => onCopy("bnp-id", view.recipientId, "Binance ID")}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
              >
                {copiedKey === "bnp-id" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                {copiedKey === "bnp-id" ? t("Tersalin", "Copied") : t("Salin ID", "Copy ID")}
              </button>
            </div>
          )}
          <p className="text-[11.5px] leading-relaxed text-stone-600">
            {t(
              "Transfer persis 4 desimal dalam USDT tanpa memo agar otomatis lunas.",
              "Send the exact 4-decimal USDT amount without memo for automatic confirmation.",
            )}
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-stone-200 bg-white">
        <button
          type="button"
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((v) => !v)}
          className={styles.accordionBtn}
        >
          <span>{t("Sudah bayar? Masukkan Order ID Binance", "Already paid? Enter Binance Order ID")}</span>
          <ChevronDown
            size={15}
            aria-hidden
            className={cx("shrink-0 text-stone-500 transition-transform", drawerOpen && "rotate-180")}
          />
        </button>
        <Collapse open={drawerOpen}>
          <form onSubmit={(e) => void submitVerify(e)} className="space-y-2 border-t border-stone-200 p-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={binanceIdInput}
                onChange={(e) => setBinanceIdInput(e.target.value)}
                placeholder={t("Contoh: 3829104756182930", "Example: 3829104756182930")}
                aria-label={t("Order ID Binance Pay", "Binance Pay Order ID")}
                className="h-9 min-w-0 flex-1 rounded-lg border border-stone-200 bg-stone-50 px-3 font-mono text-xs text-stone-900 placeholder:text-stone-500"
              />
              <button
                type="submit"
                disabled={verifying || binanceIdInput.trim().length < 8}
                className="cx-primary inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-lg px-3.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {verifying ? t("Memeriksa…", "Checking…") : t("Verifikasi", "Verify")}
              </button>
            </div>
            {verifyMsg && (
              <p
                role="status"
                className={cx("text-xs font-medium", verifyMsg.ok ? "text-emerald-700" : "text-rose-700")}
              >
                {verifyMsg.text}
              </p>
            )}
          </form>
        </Collapse>
      </div>
    </div>
  );
}

function GatewayPendingBlock({
  view,
  now,
  locale,
  copiedKey,
  onCopy,
  onApproveFee,
  busy,
}: {
  view: GatewayView;
  now: number;
  locale: "id" | "en";
  copiedKey: string | null;
  onCopy: (key: string, value: string, label: string) => void;
  onApproveFee: (expectedTotal: number) => Promise<void>;
  busy: boolean;
}) {
  const { t } = useConsolePreferences();
  const countdown = formatCountdown(view.expiresAt, now);
  const clock = formatWibClock(view.expiresAt, locale);
  const link = view.paymentLink ?? view.checkoutUrl;

  if (view.state === "fee_consent_required") {
    const total = view.total;
    return (
      <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
        <div>
          <p className="text-xs font-semibold text-stone-900">
            {t("Konfirmasi total pembayaran akhir", "Confirm final payment total")}
          </p>
          <p className="mt-0.5 text-xs text-stone-600">
            {t(
              `Setujui biaya akhir ${view.label} untuk membuka nomor VA / tautan pembayaran.`,
              `Approve the final ${view.label} fee to reveal the payment instructions.`,
            )}
          </p>
        </div>
        <dl className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white px-3 text-xs">
          <div className="flex justify-between py-2">
            <dt className="text-stone-500">Subtotal</dt>
            <dd className="cx-num text-stone-900">{formatRp(view.subtotal, locale)}</dd>
          </div>
          <div className="flex justify-between py-2">
            <dt className="text-stone-500">{t("Biaya layanan", "Service fee")}</dt>
            <dd className="cx-num text-stone-900">
              {view.fee !== null
                ? formatRp(view.fee, locale)
                : view.estimatedFee !== null
                  ? formatRp(view.estimatedFee, locale)
                  : "—"}
            </dd>
          </div>
          <div className="flex justify-between py-2 font-semibold">
            <dt className="text-stone-900">{t("Total akhir", "Final total")}</dt>
            <dd className="cx-num font-display text-sm text-stone-900">
              {total !== null ? formatRp(total, locale) : "—"}
            </dd>
          </div>
        </dl>
        {total !== null && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onApproveFee(total)}
            className="cx-primary inline-flex min-h-10 w-full cursor-pointer items-center justify-center rounded-lg px-4 text-xs font-semibold text-white disabled:opacity-50"
          >
            {busy
              ? t("Memproses…", "Processing…")
              : t(
                  `Setujui ${formatRp(total, locale)} & lanjut bayar`,
                  `Approve ${formatRp(total, locale)} & continue`,
                )}
          </button>
        )}
      </div>
    );
  }

  if (view.state === "manual_review") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs text-amber-900">
        <p className="font-semibold">{t("Pembayaran sedang diperiksa", "Payment under review")}</p>
        <p className="mt-1">
          {t(
            "Tim kami sedang memverifikasi status transaksi ini. Tidak perlu membayar ulang.",
            "Our team is verifying this transaction. Please do not pay again.",
          )}
        </p>
      </div>
    );
  }

  if (view.state !== "pending") {
    return (
      <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs text-stone-600">
        {t("Menyiapkan tagihan pembayaran…", "Preparing payment invoice…")}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-stone-500">{view.label}</p>
          <p className="mt-0.5 font-display text-2xl font-semibold tabular-nums text-stone-900">
            {formatRp(view.total ?? view.subtotal, locale)}
          </p>
        </div>
        {countdown && (
          <p className="text-xs font-medium text-amber-800">
            {t("Sisa waktu", "Time left")} {countdown}
            {clock ? ` · ${clock}` : ""}
          </p>
        )}
      </div>
      {view.virtualAccount && (
        <div>
          <p className="text-[11px] font-medium text-stone-500">Nomor Virtual Account</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg border border-stone-200 bg-white px-3 py-2 font-mono text-sm font-semibold text-stone-900">
              {view.virtualAccount}
            </code>
            <button
              type="button"
              onClick={() => onCopy("gw-va", view.virtualAccount!, "Virtual Account")}
              className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              {copiedKey === "gw-va" ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              {copiedKey === "gw-va" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
            </button>
          </div>
        </div>
      )}
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          className="cx-primary inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-semibold text-white"
        >
          {t(`Bayar via ${view.label}`, `Pay via ${view.label}`)}
          <ExternalLink size={13} aria-hidden />
        </a>
      )}
    </div>
  );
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
  const dialogRef = useConsoleDialog(true);

  const [detail, setDetail] = useState<AccountOrderDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<"refill" | "cancel_pedia" | "cancel_pending" | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const copyTimerRef = useRef<number | null>(null);
  const prevStatusRef = useRef(`${order.status}:${order.fulfillmentStatus}`);
  const fetchCtrlRef = useRef<AbortController | null>(null);

  const fetchDetail = useCallback(
    async (opts?: { wake?: boolean; silent?: boolean }) => {
      fetchCtrlRef.current?.abort();
      const ctrl = new AbortController();
      fetchCtrlRef.current = ctrl;
      if (!opts?.silent) {
        if (detail) setRefreshing(true);
        else setLoadingDetail(true);
      }
      setLoadError(null);
      try {
        const qs = new URLSearchParams({ code: order.code });
        if (opts?.wake) qs.set("wake", "1");
        const res = await fetch(`/api/account/orders/detail?${qs.toString()}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        const data = (await res.json().catch(() => null)) as
          | (AccountOrderDetailResponse & { error?: string })
          | null;
        if (!res.ok || !data?.ok || !data.order) {
          setLoadError(
            data?.error || t("Detail pesanan belum dapat dimuat.", "Could not load order details."),
          );
          return;
        }
        setDetail(data.order);
        const nextKey = `${data.order.status}:${data.order.fulfillmentStatus}`;
        if (nextKey !== prevStatusRef.current) {
          prevStatusRef.current = nextKey;
          onUpdated?.();
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setLoadError(t("Koneksi gagal saat memuat detail pesanan.", "Connection failed while loading details."));
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoadingDetail(false);
          setRefreshing(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [order.code, onUpdated],
  );

  useEffect(() => {
    void fetchDetail();
    return () => {
      fetchCtrlRef.current?.abort();
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, [fetchDetail]);

  const effectiveStatus = detail?.status ?? order.status;
  const effectiveFulfillment = detail?.fulfillmentStatus ?? order.fulfillmentStatus;
  const effectiveExpiresAt = detail?.expiresAt ?? order.expiresAt;
  const effectiveKind = detail?.orderKind ?? order.orderKind;
  const effectiveTitle = detail?.title ?? order.title;
  const effectiveSubtotal = detail?.subtotal ?? order.subtotal;
  const effectivePaymentMethod = detail?.paymentMethod ?? order.paymentMethod;
  const effectiveSalesChannel = detail?.salesChannel ?? order.salesChannel;
  const effectiveCreatedAt = detail?.createdAt ?? order.createdAt;
  const effectivePaidAt = detail?.paidAt ?? order.paidAt;
  const effectiveRefunded = detail?.refundedAmount ?? order.refundedAmount ?? 0;

  const isProcessingPaid =
    effectiveStatus === "lunas" &&
    ((effectiveKind === "apps" &&
      effectiveFulfillment !== "delivered" &&
      effectiveFulfillment !== "failed" &&
      effectiveFulfillment !== "needs_admin") ||
      (effectiveKind === "games" && detail?.games?.gamesStatus === "processing") ||
      (effectiveKind === "pedia" &&
        ["queued", "submitting", "submitted", "in_progress"].includes(detail?.pedia?.itemStatus ?? "")));

  // Countdown tick only while pending
  useEffect(() => {
    if (effectiveStatus !== "pending" || !effectiveExpiresAt) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [effectiveStatus, effectiveExpiresAt]);

  // Background refresh while modal is open on pending / active processing orders
  useEffect(() => {
    if (effectiveStatus !== "pending" && !isProcessingPaid) return;
    const ms = effectiveStatus === "pending" ? 15_000 : 12_000;
    const id = window.setInterval(() => {
      void fetchDetail({ silent: true });
    }, ms);
    return () => window.clearInterval(id);
  }, [effectiveStatus, isProcessingPaid, fetchDetail]);

  const copyValue = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(t(`${label} tersalin.`, `${label} copied.`));
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error(t(`Gagal menyalin ${label.toLowerCase()}.`, `Could not copy ${label.toLowerCase()}.`));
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
      await fetchDetail({ silent: true });
    } catch {
      toast.error(t("Koneksi gagal. Coba lagi.", "Connection failed. Try again."));
    } finally {
      setActionBusy(false);
    }
  };

  const runCancelPending = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await fetch("/api/account/orders/detail", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel_pending", code: order.code }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string; order?: AccountOrderDetail }
        | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.error || t("Gagal membatalkan pesanan.", "Could not cancel order."));
        return;
      }
      toast.success(data.message || t("Pesanan berhasil dibatalkan.", "Order cancelled."));
      setConfirmAction(null);
      if (data.order) setDetail(data.order);
      onUpdated?.();
    } catch {
      toast.error(t("Koneksi gagal. Coba lagi.", "Connection failed. Try again."));
    } finally {
      setActionBusy(false);
    }
  };

  const runApproveGatewayFee = async (expectedFinalTotal: number) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await fetch("/api/account/orders/detail", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "confirm_gateway_fee",
          code: order.code,
          expectedFinalTotal,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string; order?: AccountOrderDetail }
        | null;
      if (!res.ok || !data?.ok) {
        toast.error(data?.error || t("Persetujuan biaya gagal.", "Fee approval failed."));
        await fetchDetail({ silent: true });
        return;
      }
      toast.success(data.message || t("Total akhir disetujui.", "Final total approved."));
      if (data.order) setDetail(data.order);
    } catch {
      toast.error(t("Koneksi gagal. Coba lagi.", "Connection failed. Try again."));
    } finally {
      setActionBusy(false);
    }
  };

  const runVerifyBinancePay = async (binanceOrderId: string) => {
    try {
      const res = await fetch("/api/account/orders/detail", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "verify_binance_pay",
          code: order.code,
          binanceOrderId,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; message?: string; error?: string; order?: AccountOrderDetail }
        | null;
      if (data?.order) {
        setDetail(data.order);
        if (data.ok) onUpdated?.();
      }
      return {
        ok: Boolean(res.ok && data?.ok),
        message:
          data?.message ||
          data?.error ||
          t("Belum dapat memverifikasi Order ID.", "Could not verify Order ID."),
      };
    } catch {
      return {
        ok: false,
        message: t("Koneksi gagal. Coba lagi.", "Connection failed. Try again."),
      };
    }
  };

  const parsedPayment = useMemo(
    () => (detail?.payment ? normalizePaymentView(detail.payment) : null),
    [detail?.payment],
  );

  const pedia = effectiveKind === "pedia" ? (detail?.pedia ?? order.pedia) : undefined;
  const pediaFull = effectiveKind === "pedia" ? detail?.pedia : undefined;
  const games = effectiveKind === "games" ? detail?.games : undefined;
  const credentials: AccountOrderCredential[] = useMemo(
    () => detail?.credentials ?? [],
    [detail?.credentials],
  );
  const delivery = detail?.delivery;

  // Factual timeline built strictly from recorded timestamps/states
  const timeline = useMemo(() => {
    const items: Array<{
      title: string;
      time: string;
      tone: "success" | "progress" | "warning" | "danger" | "neutral";
    }> = [
      {
        title: t("Pesanan dibuat", "Order created"),
        time: formatWibDateTime(effectiveCreatedAt, locale),
        tone: "neutral",
      },
    ];
    if (effectivePaidAt) {
      items.push({
        title: t("Pembayaran lunas", "Payment confirmed"),
        time: formatWibDateTime(effectivePaidAt, locale),
        tone: "success",
      });
    }
    if (effectiveStatus === "lunas") {
      if (effectiveKind === "games" && games) {
        if (games.gamesStatus === "success") {
          items.push({ title: t("Top up berhasil dikirim", "Top-up completed"), time: t("Selesai", "Done"), tone: "success" });
        } else if (games.gamesStatus === "failed") {
          items.push({ title: t("Ditindaklanjuti admin", "Handled by admin"), time: t("Dalam penanganan", "In review"), tone: "warning" });
        } else {
          items.push({ title: t("Sedang diproses ke ID game", "Processing to game account"), time: t("Berjalan", "In progress"), tone: "progress" });
        }
      } else if (effectiveKind === "pedia" && pedia) {
        if (pedia.itemStatus === "completed") {
          items.push({
            title: t("Layanan selesai", "Service completed"),
            time: pediaFull?.completedAt ? formatWibDateTime(pediaFull.completedAt, locale) : t("Selesai", "Done"),
            tone: "success",
          });
        } else if (pedia.itemStatus === "canceled") {
          items.push({ title: t("Pesanan dibatalkan", "Order canceled"), time: t("Dibatalkan", "Canceled"), tone: "danger" });
        } else if (pedia.itemStatus === "needs_check") {
          items.push({ title: t("Sedang dicek admin", "Under admin review"), time: t("Menunggu", "Pending"), tone: "warning" });
        } else {
          items.push({ title: pediaItemStatusLabel(pedia.itemStatus, t), time: t("Berjalan", "In progress"), tone: "progress" });
        }
      } else {
        if (effectiveFulfillment === "delivered" || credentials.length > 0) {
          const deliveredAt = credentials[0]?.completedAt;
          items.push({
            title: t("Produk terkirim", "Product delivered"),
            time: deliveredAt ? formatWibDateTime(deliveredAt, locale) : t("Terkirim", "Delivered"),
            tone: "success",
          });
        } else if (effectiveFulfillment === "failed" || effectiveFulfillment === "needs_admin") {
          items.push({ title: t("Perlu penanganan admin", "Needs admin attention"), time: t("Dalam tinjauan", "In review"), tone: "warning" });
        } else {
          items.push({ title: t("Menyiapkan produk digital", "Preparing digital delivery"), time: t("Diproses", "Processing"), tone: "progress" });
        }
      }
      if (effectiveRefunded > 0) {
        items.push({
          title: t(`Refund ${formatRp(effectiveRefunded, locale)} ke Saldo Belanja`, `Refunded ${formatRp(effectiveRefunded, locale)} to Shopping Balance`),
          time: t("Masuk saldo", "Credited"),
          tone: "success",
        });
      }
    } else if (effectiveStatus === "dibatalkan") {
      items.push({ title: t("Pesanan dibatalkan", "Order cancelled"), time: t("Dibatalkan", "Cancelled"), tone: "danger" });
    } else if (effectiveStatus === "kadaluarsa") {
      items.push({ title: t("Waktu pembayaran habis", "Payment expired"), time: t("Kedaluwarsa", "Expired"), tone: "neutral" });
    } else if (effectiveStatus === "pending") {
      items.push({
        title: t("Menunggu pembayaran", "Awaiting payment"),
        time: effectiveExpiresAt ? `${t("Batas", "Due")} ${formatWibDateTime(effectiveExpiresAt, locale)}` : t("Menunggu", "Pending"),
        tone: "warning",
      });
    }
    return items;
  }, [
    t,
    locale,
    effectiveCreatedAt,
    effectivePaidAt,
    effectiveStatus,
    effectiveKind,
    effectiveFulfillment,
    effectiveRefunded,
    effectiveExpiresAt,
    games,
    pedia,
    pediaFull?.completedAt,
    credentials,
  ]);

  const qrisCountdown = formatCountdown(detail?.qris?.expiresAt ?? effectiveExpiresAt, now);
  const qrisClock = formatWibClock(detail?.qris?.expiresAt ?? effectiveExpiresAt, locale);

  return (
    <dialog
      ref={dialogRef}
      aria-label={effectiveTitle}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="cx-dialog"
    >
      <div className={styles.backdrop}>
        <div aria-hidden onClick={onClose} className={styles.scrim} />
        <div className={cx("cx-sheet", styles.panel)}>
          <div className={styles.handleWrap} aria-hidden>
            <span className={styles.handle} />
          </div>

          {/* Sticky Header */}
          <header className={styles.header}>
            <div className="min-w-0 flex-1">
              <h3 className="text-[16px] font-semibold leading-snug tracking-tight text-stone-900 sm:text-[17px]">
                {effectiveTitle}
              </h3>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="inline-flex items-center gap-1">
                  <span className="font-mono text-xs font-medium text-teal-800">{order.code}</span>
                  <button
                    type="button"
                    onClick={() => void copyValue("invoice", order.code, t("Kode invoice", "Invoice code"))}
                    aria-label={t("Salin kode invoice", "Copy invoice code")}
                    title={copiedKey === "invoice" ? t("Tersalin", "Copied") : t("Salin kode invoice", "Copy invoice code")}
                    className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
                  >
                    {copiedKey === "invoice" ? (
                      <Check size={12} className="text-emerald-600" aria-hidden />
                    ) : (
                      <Copy size={12} aria-hidden />
                    )}
                  </button>
                </span>
                {(detail?.accessPin ?? order.accessPin) ? (
                  <>
                    <span aria-hidden className="text-stone-400">·</span>
                    <span className="inline-flex items-center gap-1 text-xs">
                      <span className="text-stone-500">PIN</span>
                      <span className="cx-num font-mono font-semibold tracking-wider text-stone-900">
                        {detail?.accessPin ?? order.accessPin}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void copyValue(
                            "order-pin",
                            (detail?.accessPin ?? order.accessPin)!,
                            t("PIN pesanan", "Order PIN"),
                          )
                        }
                        aria-label={t("Salin PIN pesanan", "Copy order PIN")}
                        title={copiedKey === "order-pin" ? t("Tersalin", "Copied") : t("Salin PIN pesanan", "Copy order PIN")}
                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
                      >
                        {copiedKey === "order-pin" ? (
                          <Check size={12} className="text-emerald-600" aria-hidden />
                        ) : (
                          <Copy size={12} aria-hidden />
                        )}
                      </button>
                    </span>
                  </>
                ) : null}
                <span aria-hidden className="text-stone-400">·</span>
                <span className="text-xs text-stone-600">{orderKindLabel(effectiveKind)}</span>
                <StatusBadge status={effectiveStatus} fulfillmentStatus={effectiveFulfillment} />
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("Tutup dialog", "Close dialog")}
              className="grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-[9px] border border-stone-200 bg-stone-50 text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 active:translate-y-px"
            >
              <CxIcon icon={X} />
            </button>
          </header>

          {/* Scrollable Body */}
          <div className={cx("cx-scroll-thin space-y-5 text-sm", styles.body)}>
            {/* Loading / Error strip for detail fetch */}
            {loadingDetail && !detail && (
              <div role="status" aria-live="polite" className="space-y-3">
                <div className="flex items-center gap-2.5 rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 text-xs text-stone-600">
                  <RefreshCw size={14} className="shrink-0 animate-spin text-stone-500" aria-hidden />
                  <span>{t("Memuat detail & status pengiriman terbaru…", "Loading latest order & delivery details…")}</span>
                </div>
                <div className="space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4" aria-hidden="true">
                  <Skeleton className="h-4 w-44 rounded-md" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <div className="grid grid-cols-2 gap-3">
                    <Skeleton className="h-10 w-full rounded-lg" />
                    <Skeleton className="h-10 w-full rounded-lg" />
                  </div>
                </div>
              </div>
            )}

            {loadError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" aria-hidden />
                  {loadError}
                </span>
                <button
                  type="button"
                  onClick={() => void fetchDetail({ wake: true })}
                  className="inline-flex h-8 cursor-pointer items-center rounded-md border border-rose-300 bg-white px-2.5 font-medium text-rose-800 hover:bg-rose-50"
                >
                  {t("Coba lagi", "Try again")}
                </button>
              </div>
            )}

            {/* Refund banner (cross-line) */}
            {effectiveRefunded > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
                <span className="font-medium">
                  {t("Refund masuk ke Saldo Belanja", "Refunded to Shopping Balance")}
                </span>
                <Badge tone="success">
                  +{formatRp(effectiveRefunded, locale)}
                </Badge>
              </div>
            )}

            {/* PRIMARY ZONE 1: PENDING PAYMENT INSTRUCTIONS */}
            {detail && effectiveStatus === "pending" && (
              <section aria-label={t("Instruksi pembayaran", "Payment instructions")} className="space-y-3">
                {detail.qris?.imageUrl ? (
                  <div className="rounded-xl border border-stone-200 bg-stone-50 p-4">
                    <div className={styles.qrSplit}>
                      <div className={styles.qrFrame}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={detail.qris.imageUrl}
                          alt={t("QRIS pembayaran", "Payment QRIS")}
                          draggable={false}
                        />
                      </div>
                      <div className="min-w-0 space-y-2.5">
                        <div>
                          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-stone-500">
                            {t("Total bayar QRIS", "QRIS total payable")}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <p className="font-display text-2xl font-semibold tabular-nums text-stone-900">
                              {formatRp(detail.qris.payableAmount ?? effectiveSubtotal, locale)}
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                void copyValue(
                                  "qris-amt",
                                  String(detail.qris?.payableAmount ?? effectiveSubtotal),
                                  t("Nominal bayar", "Payable amount"),
                                )
                              }
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                            >
                              {copiedKey === "qris-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "qris-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                            </button>
                          </div>
                          {detail.qris.uniqueCode != null && detail.qris.uniqueCode > 0 && (
                            <p className="mt-1 text-xs text-stone-600">
                              {t("Termasuk kode unik", "Includes unique code")} +{detail.qris.uniqueCode}
                            </p>
                          )}
                          {qrisCountdown && (
                            <p className="mt-1 text-xs font-medium text-amber-800">
                              {t("Sisa waktu", "Time left")} {qrisCountdown}
                              {qrisClock ? ` · ${t("sebelum", "before")} ${qrisClock}` : ""}
                            </p>
                          )}
                        </div>
                        <p className="text-xs leading-relaxed text-stone-600">
                          {t(
                            "Scan QR di atas dari aplikasi e-wallet atau m-banking apa pun sesuai nominal persis. Status otomatis diperbarui.",
                            "Scan the QR code from any e-wallet or mobile banking app with the exact amount. Status updates automatically.",
                          )}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : parsedPayment?.kind === "gateway" ? (
                  <GatewayPendingBlock
                    view={parsedPayment}
                    now={now}
                    locale={locale}
                    copiedKey={copiedKey}
                    onCopy={(k, v, l) => void copyValue(k, v, l)}
                    onApproveFee={runApproveGatewayFee}
                    busy={actionBusy}
                  />
                ) : parsedPayment?.kind === "binance_pay" ? (
                  <BinancePayPendingBlock
                    view={parsedPayment}
                    now={now}
                    locale={locale}
                    copiedKey={copiedKey}
                    onCopy={(k, v, l) => void copyValue(k, v, l)}
                    onVerifyOrderId={runVerifyBinancePay}
                  />
                ) : parsedPayment?.kind === "crypto" ? (
                  <CryptoPendingBlock
                    view={parsedPayment}
                    now={now}
                    locale={locale}
                    copiedKey={copiedKey}
                    onCopy={(k, v, l) => void copyValue(k, v, l)}
                  />
                ) : (
                  <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs text-stone-600">
                    {t(
                      "Tagihan pembayaran sedang disiapkan. Klik Perbarui status di bawah beberapa detik lagi.",
                      "Payment invoice is being prepared. Click Refresh status below in a few seconds.",
                    )}
                  </div>
                )}
              </section>
            )}

            {/* PRIMARY ZONE 2: MARKET CREDENTIALS & DELIVERY PROGRESS */}
            {detail && effectiveKind === "apps" && effectiveStatus === "lunas" && (
              <section aria-label={t("Detail produk & kredensial", "Product details & credentials")} className="space-y-3">
                {credentials.length > 0 ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-stone-500">
                        <KeyRound size={13} aria-hidden />
                        {t("Detail akun & produk", "Account & product details")}
                      </h4>
                      <div className="flex items-center gap-2">
                        {delivery?.uniqueUnitsProgress && (
                          <span className="text-[11px] font-medium text-stone-600">
                            {delivery.uniqueUnitsProgress.ready}/{delivery.uniqueUnitsProgress.total}{" "}
                            {t("siap", "ready")}
                          </span>
                        )}
                        {credentials.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              void copyValue(
                                "cred-all",
                                credentials
                                  .map((c, idx) => `${c.label ? `[${c.label}]\n` : `#${idx + 1}\n`}${c.details}`)
                                  .join("\n\n"),
                                t("Semua detail produk", "All product details"),
                              )
                            }
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2.5 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                          >
                            {copiedKey === "cred-all" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                            {copiedKey === "cred-all" ? t("Tersalin", "Copied") : t("Salin semua", "Copy all")}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-3">
                      {credentials.map((cred, idx) => {
                        const copyKey = `cred-${idx}`;
                        const showTerms =
                          cred.terms &&
                          !credentials
                            .slice(idx + 1)
                            .some((next) => JSON.stringify(next.terms) === JSON.stringify(cred.terms));
                        return (
                          <div key={idx}>
                            <div className={styles.credBox}>
                              <div className={styles.credHead}>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-emerald-900">
                                    {cred.label ||
                                      (credentials.length > 1
                                        ? t(`Detail #${idx + 1}`, `Item #${idx + 1}`)
                                        : t("Akses produk siap digunakan", "Product access ready"))}
                                  </p>
                                  {cred.completedAt && (
                                    <p className="mt-0.5 text-[11px] text-stone-600">
                                      {t("Diterima", "Received")} {formatWibDateTime(cred.completedAt, locale)}
                                    </p>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyValue(
                                      copyKey,
                                      cred.details,
                                      cred.label || t("Detail akun", "Account details"),
                                    )
                                  }
                                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 text-xs font-medium text-emerald-900 transition hover:bg-emerald-50"
                                >
                                  {copiedKey === copyKey ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                                  {copiedKey === copyKey ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                                </button>
                              </div>
                              <div className={styles.credBody}>
                                <pre className={styles.credPre}>
                                  <ConsoleCredentialText text={cred.details} />
                                </pre>
                              </div>
                            </div>
                            {showTerms && cred.terms && (
                              <TermsDisclosure terms={cred.terms} locale={locale} />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="space-y-3">
                    {delivery?.automaticProgress && delivery.automaticProgress.length > 0 ? (
                      <div className="space-y-2.5 rounded-xl border border-stone-200 bg-stone-50 p-4">
                        <p className="text-xs font-semibold text-stone-900">
                          {t("Progres pemrosesan otomatis", "Automatic processing progress")}
                        </p>
                        {delivery.automaticProgress.map((prog, idx) => {
                          const pct = prog.total > 0 ? Math.min(100, Math.round((prog.ready / prog.total) * 100)) : 0;
                          return (
                            <div key={idx} className="space-y-1.5 rounded-lg border border-stone-200 bg-white p-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium text-stone-900">{prog.label}</span>
                                <span className="text-stone-600">
                                  {prog.stage === "queued" && prog.queuePosition
                                    ? t(`Antrean #${prog.queuePosition}`, `Queue #${prog.queuePosition}`)
                                    : prog.stage === "running"
                                      ? t("Sedang berjalan", "Running")
                                      : prog.stage === "ready"
                                        ? t("Selesai", "Ready")
                                        : prog.stage === "needs_check" || prog.stage === "failed"
                                          ? t("Dicek admin", "Under review")
                                          : t("Menyiapkan", "Preparing")}
                                </span>
                              </div>
                              {prog.total > 1 && (
                                <div className="space-y-1">
                                  <div className={styles.progressTrack}>
                                    <div className={styles.progressFill} style={{ width: `${pct}%` }} />
                                  </div>
                                  <p className="text-[11px] text-stone-500">
                                    {prog.ready}/{prog.total} {t("unit siap", "units ready")}
                                  </p>
                                </div>
                              )}
                              {prog.attentionNote && (
                                <p className="text-[11.5px] text-amber-800">
                                  {locale === "en" ? prog.attentionNote.en : prog.attentionNote.id}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : effectiveFulfillment === "delivered" ? (
                      <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs leading-relaxed text-stone-600">
                        <p className="font-semibold text-stone-900">
                          {t("Pesanan sudah ditandai terkirim", "Order marked as delivered")}
                        </p>
                        <p className="mt-1">
                          {t(
                            "Untuk produk berbasis invite email atau pengiriman manual, detail akses dikirim melalui email checkout atau chat Telegram yang digunakan.",
                            "For email-invite or manually fulfilled items, access details are delivered via your checkout email or linked Telegram chat.",
                          )}
                        </p>
                      </div>
                    ) : effectiveFulfillment === "failed" || effectiveFulfillment === "needs_admin" ? (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs leading-relaxed text-amber-900">
                        <p className="font-semibold">
                          {t("Sedang ditangani oleh tim admin", "Being handled by our team")}
                        </p>
                        <p className="mt-1">
                          {t(
                            "Pembayaran Anda tercatat aman. Admin akan segera memproses pengiriman atau mengembalikan saldo bila stok tidak tersedia.",
                            "Your payment is safe. Our team will complete fulfillment shortly or refund your balance if unavailable.",
                          )}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-3.5 text-xs leading-relaxed text-stone-600">
                        <p className="font-semibold text-stone-900">
                          {delivery?.queuedDelivery
                            ? t("Dalam antrean pengiriman", "Queued for delivery")
                            : t("Pesanan sedang diproses otomatis", "Processing automatically")}
                        </p>
                        <p className="mt-1">
                          {t(
                            "Detail produk akan langsung tampil di sini begitu selesai dikirim tanpa perlu memuat ulang halaman.",
                            "Product details will appear directly here once delivered without leaving the dashboard.",
                          )}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* PRIMARY ZONE 3: GAMES TOP-UP DETAIL */}
            {detail && effectiveKind === "games" && games && (
              <section aria-label={t("Detail top up game", "Game top-up details")} className="space-y-3">
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-stone-900">{games.gameName}</p>
                      <p className="text-xs text-stone-600">
                        {games.productName}
                        {games.quantity > 1 ? ` × ${games.quantity}` : ""}
                      </p>
                    </div>
                    <Badge tone={gamesStatusLabel(games.gamesStatus, t).tone}>
                      {gamesStatusLabel(games.gamesStatus, t).label}
                    </Badge>
                  </div>

                  <dl className="mt-3 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white px-3 text-xs">
                    <div className="flex items-center justify-between gap-3 py-2">
                      <dt className="text-stone-500">{t("ID Akun Game", "Game Account ID")}</dt>
                      <dd className="font-mono font-medium text-stone-900 break-all">{games.customerNo || "—"}</dd>
                    </div>
                    {games.customerNickname && (
                      <div className="flex items-center justify-between gap-3 py-2">
                        <dt className="text-stone-500">Nickname</dt>
                        <dd className="font-medium text-stone-900">{games.customerNickname}</dd>
                      </div>
                    )}
                  </dl>

                  {games.sn && (
                    <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold text-emerald-900">
                          {t("Nomor Seri / Referensi (SN)", "Serial / Reference Number (SN)")}
                        </p>
                        <button
                          type="button"
                          onClick={() => void copyValue("game-sn", games.sn!, "SN")}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 text-[11px] font-medium text-emerald-900 hover:bg-emerald-50"
                        >
                          {copiedKey === "game-sn" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                          {copiedKey === "game-sn" ? t("Tersalin", "Copied") : t("Salin SN", "Copy SN")}
                        </button>
                      </div>
                      <p className="mt-1.5 break-all font-mono text-xs font-medium text-stone-900">{games.sn}</p>
                    </div>
                  )}

                  {games.manualRefundRequired && (
                    <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      {t(
                        "Top up tidak dapat diselesaikan otomatis. Dana Anda aman dan sedang ditindaklanjuti admin.",
                        "Top-up could not complete automatically. Your payment is safe and being handled by admin.",
                      )}
                    </p>
                  )}
                </div>
              </section>
            )}

            {/* PRIMARY ZONE 4: PEDIA SERVICE PROGRESS & 1-CLICK ACTIONS */}
            {effectiveKind === "pedia" && pedia && (
              <section aria-label={t("Detail layanan Pedia", "Pedia service details")} className="space-y-3">
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-stone-900">
                        {pediaFull?.serviceName || effectiveTitle}
                      </p>
                      <p className="mt-0.5 text-xs text-stone-600">
                        {pedia.quantity.toLocaleString("id-ID")} {t("unit", "units")}
                        {pediaFull?.platform ? ` · ${pediaFull.platform}` : ""}
                      </p>
                    </div>
                    <Badge
                      tone={
                        pedia.itemStatus === "completed"
                          ? "success"
                          : pedia.itemStatus === "canceled"
                            ? "danger"
                            : pedia.itemStatus === "needs_check"
                              ? "warning"
                              : pedia.itemStatus === "awaiting_payment"
                                ? "gold"
                                : "progress"
                      }
                    >
                      {pediaItemStatusLabel(pedia.itemStatus, t)}
                    </Badge>
                  </div>

                  {pediaFull?.target && (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="text-[10.5px] text-stone-500">{t("Target pesanan", "Order target")}</p>
                        <p className="break-all font-mono text-stone-900">{pediaFull.target}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyValue("pedia-target", pediaFull.target, "Target")}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                      >
                        {copiedKey === "pedia-target" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                        {copiedKey === "pedia-target" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                      </button>
                    </div>
                  )}

                  {pediaFull && pediaFull.percent != null && effectiveStatus === "lunas" && (
                    <div className="mt-3 space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-stone-600">
                          {t("Progres pengiriman", "Delivery progress")} ({pediaFull.percent}%)
                        </span>
                        <span className="cx-num font-medium text-stone-900">
                          {(pediaFull.done ?? 0).toLocaleString("id-ID")} / {pedia.quantity.toLocaleString("id-ID")}
                        </span>
                      </div>
                      <div className={styles.progressTrack}>
                        <div className={styles.progressFill} style={{ width: `${pediaFull.percent}%` }} />
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-stone-500">
                        {pediaFull.startCount != null && (
                          <span>
                            {t("Jumlah awal", "Start count")}: {pediaFull.startCount.toLocaleString("id-ID")}
                          </span>
                        )}
                        {pedia.remains != null && (
                          <span>
                            {t("Sisa", "Remaining")}: {pedia.remains.toLocaleString("id-ID")}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {(pedia.refillDays > 0 || pedia.cancelStatus) && (
                    <dl className="mt-3 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white px-3 text-xs">
                      {pedia.refillDays > 0 && (
                        <div className="flex items-center justify-between gap-3 py-2">
                          <dt className="text-stone-500">{t("Garansi refill", "Refill warranty")}</dt>
                          <dd className="text-stone-900">
                            {pedia.refillDays >= 3650
                              ? t("Refill Lifetime", "Lifetime Refill")
                              : `${pedia.refillDays} ${t("hari", "days")}`}
                            {pedia.refillStatus ? ` · ${pedia.refillStatus}` : ""}
                          </dd>
                        </div>
                      )}
                      {pedia.cancelStatus && (
                        <div className="flex items-center justify-between gap-3 py-2">
                          <dt className="text-stone-500">{t("Status pembatalan", "Cancel status")}</dt>
                          <dd className="text-stone-900">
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
                    </dl>
                  )}

                  {(pedia.refillEligible || (pedia.cancelEligible && effectiveStatus === "lunas")) && (
                    <div className="mt-3">
                      {confirmAction === "refill" || confirmAction === "cancel_pedia" ? (
                        <div className="space-y-2 rounded-lg border border-stone-200 bg-white p-3 text-xs">
                          <p className="font-medium text-stone-900">
                            {confirmAction === "refill"
                              ? t(
                                  `Ajukan refill 1-klik untuk pesanan ${order.code}?`,
                                  `Request 1-click refill for order ${order.code}?`,
                                )
                              : pedia.cancelMode === "supplier"
                                ? t(
                                    `Teruskan permintaan pembatalan ${order.code}? Jika disetujui, dana masuk otomatis ke Saldo Belanja.`,
                                    `Forward cancellation request for ${order.code}? Approved cancellations refund automatically to Shopping Balance.`,
                                  )
                                : t(`Batalkan pesanan ${order.code} sekarang?`, `Cancel order ${order.code} now?`)}
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => setConfirmAction(null)}
                              className="min-h-8 flex-1 cursor-pointer rounded-lg border border-stone-200 bg-stone-50 px-3 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                            >
                              {t("Kembali", "Back")}
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => void runPediaAction(confirmAction === "refill" ? "refill" : "cancel")}
                              className={cx(
                                "min-h-8 flex-1 cursor-pointer rounded-lg px-3 font-semibold text-white disabled:opacity-50",
                                confirmAction === "cancel_pedia"
                                  ? "bg-red-600 hover:bg-red-500"
                                  : "bg-teal-700 hover:bg-teal-600",
                              )}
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
                          {pedia.cancelEligible && effectiveStatus === "lunas" && (
                            <button
                              type="button"
                              onClick={() => setConfirmAction("cancel_pedia")}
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
                </div>
              </section>
            )}

            {/* Inline Cancel Confirmation for Pending Order */}
            {confirmAction === "cancel_pending" && effectiveStatus === "pending" && (
              <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs">
                <p className="font-semibold text-rose-900">
                  {t(`Batalkan tagihan pesanan ${order.code}?`, `Cancel unpaid order ${order.code}?`)}
                </p>
                <p className="leading-relaxed text-rose-800">
                  {t(
                    "Jika Anda sudah mengirim pembayaran, jangan batalkan — klik Perbarui status agar transaksi tetap tercatat otomatis.",
                    "If you already sent payment, do not cancel — click Refresh status so your payment is detected automatically.",
                  )}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setConfirmAction(null)}
                    className="min-h-9 flex-1 cursor-pointer rounded-lg border border-stone-200 bg-white px-3 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
                  >
                    {t("Kembali", "Back")}
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void runCancelPending()}
                    className="min-h-9 flex-1 cursor-pointer rounded-lg bg-red-600 px-3 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    {actionBusy ? t("Membatalkan…", "Cancelling…") : t("Ya, batalkan pesanan", "Yes, cancel order")}
                  </button>
                </div>
              </div>
            )}

            {/* SECONDARY ZONE: MULTI-ITEM BREAKDOWN (Market) */}
            {detail && detail.items.length > 1 && (
              <section aria-label={t("Daftar item", "Items")}>
                <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-stone-500">
                  <Package size={13} aria-hidden />
                  {t("Rincian item", "Order items")}
                </h4>
                <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-3.5 text-xs">
                  {detail.items.map((item, idx) => (
                    <li key={idx} className="flex items-baseline justify-between gap-3 py-2.5">
                      <span className="min-w-0 text-stone-800">
                        {item.name}{" "}
                        <span className="text-stone-500">× {item.qty}</span>
                      </span>
                      <span className="cx-num shrink-0 font-medium text-stone-900">
                        {formatRp(item.price * item.qty, locale)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* SECONDARY ZONE: TRANSACTION SUMMARY */}
            <section aria-label={t("Ringkasan transaksi", "Transaction summary")}>
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-stone-500">
                {t("Ringkasan transaksi", "Transaction summary")}
              </h4>
              <dl className={styles.metaGrid}>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">{t("Total", "Total")}</dt>
                  <dd className="cx-num font-semibold text-stone-900">{formatRp(effectiveSubtotal, locale)}</dd>
                </div>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">{t("Metode pembayaran", "Payment method")}</dt>
                  <dd className="text-stone-900">{paymentMethodLabel(effectivePaymentMethod, locale)}</dd>
                </div>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">{t("Jumlah", "Quantity")}</dt>
                  <dd className="cx-num text-stone-900">
                    {pedia
                      ? `${pedia.quantity.toLocaleString("id-ID")} ${t("unit", "units")}`
                      : `${detail?.itemCount ?? order.itemCount} item`}
                  </dd>
                </div>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">{t("Kanal", "Channel")}</dt>
                  <dd className="capitalize text-stone-900">{effectiveSalesChannel}</dd>
                </div>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">{t("Dibuat", "Created")}</dt>
                  <dd className="text-stone-900">{formatWibDateTime(effectiveCreatedAt, locale)}</dd>
                </div>
                <div className={styles.metaCell}>
                  <dt className="text-stone-500">
                    {effectivePaidAt ? t("Dibayar", "Paid at") : t("Status bayar", "Payment status")}
                  </dt>
                  <dd className="text-stone-900">
                    {effectivePaidAt
                      ? formatWibDateTime(effectivePaidAt, locale)
                      : effectiveStatus === "pending"
                        ? t("Belum dibayar", "Unpaid")
                        : "—"}
                  </dd>
                </div>
                {(detail?.customerEmailMasked || detail?.customerWaMasked) && (
                  <div className={cx(styles.metaCell, "sm:col-span-2 sm:border-l-0")}>
                    <dt className="text-stone-500">{t("Kontak pesanan", "Order contact")}</dt>
                    <dd className="font-mono text-xs text-stone-900">
                      {[detail.customerEmailMasked, detail.customerWaMasked].filter(Boolean).join(" · ")}
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            {/* TERTIARY ZONE: FACTUAL STATUS TIMELINE */}
            <section aria-label={t("Riwayat status", "Status timeline")}>
              <h4 className="text-xs font-semibold uppercase tracking-[0.06em] text-stone-500">
                {t("Riwayat status", "Status timeline")}
              </h4>
              <ol className="cx-order-history">
                {timeline.map((step, idx) => (
                  <li key={idx} data-tone={step.tone}>
                    <span aria-hidden>
                      {step.tone === "success" ? (
                        <CheckCircle2 size={12} />
                      ) : step.tone === "warning" ? (
                        <ShieldAlert size={12} />
                      ) : step.tone === "danger" ? (
                        <XCircle size={12} />
                      ) : (
                        <Clock size={12} />
                      )}
                    </span>
                    <div className="min-w-0">
                      <strong className="block text-[12.5px] font-medium text-stone-900">{step.title}</strong>
                      <p className="text-[11.5px]">{step.time}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </div>

          {/* Sticky Footer */}
          <footer className={styles.footer}>
            <div className="flex flex-wrap items-center gap-2">
              {(effectiveStatus === "pending" || isProcessingPaid) && (
                <button
                  type="button"
                  disabled={refreshing || loadingDetail}
                  onClick={() => void fetchDetail({ wake: true })}
                  className="cx-order-secondary cursor-pointer"
                >
                  <RefreshCw size={13} className={cx(refreshing && "animate-spin")} aria-hidden />
                  {refreshing ? t("Memeriksa…", "Checking…") : t("Perbarui status", "Refresh status")}
                </button>
              )}
              {detail?.canCancelPending && effectiveStatus === "pending" && confirmAction !== "cancel_pending" && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => setConfirmAction("cancel_pending")}
                  className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-[9px] border border-rose-200 bg-rose-50 px-3.5 text-[13px] font-medium text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                >
                  <XCircle size={14} aria-hidden />
                  {t("Batalkan", "Cancel")}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="cx-order-action cx-primary ml-auto cursor-pointer"
            >
              {t("Tutup", "Close")}
            </button>
          </footer>
        </div>
      </div>
    </dialog>
  );
}
