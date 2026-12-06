"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowRightLeft, ArrowUpRight, Check, Copy, Landmark, Link2, Wallet } from "lucide-react";
import { CxIcon } from "@/components/console/CxIcon";
import styles from "@/components/console/AffiliateHero.module.css";
import { walletActivityLabel, walletAmount } from "@/lib/i18n/wallet";
import { formatWibDateTime } from "@/lib/console/orders";
import { Badge, FieldError, Panel, Sheet, Skeleton, SkeletonRows } from "@/components/console/ui";
import { AffiliateWithdrawSheet, withdrawalStatusMeta } from "@/components/console/AffiliateWithdrawSheet";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useConsoleWallet } from "@/components/console/useConsoleWallet";
import { useConsoleProfile } from "@/components/console/useConsoleProfile";
import { useOptionalToast } from "@/components/ui/Toast";
import type { WalletLedgerEntry, WalletView } from "@/lib/wallet/link";
import { maskPayoutAccountNumber } from "@/lib/wallet/payout-banks";
import type { WalletWithdrawalRecord } from "@/lib/wallet/withdrawals";

type AffiliateResponse = {
  ok: boolean;
  referralCode: string;
  referralLink: string;
  affiliateBalance: number;
  totalEarned?: number;
  referredCount: number;
  referrals: Array<{
    id: string;
    name: string;
    emailMasked: string;
    joinedAt: string;
  }>;
  history: WalletLedgerEntry[];
};

function makeTransferKey(): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  return `afftrf_${raw.slice(0, 24)}`;
}

function initialsOf(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0] ?? "")
      .join("")
      .toUpperCase() || "AX"
  );
}

