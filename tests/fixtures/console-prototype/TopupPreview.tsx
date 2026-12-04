"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowRight, Check, CheckCircle2, ChevronDown, Clock3, Copy, RefreshCw, X } from "lucide-react";
import { Collapse } from "@/components/ui/Collapse";
import { Badge, Sheet } from "@/components/console/ui";
import { QrCodeBox } from "@/components/console/QrCodeBox";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { DUMMY_LEDGER } from "@/lib/console/dummy";
import { useConsoleWallet } from "./usePreviewWallet";
import { englishFixture, formatRp } from "@/lib/console/dummy-format";
import { walletLedgerEntries } from "@/lib/console/wallet-state";
import {
  buildTopupQuote,
  methodAvailable,
  selectedMethod,
  MAX_TOPUP,
  MIN_TOPUP,
  parseTopupAmount,
  validTopupAmount,
  TOPUP_METHODS,
  type TopupGroup,
  type TopupMethod,
} from "@/lib/console/topup";
import {
  cancelLocalInvoice,
  createLocalInvoice,
  markLocalInvoiceChecking,
  markLocalInvoicePaid,
  restoreLocalInvoice,
  TOPUP_STORAGE_KEY,
  type LocalInvoice,
} from "@/lib/console/topup-invoice";
import { supportTelegramLink, waHubLink } from "@/lib/site";
import { useOptionalToast } from "@/components/ui/Toast";
import styles from "@/components/console/topup.module.css";

const AMOUNTS = [25_000, 50_000, 100_000, 200_000, 500_000, 1_000_000];
const GROUPS: TopupGroup[] = ["qris", "va", "ewallet", "crypto"];
const GROUP_NAMES: Record<TopupGroup, string> = {
  qris: "QRIS",
  va: "Virtual Account",
  ewallet: "E-Wallet",
  crypto: "Crypto",
};

