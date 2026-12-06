"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRightLeft, Landmark } from "lucide-react";
import { useConsoleWallet } from "./useConsoleWallet";
import { useConsoleProfile } from "./useConsoleProfile";
import { useConsolePreferences } from "./ConsolePreferences";
import { WalletCard } from "./WalletCard";
import { AffiliateWithdrawSheet } from "./AffiliateWithdrawSheet";
import { FieldError, Panel, SectionLoadingBar, Segmented, Sheet, Skeleton, SkeletonRows } from "./ui";
import { useOptionalToast } from "@/components/ui/Toast";
import { walletActivityLabel, walletAmount } from "@/lib/i18n/wallet";
import { formatWibDateTime } from "@/lib/console/orders";
import type { WalletLedgerEntry, WalletView } from "@/lib/wallet/link";

type PocketFilter = "all" | "shopping" | "affiliate";

const PAGE_LIMIT = 20;

function makeIdempotencyKey(prefix: string): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${raw.slice(0, 24)}`;
}

export function BuyerWalletPanel({ botUrl: _botUrl }: { botUrl?: string | null } = {}) {
  void _botUrl;
  const { wallet, failed, refresh, setWallet } = useConsoleWallet();
  const { profile } = useConsoleProfile();
  const { t, locale } = useConsolePreferences();
  const toast = useOptionalToast();
  const amount = (value: number) => walletAmount(value, locale);

  // --- Ledger filter + pagination ---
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
    if (!wallet) return;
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
  }, [wallet, pocket, loadLedger]);

  // --- Affiliate → Bank withdraw sheet ---
  const [withdrawOpen, setWithdrawOpen] = useState(false);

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

  const visibleEntries = entries ?? wallet?.history ?? [];
  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <div className="min-w-0 space-y-5">
      <h1 className="font-display text-[28px] font-semibold tracking-tight text-stone-900 sm:text-[30px]">
        {t("Saldo & Mutasi", "Wallet & Activity")}
      </h1>

      {!wallet ? (
        failed ? (
          <Panel>
            <p role="status">{t("Saldo belum bisa dimuat.", "Could not load your balance.")}</p>
            <button type="button" className="min-h-11 cursor-pointer underline" onClick={refresh}>
              {t("Coba lagi", "Try again")}
            </button>
          </Panel>
        ) : (
          <div role="status" aria-live="polite" className="space-y-5">
            <span className="sr-only">{t("Memuat saldo…", "Loading balance…")}</span>
            <div className="grid min-w-0 gap-5 md:grid-cols-2" aria-hidden="true">
              <div className="cx-panel flex h-[236px] flex-col justify-between p-6">
                <div className="space-y-2.5">
                  <Skeleton className="h-3.5 w-24 rounded-md" />
                  <Skeleton className="h-8 w-44 rounded-lg" />
                  <Skeleton className="h-3.5 w-60 max-w-full rounded-md" />
                </div>
                <Skeleton className="h-10 w-32 rounded-[10px]" />
              </div>
              <div className="cx-panel flex h-[236px] flex-col justify-between p-6">
                <div className="space-y-2.5">
                  <Skeleton className="h-3.5 w-28 rounded-md" />
                  <Skeleton className="h-8 w-40 rounded-lg" />
                  <Skeleton className="h-3.5 w-64 max-w-full rounded-md" />
                </div>
                <div className="flex gap-2">
                  <Skeleton className="h-10 w-36 rounded-[10px]" />
                  <Skeleton className="h-10 w-32 rounded-[10px]" />
                </div>
              </div>
            </div>
            <div className="cx-panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4 sm:px-6">
                <Skeleton className="h-4 w-32 rounded-md" />
                <Skeleton className="h-8 w-44 rounded-lg" />
              </div>
              <SkeletonRows rows={4} />
            </div>
          </div>
        )
      ) : (
        <div className="cx-fade-in space-y-5">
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
              <Link
                href="/akun/topup"
                className="inline-flex min-h-10 items-center justify-center rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700"
              >
                {t("Top Up Saldo", "Top Up Balance")}
              </Link>
            </WalletCard>

            <WalletCard
              bronze
              title={t("Saldo Affiliate", "Affiliate Balance")}
              amount={amount(wallet.affiliate)}
              description={t(
                "Dicatat terpisah dari Saldo Belanja. Pindahkan ke Saldo Belanja (min. Rp1.000) atau tarik ke rekening bank (min. Rp50.000).",
                "Recorded separately from Shopping Balance. Transfer to Shopping Balance (min. Rp1,000) or withdraw to bank (min. Rp50,000).",
              )}
            >
              <div className="flex flex-wrap gap-2">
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
                    className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-semibold text-stone-900 transition hover:bg-stone-100"
                  >
                    <ArrowRightLeft size={14} aria-hidden />
                    {t("Pindah ke Saldo Belanja", "Transfer to Shopping")}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setWithdrawOpen(true)}
                  className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-semibold text-stone-900 transition hover:bg-stone-100"
                >
                  <Landmark size={14} aria-hidden />
                  {t("Tarik ke Rekening", "Withdraw to Bank")}
                </button>
              </div>
            </WalletCard>
          </div>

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

            <div className="mt-3">
              <SectionLoadingBar active={loadingMore} />
            </div>

            {visibleEntries.length === 0 ? (
              <p className="mt-4 text-sm text-stone-600">{t("Belum ada transaksi.", "No transactions yet.")}</p>
            ) : (
              <ul className={`mt-3 divide-y divide-stone-200 transition-opacity duration-150 ${loadingMore ? "opacity-60" : "opacity-100"}`}>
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
        </div>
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
                onChange={(e) => {
                  setTransferPin(e.target.value.replace(/\D/g, ""));
                  setTransferError("");
                }}
                className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
              />
            </div>
          )}
          {transferError && <FieldError id="transfer-err">{transferError}</FieldError>}
        </div>
      </Sheet>
      <AffiliateWithdrawSheet
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        affiliateBalance={wallet?.affiliate ?? 0}
        onSubmitted={({ wallet: nextWallet }) => {
          if (nextWallet) setWallet(nextWallet);
          else refresh();
        }}
      />
    </div>
  );
}