export default function ConsoleAffiliatePage() {
  const { t, locale } = useConsolePreferences();
  const { wallet, refresh: refreshWallet, setWallet } = useConsoleWallet();
  const { profile } = useConsoleProfile();
  const toast = useOptionalToast();

  const [data, setData] = useState<AffiliateResponse | null>(null);
  const [withdrawals, setWithdrawals] = useState<WalletWithdrawalRecord[]>([]);
  const [hasActiveWithdrawal, setHasActiveWithdrawal] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState<"link" | "code" | null>(null);

  // Affiliate → Shopping transfer sheet
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferAmount, setTransferAmount] = useState("");
  const [transferPin, setTransferPin] = useState("");
  const [transferError, setTransferError] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const transferKeyRef = useRef<string>("");
  const transferInFlightRef = useRef(false);

  const loadAffiliate = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [affRes, wdRes] = await Promise.all([
        fetch("/api/account/affiliate", {
          cache: "no-store",
          credentials: "same-origin",
        }),
        fetch("/api/account/wallet/withdraw", {
          cache: "no-store",
          credentials: "same-origin",
        }).catch(() => null),
      ]);
      if (!affRes.ok) throw new Error("affiliate_failed");
      const payload = (await affRes.json()) as AffiliateResponse;
      setData(payload);
      if (wdRes && wdRes.ok) {
        const wdPayload = (await wdRes.json().catch(() => null)) as {
          withdrawals?: WalletWithdrawalRecord[];
          hasActiveWithdrawal?: boolean;
        } | null;
        if (Array.isArray(wdPayload?.withdrawals)) {
          setWithdrawals(wdPayload.withdrawals);
          setHasActiveWithdrawal(
            typeof wdPayload.hasActiveWithdrawal === "boolean"
              ? wdPayload.hasActiveWithdrawal
              : wdPayload.withdrawals.some((w) => w.status === "pending" || w.status === "processing"),
          );
        }
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAffiliate();
  }, [loadAffiliate]);

  const referralCode = data?.referralCode || profile?.referralCode || "";
  const referralLink =
    data?.referralLink || (referralCode ? `https://axvara.tech/r/${encodeURIComponent(referralCode)}` : "");
  const affiliateBalance = wallet ? wallet.affiliate : data?.affiliateBalance ?? null;

  const totalEarned = useMemo(() => {
    if (typeof data?.totalEarned === "number" && Number.isFinite(data.totalEarned)) {
      return data.totalEarned;
    }
    const hist = data?.history ?? [];
    return hist.reduce((sum, item) => (item.amount > 0 ? sum + item.amount : sum), 0);
  }, [data]);

  const copy = async (kind: "link" | "code") => {
    const text = kind === "link" ? referralLink : referralCode;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      toast.success(
        kind === "link"
          ? t("Link referral tersalin.", "Referral link copied.")
          : t("Kode referral tersalin.", "Referral code copied."),
      );
      window.setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error(t("Gagal menyalin. Salin manual: ", "Copy failed. Copy manually: ") + text);
    }
  };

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
    if (affiliateBalance != null && parsedAmt > affiliateBalance) {
      setTransferError(t("Nominal melebihi Saldo Affiliate tersedia.", "Amount exceeds available Affiliate Balance."));
      return;
    }
    if (profile?.hasPin && !/^\d{6}$/.test(transferPin)) {
      setTransferError(t("Masukkan PIN Transaksi 6 angka.", "Enter your 6-digit Transaction PIN."));
      return;
    }
    if (!transferKeyRef.current) {
      transferKeyRef.current = makeTransferKey();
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
      const resBody = (await res.json().catch(() => null)) as {
        error?: string;
        reason?: string;
        wallet?: WalletView;
      } | null;
      if (!res.ok) {
        if (resBody?.reason === "invalid_pin") {
          setTransferError(t("PIN Transaksi tidak cocok.", "Transaction PIN does not match."));
        } else if (resBody?.reason === "locked") {
          setTransferError(t("Terlalu banyak percobaan PIN salah. Tunggu 15 menit.", "Too many wrong PIN attempts. Wait 15 minutes."));
        } else {
          setTransferError(resBody?.error || t("Pemindahan saldo gagal.", "Transfer failed."));
        }
        return;
      }
      if (resBody?.wallet) setWallet(resBody.wallet);
      else refreshWallet();
      closeTransfer();
      toast.success(t("Saldo Affiliate dipindahkan ke Saldo Belanja.", "Affiliate Balance transferred to Shopping Balance."));
      void loadAffiliate();
    } catch {
      setTransferError(t("Layanan tidak tersedia. Coba lagi.", "Service unavailable. Try again."));
    } finally {
      transferInFlightRef.current = false;
      setTransferBusy(false);
    }
  };

  const amount = (v: number) => walletAmount(v, locale);
  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          Affiliate
        </h1>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setWithdrawOpen(true)}
            className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700"
          >
            <Landmark size={14} aria-hidden />
            {t("Tarik ke Rekening", "Withdraw to Bank")}
          </button>
          {affiliateBalance != null && affiliateBalance >= 1_000 ? (
            <button
              type="button"
              onClick={() => {
                transferKeyRef.current = makeTransferKey();
                setTransferAmount(String(affiliateBalance));
                setTransferPin("");
                setTransferError("");
                setTransferOpen(true);
              }}
              className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-semibold text-stone-900 transition hover:bg-stone-100"
            >
              <ArrowRightLeft size={14} aria-hidden />
              {t("Pindah ke Saldo Belanja", "Transfer to Shopping Balance")}
            </button>
          ) : null}
          <Link
            href="/akun/saldo"
            className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-100 hover:text-stone-900"
          >
            <CxIcon icon={Wallet} size={14} /> {t("Kelola Saldo & Mutasi", "Manage Wallet & Activity")}
          </Link>
        </div>
      </div>

      <section aria-labelledby="affiliate-code-title" className={styles.hero}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/console/axvara-mascot-affiliate.webp" alt="" aria-hidden="true" className={styles.mascot} />
        <div className={styles.content}>
          <div className={styles.heroHeader}>
            <p className={styles.eyebrow}>{t("Program referral AXVARA", "AXVARA referral program")}</p>
            <h2 id="affiliate-code-title" className="mt-2 font-display text-xl font-medium tracking-tight text-white sm:text-2xl">
              {t("Kode referral kamu", "Your referral code")}
            </h2>

            <div className={styles.codeRow}>
              <span className={`${styles.codeValue} cx-num`}>{referralCode || "—"}</span>
              <button
                type="button"
                disabled={!referralCode}
                onClick={() => void copy("code")}
                className={styles.codeCopy}
              >
                {copied === "code" ? <CxIcon icon={Check} size={14} /> : <CxIcon icon={Copy} size={14} />}
                {copied === "code" ? t("Kode tersalin", "Code copied") : t("Salin kode", "Copy code")}
              </button>
            </div>
          </div>

          <p className="mt-3.5 max-w-[520px] text-[13px] leading-relaxed text-[#dfd5c8]">
            {t(
              "Bagikan link referral Anda. Komisi terverifikasi masuk ke Saldo Affiliate dan dapat dipindahkan ke Saldo Belanja (min. Rp1.000) atau ditarik ke rekening bank (min. Rp50.000).",
              "Share your referral link. Verified commissions credit to your Affiliate Balance and can be transferred to Shopping Balance (min. Rp1,000) or withdrawn to your bank account (min. Rp50,000).",
            )}
          </p>

          <div className={styles.linkBar}>
            <div className={styles.linkInput}>
              <CxIcon icon={Link2} className="shrink-0 text-[#e5cca8]" />
              <span className={`${styles.linkText} cx-num`}>{referralLink || "—"}</span>
            </div>
            <button type="button" disabled={!referralLink} onClick={() => void copy("link")} className={styles.heroPrimary}>
              {copied === "link" ? <CxIcon icon={Check} size={16} /> : <CxIcon icon={Copy} size={16} />}
              {copied === "link" ? t("Tersalin", "Copied") : t("Salin link", "Copy link")}
            </button>
          </div>
        </div>
      </section>

      <section aria-label={t("Ringkasan affiliate", "Affiliate summary")} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Link href="/akun/saldo" className="cx-panel flex min-w-0 flex-col p-4 transition-colors hover:border-stone-400 sm:p-5">
          <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-stone-700">
            <span>{t("Saldo Affiliate tersedia", "Available Affiliate Balance")}</span>
            <CxIcon icon={ArrowUpRight} size={14} className="shrink-0 text-stone-500" />
          </span>
          {affiliateBalance != null ? (
            <strong className="cx-num cx-fade-in mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">
              {amount(affiliateBalance)}
            </strong>
          ) : (
            <Skeleton className="mt-2.5 h-7 w-28 rounded-md sm:h-8" />
          )}
          <span className="mt-1.5 text-xs text-stone-600">
            {affiliateBalance != null && affiliateBalance >= 50_000
              ? t("Siap dipindah atau ditarik ke rekening", "Ready to transfer or withdraw to bank")
              : affiliateBalance != null && affiliateBalance >= 1_000
                ? t("Siap dipindah ke Saldo Belanja (min. Rp50.000 untuk rekening)", "Ready for Shopping Balance (min. Rp50,000 for bank)")
                : t("Min. Rp1.000 ke Saldo Belanja · Rp50.000 ke rekening", "Min. Rp1,000 to Shopping · Rp50,000 to bank")}
          </span>
        </Link>

        <div className="cx-panel flex min-w-0 flex-col p-4 sm:p-5">
          <span className="text-[13px] font-medium text-stone-700">{t("Teman bergabung", "Friends joined")}</span>
          {loading ? (
            <Skeleton className="mt-2.5 h-7 w-24 rounded-md sm:h-8" />
          ) : (
            <strong className="cx-num cx-fade-in mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">
              {`${data?.referredCount ?? 0} ${t("orang", "people")}`}
            </strong>
          )}
          <span className="mt-1.5 text-xs text-stone-600">
            {t("Terdaftar lewat kode referral Anda", "Registered with your referral code")}
          </span>
        </div>

        <div className="cx-panel flex min-w-0 flex-col p-4 sm:p-5">
          <span className="text-[13px] font-medium text-stone-700">{t("Total komisi masuk", "Total commission credited")}</span>
          {loading ? (
            <Skeleton className="mt-2.5 h-7 w-28 rounded-md sm:h-8" />
          ) : (
            <strong className="cx-num cx-fade-in mt-2 font-display text-[22px] font-semibold tracking-tight text-stone-900 sm:text-[26px]">
              {amount(totalEarned)}
            </strong>
          )}
          <span className="mt-1.5 text-xs text-stone-600">
            {t("Akumulasi seluruh komisi terverifikasi", "Total verified commissions credited")}
          </span>
        </div>
      </section>

      {failed ? (
        <Panel>
          <p className="text-sm text-stone-700">{t("Data Affiliate belum bisa dimuat.", "Could not load affiliate data.")}</p>
          <button type="button" onClick={() => void loadAffiliate()} className="mt-2 min-h-10 cursor-pointer text-sm underline">
            {t("Coba lagi", "Try again")}
          </button>
        </Panel>
      ) : (
        <>
          <section aria-labelledby="withdrawals-title" className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <h2 id="withdrawals-title" className="text-base font-semibold tracking-tight text-stone-900">
                  {t("Penarikan Komisi ke Rekening", "Commission Bank Withdrawals")}
                </h2>
                <p className="mt-0.5 text-xs text-stone-600">
                  {profile?.payoutBank ? (
                    <>
                      {t("Rekening terdaftar:", "Registered account:")}{" "}
                      <span className="font-medium text-stone-900">{profile.payoutBank.bankLabel}</span>{" "}
                      <span className="cx-num font-mono text-stone-700">
                        {maskPayoutAccountNumber(profile.payoutBank.accountNumber)}
                      </span>{" "}
                      ({profile.payoutBank.accountName})
                    </>
                  ) : (
                    t(
                      "Atur rekening bank permanen di Pengaturan akun untuk mulai mencairkan komisi.",
                      "Set your permanent bank account in Settings to withdraw commissions.",
                    )
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!profile?.payoutBank ? (
                  <Link
                    href="/akun/pengaturan#rekening-bank"
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 text-xs font-semibold text-stone-900 transition hover:bg-stone-100"
                  >
                    <Landmark size={13} aria-hidden />
                    {t("Atur rekening", "Set bank account")}
                  </Link>
                ) : null}
                <button
                  type="button"
                  onClick={() => setWithdrawOpen(true)}
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg cx-primary px-3.5 text-xs font-semibold text-white transition hover:bg-stone-700"
                >
                  {t("Ajukan penarikan", "Request withdrawal")}
                </button>
              </div>
            </div>

            {loading ? (
              <SkeletonRows rows={2} label={t("Memuat riwayat penarikan…", "Loading withdrawal history…")} />
            ) : withdrawals.length === 0 ? (
              <div className="cx-fade-in px-6 py-7 text-center">
                <p className="text-sm font-medium text-stone-900">
                  {t("Belum ada pengajuan penarikan komisi.", "No withdrawal requests yet.")}
                </p>
                <p className="mt-1 text-xs text-stone-600">
                  {t(
                    "Minimal penarikan Rp50.000 ke rekening bank atau e-wallet terdaftar Anda.",
                    "Minimum withdrawal is Rp50,000 to your registered bank or e-wallet.",
                  )}
                </p>
              </div>
            ) : (
              <ul className="cx-fade-in divide-y divide-stone-200">
                {withdrawals.map((w) => {
                  const st = withdrawalStatusMeta(w.status, locale === "en");
                  return (
                    <li key={w.code} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5 text-sm sm:px-6">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="cx-num font-mono text-xs font-semibold text-stone-900">{w.code}</span>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </div>
                        <p className="text-xs text-stone-600">
                          {w.bankLabel} · <span className="cx-num font-mono">{maskPayoutAccountNumber(w.accountNumber)}</span> ·{" "}
                          {w.accountName}
                        </p>
                        {w.adminNote ? (
                          <p className="text-xs text-stone-500">
                            {t("Catatan admin:", "Admin note:")} {w.adminNote}
                          </p>
                        ) : null}
                      </div>
                      <div className="shrink-0 text-right">
                        <strong className="cx-num text-stone-900">{amount(w.amount)}</strong>
                        <p className="text-xs text-stone-500">{formatWibDateTime(w.createdAt, locale)}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          <section aria-labelledby="referral-title" className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className="border-b border-stone-200 px-5 py-4 sm:px-6">
              <h2 id="referral-title" className="text-base font-semibold tracking-tight text-stone-900">
                {t("Teman yang bergabung", "Referred friends")}
              </h2>
            </div>

            {loading ? (
              <SkeletonRows rows={3} label={t("Memuat daftar referral…", "Loading referrals…")} />
            ) : !data || data.referrals.length === 0 ? (
              <div className="cx-fade-in px-6 py-10 text-center">
                <p className="text-sm font-medium text-stone-900">{t("Belum ada teman yang mendaftar.", "No referred sign-ups yet.")}</p>
                <p className="mt-1 text-xs text-stone-600">
                  {t("Salin dan bagikan link referral Anda di atas untuk mulai mengundang.", "Copy and share your referral link above to invite friends.")}
                </p>
              </div>
            ) : (
              <ul className="cx-fade-in divide-y divide-stone-200">
                {data.referrals.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-700"
                      >
                        {initialsOf(row.name)}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-stone-900">{row.name}</p>
                        <p className="truncate text-xs text-stone-500">{row.emailMasked}</p>
                      </div>
                    </div>
                    <span className="shrink-0 text-xs text-stone-500">{formatWibDateTime(row.joinedAt, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="affiliate-ledger-title" className="overflow-hidden rounded-xl border border-stone-200 bg-white">
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-5 py-4 sm:px-6">
              <h2 id="affiliate-ledger-title" className="text-base font-semibold tracking-tight text-stone-900">
                {t("Mutasi Saldo Affiliate", "Affiliate Balance activity")}
              </h2>
              <Link href="/akun/saldo" className="inline-flex items-center gap-1 text-xs font-medium text-teal-800 hover:underline">
                {t("Semua mutasi", "All activity")} <CxIcon icon={ArrowRight} size={14} />
              </Link>
            </div>

            {loading ? (
              <SkeletonRows rows={3} label={t("Memuat mutasi…", "Loading activity…")} />
            ) : !data || data.history.length === 0 ? (
              <div className="cx-fade-in px-6 py-10 text-center">
                <p className="text-sm font-medium text-stone-900">{t("Belum ada mutasi Affiliate.", "No Affiliate activity yet.")}</p>
                <p className="mt-1 text-xs text-stone-600">
                  {t("Komisi yang masuk maupun pemindahan ke Saldo Belanja akan tercatat di sini.", "Credited commissions and transfers to Shopping Balance appear here.")}
                </p>
              </div>
            ) : (
              <ul className="cx-fade-in divide-y divide-stone-200">
                {data.history.map((entry) => (
                  <li key={entry.id} className="flex items-baseline justify-between gap-3 px-5 py-3.5 text-sm sm:px-6">
                    <div className="min-w-0">
                      <p className="font-medium text-stone-900">{walletActivityLabel(entry.reason, locale)}</p>
                      <p className="mt-0.5 break-all text-xs text-stone-500">
                        {entry.reference ? `${entry.reference} · ` : ""}
                        {formatWibDateTime(entry.created_at, locale)}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <strong className={`cx-num ${entry.amount > 0 ? "text-emerald-700" : "text-stone-900"}`}>
                        {entry.amount > 0 ? "+" : entry.amount < 0 ? "−" : ""}
                        {amount(Math.abs(entry.amount))}
                      </strong>
                      <p className="cx-num text-xs text-stone-500">{amount(entry.balance_after)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        </>
      )}

      <AffiliateWithdrawSheet
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        affiliateBalance={affiliateBalance ?? 0}
        hasActiveWithdrawal={hasActiveWithdrawal}
        onSubmitted={({ wallet: nextWallet, withdrawals: nextWithdrawals }) => {
          if (nextWallet) setWallet(nextWallet);
          else refreshWallet();
          if (Array.isArray(nextWithdrawals)) {
            setWithdrawals(nextWithdrawals);
            setHasActiveWithdrawal(
              nextWithdrawals.some((w) => w.status === "pending" || w.status === "processing"),
            );
          }
          void loadAffiliate();
        }}
      />

      <Sheet
        open={transferOpen}
        onClose={closeTransfer}
        title={t("Pindah ke Saldo Belanja", "Transfer to Shopping Balance")}
        desc={t(
          "Saldo Affiliate yang dipindahkan langsung masuk ke Saldo Belanja dan siap dipakai checkout.",
          "Transferred Affiliate Balance is credited immediately to your Shopping Balance.",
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
            <strong className="cx-num text-stone-900">{affiliateBalance != null ? amount(affiliateBalance) : "—"}</strong>
          </div>
          <div>
            <label htmlFor="aff-transfer-amount" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Nominal (Rp)", "Amount (IDR)")}
            </label>
            <input
              id="aff-transfer-amount"
              inputMode="numeric"
              value={transferAmount}
              onChange={(e) => {
                setTransferAmount(e.target.value.replace(/\D/g, ""));
                transferKeyRef.current = makeTransferKey();
                setTransferError("");
              }}
              placeholder="10000"
              className={`${inputCls} cx-num`}
            />
          </div>
          {profile?.hasPin && (
            <div>
              <label htmlFor="aff-transfer-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
                {t("PIN Transaksi (6 angka)", "Transaction PIN (6 digits)")}
              </label>
              <input
                id="aff-transfer-pin"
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
          {transferError && <FieldError id="aff-transfer-err">{transferError}</FieldError>}
        </div>
      </Sheet>
    </div>
  );
}