function formatCountdown(expiresAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatDeadlineWib(expiresAt: number): string {
  return `${new Date(expiresAt).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  })} WIB`;
}

export default function ConsoleTopupPage() {
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const { wallet, creditTopup } = useConsoleWallet();
  const amountInputRef = useRef<HTMLInputElement>(null);

  const [historyId, setHistoryId] = useState<string | null>(null);
  const [raw, setRaw] = useState("100.000");
  const [methodId, setMethodId] = useState<string | null>(null);
  const [group, setGroup] = useState<TopupGroup | null>(null);
  const [coin, setCoin] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<LocalInvoice | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState<{ code: string } | null>(null);
  const [error, setError] = useState(false);
  const [restored, setRestored] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [vaGuideOpen, setVaGuideOpen] = useState(false);

  useEffect(() => {
    try {
      const restoredInvoice = restoreLocalInvoice(localStorage.getItem(TOPUP_STORAGE_KEY));
      if (restoredInvoice && restoredInvoice.status !== "cancelled") {
        setInvoice(restoredInvoice);
        setRaw(restoredInvoice.amount.toLocaleString("id-ID"));
        setGroup(restoredInvoice.method.group);
        const cryptoNetworks =
          restoredInvoice.method.group === "crypto"
            ? TOPUP_METHODS.filter(
                (entry) => entry.group === "crypto" && entry.label === restoredInvoice.method.label,
              )
            : [];
        setCoin(cryptoNetworks.length > 1 ? restoredInvoice.method.label : null);
        setMethodId(restoredInvoice.method.id);
      } else {
        localStorage.removeItem(TOPUP_STORAGE_KEY);
      }
    } catch {
      setStorageError(true);
    }
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    try {
      if (invoice) localStorage.setItem(TOPUP_STORAGE_KEY, JSON.stringify(invoice));
      else localStorage.removeItem(TOPUP_STORAGE_KEY);
    } catch {
      setStorageError(true);
    }
  }, [invoice, restored]);

  useEffect(() => {
    if (!invoice || (invoice.status !== "pending" && invoice.status !== "checking")) return;
    const interval = window.setInterval(() => {
      const currentNow = Date.now();
      setNow(currentNow);
      setInvoice((current) => {
        if (!current) return null;
        if (currentNow >= current.expiresAt && current.status === "pending") {
          return { ...current, status: "expired" };
        }
        return current;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [invoice]);

  useEffect(() => {
    if (!invoice || invoice.status !== "checking") return;
    const timer = window.setTimeout(() => {
      setInvoice((current) => {
        if (!current || current.status !== "checking") return current;
        return markLocalInvoicePaid(current);
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [invoice]);

  useEffect(() => {
    if (!invoice || invoice.status !== "paid") return;
    const alreadyCredited = (wallet.topups ?? []).some((item) => item.code === invoice.code);
    if (!alreadyCredited) {
      creditTopup(invoice.amount, invoice.method.label, invoice.code);
      toast.success(
        t(
          `Saldo Belanja bertambah +${formatRp(invoice.amount)}.`,
          `Shopping Balance credited +${formatRp(invoice.amount)}.`,
        ),
      );
    }
  }, [invoice, wallet.topups, creditTopup, toast, t]);

  const amount = parseTopupAmount(raw);
  const method = selectedMethod(methodId, group, coin);
  const quote = method ? buildTopupQuote(amount, method) : null;
  const displayed = invoice ?? quote;
  const isLocked = !!invoice && (invoice.status === "pending" || invoice.status === "checking");

  const history = useMemo(() => {
    const liveTopups = walletLedgerEntries(wallet).filter((entry) => entry.kind === "topup");
    const baseTopups = DUMMY_LEDGER.filter(
      (entry) => entry.kind === "topup" && entry.wallet === "belanja" && entry.amount > 0,
    );
    return [...liveTopups, ...baseTopups];
  }, [wallet]);

  const receipt = history.find((entry) => entry.id === historyId) ?? null;
  const receiptAmount = invoice?.amount ?? (validTopupAmount(amount) ? amount : null);
  const translated = (value: string) => (locale === "en" ? englishFixture(value) : value);

  const clearTerminalInvoice = () => {
    if (invoice && !isLocked) {
      setInvoice(null);
    }
    if (cancelledNotice) {
      setCancelledNotice(null);
    }
  };

  const copyText = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(t(`${label} tersalin.`, `${label} copied.`));
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error(t("Gagal menyalin.", "Could not copy."));
    }
  };

  function switchGroup(next: TopupGroup) {
    clearTerminalInvoice();
    setGroup(group === next ? null : next);
    setCoin(null);
    setMethodId(null);
    setError(false);
  }

  function switchCoin(symbol: string) {
    clearTerminalInvoice();
    setMethodId(null);
    setCoin(coin === symbol ? null : symbol);
    setError(false);
  }

  function createInvoice() {
    const next = method ? createLocalInvoice(amount, method) : null;
    if (!next) {
      setError(true);
      return;
    }
    setError(false);
    setCancelledNotice(null);
    setConfirmCancel(false);
    setVaGuideOpen(false);
    setNow(Date.now());
    setInvoice(next);
  }

  function recreateFromExpired() {
    if (!invoice) return;
    const next = createLocalInvoice(invoice.amount, invoice.method);
    if (!next) return;
    setError(false);
    setCancelledNotice(null);
    setConfirmCancel(false);
    setVaGuideOpen(false);
    setNow(Date.now());
    setInvoice(next);
  }

  function resetAll() {
    setInvoice(null);
    setCancelledNotice(null);
    setConfirmCancel(false);
    setVaGuideOpen(false);
    setGroup(null);
    setCoin(null);
    setMethodId(null);
    setError(false);
    window.requestAnimationFrame(() => amountInputRef.current?.focus());
  }

  function methodRow(item: TopupMethod, nested = false) {
    const available = methodAvailable(amount, item);
    const crypto = item.group === "crypto";
    return (
      <label
        key={item.id}
        className={nested ? styles.network : crypto ? styles.coinRow : styles.method}
        data-selected={methodId === item.id}
      >
        {!nested &&
          (crypto ? (
            <img className={styles.coinLogo} src={item.logo} width={24} height={24} alt="" />
          ) : (
            <span className={styles.logo}>
              <img src={item.logo} alt="" style={item.darken ? { filter: "brightness(0)" } : undefined} />
            </span>
          ))}
        <span className={crypto && !nested ? styles.coinName : styles.methodName}>
          <strong>{nested ? item.network : item.label}</strong>
          {!nested && item.network && item.network.toUpperCase() !== item.label && <small>{item.network}</small>}
          {item.min && (
            <small>
              {t("Min.", "Min.")} {formatRp(item.min)}
              {item.max ? ` · ${t("Maks.", "Max.")} ${formatRp(item.max)}` : ""}
            </small>
          )}
          {!available && <small>{t("Di luar batas metode", "Outside method limits")}</small>}
        </span>
        <input
          type="radio"
          name="topup-method"
          checked={methodId === item.id}
          disabled={!available}
          onChange={() => {
            clearTerminalInvoice();
            if (!nested) setCoin(null);
            setMethodId(item.id);
            setError(false);
          }}
        />
      </label>
    );
  }

  function coinRow(networks: TopupMethod[]) {
    const asset = networks[0];
    if (networks.length === 1) return methodRow(asset);
    const open = coin === asset.label;
    const panelId = `topup-networks-${asset.label}`;
    return (
      <div key={asset.label}>
        <button
          type="button"
          className={styles.coinRow}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => switchCoin(asset.label)}
        >
          <img className={styles.coinLogo} src={asset.logo} width={24} height={24} alt="" />
          <span className={styles.coinName}>
            <strong>{asset.label}</strong>
            <small>
              {networks.length} {t("jaringan", "networks")}
            </small>
          </span>
          <ChevronDown aria-hidden size={16} className={styles.chevron} />
        </button>
        <Collapse open={open} id={panelId}>
          <div className={styles.networks} role="group" aria-label={t("Jaringan", "Networks") + " " + asset.label}>
            {networks.map((item) => methodRow(item, true))}
          </div>
        </Collapse>
      </div>
    );
  }

  function cryptoPanel(options: TopupMethod[]) {
    return (["popular", "stable"] as const).map((category) => {
      const assets = options.filter((item) => item.cryptoGroup === category);
      const symbols = new Set(assets.map((item) => item.label));
      const title = category === "popular" ? t("Populer", "Popular") : "Stablecoin";
      return (
        <div key={category} className={styles.cryptoSection} role="group" aria-label={title}>
          <p aria-hidden>{title}</p>
          <div className={styles.coinList}>
            {Array.from(symbols, (symbol) => coinRow(assets.filter((item) => item.label === symbol)))}
          </div>
        </div>
      );
    });
  }

  const invoiceBadgeText = invoice
    ? invoice.status === "pending"
      ? t("Menunggu pembayaran", "Awaiting payment")
      : invoice.status === "checking"
        ? t("Memeriksa pembayaran", "Checking payment")
        : invoice.status === "paid"
          ? t("Lunas", "Paid")
          : invoice.status === "cancelled"
            ? t("Dibatalkan", "Cancelled")
            : t("Kedaluwarsa", "Expired")
    : null;

  const invoiceBadgeTone = invoice
    ? invoice.status === "paid"
      ? ("success" as const)
      : invoice.status === "checking"
        ? ("gold" as const)
        : invoice.status === "expired" || invoice.status === "cancelled"
          ? ("neutral" as const)
          : ("progress" as const)
    : ("neutral" as const);

  const supportWa = waHubLink(
    t("Halo AXVARA, saya butuh bantuan untuk invoice top up ", "Hello AXVARA, I need help with top-up invoice ") +
      (invoice?.code ?? ""),
  );

  return (
    <div className={styles.page}>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          {t("Isi Saldo Belanja", "Top up Shopping Balance")}
        </h1>
        <Link
          href="/akun/saldo?wallet=belanja#mutasi-title"
          className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 hover:text-stone-900"
        >
          {t("Lihat mutasi", "View activity")} <ArrowRight aria-hidden size={15} />
        </Link>
      </header>

      <div className={styles.layout}>
        <div className={styles.main}>
          <section className={styles.section} aria-labelledby="amount-title">
            <h2 id="amount-title">{t("Nominal top up", "Top-up amount")}</h2>
            <label className={styles.srOnly} htmlFor="topup-amount">{t("Nominal top up", "Top-up amount")}</label>
            <div className={styles.inputWrap}>
              <span>Rp</span>
              <input
                ref={amountInputRef}
                id="topup-amount"
                inputMode="numeric"
                value={raw}
                disabled={isLocked}
                aria-invalid={error}
                aria-describedby="topup-hint"
                onChange={(event) => {
                  clearTerminalInvoice();
                  setRaw(event.target.value);
                  setError(false);
                }}
              />
            </div>
            <p id="topup-hint" className={error ? styles.error : styles.hint} role={error ? "alert" : undefined}>
              {error
                ? t("Periksa nominal dan pilih metode pembayaran yang tersedia.", "Check the amount and select an available payment method.")
                : t(`Nominal ${formatRp(MIN_TOPUP)}–${formatRp(MAX_TOPUP)}.`, `Amount ${formatRp(MIN_TOPUP)}–${formatRp(MAX_TOPUP)}.`)}
            </p>
            <div className={styles.presets}>
              {AMOUNTS.map((value) => (
                <button
                  key={value}
                  type="button"
                  disabled={isLocked}
                  aria-pressed={amount === value}
                  onClick={() => {
                    clearTerminalInvoice();
                    setRaw(value.toLocaleString("id-ID"));
                    setError(false);
                  }}
                >
                  {formatRp(value)}
                </button>
              ))}
            </div>
          </section>

          <section className={styles.section} aria-labelledby="method-title">
            <h2 id="method-title">{t("Pilih metode", "Choose a method")}</h2>
            <fieldset className={styles.methods} disabled={isLocked}>
              <legend className={styles.srOnly}>{t("Metode pembayaran", "Payment method")}</legend>
              {GROUPS.map((item) => {
                const options = TOPUP_METHODS.filter((entry) => entry.group === item);
                const preview =
                  item === "crypto"
                    ? ["BTC", "ETH", "USDT", "USDC"].flatMap((symbol) => options.find((entry) => entry.label === symbol) ?? [])
                    : options.slice(0, 4);
                const count = item === "crypto" ? new Set(options.map((entry) => entry.label)).size : options.length;
                const open = group === item;
                const panelId = `topup-group-${item}`;
                return (
                  <div key={item} className={styles.groupCard} data-open={open}>
                    <button
                      type="button"
                      className={styles.groupButton}
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => switchGroup(item)}
                    >
                      <span>{GROUP_NAMES[item]}</span>
                      <ChevronDown aria-hidden size={16} className={styles.chevron} />
                      <span className={styles.stack} data-crypto={item === "crypto"} aria-hidden="true">
                        {preview.map((entry) => (
                          <span key={entry.id}>
                            <img src={entry.logo} alt="" style={entry.darken ? { filter: "brightness(0)" } : undefined} />
                          </span>
                        ))}
                        {count > preview.length && <small>+{count - preview.length}</small>}
                      </span>
                    </button>
                    <Collapse open={open} id={panelId}>
                      <div className={styles.groupContent}>
                        {item === "crypto" ? cryptoPanel(options) : options.map((entry) => methodRow(entry))}
                      </div>
                    </Collapse>
                  </div>
                );
              })}
            </fieldset>
          </section>
        </div>

        <aside className={styles.receipt} aria-labelledby="summary-title">
          <div className={styles.receiptTop}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="summary-title">
                {invoice ? t("Invoice top up", "Top-up invoice") : t("Ringkasan top up", "Top-up summary")}
              </h2>
              {invoice && <Badge tone={invoiceBadgeTone}>{invoiceBadgeText}</Badge>}
            </div>
            {invoice && (
              <p className="mt-1 font-mono text-xs text-stone-500">{invoice.code}</p>
            )}
          </div>

          <div className={styles.receiptBody}>
            {cancelledNotice && !invoice && (
              <div className={styles.cancelledBanner} role="status">
                <span>
                  {t(
                    `Invoice ${cancelledNotice.code} dibatalkan · saldo tidak berubah.`,
                    `Invoice ${cancelledNotice.code} cancelled · balance unchanged.`,
                  )}
                </span>
                <button
                  type="button"
                  aria-label={t("Tutup pemberitahuan", "Dismiss notice")}
                  onClick={() => setCancelledNotice(null)}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-stone-500 transition hover:bg-stone-200 hover:text-stone-900"
                >
                  <X size={13} aria-hidden />
                </button>
              </div>
            )}

            {invoice && (invoice.status === "pending" || invoice.status === "checking") && (
              <p className={styles.countdown}>
                <Clock3 size={14} aria-hidden />
                {t("Berlaku", "Expires in")} <span className="cx-num">{formatCountdown(invoice.expiresAt, now)}</span> · {t("sebelum", "before")} {formatDeadlineWib(invoice.expiresAt)}
              </p>
            )}

            <div className={styles.total}>
              <span>
                {invoice?.uniqueCode
                  ? t("Total transfer (termasuk kode unik)", "Total transfer (incl. unique code)")
                  : displayed
                    ? t("Total bayar", "Total payable")
                    : t("Nominal top up", "Top-up amount")}
              </span>
              <strong className="cx-num">
                {invoice
                  ? formatRp(invoice.payableTotal)
                  : displayed
                    ? formatRp(displayed.total)
                    : receiptAmount != null
                      ? formatRp(receiptAmount)
                      : "—"}
              </strong>
              <small>
                {displayed
                  ? `${displayed.method.label}${displayed.method.network ? ` · ${displayed.method.network}` : ""}`
                  : t("Pilih nominal dan metode", "Choose an amount and method")}
              </small>
            </div>

            {invoice && (invoice.status === "pending" || invoice.status === "checking") && (
              <div className={styles.invoiceBox}>
                {invoice.method.group === "qris" && invoice.payPayload && (
                  <>
                    <div className="flex flex-col items-center gap-3">
                      <QrCodeBox value={invoice.payPayload} alt={t("Kode QRIS Top Up", "Top-up QRIS Code")} size={172} />
                      <div className="flex items-center gap-2 text-xs text-stone-600">
                        <span className={styles.logo} style={{ width: 42, height: 26 }}>
                          <img src={invoice.method.logo} alt="QRIS" style={{ filter: "brightness(0)" }} />
                        </span>
                        <span>{t("Scan lewat GoPay, OVO, DANA, ShopeePay, atau m-Banking", "Scan with GoPay, OVO, DANA, ShopeePay, or m-Banking")}</span>
                      </div>
                    </div>
                    <div className={styles.copyField}>
                      <div>
                        <p className="text-[11px] text-stone-500">{t("Nominal tepat", "Exact amount")}</p>
                        <code className="cx-num">{formatRp(invoice.payableTotal)}</code>
                      </div>
                      <button
                        type="button"
                        className={styles.copyBtn}
                        onClick={() => void copyText("qris-total", String(invoice.payableTotal), t("Nominal", "Amount"))}
                      >
                        {copiedKey === "qris-total" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedKey === "qris-total" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                      </button>
                    </div>
                  </>
                )}

                {invoice.method.group === "va" && invoice.vaNumber && (
                  <>
                    <div className="flex items-center gap-2.5">
                      <span className={styles.logo}>
                        <img src={invoice.method.logo} alt="" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-stone-900">{invoice.method.label}</p>
                        <p className="text-[11px] text-stone-500">{t("Verifikasi otomatis", "Automatic verification")}</p>
                      </div>
                    </div>
                    <div className={styles.copyField}>
                      <div>
                        <p className="text-[11px] text-stone-500">{t("Nomor Virtual Account", "Virtual Account Number")}</p>
                        <code className="cx-num">{invoice.vaNumber}</code>
                      </div>
                      <button
                        type="button"
                        className={styles.copyBtn}
                        onClick={() => void copyText("va-num", invoice.vaNumber!, t("Nomor VA", "VA Number"))}
                      >
                        {copiedKey === "va-num" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedKey === "va-num" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                      </button>
                    </div>
                    <button
                      type="button"
                      aria-expanded={vaGuideOpen}
                      onClick={() => setVaGuideOpen((v) => !v)}
                      className="flex items-center justify-between text-xs font-medium text-stone-600 hover:text-stone-900"
                    >
                      {t("Panduan transfer VA", "VA transfer guide")}
                      <ChevronDown size={14} className={`transition-transform duration-200 ${vaGuideOpen ? "rotate-180" : ""}`} />
                    </button>
                    <Collapse open={vaGuideOpen}>
                      <ol className="list-decimal space-y-1 pl-4 text-xs text-stone-600">
                        <li>{t("Buka menu Transfer Virtual Account di m-Banking / ATM.", "Open the Virtual Account Transfer menu in your m-Banking / ATM.")}</li>
                        <li>{t("Masukkan nomor VA di atas dan pastikan nama penerima AXVARA.", "Enter the VA number above and confirm recipient AXVARA.")}</li>
                        <li>{t("Transfer tepat sesuai total tagihan.", "Transfer the exact total amount.")}</li>
                      </ol>
                    </Collapse>
                  </>
                )}

                {invoice.method.group === "ewallet" && (
                  <>
                    <div className="flex items-center gap-2.5">
                      <span className={styles.logo}>
                        <img src={invoice.method.logo} alt="" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-stone-900">{invoice.method.label}</p>
                        <p className="text-[11px] text-stone-500">{t("Pembayaran instan", "Instant payment")}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        toast.info(
                          t(
                            `Membuka instruksi pembayaran ${invoice.method.label}. Setelah membayar, tekan Cek status pembayaran.`,
                            `Opening ${invoice.method.label} payment prompt. After paying, press Check payment status.`,
                          ),
                        )
                      }
                      className={styles.primary}
                    >
                      {t(`Bayar dengan ${invoice.method.label}`, `Pay with ${invoice.method.label}`)}
                      <ArrowRight size={14} aria-hidden />
                    </button>
                    <p className="text-[11px] leading-relaxed text-stone-600">
                      {t("Pastikan saldo e-wallet mencukupi termasuk biaya layanan.", "Make sure your e-wallet balance covers the total including service fee.")}
                    </p>
                  </>
                )}

                {invoice.method.group === "crypto" && invoice.cryptoAddress && invoice.cryptoAmount && (
                  <>
                    <div className="flex flex-col items-center gap-2.5">
                      {invoice.payPayload && (
                        <QrCodeBox
                          value={invoice.payPayload}
                          alt={`${invoice.method.label} deposit QR`}
                          size={164}
                        />
                      )}
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-xs font-semibold text-stone-900">
                        <img src={invoice.method.logo} alt="" width={16} height={16} className="rounded-full" />
                        {invoice.method.label} · {invoice.method.network}
                      </span>
                    </div>
                    <div className={styles.copyField}>
                      <div>
                        <p className="text-[11px] text-stone-500">{t("Kirim tepat", "Send exact amount")}</p>
                        <code className="cx-num">{invoice.cryptoAmount} {invoice.method.label}</code>
                      </div>
                      <button
                        type="button"
                        className={styles.copyBtn}
                        onClick={() => void copyText("crypto-amt", invoice.cryptoAmount!, t("Jumlah", "Amount"))}
                      >
                        {copiedKey === "crypto-amt" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedKey === "crypto-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                      </button>
                    </div>
                    <div className={styles.copyField}>
                      <div className="min-w-0">
                        <p className="text-[11px] text-stone-500">{t("Alamat deposit", "Deposit address")}</p>
                        <code>{invoice.cryptoAddress}</code>
                      </div>
                      <button
                        type="button"
                        className={styles.copyBtn}
                        onClick={() => void copyText("crypto-addr", invoice.cryptoAddress!, t("Alamat", "Address"))}
                      >
                        {copiedKey === "crypto-addr" ? <Check size={13} /> : <Copy size={13} />}
                        {copiedKey === "crypto-addr" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                      </button>
                    </div>
                    <div className={styles.warnBox}>
                      <div className="flex items-start gap-2">
                        <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                        <span>
                          {t(
                            `Hanya kirim ${invoice.method.label} melalui jaringan ${invoice.method.network}. Mengirim melalui jaringan lain dapat menyebabkan dana hilang permanen.`,
                            `Only send ${invoice.method.label} on the ${invoice.method.network} network. Sending via another network may result in permanent loss.`,
                          )}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            <dl className={styles.details}>
              <div><dt>{t("Saldo saat ini", "Current balance")}</dt><dd className="cx-num">{formatRp(wallet.shopping)}</dd></div>
              <div><dt>{t("Nominal top up", "Top-up amount")}</dt><dd className="cx-num">{receiptAmount != null ? formatRp(receiptAmount) : "—"}</dd></div>
              <div><dt>{t("Biaya layanan", "Service fee")}</dt><dd className="cx-num">{displayed ? formatRp(displayed.fee) : "—"}</dd></div>
              {invoice?.uniqueCode && (
                <div><dt>{t("Kode unik QRIS", "QRIS unique code")}</dt><dd className="cx-num">{formatRp(invoice.uniqueCode)}</dd></div>
              )}
              <div>
                <dt>{t("Saldo setelah top up", "Balance after top-up")}</dt>
                <dd className="cx-num">
                  {invoice?.status === "paid"
                    ? formatRp(wallet.shopping)
                    : displayed
                      ? formatRp(wallet.shopping + displayed.amount)
                      : "—"}
                </dd>
              </div>
            </dl>

            {storageError && (
              <p role="alert" className={styles.error}>
                {t("Status invoice tidak dapat disimpan di perangkat ini.", "Invoice state could not be saved on this device.")}
              </p>
            )}
            {error && !invoice && (
              <p role="alert" className={styles.error}>
                {t("Periksa nominal dan pilih metode pembayaran yang tersedia.", "Check the amount and select an available payment method.")}
              </p>
            )}

            {!invoice ? (
              <button className={styles.primary} type="button" disabled={!restored} onClick={createInvoice}>
                {t("Buat invoice", "Create invoice")} <ArrowRight size={15} aria-hidden />
              </button>
            ) : invoice.status === "pending" || invoice.status === "checking" ? (
              <div>
                <button
                  className={styles.primary}
                  type="button"
                  disabled={invoice.status === "checking"}
                  onClick={() => setInvoice(markLocalInvoiceChecking(invoice))}
                >
                  <RefreshCw size={14} className={invoice.status === "checking" ? "animate-spin" : ""} aria-hidden />
                  {invoice.status === "checking"
                    ? t("Memeriksa pembayaran…", "Checking payment…")
                    : t("Cek status pembayaran", "Check payment status")}
                </button>
                {!confirmCancel ? (
                  <button
                    className={styles.dangerBtn}
                    type="button"
                    disabled={invoice.status === "checking"}
                    onClick={() => setConfirmCancel(true)}
                  >
                    {t("Batalkan invoice", "Cancel invoice")}
                  </button>
                ) : (
                  <div className="mt-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs">
                    <p className="font-medium text-stone-900">{t("Batalkan invoice ini?", "Cancel this invoice?")}</p>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const cancelled = cancelLocalInvoice(invoice);
                          setConfirmCancel(false);
                          if (cancelled.status === "expired") {
                            setInvoice(cancelled);
                            return;
                          }
                          setInvoice(null);
                          setCancelledNotice({ code: invoice.code });
                          toast.info(
                            t(
                              `Invoice ${invoice.code} dibatalkan. Saldo tidak berubah.`,
                              `Invoice ${invoice.code} cancelled. Balance unchanged.`,
                            ),
                          );
                        }}
                        className="min-h-9 flex-1 cursor-pointer rounded-md border border-rose-300 bg-rose-50 py-1.5 font-semibold text-rose-800 transition hover:bg-rose-100"
                      >
                        {t("Ya, batalkan", "Yes, cancel")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmCancel(false)}
                        className="min-h-9 flex-1 cursor-pointer rounded-md border border-stone-200 bg-white py-1.5 font-medium text-stone-700 transition hover:bg-stone-100"
                      >
                        {t("Kembali", "Back")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : invoice.status === "paid" ? (
              <div>
                <div className={styles.successBox} role="status">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden />
                    <div>
                      <p className="font-semibold">
                        +{formatRp(invoice.amount)} {t("masuk ke Saldo Belanja", "credited to Shopping Balance")}
                      </p>
                      <p className="mt-1 text-xs opacity-90">
                        {t("Pembayaran terkonfirmasi untuk", "Payment confirmed for")} {invoice.code}.
                      </p>
                    </div>
                  </div>
                </div>
                <Link href="/akun/saldo?wallet=belanja&kind=topup#mutasi-title" className={styles.primary}>
                  {t("Lihat mutasi", "View activity")} <ArrowRight size={14} aria-hidden />
                </Link>
                <button type="button" className={styles.secondary} onClick={resetAll}>
                  {t("Isi saldo lagi", "Top up again")}
                </button>
              </div>
            ) : (
              <div>
                <div className={styles.warnBox} role="status">
                  <p className="font-semibold">{t("Batas waktu invoice berakhir.", "Invoice expired.")}</p>
                  <p className="mt-1">
                    {t("Jika dana terlanjur terkirim, hubungi bantuan dengan kode invoice di atas.", "If funds were already sent, contact support with the invoice code above.")}
                  </p>
                  <div className="mt-2 flex gap-3 font-semibold">
                    <Link href={supportWa} className="underline">WhatsApp</Link>
                    <a href={supportTelegramLink()} target="_blank" rel="noopener noreferrer" className="underline">Telegram</a>
                  </div>
                </div>
                <button className={styles.primary} type="button" onClick={recreateFromExpired}>
                  {t("Buat invoice ulang", "Recreate invoice")} <ArrowRight size={15} aria-hidden />
                </button>
                <button className={styles.secondary} type="button" onClick={resetAll}>
                  {t("Ubah nominal atau metode", "Change amount or method")}
                </button>
              </div>
            )}

            <p className={styles.disclaimer}>
              {t("Biaya terhitung otomatis sesuai kanal yang dipilih.", "Fees are calculated automatically based on your chosen channel.")}
            </p>
          </div>
        </aside>
      </div>

      <section aria-labelledby="topup-history-title" className="mt-5 overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-4 sm:px-6">
          <h2 id="topup-history-title" className="text-base font-semibold tracking-tight text-stone-900">
            {t("Top up terakhir", "Recent top-ups")}
          </h2>
          <span className="text-xs text-stone-500">
            {history.length} {t("transaksi", "transactions")}
          </span>
        </div>

        <ul className="divide-y divide-stone-200 md:hidden">
          {history.map((entry) => {
            const methodName = entry.title.replace("Top up via ", "");
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => setHistoryId(entry.id)}
                  className="cx-mobile-order"
                  aria-label={`${t("Rincian top up", "Top-up details")} ${methodName} ${formatRp(entry.amount)}`}
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <strong className="text-stone-900">{methodName}</strong>
                    <span className="cx-num cx-ledger-amount font-semibold" data-flow="in">+{formatRp(entry.amount)}</span>
                  </span>
                  <span className="text-xs text-stone-500">{translated(entry.note)}</span>
                  <span className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <Badge tone="success">{t("Berhasil", "Completed")}</Badge>
                    <span className="text-xs text-stone-500">{translated(entry.timeLabel)} WIB</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50 text-[11px] uppercase tracking-[0.08em] text-stone-500">
                <th scope="col" className="px-6 py-3 font-medium">{t("Metode", "Method")}</th>
                <th scope="col" className="px-3 py-3 font-medium">{t("Keterangan", "Details")}</th>
                <th scope="col" className="px-3 py-3 font-medium">{t("Waktu", "Time")}</th>
                <th scope="col" className="px-3 py-3 text-right font-medium">{t("Nominal", "Amount")}</th>
                <th scope="col" className="px-3 py-3 font-medium">Status</th>
                <th scope="col" className="px-6 py-3 text-right font-medium">{t("Aksi", "Action")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {history.map((entry) => {
                const methodName = entry.title.replace("Top up via ", "");
                return (
                  <tr key={entry.id} className="transition hover:bg-stone-50">
                    <td className="px-6 py-3.5 font-medium text-stone-900">{methodName}</td>
                    <td className="px-3 py-3.5 text-stone-600">{translated(entry.note)}</td>
                    <td className="whitespace-nowrap px-3 py-3.5 text-stone-600">{translated(entry.timeLabel)} WIB</td>
                    <td className="cx-num cx-ledger-amount whitespace-nowrap px-3 py-3.5 text-right font-semibold" data-flow="in">+{formatRp(entry.amount)}</td>
                    <td className="whitespace-nowrap px-3 py-3.5"><Badge tone="success">{t("Berhasil", "Completed")}</Badge></td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setHistoryId(entry.id)}
                        aria-label={`${t("Rincian top up", "Top-up details")} ${methodName} ${formatRp(entry.amount)}`}
                        className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2.5 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900"
                      >
                        Detail
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Sheet
        open={receipt !== null}
        onClose={() => setHistoryId(null)}
        title={t("Rincian top up", "Top-up details")}
        desc={receipt ? translated(receipt.note) : undefined}
        footer={
          receipt ? (
            <>
              <button type="button" onClick={() => setHistoryId(null)} className="cx-order-secondary">
                {t("Tutup", "Close")}
              </button>
              <Link href="/akun/saldo?wallet=belanja&kind=topup#mutasi-title" className="cx-order-action cx-primary">
                {t("Lihat mutasi", "View activity")} <ArrowRight size={14} aria-hidden />
              </Link>
            </>
          ) : undefined
        }
      >
        {receipt && (
          <div className="cx-receipt">
            <div className="cx-receipt-amount">
              <span className="text-xs text-stone-600">{t("Saldo masuk", "Balance credited")}</span>
              <strong className="cx-num cx-ledger-amount font-display text-[28px] font-semibold tracking-tight" data-flow="in">+{formatRp(receipt.amount)}</strong>
            </div>
            <dl className="cx-receipt-rows">
              <div><dt>{t("Metode", "Method")}</dt><dd>{receipt.title.replace("Top up via ", "")}</dd></div>
              <div><dt>{t("Waktu", "Time")}</dt><dd>{translated(receipt.timeLabel)} WIB</dd></div>
              {"refCode" in receipt && receipt.refCode && (
                <div><dt>Invoice</dt><dd className="font-mono text-xs">{receipt.refCode}</dd></div>
              )}
              <div><dt>{t("Saldo setelahnya", "Balance after")}</dt><dd>{formatRp(receipt.balanceAfter)}</dd></div>
            </dl>
          </div>
        )}
      </Sheet>
    </div>
  );
}
