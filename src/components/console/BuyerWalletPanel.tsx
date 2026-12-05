"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRightLeft, Check, Copy, RefreshCw, XCircle } from "lucide-react";
import { useConsoleWallet } from "./useConsoleWallet";
import { useConsoleProfile } from "./useConsoleProfile";
import { useConsolePreferences } from "./ConsolePreferences";
import { WalletCard } from "./WalletCard";
import { Badge, FieldError, GhostLink, Panel, Segmented, Sheet } from "./ui";
import { useOptionalToast } from "@/components/ui/Toast";
import { walletActivityLabel, walletAmount } from "@/lib/i18n/wallet";
import { formatWibDateTime } from "@/lib/console/orders";
import type { WalletLedgerEntry, WalletView } from "@/lib/wallet/link";
import type { TopupBill } from "@/lib/wallet/topups";

type PocketFilter = "all" | "shopping" | "affiliate";

const PAGE_LIMIT = 20;

function makeIdempotencyKey(prefix: string): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${raw.slice(0, 24)}`;
}

function makeHexIntent(): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").toLowerCase()
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.replace(/[^a-f0-9]/g, "");
  return raw.padEnd(16, "0").slice(0, 16);
}

export function BuyerWalletPanel({ botUrl, topup = false }: { botUrl: string | null; topup?: boolean }) {
  const { wallet, failed, refresh, setWallet } = useConsoleWallet();
  const { profile } = useConsoleProfile();
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const amount = (value: number) => walletAmount(value, locale);
  const title = topup ? t("Isi Saldo Belanja", "Top up Shopping Balance") : t("Saldo & Mutasi", "Wallet & Activity");

  // --- Ledger filter + pagination (Saldo view) ---
  const [pocket, setPocket] = useState<PocketFilter>("all");
  const [entries, setEntries] = useState<WalletLedgerEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadLedger = useCallback(async (kind: PocketFilter, offset: number, append: boolean) => {
    setLoadingMore(true);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE_LIMIT + 1), offset: String(offset) });
      if (kind !== "all") qs.set("kind", kind);
      const res = await fetch(`/api/account/wallet?${qs.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) return;
      const data = (await res.json()) as WalletView;
      if (!Array.isArray(data.history)) return;
      const more = data.history.length > PAGE_LIMIT;
      const slice = more ? data.history.slice(0, PAGE_LIMIT) : data.history;
      setHasMore(more);
      setEntries((prev) => (append && prev ? [...prev, ...slice] : slice));
    } finally {
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    if (topup || !wallet) return;
    if (pocket === "all") {
      if (wallet.history.length > PAGE_LIMIT) {
        setEntries(wallet.history.slice(0, PAGE_LIMIT));
        setHasMore(true);
        return;
      }
      if (wallet.history.length < PAGE_LIMIT) {
        setEntries(wallet.history);
        setHasMore(false);
        return;
      }
      // Exact PAGE_LIMIT boundary: probe PAGE_LIMIT + 1 to avoid off-by-one hasMore.
      setEntries(wallet.history);
      void loadLedger("all", 0, false);
      return;
    }
    void loadLedger(pocket, 0, false);
  }, [topup, wallet, pocket, loadLedger]);

  // --- Affiliate → Shopping transfer sheet ---
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferAmount, setTransferAmount] = useState("");
  const [transferPin, setTransferPin] = useState("");
  const [transferError, setTransferError] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const transferKeyRef = useRef<string>("");
  const transferInFlightRef = useRef(false);

  const closeTransfer = () => {
    setTransferOpen(false);
    setTransferAmount("");
    setTransferPin("");
    setTransferError("");
    transferKeyRef.current = "";
  };

  const submitTransfer = async () => {
    if (transferInFlightRef.current) return;
    const parsedAmt = Math.floor(Number(transferAmount.replace(/\D/g, "")));
    if (!Number.isSafeInteger(parsedAmt) || parsedAmt < 1_000) {
      setTransferError(t("Minimal pemindahan Rp1.000.", "Minimum transfer is Rp1,000."));
      return;
    }
    if (wallet && parsedAmt > wallet.affiliate) {
      setTransferError(t("Nominal melebihi Saldo Affiliate tersedia.", "Amount exceeds available Affiliate Balance."));
      return;
    }
    if (profile?.hasPin && !/^\d{6}$/.test(transferPin)) {
      setTransferError(t("Masukkan PIN Transaksi 6 angka.", "Enter your 6-digit Transaction PIN."));
      return;
    }
    if (!transferKeyRef.current) {
      transferKeyRef.current = makeIdempotencyKey("trf");
    }
    transferInFlightRef.current = true;
    setTransferBusy(true);
    setTransferError("");
    try {
      const res = await fetch("/api/account/wallet/transfer", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amount: parsedAmt,
          idempotencyKey: transferKeyRef.current,
          ...(profile?.hasPin ? { pin: transferPin } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        reason?: string;
        wallet?: WalletView;
      } | null;
      if (!res.ok) {
        if (data?.reason === "invalid_pin") {
          setTransferError(t("PIN Transaksi tidak cocok.", "Transaction PIN does not match."));
        } else if (data?.reason === "locked") {
          setTransferError(t("Terlalu banyak percobaan PIN salah. Tunggu 15 menit.", "Too many wrong PIN attempts. Wait 15 minutes."));
        } else {
          setTransferError(data?.error || t("Pemindahan saldo gagal.", "Balance transfer failed."));
        }
        return;
      }
      if (data?.wallet) setWallet(data.wallet);
      else refresh();
      closeTransfer();
      toast.success(t("Saldo Affiliate berhasil dipindahkan ke Saldo Belanja.", "Affiliate Balance transferred to Shopping Balance."));
    } catch {
      setTransferError(t("Layanan sedang tidak tersedia. Coba lagi.", "Service unavailable. Please try again."));
    } finally {
      transferInFlightRef.current = false;
      setTransferBusy(false);
    }
  };

  // --- Web Top-Up state (when topup = true) ---
  const [bill, setBill] = useState<TopupBill | null>(null);
  const [topupAmounts, setTopupAmounts] = useState<number[]>([10_000, 25_000, 50_000, 100_000, 250_000, 500_000]);
  const [topupMethods, setTopupMethods] = useState<{ qris: boolean; crypto: boolean }>({ qris: false, crypto: false });
  const [topupLoading, setTopupLoading] = useState(topup);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [selectedAmount, setSelectedAmount] = useState<number>(50_000);
  const [selectedMethod, setSelectedMethod] = useState<"qris" | "crypto">("qris");
  const [topupBusy, setTopupBusy] = useState(false);
  const [topupError, setTopupError] = useState("");
  const [topupPaidNotice, setTopupPaidNotice] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const topupIntentRef = useRef<string>(makeHexIntent());
  const topupCheckControllerRef = useRef<AbortController | null>(null);

  const loadTopupState = useCallback(async (refreshCode?: string, opts?: { silent?: boolean; signal?: AbortSignal }) => {
    const isStatusRefresh = Boolean(refreshCode);
    if (!opts?.silent) {
      if (isStatusRefresh) setCheckingStatus(true);
      else setTopupLoading(true);
      setTopupError("");
    }
    const ownController = opts?.signal ? null : new AbortController();
    if (ownController) {
      topupCheckControllerRef.current?.abort();
      topupCheckControllerRef.current = ownController;
    }
    const signal = opts?.signal ?? ownController?.signal;
    try {
      const url = refreshCode
        ? `/api/account/wallet/topup?refresh=${encodeURIComponent(refreshCode)}`
        : "/api/account/wallet/topup";
      const res = await fetch(url, { cache: "no-store", credentials: "same-origin", signal });
      if (signal?.aborted) return;
      if (!res.ok) {
        if (!opts?.silent && isStatusRefresh) {
          setTopupError(t("Gagal memeriksa status pembayaran. Coba lagi sebentar.", "Could not check payment status. Try again shortly."));
        }
        return;
      }
      const data = (await res.json()) as {
        bill?: TopupBill | null;
        amounts?: number[];
        methods?: { qris: boolean; crypto: boolean };
      };
      if (signal?.aborted) return;
      if (Array.isArray(data.amounts) && data.amounts.length > 0) setTopupAmounts(data.amounts);
      if (data.methods) {
        setTopupMethods(data.methods);
        if (!data.methods.qris && data.methods.crypto) setSelectedMethod("crypto");
      }
      const nextBill = data.bill ?? null;
      if (refreshCode && nextBill && nextBill.status === "lunas") {
        setBill(null);
        setTopupPaidNotice(true);
        topupIntentRef.current = makeHexIntent();
        refresh();
        toast.success(t("Top up masuk! Saldo Belanja diperbarui.", "Top-up confirmed! Shopping Balance updated."));
      } else if (nextBill && nextBill.status === "pending" && !nextBill.expired) {
        setBill(nextBill);
      } else {
        setBill(null);
      }
    } catch {
      if (!signal?.aborted && !opts?.silent && isStatusRefresh) {
        setTopupError(t("Koneksi terganggu saat memeriksa status.", "Connection error while checking status."));
      }
    } finally {
      if (!signal?.aborted && !opts?.silent) {
        if (isStatusRefresh) setCheckingStatus(false);
        else setTopupLoading(false);
      }
    }
  }, [refresh, t, toast]);

  useEffect(() => {
    if (!topup) return;
    const controller = new AbortController();
    void loadTopupState(undefined, { signal: controller.signal });
    return () => {
      controller.abort();
      topupCheckControllerRef.current?.abort();
    };
  }, [topup, loadTopupState]);

  // Auto-poll pending top-up invoices (faster while provider is initializing).
  useEffect(() => {
    if (!topup || !bill || bill.status !== "pending" || bill.expired) return;
    const intervalMs = bill.tx_status === "initializing" ? 4_000 : 10_000;
    let activeController: AbortController | null = null;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      activeController?.abort();
      activeController = new AbortController();
      void loadTopupState(bill.code, { silent: true, signal: activeController.signal });
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [topup, bill, loadTopupState]);

  const createTopup = async () => {
    if (topupBusy) return;
    setTopupBusy(true);
    setTopupError("");
    setTopupPaidNotice(false);
    try {
      const intent = topupIntentRef.current || makeHexIntent();
      topupIntentRef.current = intent;
      const res = await fetch("/api/account/wallet/topup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amount: selectedAmount,
          method: selectedMethod,
          intent,
          idempotencyKey: `topup_${intent}`,
        }),
      });
      const data = (await res.json().catch(() => null)) as { bill?: TopupBill; error?: string } | null;
      if (!res.ok || !data?.bill) {
        setTopupError(data?.error || t("Gagal membuat tagihan top up.", "Could not create top-up invoice."));
        return;
      }
      setBill(data.bill);
      topupIntentRef.current = makeHexIntent();
      toast.success(t("Tagihan top up siap dibayar.", "Top-up invoice created."));
    } catch {
      setTopupError(t("Koneksi gagal. Coba lagi sebentar.", "Connection error. Try again shortly."));
    } finally {
      setTopupBusy(false);
    }
  };

  const cancelTopup = async () => {
    if (!bill) return;
    setTopupBusy(true);
    setTopupError("");
    try {
      const res = await fetch("/api/account/wallet/topup", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: bill.code }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setTopupError(data?.error || t("Tagihan tidak bisa dibatalkan.", "Invoice could not be cancelled."));
        return;
      }
      setBill(null);
      toast.info(t("Tagihan top up dibatalkan.", "Top-up invoice cancelled."));
    } finally {
      setTopupBusy(false);
    }
  };

  const copyAddress = async (addr: string) => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopiedAddr(true);
      toast.success(t("Alamat wallet tersalin.", "Wallet address copied."));
      window.setTimeout(() => setCopiedAddr(false), 2000);
    } catch {
      toast.error(t("Gagal menyalin alamat.", "Could not copy address."));
    }
  };

  const visibleEntries = entries ?? wallet?.history ?? [];
  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <div className="min-w-0 space-y-5">
      <h1 className="font-display text-[28px] font-semibold tracking-tight text-stone-900">{title}</h1>

      {!wallet ? (
        <Panel>
          <p role="status">
            {failed ? t("Saldo belum bisa dimuat.", "Could not load your balance.") : t("Memuat saldo…", "Loading balance…")}
          </p>
          {failed && (
            <button type="button" className="min-h-11 underline" onClick={refresh}>
              {t("Coba lagi", "Try again")}
            </button>
          )}
        </Panel>
      ) : (
        <>
          {failed && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
              <span>{t("Saldo belum bisa diperbarui saat ini. Menampilkan data terakhir.", "Could not refresh balance right now. Showing last loaded data.")}</span>
              <button type="button" onClick={refresh} className="cursor-pointer font-semibold underline">
                {t("Coba lagi", "Try again")}
              </button>
            </div>
          )}
          <div className="grid min-w-0 gap-5 md:grid-cols-2">
            <WalletCard
              tag={t("BELANJA", "SHOPPING")}
              title={t("Saldo Belanja", "Shopping Balance")}
              amount={amount(wallet.shopping)}
              description={t(
                "Bisa dipakai langsung saat checkout Market. Bertambah otomatis setelah top up terkonfirmasi.",
                "Usable directly at Market checkout. Credits automatically once your top-up confirms.",
              )}
            >
              {!topup ? (
                <Link
                  href="/akun/topup"
                  className="inline-flex min-h-10 items-center justify-center rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700"
                >
                  {t("Isi Saldo Belanja", "Top up Shopping Balance")}
                </Link>
              ) : null}
            </WalletCard>

            {!topup && (
              <WalletCard
                bronze
                title={t("Saldo Affiliate", "Affiliate Balance")}
                amount={amount(wallet.affiliate)}
                description={t(
                  "Dicatat terpisah dari Saldo Belanja. Bisa dipindahkan ke Saldo Belanja kapan saja.",
                  "Recorded separately from Shopping Balance. Transfer to Shopping Balance anytime.",
                )}
              >
                {wallet.affiliate >= 1_000 ? (
                  <button
                    type="button"
                    onClick={() => {
                      transferKeyRef.current = makeIdempotencyKey("trf");
                      setTransferAmount(String(wallet.affiliate));
                      setTransferPin("");
                      setTransferError("");
                      setTransferOpen(true);
                    }}
                    className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-semibold text-stone-900 transition hover:bg-stone-100"
                  >
                    <ArrowRightLeft size={14} aria-hidden />
                    {t("Pindah ke Saldo Belanja", "Transfer to Shopping Balance")}
                  </button>
                ) : null}
              </WalletCard>
            )}
          </div>

          {topup ? (
            <Panel labelledBy="web-topup-title">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="web-topup-title" className="text-base font-semibold text-stone-900">
                  {t("Top Up Langsung di Web", "Top Up Directly on Web")}
                </h2>
                {bill ? <Badge tone="gold">{t("Menunggu pembayaran", "Awaiting payment")}</Badge> : null}
              </div>

              {topupPaidNotice && (
                <div role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
                  {t("Pembayaran diterima dan Saldo Belanja sudah ditambahkan.", "Payment confirmed and added to your Shopping Balance.")}
                </div>
              )}

              {topupLoading ? (
                <p role="status" className="mt-4 text-sm text-stone-600">
                  {t("Memeriksa tagihan top up aktif…", "Checking active top-up invoice…")}
                </p>
              ) : bill ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-teal-800">{bill.code}</span>
                      <span className="text-xs text-stone-500">
                        {t("Batas bayar:", "Expires:")} {formatWibDateTime(bill.expires_at, locale)}
                      </span>
                    </div>
                    <p className="mt-2 text-lg font-semibold text-stone-900 cx-num">
                      {bill.method === "qris"
                        ? amount(bill.payable_amount ?? bill.amount)
                        : `${bill.pay_amount_text ?? ""} ${String(bill.pay_currency || "USDT").toUpperCase()}`}
                    </p>
                    {bill.method === "qris" && bill.payable_amount && bill.payable_amount !== bill.amount ? (
                      <p className="mt-1 text-xs text-stone-600">
                        {t(
                          `Bayar tepat ${amount(bill.payable_amount)} (termasuk kode unik). Saldo masuk: ${amount(bill.amount)}.`,
                          `Pay exactly ${amount(bill.payable_amount)} (includes unique code). Credited balance: ${amount(bill.amount)}.`,
                        )}
                      </p>
                    ) : null}

                    {bill.tx_status === "initializing" ? (
                      <div role="status" aria-live="polite" className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-center">
                        <RefreshCw size={20} className="animate-spin text-amber-800 motion-reduce:animate-none" aria-hidden />
                        <p className="text-sm font-semibold text-stone-900">
                          {t("Menyiapkan tagihan pembayaran…", "Preparing payment invoice…")}
                        </p>
                        <p className="max-w-sm text-xs text-stone-600">
                          {t(
                            "Tagihan sedang disiapkan oleh penyedia pembayaran. Halaman ini memeriksa otomatis setiap beberapa detik — jangan bayar sebelum kode QR atau alamat muncul.",
                            "Your invoice is being prepared by the payment provider. This page checks automatically every few seconds — do not pay until the QR code or address appears.",
                          )}
                        </p>
                      </div>
                    ) : bill.method === "qris" ? (
                      <div className="mt-4 flex flex-col items-center rounded-xl border border-stone-200 bg-white p-4">
                        <div className="rounded-lg p-2" style={{ backgroundColor: "#ffffff" }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={`/api/payments/qris/${encodeURIComponent(bill.code)}/image`}
                            alt={t("Kode QRIS Top Up", "Top-up QRIS Code")}
                            width={220}
                            height={220}
                            className="h-[220px] w-[220px] rounded-md object-contain"
                          />
                        </div>
                        <p className="mt-2 text-center text-xs text-stone-600">
                          {t("Scan QRIS dengan aplikasi e-wallet atau mobile banking Anda.", "Scan this QRIS code using your e-wallet or mobile banking app.")}
                        </p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2 rounded-xl border border-stone-200 bg-white p-3.5 text-xs">
                        <p className="font-medium text-stone-900">
                          {t("Jaringan:", "Network:")} <span className="uppercase">{bill.pay_network || "BSC (BEP-20)"}</span>
                        </p>
                        {bill.pay_address && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                            <code className="break-all font-mono text-[11px] text-stone-900">{bill.pay_address}</code>
                            <button
                              type="button"
                              onClick={() => void copyAddress(bill.pay_address!)}
                              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                            >
                              {copiedAddr ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedAddr ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {topupError && <FieldError id="topup-active-err">{topupError}</FieldError>}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={topupBusy || checkingStatus}
                      onClick={() => void loadTopupState(bill.code)}
                      className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700 disabled:opacity-60"
                    >
                      <RefreshCw size={14} className={checkingStatus ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
                      {checkingStatus ? t("Memeriksa status…", "Checking status…") : t("Cek status pembayaran", "Check payment status")}
                    </button>
                    <button
                      type="button"
                      disabled={topupBusy || checkingStatus}
                      onClick={() => void cancelTopup()}
                      className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 disabled:opacity-60"
                    >
                      <XCircle size={14} aria-hidden />
                      {t("Batalkan tagihan", "Cancel invoice")}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <div>
                    <p className="mb-2 text-xs font-medium text-stone-700">{t("Pilih nominal", "Choose amount")}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {topupAmounts.map((amt) => {
                        const active = selectedAmount === amt;
                        return (
                          <button
                            key={amt}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              setSelectedAmount(amt);
                              topupIntentRef.current = makeHexIntent();
                              setTopupError("");
                            }}
                            className={`min-h-11 cursor-pointer rounded-xl border px-3 text-sm font-semibold cx-num transition ${
                              active
                                ? "border-stone-900 bg-stone-900 text-white"
                                : "border-stone-200 bg-stone-50 text-stone-900 hover:border-stone-400"
                            }`}
                          >
                            {amount(amt)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <p className="mb-2 text-xs font-medium text-stone-700">{t("Metode pembayaran", "Payment method")}</p>
                    {!topupMethods.qris && !topupMethods.crypto ? (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                        {t(
                          "Metode top up web sedang belum aktif di lingkungan ini. Gunakan bot Telegram atau coba lagi nanti.",
                          "Web top-up payment rails are not active in this environment. Use the Telegram bot or try again later.",
                        )}
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {topupMethods.qris && (
                          <button
                            type="button"
                            aria-pressed={selectedMethod === "qris"}
                            onClick={() => {
                              setSelectedMethod("qris");
                              topupIntentRef.current = makeHexIntent();
                            }}
                            className={`min-h-10 cursor-pointer rounded-lg border px-4 text-[13px] font-medium transition ${
                              selectedMethod === "qris"
                                ? "border-stone-900 bg-stone-900 text-white"
                                : "border-stone-200 bg-stone-50 text-stone-800 hover:bg-stone-100"
                            }`}
                          >
                            {t("QRIS (Instan · IDR)", "QRIS (Instant · IDR)")}
                          </button>
                        )}
                        {topupMethods.crypto && (
                          <button
                            type="button"
                            aria-pressed={selectedMethod === "crypto"}
                            onClick={() => {
                              setSelectedMethod("crypto");
                              topupIntentRef.current = makeHexIntent();
                            }}
                            className={`min-h-10 cursor-pointer rounded-lg border px-4 text-[13px] font-medium transition ${
                              selectedMethod === "crypto"
                                ? "border-stone-900 bg-stone-900 text-white"
                                : "border-stone-200 bg-stone-50 text-stone-800 hover:bg-stone-100"
                            }`}
                          >
                            {t("Crypto · USDT (BEP-20)", "Crypto · USDT (BEP-20)")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {topupError && <FieldError id="topup-create-err">{topupError}</FieldError>}

                  {(topupMethods.qris || topupMethods.crypto) && (
                    <button
                      type="button"
                      disabled={topupBusy}
                      onClick={() => void createTopup()}
                      className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-[10px] cx-primary px-5 text-sm font-semibold text-white transition hover:bg-stone-700 disabled:opacity-60"
                    >
                      {topupBusy
                        ? t("Membuat tagihan…", "Creating invoice…")
                        : t(`Buat tagihan ${amount(selectedAmount)}`, `Create ${amount(selectedAmount)} invoice`)}
                    </button>
                  )}
                </div>
              )}
            </Panel>
          ) : null}

          <Panel labelledBy="telegram-wallet">
            <h2 id="telegram-wallet" className="text-base font-semibold">
              {wallet.linked ? t("Telegram terhubung", "Telegram linked") : t("Telegram belum terhubung", "Telegram not linked")}
            </h2>
            <p className="my-3 text-sm text-stone-600">
              {wallet.linked
                ? t(
                    "Saldo Belanja & Affiliate Anda juga sinkron dengan chat pribadi bot Telegram AXVARA.",
                    "Your Shopping and Affiliate balances are synced with your private AXVARA Telegram bot chat.",
                  )
                : t(
                    "Untuk memakai saldo dari bot, buka Wallet → Hubungkan akun di chat pribadi Telegram. Belanja langsung tidak memerlukan penautan.",
                    "To use your balance from the bot, open Wallet → Link account in your private Telegram chat. Linking is optional for direct purchases.",
                  )}
            </p>
            {botUrl ? (
              <a
                className="inline-flex min-h-11 items-center rounded-[10px] cx-primary px-4 text-sm font-semibold text-white"
                href={botUrl}
                rel="noreferrer"
              >
                {t("Buka Wallet di Telegram", "Open Wallet in Telegram")}
              </a>
            ) : (
              <p className="text-sm text-stone-600">
                {t("Perintah bot:", "Bot command:")} <code>{t("/saldo", "/wallet")}</code>
              </p>
            )}
          </Panel>

          {!topup ? (
            <Panel labelledBy="mutasi-title">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="mutasi-title" className="text-base font-semibold">
                  {t("Mutasi terbaru", "Recent activity")}
                </h2>
                <Segmented
                  label={t("Filter kantong saldo", "Filter wallet pocket")}
                  value={pocket}
                  onChange={setPocket}
                  options={[
                    { value: "all", label: t("Semua", "All") },
                    { value: "shopping", label: t("Belanja", "Shopping") },
                    { value: "affiliate", label: "Affiliate" },
                  ]}
                />
              </div>

              {visibleEntries.length === 0 ? (
                <p className="mt-4 text-sm text-stone-600">{t("Belum ada transaksi.", "No transactions yet.")}</p>
              ) : (
                <ul className="mt-3 divide-y divide-stone-200">
                  {visibleEntries.map((entry) => (
                    <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm">
                      <div className="min-w-0">
                        <strong className="text-stone-900">{walletActivityLabel(entry.reason, locale)}</strong>
                        <p className="break-all text-xs text-stone-500">
                          {entry.reference ? `${entry.reference} · ` : ""}
                          {formatWibDateTime(entry.created_at, locale)}
                        </p>
                      </div>
                      <div className="text-right">
                        <strong className={`cx-num ${entry.amount > 0 ? "text-emerald-700" : "text-stone-900"}`}>
                          {entry.amount > 0 ? "+" : entry.amount < 0 ? "−" : ""}
                          {amount(Math.abs(entry.amount))}
                        </strong>
                        <p className="text-xs text-stone-500 cx-num">
                          {entry.wallet_kind === "shopping" ? t("Belanja", "Shopping") : "Affiliate"} ·{" "}
                          {amount(entry.balance_after)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-4">
                {hasMore && (
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void loadLedger(pocket, visibleEntries.length, true)}
                    className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-stone-200 bg-stone-50 px-3.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-60"
                  >
                    {loadingMore ? t("Memuat…", "Loading…") : t("Muat lebih banyak", "Load more")}
                  </button>
                )}
                <button type="button" className="min-h-10 cursor-pointer text-sm underline" onClick={refresh}>
                  {t("Perbarui saldo", "Refresh balance")}
                </button>
              </div>
            </Panel>
          ) : (
            <GhostLink href="/akun/saldo">{t("Lihat mutasi", "View activity")}</GhostLink>
          )}
        </>
      )}

      <Sheet
        open={transferOpen}
        onClose={closeTransfer}
        title={t("Pindah ke Saldo Belanja", "Transfer to Shopping Balance")}
        desc={t(
          "Saldo Affiliate yang dipindahkan langsung masuk ke Saldo Belanja dan siap dipakai checkout.",
          "Transferred Affiliate Balance is credited immediately to your Shopping Balance for checkout.",
        )}
        footer={
          <>
            <button type="button" onClick={closeTransfer} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={transferBusy}
              onClick={() => void submitTransfer()}
              className="cx-order-action cx-primary cursor-pointer"
            >
              {transferBusy ? t("Memproses…", "Processing…") : t("Konfirmasi pindah", "Confirm transfer")}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs text-stone-700">
            {t("Saldo Affiliate tersedia:", "Available Affiliate Balance:")}{" "}
            <strong className="cx-num text-stone-900">{wallet ? amount(wallet.affiliate) : "—"}</strong>
          </div>
          <div>
            <label htmlFor="transfer-amount" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Nominal (Rp)", "Amount (IDR)")}
            </label>
            <input
              id="transfer-amount"
              inputMode="numeric"
              value={transferAmount}
              onChange={(e) => {
                setTransferAmount(e.target.value.replace(/\D/g, ""));
                transferKeyRef.current = makeIdempotencyKey("trf");
                setTransferError("");
              }}
              placeholder="10000"
              className={`${inputCls} cx-num`}
            />
          </div>
          {profile?.hasPin && (
            <div>
              <label htmlFor="transfer-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
                {t("PIN Transaksi (6 angka)", "Transaction PIN (6 digits)")}
              </label>
              <input
                id="transfer-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                placeholder="••••••"
                value={transferPin}
                onChange={(e) => { setTransferPin(e.target.value.replace(/\D/g, "")); setTransferError(""); }}
                className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
              />
            </div>
          )}
          {transferError && <FieldError id="transfer-err">{transferError}</FieldError>}
        </div>
      </Sheet>
    </div>
  );
}
