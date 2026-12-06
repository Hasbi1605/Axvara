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
import type { TopupBill, TopupCryptoMethod, TopupOptionsSummary } from "@/lib/wallet/topups";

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
  const [topupMethods, setTopupMethods] = useState<{ qris: boolean; crypto: boolean; binance_pay?: boolean }>({ qris: false, crypto: false, binance_pay: false });
  const [optionsByAmount, setOptionsByAmount] = useState<Record<string, TopupOptionsSummary>>({});
  const [topupLoading, setTopupLoading] = useState(topup);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [selectedAmount, setSelectedAmount] = useState<number>(50_000);
  const [selectedMethod, setSelectedMethod] = useState<"qris" | "binance_pay" | "crypto">("qris");
  const [selectedCryptoNet, setSelectedCryptoNet] = useState<TopupCryptoMethod>("nowpayments:usdtbsc");
  const [topupBusy, setTopupBusy] = useState(false);
  const [topupError, setTopupError] = useState("");
  const [topupPaidNotice, setTopupPaidNotice] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [bnpVerifyOpen, setBnpVerifyOpen] = useState(false);
  const [bnpOrderId, setBnpOrderId] = useState("");
  const [bnpVerifyBusy, setBnpVerifyBusy] = useState(false);
  const [bnpVerifyFeedback, setBnpVerifyFeedback] = useState<{ ok: boolean; message: string } | null>(null);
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
        methods?: { qris: boolean; crypto: boolean; binance_pay?: boolean };
        options_by_amount?: Record<string, TopupOptionsSummary>;
      };
      if (signal?.aborted) return;
      if (Array.isArray(data.amounts) && data.amounts.length > 0) setTopupAmounts(data.amounts);
      if (data.options_by_amount) setOptionsByAmount(data.options_by_amount);
      if (data.methods) {
        setTopupMethods(data.methods);
        if (!data.methods.qris) {
          if (data.methods.binance_pay) setSelectedMethod("binance_pay");
          else if (data.methods.crypto) setSelectedMethod("crypto");
        }
      }
      const nextBill = data.bill ?? null;
      const nextBillUnderReview = Boolean(
        nextBill && /manual_review|partial|underpaid|late|unknown|race/i.test(String(nextBill.last_error ?? "")),
      );
      if (refreshCode && nextBill && nextBill.status === "lunas") {
        setBill(null);
        setTopupPaidNotice(true);
        topupIntentRef.current = makeHexIntent();
        refresh();
        toast.success(t("Top up masuk! Saldo Belanja diperbarui.", "Top-up confirmed! Shopping Balance updated."));
      } else if (nextBill && nextBill.status === "pending" && (!nextBill.expired || nextBillUnderReview)) {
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

  const activeAmountOpts = optionsByAmount[String(selectedAmount)];
  const activeCryptoOptions = activeAmountOpts?.crypto_options ?? [];
  const activeBinanceOffer = activeAmountOpts?.binance_pay_offer ?? null;
  const effectiveCryptoNet: TopupCryptoMethod = (() => {
    if (activeCryptoOptions.length === 0) return selectedCryptoNet;
    const picked = activeCryptoOptions.find((c) => c.id === selectedCryptoNet && c.available);
    if (picked) return picked.id;
    const firstAvail = activeCryptoOptions.find((c) => c.available);
    return firstAvail ? firstAvail.id : selectedCryptoNet;
  })();

  const createTopup = async () => {
    if (topupBusy) return;
    setTopupBusy(true);
    setTopupError("");
    setTopupPaidNotice(false);
    try {
      const intent = topupIntentRef.current || makeHexIntent();
      topupIntentRef.current = intent;
      const submitMethod =
        selectedMethod === "qris"
          ? "qris"
          : selectedMethod === "binance_pay"
            ? "binance_pay"
            : activeCryptoOptions.length > 0
              ? effectiveCryptoNet
              : "crypto";
      const res = await fetch("/api/account/wallet/topup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amount: selectedAmount,
          method: submitMethod,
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
      setBnpVerifyOpen(false);
      setBnpOrderId("");
      setBnpVerifyFeedback(null);
      topupIntentRef.current = makeHexIntent();
      toast.success(t("Tagihan top up siap dibayar.", "Top-up invoice created."));
    } catch {
      setTopupError(t("Koneksi gagal. Coba lagi sebentar.", "Connection error. Try again shortly."));
    } finally {
      setTopupBusy(false);
    }
  };

  const verifyBinanceTopupOrderId = async () => {
    if (!bill || bnpVerifyBusy) return;
    const trimmed = bnpOrderId.trim();
    if (!trimmed) {
      setBnpVerifyFeedback({
        ok: false,
        message: t("Masukkan Order ID Binance Pay terlebih dahulu.", "Please enter your Binance Pay Order ID first."),
      });
      return;
    }
    setBnpVerifyBusy(true);
    setBnpVerifyFeedback(null);
    try {
      const res = await fetch("/api/account/wallet/topup", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: bill.code, binance_order_id: trimmed }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string; bill?: TopupBill | null } | null;
      if (res.ok && data?.ok) {
        setBnpVerifyFeedback({ ok: true, message: data.message || t("Pembayaran terverifikasi!", "Payment verified!") });
        setBill(null);
        setTopupPaidNotice(true);
        setBnpVerifyOpen(false);
        setBnpOrderId("");
        topupIntentRef.current = makeHexIntent();
        refresh();
        toast.success(t("Top up masuk! Saldo Belanja diperbarui.", "Top-up confirmed! Shopping Balance updated."));
        return;
      }
      setBnpVerifyFeedback({
        ok: false,
        message: data?.error || data?.message || t("Verifikasi Order ID gagal.", "Order ID verification failed."),
      });
    } catch {
      setBnpVerifyFeedback({
        ok: false,
        message: t("Koneksi gagal saat memverifikasi Order ID.", "Connection error while verifying Order ID."),
      });
    } finally {
      setBnpVerifyBusy(false);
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

  const copyText = async (key: string, value: string, labelId: string, labelEn: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(t(`${labelId} tersalin.`, `${labelEn} copied.`));
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      toast.error(t(`Gagal menyalin ${labelId.toLowerCase()}.`, `Could not copy ${labelEn.toLowerCase()}.`));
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

                    {/manual_review|partial|underpaid|late|unknown|race/i.test(String(bill.last_error ?? "")) ? (
                      <div role="status" aria-live="polite" className="mt-4 flex flex-col items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 p-5 text-center">
                        <p className="text-sm font-semibold text-amber-950">
                          {t("Pembayaran Sedang Diperiksa Admin", "Payment Under Admin Review")}
                        </p>
                        <p className="max-w-sm text-xs text-amber-900/80">
                          {t(
                            "Tagihan top-up ini masuk pemeriksaan manual oleh admin. Jangan transfer ulang atau membuat tagihan baru — hubungi admin dengan kode tagihan di atas jika diperlukan.",
                            "This top-up invoice is under manual review by admin. Do not transfer again or create a new invoice — contact admin with the invoice code above if needed.",
                          )}
                        </p>
                      </div>
                    ) : bill.tx_status === "initializing" ? (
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
                    ) : bill.provider === "binance_pay" ? (
                      <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-white p-4 text-xs">
                        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                          {bill.qr_image_url && (
                            <div className="shrink-0 rounded-xl border border-stone-200 bg-white p-2">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={bill.qr_image_url}
                                alt={t("QR Penerima Binance Pay", "Binance Pay Recipient QR")}
                                width={168}
                                height={168}
                                className="h-[168px] w-[168px] rounded-md object-contain"
                              />
                            </div>
                          )}
                          <div className="min-w-0 flex-1 space-y-2.5 text-left">
                            <p className="font-semibold text-stone-900">
                              Binance Pay · USDT
                            </p>
                            {bill.recipient_id && (
                              <div>
                                <p className="text-[11px] text-stone-500">Binance ID / Pay ID</p>
                                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                                  <code className="font-mono text-sm font-bold text-stone-900">{bill.recipient_id}</code>
                                  <button
                                    type="button"
                                    onClick={() => void copyText("bnp-id", bill.recipient_id!, "Binance ID", "Binance ID")}
                                    className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                                  >
                                    {copiedKey === "bnp-id" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                                    {copiedKey === "bnp-id" ? t("Tersalin", "Copied") : t("Salin ID", "Copy ID")}
                                  </button>
                                </div>
                              </div>
                            )}
                            {bill.pay_amount_text && (
                              <div>
                                <p className="text-[11px] text-stone-500">
                                  {t("Nominal PERSIS (termasuk 4 desimal kode unik)", "EXACT amount (incl. 4-decimal unique code)")}
                                </p>
                                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2">
                                  <code className="font-mono text-sm font-bold text-stone-900">{bill.pay_amount_text} USDT</code>
                                  <button
                                    type="button"
                                    onClick={() => void copyText("bnp-amt", bill.pay_amount_text!, "Nominal USDT", "USDT amount")}
                                    className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                                  >
                                    {copiedKey === "bnp-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                                    {copiedKey === "bnp-amt" ? t("Tersalin", "Copied") : t("Salin nominal", "Copy amount")}
                                  </button>
                                </div>
                              </div>
                            )}
                            <p className="text-[11px] leading-4 text-stone-600">
                              {t(
                                `Kirim tepat dalam USDT tanpa memo — terdeteksi otomatis dalam 20–60 detik. Saldo masuk: ${amount(bill.amount)}.`,
                                `Send exact USDT with no memo — auto-detected in 20–60s. Credited balance: ${amount(bill.amount)}.`,
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="border-t border-stone-200 pt-3">
                          {!bnpVerifyOpen ? (
                            <button
                              type="button"
                              onClick={() => { setBnpVerifyOpen(true); setBnpVerifyFeedback(null); }}
                              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                            >
                              {t("Sudah bayar? Masukkan Order ID", "Already paid? Enter Order ID")}
                            </button>
                          ) : (
                            <div className="space-y-2 rounded-lg border border-stone-200 bg-stone-50 p-3">
                              <label htmlFor="wallet-bnp-order-id" className="block text-[11px] font-medium text-stone-700">
                                {t("Order ID Binance Pay (18 digit di struk transfer)", "Binance Pay Order ID (18 digits on transfer receipt)")}
                              </label>
                              <div className="flex flex-col gap-2 sm:flex-row">
                                <input
                                  id="wallet-bnp-order-id"
                                  value={bnpOrderId}
                                  onChange={(e) => setBnpOrderId(e.target.value)}
                                  placeholder={t("Tempel Order ID dari riwayat Binance Pay…", "Paste Order ID from Binance Pay history…")}
                                  maxLength={64}
                                  autoComplete="off"
                                  spellCheck={false}
                                  className="h-9 flex-1 rounded-lg border border-stone-300 bg-white px-3 font-mono text-xs text-stone-900 placeholder:text-stone-400"
                                />
                                <button
                                  type="button"
                                  disabled={bnpVerifyBusy}
                                  onClick={() => void verifyBinanceTopupOrderId()}
                                  className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-lg cx-primary px-3.5 text-xs font-semibold text-white disabled:opacity-60"
                                >
                                  {bnpVerifyBusy ? t("Memverifikasi…", "Verifying…") : t("Verifikasi Order ID", "Verify Order ID")}
                                </button>
                              </div>
                              {bnpVerifyFeedback && (
                                <p role="alert" className={`text-[11px] ${bnpVerifyFeedback.ok ? "text-emerald-700" : "text-red-700"}`}>
                                  {bnpVerifyFeedback.message}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2 rounded-xl border border-stone-200 bg-white p-3.5 text-xs">
                        <p className="font-medium text-stone-900">
                          {t("Jaringan:", "Network:")} <span>{bill.network_label || (bill.pay_network ? bill.pay_network.toUpperCase() : "BNB Smart Chain")}</span>
                        </p>
                        {bill.pay_amount_text && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                            <code className="font-mono text-xs font-semibold text-stone-900">
                              {bill.pay_amount_text} {String(bill.pay_currency || "USDT").toUpperCase()}
                            </code>
                            <button
                              type="button"
                              onClick={() => void copyText("crypto-amt", bill.pay_amount_text!, "Nominal", "Amount")}
                              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                            >
                              {copiedKey === "crypto-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "crypto-amt" ? t("Tersalin", "Copied") : t("Salin nominal", "Copy amount")}
                            </button>
                          </div>
                        )}
                        {bill.pay_address && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                            <code className="break-all font-mono text-[11px] text-stone-900">{bill.pay_address}</code>
                            <button
                              type="button"
                              onClick={() => void copyText("crypto-addr", bill.pay_address!, "Alamat wallet", "Wallet address")}
                              className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                            >
                              {copiedKey === "crypto-addr" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "crypto-addr" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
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
                    {!/manual_review|partial|underpaid|late|unknown|race/i.test(String(bill.last_error ?? "")) && (
                      <button
                        type="button"
                        disabled={topupBusy || checkingStatus}
                        onClick={() => void cancelTopup()}
                        className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 disabled:opacity-60"
                      >
                        <XCircle size={14} aria-hidden />
                        {t("Batalkan tagihan", "Cancel invoice")}
                      </button>
                    )}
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
                    {!topupMethods.qris && !topupMethods.crypto && !topupMethods.binance_pay ? (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                        {t(
                          "Metode top up web sedang belum aktif di lingkungan ini. Gunakan bot Telegram atau coba lagi nanti.",
                          "Web top-up payment rails are not active in this environment. Use the Telegram bot or try again later.",
                        )}
                      </p>
                    ) : (
                      <div className="space-y-3">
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
                          {(topupMethods.crypto || topupMethods.binance_pay) && (
                            <button
                              type="button"
                              aria-pressed={selectedMethod === "crypto" || selectedMethod === "binance_pay"}
                              onClick={() => {
                                if (selectedMethod === "qris") {
                                  const hasAvailNet = activeCryptoOptions.some((c) => c.available);
                                  setSelectedMethod(topupMethods.crypto && hasAvailNet ? "crypto" : topupMethods.binance_pay ? "binance_pay" : "crypto");
                                  topupIntentRef.current = makeHexIntent();
                                }
                              }}
                              className={`min-h-10 cursor-pointer rounded-lg border px-4 text-[13px] font-medium transition ${
                                selectedMethod === "crypto" || selectedMethod === "binance_pay"
                                  ? "border-stone-900 bg-stone-900 text-white"
                                  : "border-stone-200 bg-stone-50 text-stone-800 hover:bg-stone-100"
                              }`}
                            >
                              {t("Crypto · USDT", "Crypto · USDT")}
                            </button>
                          )}
                        </div>

                        {(selectedMethod === "crypto" || selectedMethod === "binance_pay") && (activeCryptoOptions.length > 0 || topupMethods.binance_pay) && (
                          <div className="space-y-2">
                            {activeCryptoOptions.length > 0 && (
                              <div className="space-y-1.5">
                                <p className="text-[11px] font-medium text-stone-600">{t("Pilih jaringan USDT", "Choose USDT network")}</p>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  {activeCryptoOptions.map((opt) => {
                                    const isSelected = selectedMethod === "crypto" && effectiveCryptoNet === opt.id && opt.available;
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        disabled={!opt.available}
                                        aria-pressed={isSelected}
                                        onClick={() => {
                                          setSelectedMethod("crypto");
                                          setSelectedCryptoNet(opt.id);
                                          topupIntentRef.current = makeHexIntent();
                                        }}
                                        className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition ${
                                          !opt.available
                                            ? "cursor-not-allowed border-stone-200 bg-stone-50 text-stone-400 opacity-70"
                                            : isSelected
                                              ? "cursor-pointer border-stone-900 bg-stone-900 text-white"
                                              : "cursor-pointer border-stone-200 bg-white text-stone-800 hover:border-stone-400"
                                        }`}
                                      >
                                        <span className="font-semibold">USDT · {opt.network_label}</span>
                                        <span className={`shrink-0 font-mono text-[11px] ${isSelected ? "text-amber-300" : "text-stone-500"}`}>
                                          {opt.available && opt.amount_text
                                            ? `US$${opt.amount_text}`
                                            : opt.min_total_text
                                              ? `Min. US$${opt.min_total_text}`
                                              : t("Tidak tersedia", "Unavailable")}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {topupMethods.binance_pay && (
                              <button
                                type="button"
                                aria-pressed={selectedMethod === "binance_pay"}
                                onClick={() => {
                                  setSelectedMethod("binance_pay");
                                  topupIntentRef.current = makeHexIntent();
                                }}
                                className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border px-3 text-left text-xs transition ${
                                  selectedMethod === "binance_pay"
                                    ? "cursor-pointer border-stone-900 bg-stone-900 text-white"
                                    : "cursor-pointer border-stone-200 bg-white text-stone-800 hover:border-stone-400"
                                }`}
                              >
                                <span className="font-semibold">Binance Pay · USDT</span>
                                {activeBinanceOffer && (
                                  <span className={`shrink-0 font-mono text-[11px] ${selectedMethod === "binance_pay" ? "text-amber-300" : "text-stone-500"}`}>
                                    US${activeBinanceOffer.amount_text}
                                  </span>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {topupError && <FieldError id="topup-create-err">{topupError}</FieldError>}

                  {(topupMethods.qris || topupMethods.crypto || topupMethods.binance_pay) && (
                    <button
                      type="button"
                      disabled={topupBusy || (selectedMethod === "crypto" && activeCryptoOptions.length > 0 && !activeCryptoOptions.some((c) => c.available))}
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
                        {entry.note ? (
                          <p className="mt-0.5 break-words text-xs text-stone-600">{entry.note}</p>
                        ) : null}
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
