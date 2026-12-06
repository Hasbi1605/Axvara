"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  ExternalLink,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { Collapse } from "@/components/ui/Collapse";
import { useOptionalToast } from "@/components/ui/Toast";
import { Badge, FieldError, GhostLink, Panel, Sheet, type BadgeTone } from "./ui";
import { useConsoleWallet } from "./useConsoleWallet";
import { useConsoleProfile } from "./useConsoleProfile";
import { useConsolePreferences } from "./ConsolePreferences";
import { walletAmount } from "@/lib/i18n/wallet";
import { formatWibDateTime } from "@/lib/console/orders";
import { isValidWaNumber } from "@/lib/order-contact";
import {
  isAvailableGateway,
  parsePayOptions,
  payCopy,
  reconcileSelection,
  usdFor,
  type BinancePayOption,
  type CryptoOption,
  type GatewayOption,
  type PayOption,
  type QrisOption,
} from "@/lib/payment-ui";
import { gatewayShortName, methodLogo, methodMonogram } from "@/lib/payments/method-logos";
import { parseExpiry } from "@/lib/expiry";
import type { RecentWalletTopup, RecentWalletTopupStatus, TopupBill } from "@/lib/wallet/topups";
import styles from "./topup.module.css";

type AccordionGroupKey = "va" | "ewallet" | "other" | "crypto";

const DEFAULT_PRESETS = [10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000];
const DEFAULT_LIMITS = { min: 10_000, max: 10_000_000, step: 1_000 };
const EWALLET_FIRST = ["shopeepay", "dana", "gopay", "ovo"];
const GATEWAY_CHIP_LIMIT = 4;

function makeHexIntent(): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").toLowerCase()
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.replace(/[^a-f0-9]/g, "");
  return raw.padEnd(16, "0").slice(0, 16);
}

function formatGroupedDigits(value: number, locale: "id" | "en"): string {
  return value.toLocaleString(locale === "en" ? "en-US" : "id-ID");
}

function parseDigitsAmount(raw: string): number {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return 0;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : 0;
}

function formatCountdown(expiresAtMs: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function formatClockWib(expiresAtMs: number, locale: "id" | "en"): string {
  try {
    return `${new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(expiresAtMs))} WIB`;
  } catch {
    return "";
  }
}

function isBillUnderReview(bill: TopupBill | null): boolean {
  return Boolean(bill && /manual_review|partial|underpaid|late|unknown|race/i.test(String(bill.last_error ?? "")));
}

function historyStatusMeta(status: RecentWalletTopupStatus, en: boolean): { label: string; tone: BadgeTone } {
  switch (status) {
    case "lunas":
      return { label: en ? "Completed" : "Berhasil", tone: "success" };
    case "manual_review":
      return { label: en ? "Admin review" : "Diperiksa admin", tone: "warning" };
    case "pending":
      return { label: en ? "Awaiting payment" : "Menunggu bayar", tone: "gold" };
    case "dibatalkan":
      return { label: en ? "Cancelled" : "Dibatalkan", tone: "neutral" };
    case "kadaluarsa":
    default:
      return { label: en ? "Expired" : "Kedaluwarsa", tone: "neutral" };
  }
}

function billMethodLabel(bill: TopupBill): string {
  if (bill.provider === "sekalipay_gateway" || bill.method === "gateway") {
    return bill.gateway_label || bill.gateway_channel || "Virtual Account / E-Wallet";
  }
  if (bill.provider === "binance_pay") return "Binance Pay · USDT";
  if (bill.method === "crypto") {
    return `USDT · ${bill.network_label || (bill.pay_network ? bill.pay_network.toUpperCase() : "BNB Smart Chain")}`;
  }
  return "QRIS (Instan · IDR)";
}

function selectedOptionLabel(opt: PayOption | null): string {
  if (!opt) return "";
  if (opt.kind === "qris") return "QRIS · Instan IDR";
  if (opt.kind === "gateway") return opt.label;
  if (opt.kind === "binance_pay") return "Binance Pay · USDT";
  return opt.sublabel ? `${opt.label} · ${opt.sublabel}` : opt.label;
}

function GatewayBrandLogo({ option, shortName }: { option: GatewayOption; shortName: string }) {
  const logo = methodLogo(option);
  if (logo) {
    return (
      <span className={styles.bankTile} aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo.src} alt="" style={logo.darken ? { filter: "brightness(0)" } : undefined} draggable={false} />
      </span>
    );
  }
  return (
    <span className={styles.bankMonogram} aria-hidden>
      {methodMonogram(shortName)}
    </span>
  );
}

export function BuyerTopupPanel() {
  const { wallet, failed, refresh } = useConsoleWallet();
  const { profile } = useConsoleProfile();
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const en = locale === "en";
  const copy = useMemo(() => payCopy(locale), [locale]);
  const amountText = useCallback((value: number) => walletAmount(value, locale), [locale]);

  const receiptRef = useRef<HTMLElement>(null);
  const topupIntentRef = useRef<string>(makeHexIntent());
  const topupCheckControllerRef = useRef<AbortController | null>(null);
  const quoteControllerRef = useRef<AbortController | null>(null);
  const selectedLabelRef = useRef<string | null>(null);

  // --- Amount & limits state ---
  const [presets, setPresets] = useState<number[]>(DEFAULT_PRESETS);
  const [limits, setLimits] = useState(DEFAULT_LIMITS);
  const [rawAmount, setRawAmount] = useState<string>(() => formatGroupedDigits(50_000, locale));
  const parsedAmount = useMemo(() => parseDigitsAmount(rawAmount), [rawAmount]);
  const amountValidation = useMemo(() => {
    if (parsedAmount === 0) {
      return { valid: false, reason: "empty" as const };
    }
    if (parsedAmount < limits.min) {
      return { valid: false, reason: "below_min" as const };
    }
    if (parsedAmount > limits.max) {
      return { valid: false, reason: "above_max" as const };
    }
    if (parsedAmount % limits.step !== 0) {
      return { valid: false, reason: "step" as const };
    }
    return { valid: true, reason: null };
  }, [parsedAmount, limits]);

  // --- Server payment catalog, active bill, recent history ---
  const [bill, setBill] = useState<TopupBill | null>(null);
  const [recentTopups, setRecentTopups] = useState<RecentWalletTopup[]>([]);
  const [options, setOptions] = useState<PayOption[]>([]);
  const [quotedAmount, setQuotedAmount] = useState<number>(50_000);
  const [initialLoading, setInitialLoading] = useState<boolean>(true);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(false);
  const [checkingStatus, setCheckingStatus] = useState<boolean>(false);

  // --- Method selection & accordion state ---
  const [selectedId, setSelectedId] = useState<string | null>("qris");
  const [openGroup, setOpenGroup] = useState<AccordionGroupKey | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [gatewayPhone, setGatewayPhone] = useState<string>("");

  // --- Action & modal state ---
  const [busy, setBusy] = useState<boolean>(false);
  const [consentBusy, setConsentBusy] = useState<boolean>(false);
  const [topupError, setTopupError] = useState<string>("");
  const [topupPaidNotice, setTopupPaidNotice] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [bnpVerifyOpen, setBnpVerifyOpen] = useState<boolean>(false);
  const [bnpOrderId, setBnpOrderId] = useState<string>("");
  const [bnpVerifyBusy, setBnpVerifyBusy] = useState<boolean>(false);
  const [bnpVerifyFeedback, setBnpVerifyFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState<boolean>(false);
  const [historyDetail, setHistoryDetail] = useState<RecentWalletTopup | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!bill) setCancelConfirmOpen(false);
  }, [bill]);

  // Re-format amount input when locale switches (id "." vs en ",").
  useEffect(() => {
    setRawAmount((prev) => {
      const n = parseDigitsAmount(prev);
      return n > 0 ? formatGroupedDigits(n, locale) : "";
    });
  }, [locale]);

  const applyCatalogResponse = useCallback(
    (rawMethods: unknown, serverQuoteAmount?: number) => {
      const parsed = parsePayOptions(rawMethods);
      setOptions(parsed);
      if (typeof serverQuoteAmount === "number" && Number.isSafeInteger(serverQuoteAmount)) {
        setQuotedAmount(serverQuoteAmount);
      }
      setSelectedId((prev) => {
        const res = reconcileSelection(parsed, prev, selectedLabelRef.current);
        if (res.notice) {
          if (res.notice.kind === "fallback") {
            setSelectionNotice(
              res.notice.unavailable
                ? copy.unavailableForTotalNotice(res.notice.fromLabel)
                : copy.fallbackNotice(res.notice.fromLabel),
            );
          } else {
            setSelectionNotice(copy.clearedNotice);
          }
        }
        return res.selectedId;
      });
    },
    [copy],
  );

  const loadTopupState = useCallback(
    async (opts?: { refreshCode?: string; quoteAmount?: number; silent?: boolean; signal?: AbortSignal; isQuoteOnly?: boolean }) => {
      const isStatusRefresh = Boolean(opts?.refreshCode);
      if (!opts?.silent) {
        if (isStatusRefresh) setCheckingStatus(true);
        else if (opts?.isQuoteOnly) setQuoteLoading(true);
        else setInitialLoading(true);
        if (!opts?.isQuoteOnly) setTopupError("");
      }

      const ownController = opts?.signal ? null : new AbortController();
      if (ownController) {
        if (opts?.isQuoteOnly) {
          quoteControllerRef.current?.abort();
          quoteControllerRef.current = ownController;
        } else {
          topupCheckControllerRef.current?.abort();
          topupCheckControllerRef.current = ownController;
        }
      }
      const signal = opts?.signal ?? ownController?.signal;

      try {
        const qs = new URLSearchParams();
        if (opts?.refreshCode) qs.set("refresh", opts.refreshCode);
        if (typeof opts?.quoteAmount === "number") qs.set("amount", String(opts.quoteAmount));
        const url = qs.toString() ? `/api/account/wallet/topup?${qs.toString()}` : "/api/account/wallet/topup";
        const res = await fetch(url, { cache: "no-store", credentials: "same-origin", signal });
        if (signal?.aborted) return;
        if (!res.ok) {
          if (!opts?.silent && isStatusRefresh) {
            setTopupError(
              t(
                "Gagal memeriksa status pembayaran. Coba lagi sebentar.",
                "Could not check payment status. Try again shortly.",
              ),
            );
          }
          return;
        }
        const data = (await res.json()) as {
          bill?: TopupBill | null;
          recent_topups?: RecentWalletTopup[];
          presets?: number[];
          amounts?: number[];
          limits?: { min: number; max: number; step: number };
          quote_amount?: number;
          payment_methods?: unknown;
        };
        if (signal?.aborted) return;

        if (Array.isArray(data.presets) && data.presets.length > 0) setPresets(data.presets);
        else if (Array.isArray(data.amounts) && data.amounts.length > 0) setPresets(data.amounts);
        if (data.limits && Number.isSafeInteger(data.limits.min) && Number.isSafeInteger(data.limits.max)) {
          setLimits(data.limits);
        }
        if (Array.isArray(data.recent_topups)) {
          setRecentTopups(data.recent_topups);
        }
        if (Array.isArray(data.payment_methods)) {
          applyCatalogResponse(data.payment_methods, data.quote_amount ?? opts?.quoteAmount);
        }

        if (!opts?.isQuoteOnly) {
          const nextBill = data.bill ?? null;
          const underReview = isBillUnderReview(nextBill);
          if (opts?.refreshCode && nextBill && nextBill.status === "lunas") {
            setBill(null);
            setTopupPaidNotice(true);
            topupIntentRef.current = makeHexIntent();
            refresh();
            toast.success(t("Top up masuk! Saldo Belanja diperbarui.", "Top-up confirmed! Shopping Balance updated."));
          } else if (nextBill && nextBill.status === "pending" && (!nextBill.expired || underReview)) {
            setBill(nextBill);
            setRawAmount(formatGroupedDigits(nextBill.amount, locale));
          } else {
            setBill(null);
          }
        }
      } catch {
        if (!signal?.aborted && !opts?.silent && isStatusRefresh) {
          setTopupError(t("Koneksi terganggu saat memeriksa status.", "Connection error while checking status."));
        }
      } finally {
        if (!signal?.aborted && !opts?.silent) {
          if (isStatusRefresh) setCheckingStatus(false);
          else if (opts?.isQuoteOnly) setQuoteLoading(false);
          else setInitialLoading(false);
        }
      }
    },
    [applyCatalogResponse, locale, refresh, t, toast],
  );

  // Initial fetch
  useEffect(() => {
    const controller = new AbortController();
    void loadTopupState({ signal: controller.signal });
    return () => {
      controller.abort();
      topupCheckControllerRef.current?.abort();
      quoteControllerRef.current?.abort();
    };
  }, [loadTopupState]);

  // Debounced server quote refresh whenever user enters/picks a different valid amount (no pending bill)
  useEffect(() => {
    if (initialLoading || bill || !amountValidation.valid) return;
    if (parsedAmount === quotedAmount) return;
    const timer = window.setTimeout(() => {
      void loadTopupState({ quoteAmount: parsedAmount, isQuoteOnly: true });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [initialLoading, bill, amountValidation.valid, parsedAmount, quotedAmount, loadTopupState]);

  // Countdown tick + auto-poll while bill is pending
  const billExpiresAtMs = useMemo(() => (bill ? parseExpiry(bill.expires_at) : null), [bill]);
  useEffect(() => {
    if (!bill || bill.status !== "pending" || bill.expired) return;
    setNowMs(Date.now());
    const tick = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(tick);
  }, [bill]);

  useEffect(() => {
    if (!bill || bill.status !== "pending" || bill.expired) return;
    const intervalMs = bill.tx_status === "initializing" ? 4_000 : 10_000;
    let activeController: AbortController | null = null;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      activeController?.abort();
      activeController = new AbortController();
      void loadTopupState({ refreshCode: bill.code, silent: true, signal: activeController.signal });
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      activeController?.abort();
    };
  }, [bill, loadTopupState]);

  // Partition options exactly like storefront PaymentMethodPicker
  const qrisOption = useMemo<QrisOption | null>(
    () => options.find((o): o is QrisOption => o.kind === "qris" && o.available) ?? null,
    [options],
  );

  const groupedOptions = useMemo(() => {
    const ordered = <T extends PayOption>(list: T[]): T[] => [
      ...list.filter((o) => o.available),
      ...list.filter((o) => !o.available),
    ];
    const gateways = options.filter((o): o is GatewayOption => o.kind === "gateway");
    const ewalletRank = (o: GatewayOption) => {
      const idx = EWALLET_FIRST.indexOf(o.label.trim().toLowerCase());
      return idx === -1 ? EWALLET_FIRST.length : idx;
    };
    const va = ordered(gateways.filter((g) => g.group === "va"));
    const ewallet = gateways
      .filter((g) => g.group === "ewallet")
      .sort((a, b) => ewalletRank(a) - ewalletRank(b));
    const other = ordered(gateways.filter((g) => g.group === "other"));
    const cryptos = ordered(options.filter((o): o is CryptoOption => o.kind === "crypto"));
    const binancePays = options.filter((o): o is BinancePayOption => o.kind === "binance_pay" && o.available);
    return { va, ewallet, other, cryptos, binancePays };
  }, [options]);

  const selectedOption = useMemo(
    () => (selectedId ? options.find((o) => o.id === selectedId) ?? null : null),
    [options, selectedId],
  );
  useEffect(() => {
    if (selectedOption) selectedLabelRef.current = selectedOption.label;
  }, [selectedOption]);

  const isLocked = Boolean(bill && bill.status === "pending" && (!bill.expired || isBillUnderReview(bill)));
  const hasStoredPhone = Boolean(profile?.wa && isValidWaNumber(profile.wa));
  const needsPhoneInput = !isLocked && selectedOption?.kind === "gateway" && !hasStoredPhone;

  const selectMethod = (id: string) => {
    setSelectedId(id);
    setSelectionNotice(null);
    setTopupError("");
    topupIntentRef.current = makeHexIntent();
    if (id === "qris") {
      setOpenGroup(null);
    }
  };

  const toggleGroup = (key: AccordionGroupKey) => {
    if (isLocked) return;
    setOpenGroup((prev) => (prev === key ? null : key));
  };

  const createTopup = async () => {
    if (busy || !amountValidation.valid || !selectedOption || !selectedOption.available) return;
    if (needsPhoneInput && !isValidWaNumber(gatewayPhone)) {
      setTopupError(
        t(
          "Masukkan nomor HP / WhatsApp yang valid (contoh 0812…) untuk pembayaran VA atau E-Wallet.",
          "Enter a valid mobile / WhatsApp number (e.g. 0812…) to pay via VA or E-Wallet.",
        ),
      );
      return;
    }
    setBusy(true);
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
          amount: parsedAmount,
          method: selectedOption.id,
          intent,
          idempotencyKey: `topup_${intent}`,
          ...(needsPhoneInput ? { phone: gatewayPhone.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        bill?: TopupBill;
        recent_topups?: RecentWalletTopup[];
        error?: string;
        error_code?: string;
      } | null;
      if (!res.ok || !data?.bill) {
        setTopupError(data?.error || t("Gagal membuat tagihan top up.", "Could not create top-up invoice."));
        if (data?.error_code === "payment_method_unavailable") {
          topupIntentRef.current = makeHexIntent();
          void loadTopupState({ quoteAmount: parsedAmount, isQuoteOnly: true });
        }
        return;
      }
      setBill(data.bill);
      if (Array.isArray(data.recent_topups)) setRecentTopups(data.recent_topups);
      setBnpVerifyOpen(false);
      setBnpOrderId("");
      setBnpVerifyFeedback(null);
      topupIntentRef.current = makeHexIntent();
      toast.success(t("Tagihan top up siap dibayar.", "Top-up invoice created."));
      if (typeof window !== "undefined" && window.innerWidth <= 1024) {
        receiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch {
      setTopupError(t("Koneksi gagal. Coba lagi sebentar.", "Connection error. Try again shortly."));
    } finally {
      setBusy(false);
    }
  };

  const approveGatewayFee = async () => {
    if (!bill || consentBusy || !bill.payable_amount) return;
    setConsentBusy(true);
    setTopupError("");
    try {
      const res = await fetch("/api/account/wallet/topup", {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "confirm_gateway_fee",
          code: bill.code,
          expected_final_total: bill.payable_amount,
        }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; bill?: TopupBill | null; error?: string } | null;
      if (res.ok && data?.ok && data.bill) {
        setBill(data.bill);
        toast.success(t("Total akhir disetujui. Silakan lanjutkan pembayaran.", "Final total approved. Continue to payment."));
        return;
      }
      if (data?.bill) setBill(data.bill);
      setTopupError(data?.error || t("Persetujuan biaya tidak tersedia. Coba periksa status.", "Fee approval unavailable. Check status and retry."));
    } catch {
      setTopupError(t("Koneksi gagal saat menyetujui total.", "Connection error while approving total."));
    } finally {
      setConsentBusy(false);
    }
  };

  const verifyBinanceOrderId = async () => {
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
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
        bill?: TopupBill | null;
        recent_topups?: RecentWalletTopup[];
      } | null;
      if (res.ok && data?.ok) {
        setBnpVerifyFeedback({ ok: true, message: data.message || t("Pembayaran terverifikasi!", "Payment verified!") });
        setBill(null);
        if (Array.isArray(data.recent_topups)) setRecentTopups(data.recent_topups);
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
    if (!bill || busy) return;
    setBusy(true);
    setTopupError("");
    try {
      const res = await fetch("/api/account/wallet/topup", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: bill.code }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        recent_topups?: RecentWalletTopup[];
      } | null;
      if (!res.ok) {
        setCancelConfirmOpen(false);
        setTopupError(data?.error || t("Tagihan tidak bisa dibatalkan.", "Invoice could not be cancelled."));
        return;
      }
      setCancelConfirmOpen(false);
      setBill(null);
      if (Array.isArray(data?.recent_topups)) setRecentTopups(data.recent_topups);
      topupIntentRef.current = makeHexIntent();
      toast.info(t("Tagihan top up dibatalkan.", "Top-up invoice cancelled."));
    } finally {
      setBusy(false);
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

  // Derived summary display numbers (server-quoted only, never client-calculated fees/FX)
  const underReview = isBillUnderReview(bill);
  const currentBalance = wallet?.shopping ?? 0;
  const effectiveDepositAmount = bill ? bill.amount : amountValidation.valid ? parsedAmount : null;
  const quoteFresh = !bill && amountValidation.valid && parsedAmount === quotedAmount;

  const summaryHeadline = (() => {
    if (bill) {
      if (bill.method === "qris" || bill.method === "gateway" || bill.provider === "sekalipay_gateway") {
        return amountText(bill.payable_amount ?? bill.amount);
      }
      if (bill.pay_amount_text) {
        return `${bill.pay_amount_text} ${String(bill.pay_currency || "USDT").toUpperCase()}`;
      }
      return amountText(bill.amount);
    }
    if (!amountValidation.valid) return "—";
    if (!selectedOption) return amountText(parsedAmount);
    if (!quoteFresh && selectedOption.kind !== "qris") return "…";
    if (selectedOption.kind === "gateway" && isAvailableGateway(selectedOption)) {
      return amountText(selectedOption.totalIdr);
    }
    if (selectedOption.kind === "crypto" || selectedOption.kind === "binance_pay") {
      return usdFor(selectedOption.usdText, locale);
    }
    return amountText(parsedAmount);
  })();

  const summaryTotalLabel = (() => {
    if (bill) {
      if (bill.method === "qris" && bill.payable_amount && bill.payable_amount !== bill.amount) {
        return t("Total transfer (termasuk kode unik)", "Total transfer (incl. unique code)");
      }
      return t("Total bayar", "Total payable");
    }
    if (selectedOption?.kind === "gateway") return t("Estimasi total bayar", "Estimated total payable");
    if (selectedOption?.kind === "crypto" || selectedOption?.kind === "binance_pay") {
      return t("Total bayar (USDT)", "Total payable (USDT)");
    }
    return t("Total bayar", "Total payable");
  })();

  const serviceFeeLabel = (() => {
    if (bill) {
      if (bill.provider === "sekalipay_gateway") {
        if (bill.gateway_fee != null) return bill.gateway_fee > 0 ? amountText(bill.gateway_fee) : t("Gratis", "Free");
        if (bill.gateway_estimated_fee != null) return amountText(bill.gateway_estimated_fee);
        return "—";
      }
      if (bill.method === "qris") return t("Gratis", "Free");
      return t("Termasuk di total USDT", "Included in USDT total");
    }
    if (!selectedOption) return "—";
    if (selectedOption.kind === "qris") return t("Gratis", "Free");
    if (!quoteFresh) return "…";
    if (selectedOption.kind === "gateway" && isAvailableGateway(selectedOption)) {
      return selectedOption.feeIdr > 0 ? amountText(selectedOption.feeIdr) : t("Gratis", "Free");
    }
    return t("Termasuk di total US$", "Included in US$ total");
  })();

  const canCreateInvoice =
    !isLocked &&
    !busy &&
    !initialLoading &&
    !quoteLoading &&
    amountValidation.valid &&
    parsedAmount === quotedAmount &&
    Boolean(selectedOption && selectedOption.available);

  const ctaLabel = (() => {
    if (busy) return t("Membuat tagihan…", "Creating invoice…");
    if (!amountValidation.valid) return t("Masukkan nominal valid", "Enter a valid amount");
    if (!selectedOption || !selectedOption.available) return t("Pilih metode pembayaran", "Choose a payment method");
    if (quoteLoading || parsedAmount !== quotedAmount) return t("Memperbarui biaya…", "Updating fees…");
    if (selectedOption.kind === "gateway" && isAvailableGateway(selectedOption)) {
      return t(`Buat tagihan · ${amountText(selectedOption.totalIdr)}`, `Create invoice · ${amountText(selectedOption.totalIdr)}`);
    }
    if (selectedOption.kind === "crypto" || selectedOption.kind === "binance_pay") {
      return t(`Buat tagihan · ${usdFor(selectedOption.usdText, locale)}`, `Create invoice · ${usdFor(selectedOption.usdText, locale)}`);
    }
    return t(`Buat tagihan ${amountText(parsedAmount)}`, `Create ${amountText(parsedAmount)} invoice`);
  })();

  // Accordion helper for Gateway groups (VA / E-Wallet / Other)
  const renderGatewayGroup = (key: "va" | "ewallet" | "other", title: string, items: GatewayOption[]) => {
    if (items.length === 0) return null;
    const isOpen = openGroup === key;
    const panelId = `topup-group-${key}`;
    const selectedInGroup = items.find((o) => o.id === selectedId) ?? null;
    const cheapestFee = items
      .filter(isAvailableGateway)
      .reduce<number | null>((min, o) => (min === null || o.feeIdr < min ? o.feeIdr : min), null);
    const caption =
      cheapestFee === null
        ? copy.gatewayCaptionNone
        : cheapestFee > 0
          ? copy.gatewayCaptionFrom(cheapestFee)
          : copy.gatewayCaptionFree;
    const preview = items.slice(0, GATEWAY_CHIP_LIMIT);

    return (
      <div key={key} className={styles.groupCard} data-open={isOpen} data-has-selected={Boolean(selectedInGroup)}>
        <button
          type="button"
          className={styles.groupButton}
          disabled={isLocked}
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={() => toggleGroup(key)}
        >
          <span className={styles.groupButtonTop}>
            <span className="min-w-0">
              <span className={styles.groupTitle}>{title}</span>
              <span className={`${styles.groupCaption}${cheapestFee === null ? ` ${styles.groupCaptionWarn}` : ""}`}>
                {caption}
              </span>
            </span>
            <ChevronDown size={16} aria-hidden className={styles.chevron} />
          </span>

          <span className={styles.stack} aria-hidden="true">
            {preview.map((opt) => {
              const logo = methodLogo(opt);
              const short = gatewayShortName(opt.label, key);
              return (
                <span key={opt.id}>
                  {logo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logo.src} alt="" style={logo.darken ? { filter: "brightness(0)" } : undefined} />
                  ) : (
                    <em className="not-italic text-[9px] font-bold text-stone-600">{methodMonogram(short)}</em>
                  )}
                </span>
              );
            })}
            {items.length > GATEWAY_CHIP_LIMIT && <small>+{items.length - GATEWAY_CHIP_LIMIT}</small>}
          </span>

          {!isOpen && selectedInGroup && (
            <span className={styles.selectedHint}>
              {t("Dipilih:", "Selected:")} {gatewayShortName(selectedInGroup.label, key)}
              {isAvailableGateway(selectedInGroup) ? ` · ${amountText(selectedInGroup.totalIdr)}` : ""}
            </span>
          )}
        </button>

        <Collapse open={isOpen} id={panelId}>
          <div className={styles.groupContent} role="radiogroup" aria-label={title}>
            {items.map((opt) => {
              const available = isAvailableGateway(opt);
              const selected = selectedId === opt.id;
              const short = gatewayShortName(opt.label, key);
              const limitMsg =
                opt.unavailableReason === "above_max" && opt.limits?.max != null
                  ? copy.gatewayRowMax(opt.limits.max)
                  : opt.limits
                    ? copy.gatewayRowMin(opt.limits.min)
                    : copy.unavailable;
              return (
                <label
                  key={opt.id}
                  className={styles.optionRow}
                  data-selected={selected}
                  data-unavailable={!available}
                  aria-disabled={!available || undefined}
                >
                  <input
                    type="radio"
                    name="topup-pay-method"
                    value={opt.id}
                    checked={selected}
                    disabled={isLocked || !available}
                    onChange={() => {
                      if (available && !isLocked) selectMethod(opt.id);
                    }}
                    className={styles.srOnly}
                  />
                  <GatewayBrandLogo option={opt} shortName={short} />
                  <span className={styles.optionName}>{short}</span>
                  {available ? (
                    <span className={styles.optionRight}>
                      <span className={styles.optionMeta}>{copy.gatewayRowFee(opt.feeIdr)}</span>
                      <span className={styles.radioDot} data-checked={selected} aria-hidden />
                    </span>
                  ) : (
                    <span className={styles.optionMetaStrong}>{limitMsg}</span>
                  )}
                </label>
              );
            })}
          </div>
        </Collapse>
      </div>
    );
  };

  // Crypto accordion (USDT 4 networks + Binance Pay unified inside Crypto)
  const renderCryptoGroup = () => {
    const { cryptos, binancePays } = groupedOptions;
    if (cryptos.length === 0 && binancePays.length === 0) return null;
    const isOpen = openGroup === "crypto";
    const panelId = "topup-group-crypto";
    const selectedCrypto = cryptos.find((c) => c.id === selectedId) ?? null;
    const selectedBinance = binancePays.find((b) => b.id === selectedId) ?? null;
    const selectedInCrypto = selectedCrypto ?? selectedBinance;

    const cheapestUsd = [...binancePays, ...cryptos]
      .filter((o) => o.available && Boolean(o.usdText))
      .reduce<string | null>((min, o) => (min === null || Number(o.usdText) < Number(min) ? o.usdText : min), null);

    const caption = cheapestUsd
      ? t(`Mulai ${usdFor(cheapestUsd, locale)}`, `From ${usdFor(cheapestUsd, locale)}`)
      : t("Belum tersedia untuk nominal ini", "Not available for this amount");

    const firstUsdtLogo = cryptos[0] ? methodLogo(cryptos[0])?.src ?? "/payments/coins/usdtbsc.svg" : null;

    return (
      <div className={styles.groupCard} data-open={isOpen} data-has-selected={Boolean(selectedInCrypto)}>
        <button
          type="button"
          className={styles.groupButton}
          disabled={isLocked}
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={() => toggleGroup("crypto")}
        >
          <span className={styles.groupButtonTop}>
            <span className="min-w-0">
              <span className={styles.groupTitle}>Crypto</span>
              <span className={`${styles.groupCaption}${!cheapestUsd ? ` ${styles.groupCaptionWarn}` : ""}`}>
                {caption}
              </span>
            </span>
            <ChevronDown size={16} aria-hidden className={styles.chevron} />
          </span>

          <span className={styles.stack} data-crypto="true" aria-hidden="true">
            {firstUsdtLogo && (
              <span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={firstUsdtLogo} alt="" />
              </span>
            )}
            {binancePays.length > 0 && (
              <span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/payments/binance-pay.svg" alt="" />
              </span>
            )}
          </span>

          {!isOpen && selectedInCrypto && (
            <span className={styles.selectedHint}>
              {t("Dipilih:", "Selected:")} {selectedOptionLabel(selectedInCrypto)} ·{" "}
              {usdFor(selectedInCrypto.usdText, locale)}
            </span>
          )}
        </button>

        <Collapse open={isOpen} id={panelId}>
          <div className={styles.groupContent} role="radiogroup" aria-label="Crypto">
            {cryptos.length > 0 && (
              <>
                <div className={styles.cryptoGroupLabel}>
                  <span>USDT · {copy.cryptoNetworks(cryptos.length)}</span>
                </div>
                {cryptos.map((opt) => {
                  const selected = selectedId === opt.id;
                  const unavailable = !opt.available;
                  const logo = methodLogo(opt);
                  return (
                    <label
                      key={opt.id}
                      className={styles.cryptoRow}
                      data-selected={selected}
                      data-unavailable={unavailable}
                      aria-disabled={unavailable || undefined}
                    >
                      <input
                        type="radio"
                        name="topup-pay-method"
                        value={opt.id}
                        checked={selected}
                        disabled={isLocked || unavailable}
                        onChange={() => {
                          if (!unavailable && !isLocked) selectMethod(opt.id);
                        }}
                        className={styles.srOnly}
                      />
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={logo ? logo.src : "/payments/coins/usdtbsc.svg"}
                        alt=""
                        width={24}
                        height={24}
                        className={styles.coinLogo}
                        draggable={false}
                      />
                      <span className={styles.optionName}>
                        USDT
                        <span className={styles.optionSub}>{opt.sublabel || opt.network.toUpperCase()}</span>
                      </span>
                      {unavailable ? (
                        <span className={styles.optionMetaStrong}>
                          {opt.minTotalText ? copy.cryptoMin(opt.minTotalText) : copy.unavailable}
                        </span>
                      ) : (
                        <span className={styles.optionRight}>
                          <span className={styles.optionMeta}>{usdFor(opt.usdText, locale)}</span>
                          <span className={styles.radioDot} data-checked={selected} aria-hidden />
                        </span>
                      )}
                    </label>
                  );
                })}
              </>
            )}

            {cryptos.length > 0 && binancePays.length > 0 && <div className={styles.cryptoDivider} />}

            {binancePays.map((opt) => {
              const selected = selectedId === opt.id;
              return (
                <label key={opt.id} className={styles.cryptoRow} data-selected={selected} data-unavailable={false}>
                  <input
                    type="radio"
                    name="topup-pay-method"
                    value={opt.id}
                    checked={selected}
                    disabled={isLocked}
                    onChange={() => {
                      if (!isLocked) selectMethod(opt.id);
                    }}
                    className={styles.srOnly}
                  />
                  <span className={styles.coinLogoPlate} aria-hidden>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/payments/binance-pay.svg" alt="" draggable={false} />
                  </span>
                  <span className={styles.optionName}>
                    Binance Pay
                    <span className={styles.optionSub}>USDT</span>
                  </span>
                  <span className={styles.optionRight}>
                    <span className={styles.optionMeta}>{usdFor(opt.usdText, locale)}</span>
                    <span className={styles.radioDot} data-checked={selected} aria-hidden />
                  </span>
                </label>
              );
            })}
          </div>
        </Collapse>
      </div>
    );
  };

  const hasAnyMethod =
    Boolean(qrisOption) ||
    groupedOptions.va.length > 0 ||
    groupedOptions.ewallet.length > 0 ||
    groupedOptions.other.length > 0 ||
    groupedOptions.cryptos.length > 0 ||
    groupedOptions.binancePays.length > 0;

  const gatewayPayUrl = bill?.gateway_checkout_url || bill?.direct_url || null;

  return (
    <div className={styles.page}>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          {t("Top Up Saldo", "Top Up Balance")}
        </h1>
        <GhostLink href="/akun/saldo">
          {t("Lihat mutasi", "View activity")} <ArrowRight size={14} aria-hidden />
        </GhostLink>
      </header>

      {failed && wallet && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"
        >
          <span>
            {t(
              "Saldo belum bisa diperbarui saat ini. Menampilkan data terakhir.",
              "Could not refresh balance right now. Showing last loaded data.",
            )}
          </span>
          <button type="button" onClick={refresh} className="cursor-pointer font-semibold underline">
            {t("Coba lagi", "Try again")}
          </button>
        </div>
      )}

      {!wallet && !initialLoading && failed ? (
        <div className="mt-5">
          <Panel>
            <p role="status">{t("Saldo belum bisa dimuat.", "Could not load your balance.")}</p>
            <button type="button" className="min-h-11 underline" onClick={refresh}>
              {t("Coba lagi", "Try again")}
            </button>
          </Panel>
        </div>
      ) : (
        <div className={styles.layout}>
          {/* Left column: amount + payment methods */}
          <div className={styles.main}>
            <section className={styles.section} aria-labelledby="topup-amount-title">
              <div className={styles.sectionHeader}>
                <h2 id="topup-amount-title">{t("Nominal top up", "Top-up amount")}</h2>
                {isLocked && (
                  <Badge tone="gold">{t("Tagihan aktif", "Active invoice")}</Badge>
                )}
              </div>

              <label className={styles.srOnly} htmlFor="topup-amount-input">
                {t("Nominal top up (Rupiah)", "Top-up amount (IDR)")}
              </label>
              <div className={styles.inputWrap} data-invalid={!amountValidation.valid && rawAmount !== ""}>
                <span aria-hidden>Rp</span>
                <input
                  id="topup-amount-input"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="50.000"
                  value={rawAmount}
                  disabled={isLocked}
                  aria-invalid={!amountValidation.valid && rawAmount !== ""}
                  aria-describedby="topup-amount-hint"
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 9);
                    const n = digits ? Number(digits) : 0;
                    setRawAmount(n > 0 ? formatGroupedDigits(n, locale) : "");
                    setTopupError("");
                    setTopupPaidNotice(false);
                    topupIntentRef.current = makeHexIntent();
                  }}
                />
              </div>

              <p
                id="topup-amount-hint"
                className={!amountValidation.valid && rawAmount !== "" ? styles.errorText : styles.hint}
                role={!amountValidation.valid && rawAmount !== "" ? "alert" : undefined}
              >
                {!amountValidation.valid && rawAmount !== ""
                  ? amountValidation.reason === "below_min"
                    ? t(
                        `Minimal top up ${amountText(limits.min)}.`,
                        `Minimum top-up is ${amountText(limits.min)}.`,
                      )
                    : amountValidation.reason === "above_max"
                      ? t(
                          `Maksimal top up ${amountText(limits.max)}.`,
                          `Maximum top-up is ${amountText(limits.max)}.`,
                        )
                      : t(
                          `Gunakan kelipatan ${amountText(limits.step)}.`,
                          `Use multiples of ${amountText(limits.step)}.`,
                        )
                  : t(
                      `Nominal ${amountText(limits.min)}–${amountText(limits.max)} (kelipatan ${amountText(limits.step)}).`,
                      `Amount ${amountText(limits.min)}–${amountText(limits.max)} (multiples of ${amountText(limits.step)}).`,
                    )}
              </p>

              <div className={styles.presets} role="group" aria-label={t("Nominal cepat", "Quick amounts")}>
                {presets.map((amt) => {
                  const active = parsedAmount === amt;
                  return (
                    <button
                      key={amt}
                      type="button"
                      disabled={isLocked}
                      aria-pressed={active}
                      onClick={() => {
                        setRawAmount(formatGroupedDigits(amt, locale));
                        setTopupError("");
                        setTopupPaidNotice(false);
                        topupIntentRef.current = makeHexIntent();
                      }}
                    >
                      {amountText(amt)}
                    </button>
                  );
                })}
              </div>
            </section>

            <section className={styles.section} aria-labelledby="topup-method-title">
              <div className={styles.sectionHeader}>
                <h2 id="topup-method-title">{t("Metode pembayaran", "Payment method")}</h2>
                {quoteLoading && (
                  <span className={styles.updatingTag} role="status">
                    <RefreshCw size={12} className="animate-spin motion-reduce:animate-none" aria-hidden />
                    {t("Memperbarui biaya…", "Updating fees…")}
                  </span>
                )}
              </div>

              {initialLoading ? (
                <p role="status" className="mt-4 text-sm text-stone-600">
                  {t("Memuat metode pembayaran…", "Loading payment methods…")}
                </p>
              ) : !hasAnyMethod ? (
                <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  {t(
                    "Metode top up web sedang belum aktif. Coba lagi sebentar atau hubungi admin.",
                    "Web top-up payment rails are currently unavailable. Try again shortly or contact support.",
                  )}
                </p>
              ) : (
                <fieldset className={styles.methods} disabled={isLocked}>
                  <legend className={styles.srOnly}>{t("Pilih metode pembayaran", "Choose payment method")}</legend>

                  {/* 1. QRIS directly selectable at top */}
                  {qrisOption && (
                    <label
                      className={styles.qrisCard}
                      data-selected={selectedId === "qris"}
                      data-disabled={isLocked}
                    >
                      <input
                        type="radio"
                        name="topup-pay-method"
                        value="qris"
                        checked={selectedId === "qris"}
                        disabled={isLocked}
                        onChange={() => {
                          if (!isLocked) selectMethod("qris");
                        }}
                        className={styles.srOnly}
                      />
                      <span className={styles.logoPlate} aria-hidden>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/brand/qris.svg" alt="" style={{ filter: "brightness(0)" }} draggable={false} />
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-stone-900">QRIS</span>
                          <Badge tone="success">{t("Instan", "Instant")}</Badge>
                        </span>
                        <span className="mt-0.5 block text-xs text-stone-600">
                          {t("Semua e-wallet & m-banking · Tanpa biaya admin", "All e-wallets & mobile banking · Zero fee")}
                        </span>
                      </span>
                      <span className={styles.radioDot} data-checked={selectedId === "qris"} aria-hidden />
                    </label>
                  )}

                  {/* 2. Virtual Account Accordion */}
                  {renderGatewayGroup("va", copy.groupVa, groupedOptions.va)}

                  {/* 3. E-Wallet Accordion */}
                  {renderGatewayGroup("ewallet", copy.groupEwallet, groupedOptions.ewallet)}

                  {/* 4. Other Gateway Accordion (if any) */}
                  {renderGatewayGroup("other", copy.groupOther, groupedOptions.other)}

                  {/* 5. Crypto Accordion (USDT 4 networks + Binance Pay unified) */}
                  {renderCryptoGroup()}
                </fieldset>
              )}

              {selectionNotice && !isLocked && (
                <p role="status" className="mt-3 text-xs text-stone-600">
                  {selectionNotice}
                </p>
              )}

              {/* Conditional mobile/WhatsApp input only when user selects VA/E-Wallet and profile lacks a phone */}
              <Collapse open={needsPhoneInput} id="topup-gateway-phone">
                <div className={styles.phoneBox}>
                  <label htmlFor="topup-phone-input" className="mb-1.5 block text-xs font-semibold text-stone-900">
                    {t("Nomor HP / WhatsApp", "Mobile / WhatsApp number")}
                  </label>
                  <input
                    id="topup-phone-input"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="081234567890"
                    value={gatewayPhone}
                    onChange={(e) => {
                      setGatewayPhone(e.target.value);
                      setTopupError("");
                    }}
                    className={styles.phoneInput}
                  />
                  <p className={styles.hint}>
                    {t(
                      "Diperlukan penyedia pembayaran untuk menerbitkan tagihan Virtual Account & E-Wallet.",
                      "Required by the payment provider to issue Virtual Account & E-Wallet invoices.",
                    )}
                  </p>
                </div>
              </Collapse>
            </section>
          </div>

          {/* Right column: sticky summary / active invoice */}
          <aside ref={receiptRef} className={styles.receipt} aria-labelledby="topup-summary-title">
            <div className={styles.receiptTop}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="topup-summary-title">
                  {bill ? t("Invoice top up", "Top-up invoice") : t("Ringkasan top up", "Top-up summary")}
                </h2>
                {bill && (
                  <Badge tone={underReview ? "warning" : "gold"}>
                    {underReview
                      ? t("Diperiksa admin", "Admin review")
                      : t("Menunggu bayar", "Awaiting payment")}
                  </Badge>
                )}
              </div>
              {bill && (
                <p className="mt-1 font-mono text-xs text-stone-500">{bill.code}</p>
              )}
            </div>

            <div className={styles.receiptBody}>
              {topupPaidNotice && !bill && (
                <div role="status" className={styles.successBox}>
                  {t(
                    "Pembayaran diterima dan Saldo Belanja sudah ditambahkan.",
                    "Payment confirmed and added to your Shopping Balance.",
                  )}
                </div>
              )}

              {bill && !underReview && billExpiresAtMs && (
                <p className={styles.countdown}>
                  <Clock3 size={14} aria-hidden />
                  {t("Berlaku", "Expires in")}{" "}
                  <span className="cx-num">{formatCountdown(billExpiresAtMs, nowMs)}</span> ·{" "}
                  {t("sebelum", "before")} {formatClockWib(billExpiresAtMs, locale)}
                </p>
              )}

              <div className={styles.total}>
                <span>{summaryTotalLabel}</span>
                <strong>{summaryHeadline}</strong>
                <small>
                  {bill
                    ? billMethodLabel(bill)
                    : selectedOption
                      ? selectedOptionLabel(selectedOption)
                      : t("Pilih nominal dan metode", "Choose an amount and method")}
                </small>
              </div>

              {/* Active invoice payment instruction box */}
              {bill && (
                <div className={styles.invoiceBox}>
                  {underReview ? (
                    <div role="status" aria-live="polite" className={styles.warnBox}>
                      <p className="font-semibold">
                        {t("Pembayaran Sedang Diperiksa Admin", "Payment Under Admin Review")}
                      </p>
                      <p className="mt-1">
                        {t(
                          "Tagihan ini masuk pemeriksaan manual admin. Jangan transfer ulang atau membuat tagihan baru — hubungi admin dengan kode invoice di atas jika diperlukan.",
                          "This invoice is under manual review. Do not transfer again or create a new invoice — contact support with the invoice code above if needed.",
                        )}
                      </p>
                    </div>
                  ) : bill.tx_status === "initializing" ? (
                    <div role="status" aria-live="polite" className="flex flex-col items-center gap-2 py-3 text-center">
                      <RefreshCw size={20} className="animate-spin text-amber-800 motion-reduce:animate-none" aria-hidden />
                      <p className="text-sm font-semibold text-stone-900">
                        {t("Menyiapkan tagihan pembayaran…", "Preparing payment invoice…")}
                      </p>
                      <p className="text-xs text-stone-600">
                        {t(
                          "Halaman ini memeriksa otomatis setiap beberapa detik. Jangan bayar sebelum instruksi muncul.",
                          "This page checks automatically every few seconds. Do not pay before instructions appear.",
                        )}
                      </p>
                    </div>
                  ) : bill.method === "qris" ? (
                    <div className="flex flex-col items-center gap-2.5 text-center">
                      <div className={styles.qrPlate}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/payments/qris/${encodeURIComponent(bill.code)}/image`}
                          alt={t("Kode QRIS Top Up", "Top-up QRIS Code")}
                          width={208}
                          height={208}
                          className="h-[208px] w-[208px] rounded object-contain"
                        />
                      </div>
                      <p className="text-xs text-stone-600">
                        {bill.payable_amount && bill.payable_amount !== bill.amount
                          ? t(
                              `Bayar tepat ${amountText(bill.payable_amount)} (termasuk kode unik). Saldo masuk ${amountText(bill.amount)}.`,
                              `Pay exactly ${amountText(bill.payable_amount)} (incl. unique code). Credited ${amountText(bill.amount)}.`,
                            )
                          : t(
                              "Scan QRIS dengan aplikasi e-wallet atau mobile banking Anda.",
                              "Scan this QRIS code using your e-wallet or mobile banking app.",
                            )}
                      </p>
                    </div>
                  ) : bill.provider === "sekalipay_gateway" ? (
                    bill.fee_consent_required ? (
                      <div className="space-y-2.5 text-xs">
                        <div className={styles.warnBox}>
                          <p className="font-semibold">
                            {t("Konfirmasi total pembayaran akhir", "Approve final payment total")}
                          </p>
                          <p className="mt-1">
                            {t(
                              `Biaya final ${bill.gateway_label || "metode ini"} adalah ${amountText(bill.gateway_fee ?? 0)}, sehingga total akhir menjadi ${amountText(bill.payable_amount ?? bill.amount)}.`,
                              `The final ${bill.gateway_label || "payment"} fee is ${amountText(bill.gateway_fee ?? 0)}, bringing the total to ${amountText(bill.payable_amount ?? bill.amount)}.`,
                            )}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={consentBusy}
                          onClick={() => void approveGatewayFee()}
                          className={styles.primary}
                          style={{ marginTop: 4 }}
                        >
                          {consentBusy
                            ? t("Menyetujui…", "Approving…")
                            : t(
                                `Setujui ${amountText(bill.payable_amount ?? bill.amount)} & lanjut bayar`,
                                `Approve ${amountText(bill.payable_amount ?? bill.amount)} & pay`,
                              )}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3 text-xs">
                        {(() => {
                          const gwLogo = methodLogo({
                            id: bill.payment_method || `sekalipay_gateway:${bill.gateway_channel || ""}`,
                            kind: "gateway",
                            label: bill.gateway_label || bill.gateway_channel || "",
                            sublabel: null,
                            available: true,
                            feeIdr: bill.gateway_fee ?? 0,
                            totalIdr: bill.payable_amount ?? bill.amount,
                            subtotalIdr: bill.amount,
                            group: "other",
                            limits: null,
                            unavailableReason: null,
                            shortfall: null,
                          });
                          return (
                            <div className="flex items-center gap-2.5">
                              {gwLogo && (
                                <span className={styles.bankTile} aria-hidden>
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={gwLogo.src} alt="" style={gwLogo.darken ? { filter: "brightness(0)" } : undefined} />
                                </span>
                              )}
                              <span className="font-semibold text-stone-900">
                                {bill.gateway_label || bill.gateway_channel || "Gateway"}
                              </span>
                            </div>
                          );
                        })()}
                        {bill.gateway_virtual_account && (
                          <div>
                            <p className="mb-1 text-[11px] text-stone-500">
                              {t("Nomor Virtual Account", "Virtual Account number")}
                            </p>
                            <div className={styles.copyField}>
                              <code>{bill.gateway_virtual_account}</code>
                              <button
                                type="button"
                                className={styles.copyBtn}
                                onClick={() =>
                                  void copyText("gw-va", bill.gateway_virtual_account!, "Nomor VA", "VA number")
                                }
                              >
                                {copiedKey === "gw-va" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                                {copiedKey === "gw-va" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                              </button>
                            </div>
                          </div>
                        )}
                        {gatewayPayUrl && (
                          <a
                            href={gatewayPayUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.primary}
                            style={{ marginTop: 2 }}
                          >
                            {t(
                              `Bayar via ${bill.gateway_label || "Gateway"}`,
                              `Pay via ${bill.gateway_label || "Gateway"}`,
                            )}
                            <ExternalLink size={14} aria-hidden />
                          </a>
                        )}
                        <p className="text-[11px] leading-relaxed text-stone-600">
                          {t(
                            "Status pembayaran diperbarui otomatis setelah transaksi berhasil.",
                            "Payment status updates automatically once completed.",
                          )}
                        </p>
                      </div>
                    )
                  ) : bill.provider === "binance_pay" ? (
                    <div className="space-y-3 text-xs">
                      {bill.qr_image_url && (
                        <div className="flex justify-center">
                          <div className={styles.qrPlate}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={bill.qr_image_url}
                              alt={t("QR Penerima Binance Pay", "Binance Pay Recipient QR")}
                              width={168}
                              height={168}
                              className="h-[168px] w-[168px] rounded object-contain"
                            />
                          </div>
                        </div>
                      )}
                      {bill.recipient_id && (
                        <div>
                          <p className="mb-1 text-[11px] text-stone-500">Binance ID / Pay ID</p>
                          <div className={styles.copyField}>
                            <code>{bill.recipient_id}</code>
                            <button
                              type="button"
                              className={styles.copyBtn}
                              onClick={() => void copyText("bnp-id", bill.recipient_id!, "Binance ID", "Binance ID")}
                            >
                              {copiedKey === "bnp-id" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "bnp-id" ? t("Tersalin", "Copied") : t("Salin ID", "Copy ID")}
                            </button>
                          </div>
                        </div>
                      )}
                      {bill.pay_amount_text && (
                        <div>
                          <p className="mb-1 text-[11px] text-stone-500">
                            {t("Nominal PERSIS (4 desimal)", "EXACT amount (4 decimals)")}
                          </p>
                          <div className={styles.copyField}>
                            <code>{bill.pay_amount_text} USDT</code>
                            <button
                              type="button"
                              className={styles.copyBtn}
                              onClick={() => void copyText("bnp-amt", bill.pay_amount_text!, "Nominal USDT", "USDT amount")}
                            >
                              {copiedKey === "bnp-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "bnp-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                            </button>
                          </div>
                        </div>
                      )}
                      <p className="text-[11px] leading-relaxed text-stone-600">
                        {t(
                          "Kirim tepat dalam USDT tanpa memo — terdeteksi otomatis dalam 20–60 detik.",
                          "Send exact USDT with no memo — auto-detected within 20–60 seconds.",
                        )}
                      </p>

                      <div className="border-t border-stone-200 pt-2.5">
                        {!bnpVerifyOpen ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBnpVerifyOpen(true);
                              setBnpVerifyFeedback(null);
                            }}
                            className="inline-flex min-h-9 w-full cursor-pointer items-center justify-center rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-800 hover:bg-stone-100"
                          >
                            {t("Sudah bayar? Masukkan Order ID", "Already paid? Enter Order ID")}
                          </button>
                        ) : (
                          <div className="space-y-2">
                            <label htmlFor="wallet-bnp-order-id" className="block text-[11px] font-medium text-stone-700">
                              {t("Order ID Binance Pay (18 digit)", "Binance Pay Order ID (18 digits)")}
                            </label>
                            <input
                              id="wallet-bnp-order-id"
                              value={bnpOrderId}
                              onChange={(e) => setBnpOrderId(e.target.value)}
                              placeholder={t("Tempel Order ID dari riwayat Binance Pay…", "Paste Order ID from Binance Pay history…")}
                              maxLength={64}
                              autoComplete="off"
                              spellCheck={false}
                              className="h-9 w-full rounded-lg border border-stone-300 bg-white px-3 font-mono text-xs text-stone-900 placeholder:text-stone-400"
                            />
                            <button
                              type="button"
                              disabled={bnpVerifyBusy}
                              onClick={() => void verifyBinanceOrderId()}
                              className="inline-flex h-9 w-full cursor-pointer items-center justify-center rounded-lg cx-primary px-3 text-xs font-semibold text-white disabled:opacity-60"
                            >
                              {bnpVerifyBusy ? t("Memverifikasi…", "Verifying…") : t("Verifikasi Order ID", "Verify Order ID")}
                            </button>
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
                    <div className="space-y-2.5 text-xs">
                      <p className="font-semibold text-stone-900">
                        {t("Jaringan:", "Network:")}{" "}
                        <span>{bill.network_label || (bill.pay_network ? bill.pay_network.toUpperCase() : "BNB Smart Chain")}</span>
                      </p>
                      {bill.pay_amount_text && (
                        <div>
                          <p className="mb-1 text-[11px] text-stone-500">{t("Kirim tepat", "Send exact amount")}</p>
                          <div className={styles.copyField}>
                            <code>
                              {bill.pay_amount_text} {String(bill.pay_currency || "USDT").toUpperCase()}
                            </code>
                            <button
                              type="button"
                              className={styles.copyBtn}
                              onClick={() => void copyText("crypto-amt", bill.pay_amount_text!, "Nominal", "Amount")}
                            >
                              {copiedKey === "crypto-amt" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "crypto-amt" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                            </button>
                          </div>
                        </div>
                      )}
                      {bill.pay_address && (
                        <div>
                          <p className="mb-1 text-[11px] text-stone-500">{t("Alamat deposit", "Deposit address")}</p>
                          <div className={styles.copyField}>
                            <code>{bill.pay_address}</code>
                            <button
                              type="button"
                              className={styles.copyBtn}
                              onClick={() => void copyText("crypto-addr", bill.pay_address!, "Alamat wallet", "Wallet address")}
                            >
                              {copiedKey === "crypto-addr" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                              {copiedKey === "crypto-addr" ? t("Tersalin", "Copied") : t("Salin", "Copy")}
                            </button>
                          </div>
                        </div>
                      )}
                      <div className={styles.warnBox}>
                        <div className="flex items-start gap-2">
                          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
                          <span>
                            {t(
                              `Hanya kirim USDT melalui jaringan ${bill.network_label || bill.pay_network || "terpilih"}. Jaringan lain dapat menyebabkan dana hilang.`,
                              `Only send USDT on the ${bill.network_label || bill.pay_network || "selected"} network. Sending via another network may result in permanent loss.`,
                            )}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Summary breakdown rows */}
              <dl className={styles.details}>
                <div>
                  <dt>{t("Saldo saat ini", "Current balance")}</dt>
                  <dd>{wallet ? amountText(currentBalance) : "—"}</dd>
                </div>
                <div>
                  <dt>{t("Saldo masuk", "Balance credited")}</dt>
                  <dd>{effectiveDepositAmount != null ? amountText(effectiveDepositAmount) : "—"}</dd>
                </div>
                <div>
                  <dt>{t("Biaya layanan", "Service fee")}</dt>
                  <dd>{serviceFeeLabel}</dd>
                </div>
                {bill?.method === "qris" && bill.payable_amount && bill.payable_amount !== bill.amount && (
                  <div>
                    <dt>{t("Kode unik QRIS", "QRIS unique code")}</dt>
                    <dd>+{amountText(bill.payable_amount - bill.amount)}</dd>
                  </div>
                )}
                <div className={styles.detailsDivider}>
                  <dt>{t("Saldo setelah top up", "Balance after top-up")}</dt>
                  <dd>
                    {wallet && effectiveDepositAmount != null
                      ? amountText(currentBalance + effectiveDepositAmount)
                      : "—"}
                  </dd>
                </div>
              </dl>

              {topupError && <FieldError id="topup-err">{topupError}</FieldError>}

              {bill ? (
                <>
                  <button
                    type="button"
                    disabled={busy || checkingStatus}
                    onClick={() => void loadTopupState({ refreshCode: bill.code })}
                    className={styles.primary}
                  >
                    <RefreshCw size={14} className={checkingStatus ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden />
                    {checkingStatus
                      ? t("Memeriksa status…", "Checking status…")
                      : t("Cek status pembayaran", "Check payment status")}
                  </button>
                  {!underReview && (
                    <button
                      type="button"
                      disabled={busy || checkingStatus}
                      onClick={() => setCancelConfirmOpen(true)}
                      className={styles.dangerBtn}
                    >
                      <XCircle size={14} aria-hidden />
                      {t("Batalkan tagihan", "Cancel invoice")}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={!canCreateInvoice}
                    onClick={() => void createTopup()}
                    className={styles.primary}
                  >
                    {ctaLabel}
                  </button>
                  <p className={styles.disclaimer}>
                    {t(
                      "Saldo bertambah otomatis setelah pembayaran terkonfirmasi dan hanya dapat digunakan untuk belanja di ekosistem AXVARA.",
                      "Balance credits automatically once payment confirms and is usable across the AXVARA storefront.",
                    )}
                  </p>
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Bottom section: Recent Top-Up History (completed, pending, cancelled, expired) */}
      <section aria-labelledby="topup-history-title" className="cx-panel mt-5 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 sm:px-6">
          <h2 id="topup-history-title" className="text-base font-semibold tracking-tight text-stone-900">
            {t("Riwayat top up", "Top-up history")}
          </h2>
          {recentTopups.length > 0 && (
            <span className="text-xs text-stone-500">
              {t(`${recentTopups.length} transaksi terakhir`, `Last ${recentTopups.length} transactions`)}
            </span>
          )}
        </div>

        {recentTopups.length === 0 ? (
          <div className="border-t border-stone-200 px-5 py-8 text-sm text-stone-600 sm:px-6">
            {t("Belum ada riwayat top up.", "No top-up history yet.")}
          </div>
        ) : (
          <>
            {/* Mobile list */}
            <ul className="divide-y divide-stone-200 border-t border-stone-200 md:hidden">
              {recentTopups.map((item) => {
                const st = historyStatusMeta(item.status, en);
                const isActiveBill = Boolean(bill && bill.code === item.code);
                return (
                  <li key={item.code}>
                    <button
                      type="button"
                      onClick={() => {
                        if (isActiveBill) {
                          receiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                        } else {
                          setHistoryDetail(item);
                        }
                      }}
                      className="cx-mobile-order transition hover:bg-stone-50"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="font-medium text-stone-900">{item.method_label}</span>
                        <span className="cx-num font-semibold text-stone-900">
                          {item.status === "lunas" ? "+" : ""}
                          {amountText(item.amount)}
                        </span>
                      </span>
                      <span className="font-mono text-[11.5px] text-stone-500">{item.code}</span>
                      <span className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <Badge tone={st.tone}>{st.label}</Badge>
                        <span className="text-xs text-stone-500">{formatWibDateTime(item.created_at, locale)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto border-t border-stone-200 md:block">
              <table className="w-full min-w-[640px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-stone-200 text-[11px] uppercase tracking-[0.07em] text-stone-500">
                    <th scope="col" className="px-6 py-3 font-medium">
                      {t("Invoice / Tanggal", "Invoice / Date")}
                    </th>
                    <th scope="col" className="px-3 py-3 font-medium">
                      {t("Metode", "Method")}
                    </th>
                    <th scope="col" className="px-3 py-3 text-right font-medium">
                      {t("Nominal", "Amount")}
                    </th>
                    <th scope="col" className="px-3 py-3 font-medium">
                      Status
                    </th>
                    <th scope="col" className="px-6 py-3 text-right font-medium">
                      {t("Aksi", "Action")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {recentTopups.map((item) => {
                    const st = historyStatusMeta(item.status, en);
                    const isActiveBill = Boolean(bill && bill.code === item.code);
                    return (
                      <tr key={item.code} className="transition hover:bg-stone-50">
                        <td className="px-6 py-3.5">
                          <span className="block font-mono text-xs font-medium text-stone-900">{item.code}</span>
                          <span className="mt-0.5 block text-xs text-stone-500">
                            {formatWibDateTime(item.created_at, locale)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 font-medium text-stone-800">{item.method_label}</td>
                        <td className="cx-num whitespace-nowrap px-3 py-3.5 text-right font-semibold text-stone-900">
                          <span className={item.status === "lunas" ? "text-emerald-700" : undefined}>
                            {item.status === "lunas" ? "+" : ""}
                            {amountText(item.amount)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3.5">
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-6 py-3.5 text-right">
                          {isActiveBill ? (
                            <button
                              type="button"
                              onClick={() => receiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                              className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2.5 text-[13px] font-medium text-teal-800 transition hover:bg-stone-100 hover:text-stone-900"
                            >
                              {t("Lihat tagihan", "View invoice")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setHistoryDetail(item)}
                              aria-label={`${t("Rincian top up", "Top-up details")} ${item.code}`}
                              className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2.5 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 hover:text-stone-900"
                            >
                              Detail
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <Sheet
        open={cancelConfirmOpen && bill !== null}
        onClose={() => {
          if (!busy) setCancelConfirmOpen(false);
        }}
        title={t("Batalkan tagihan top up?", "Cancel top-up invoice?")}
        desc={bill ? `${bill.code} · ${billMethodLabel(bill)}` : undefined}
        footer={
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => setCancelConfirmOpen(false)}
              className="cx-order-secondary cursor-pointer"
            >
              {t("Kembali", "Back")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void cancelTopup()}
              className={styles.cancelConfirmBtn}
            >
              {busy ? t("Membatalkan…", "Cancelling…") : t("Ya, batalkan tagihan", "Yes, cancel invoice")}
            </button>
          </>
        }
      >
        {bill && (
          <div className="space-y-3 text-[13px] leading-relaxed text-stone-600">
            <p>
              {t(
                `Tagihan top up sebesar ${amountText(bill.amount)} akan dibatalkan dan saldo tidak berubah.`,
                `This ${amountText(bill.amount)} top-up invoice will be cancelled and your balance will remain unchanged.`,
              )}
            </p>
            <div className={styles.warnBox}>
              {t(
                "Pastikan Anda belum melakukan pembayaran untuk tagihan ini. Bila dana sudah terlanjur dikirim, jangan batalkan — tunggu konfirmasi otomatis atau hubungi admin dengan kode invoice di atas.",
                "Make sure you have not paid this invoice yet. If funds were already sent, do not cancel — wait for automatic confirmation or contact support with the invoice code above.",
              )}
            </div>
          </div>
        )}
      </Sheet>

      <Sheet
        open={historyDetail !== null}
        onClose={() => setHistoryDetail(null)}
        title={t("Rincian top up", "Top-up details")}
        desc={historyDetail ? historyDetail.method_label : undefined}
        footer={
          <button type="button" onClick={() => setHistoryDetail(null)} className="cx-order-secondary cursor-pointer">
            {t("Tutup", "Close")}
          </button>
        }
      >
        {historyDetail && (
          <div className="cx-receipt">
            <div className="cx-receipt-amount">
              <span className="text-xs text-stone-600">{t("Nominal saldo", "Credit amount")}</span>
              <strong className="cx-num font-display text-[28px] font-semibold tracking-tight text-stone-900">
                {historyDetail.status === "lunas" ? "+" : ""}
                {amountText(historyDetail.amount)}
              </strong>
              <Badge tone={historyStatusMeta(historyDetail.status, en).tone}>
                {historyStatusMeta(historyDetail.status, en).label}
              </Badge>
            </div>
            <dl className="cx-receipt-rows">
              <div>
                <dt>{t("Metode", "Method")}</dt>
                <dd>{historyDetail.method_label}</dd>
              </div>
              {historyDetail.method === "crypto" && historyDetail.pay_amount_text ? (
                <div>
                  <dt>{t("Total bayar", "Total paid")}</dt>
                  <dd className="font-mono">
                    {historyDetail.pay_amount_text} {String(historyDetail.pay_currency || "USDT").toUpperCase()}
                  </dd>
                </div>
              ) : historyDetail.payable_amount != null ? (
                <div>
                  <dt>{t("Total bayar", "Total paid")}</dt>
                  <dd>{amountText(historyDetail.payable_amount)}</dd>
                </div>
              ) : null}
              <div>
                <dt>{t("Dibuat", "Created")}</dt>
                <dd>{formatWibDateTime(historyDetail.created_at, locale)}</dd>
              </div>
              {historyDetail.paid_at && (
                <div>
                  <dt>{t("Dikonfirmasi", "Confirmed")}</dt>
                  <dd>{formatWibDateTime(historyDetail.paid_at, locale)}</dd>
                </div>
              )}
              <div>
                <dt>Invoice</dt>
                <dd className="font-mono text-xs">{historyDetail.code}</dd>
              </div>
            </dl>
          </div>
        )}
      </Sheet>
    </div>
  );
}
