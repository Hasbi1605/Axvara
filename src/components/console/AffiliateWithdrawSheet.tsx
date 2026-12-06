"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Landmark } from "lucide-react";
import { Badge, FieldError, Sheet, type BadgeTone } from "./ui";
import { useConsolePreferences } from "./ConsolePreferences";
import { useConsoleProfile } from "./useConsoleProfile";
import { useOptionalToast } from "@/components/ui/Toast";
import { walletAmount } from "@/lib/i18n/wallet";
import {
  MAX_AFFILIATE_WITHDRAWAL_RP,
  MIN_AFFILIATE_WITHDRAWAL_RP,
  type WalletWithdrawalRecord,
  type WalletWithdrawalStatus,
} from "@/lib/wallet/withdrawals";
import type { WalletView } from "@/lib/wallet/link";

export function withdrawalStatusMeta(
  status: WalletWithdrawalStatus,
  en: boolean,
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "paid":
      return { label: en ? "Paid" : "Berhasil", tone: "success" };
    case "processing":
      return { label: en ? "Processing" : "Diproses", tone: "progress" };
    case "pending":
      return { label: en ? "Pending" : "Menunggu", tone: "warning" };
    case "rejected":
      return { label: en ? "Rejected" : "Ditolak", tone: "danger" };
    case "cancelled":
    default:
      return { label: en ? "Cancelled" : "Dibatalkan", tone: "neutral" };
  }
}

function makeWithdrawKey(): string {
  const raw =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "")
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  return `wd_${raw.slice(0, 24)}`;
}

export function AffiliateWithdrawSheet({
  open,
  onClose,
  affiliateBalance,
  hasActiveWithdrawal = false,
  onSubmitted,
}: {
  open: boolean;
  onClose: () => void;
  affiliateBalance: number;
  hasActiveWithdrawal?: boolean;
  onSubmitted?: (result: { wallet?: WalletView; withdrawals?: WalletWithdrawalRecord[] }) => void;
}) {
  const { t, locale } = useConsolePreferences();
  const { profile } = useConsoleProfile();
  const toast = useOptionalToast();

  const [amountInput, setAmountInput] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const keyRef = useRef<string>("");
  const inFlightRef = useRef(false);

  const payoutBank = profile?.payoutBank ?? null;
  const maxAllowed = Math.min(Math.max(0, affiliateBalance), MAX_AFFILIATE_WITHDRAWAL_RP);
  const belowMinimum = affiliateBalance < MIN_AFFILIATE_WITHDRAWAL_RP;
  const fmt = (v: number) => walletAmount(v, locale);

  useEffect(() => {
    if (!open) return;
    keyRef.current = makeWithdrawKey();
    setAmountInput(maxAllowed >= MIN_AFFILIATE_WITHDRAWAL_RP ? String(maxAllowed) : "");
    setPin("");
    setError("");
  }, [open, maxAllowed]);

  const submit = async () => {
    if (inFlightRef.current || !payoutBank || hasActiveWithdrawal || belowMinimum) return;
    const parsed = Math.floor(Number(amountInput.replace(/\D/g, "")));
    if (!Number.isSafeInteger(parsed) || parsed < MIN_AFFILIATE_WITHDRAWAL_RP) {
      setError(
        t(
          `Minimal penarikan ke rekening adalah ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)}.`,
          `Minimum bank withdrawal is ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)}.`,
        ),
      );
      return;
    }
    if (parsed > MAX_AFFILIATE_WITHDRAWAL_RP) {
      setError(
        t(
          `Maksimal penarikan per transaksi adalah ${fmt(MAX_AFFILIATE_WITHDRAWAL_RP)}.`,
          `Maximum withdrawal per request is ${fmt(MAX_AFFILIATE_WITHDRAWAL_RP)}.`,
        ),
      );
      return;
    }
    if (parsed > affiliateBalance) {
      setError(t("Nominal melebihi Saldo Affiliate tersedia.", "Amount exceeds available Affiliate Balance."));
      return;
    }
    if (profile?.hasPin && !/^\d{6}$/.test(pin)) {
      setError(t("Masukkan PIN Transaksi 6 angka.", "Enter your 6-digit Transaction PIN."));
      return;
    }
    if (!keyRef.current) {
      keyRef.current = makeWithdrawKey();
    }
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/account/wallet/withdraw", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          amount: parsed,
          idempotencyKey: keyRef.current,
          ...(profile?.hasPin ? { pin } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        reason?: string;
        wallet?: WalletView;
        withdrawals?: WalletWithdrawalRecord[];
      } | null;
      if (!res.ok) {
        if (data?.reason === "invalid_pin") {
          setError(t("PIN Transaksi tidak cocok.", "Transaction PIN does not match."));
        } else if (data?.reason === "locked") {
          setError(t("Terlalu banyak percobaan PIN salah. Tunggu 15 menit.", "Too many wrong PIN attempts. Wait 15 minutes."));
        } else {
          setError(data?.error || t("Pengajuan penarikan gagal.", "Withdrawal request failed."));
        }
        return;
      }
      onSubmitted?.({ wallet: data?.wallet, withdrawals: data?.withdrawals });
      onClose();
      toast.success(
        t(
          "Pengajuan penarikan komisi berhasil dikirim dan menunggu proses admin.",
          "Commission withdrawal request submitted for admin processing.",
        ),
      );
    } catch {
      setError(t("Layanan sedang tidak tersedia. Coba lagi sebentar.", "Service unavailable. Please try again."));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("Tarik Komisi ke Rekening", "Withdraw Commission to Bank")}
      desc={
        payoutBank
          ? t(
              "Dana ditransfer manual oleh admin ke rekening terdaftar Anda. Saldo langsung ditahan saat pengajuan dikirim.",
              "Transferred by admin to your registered payout account. Funds are held once submitted.",
            )
          : t(
              "Simpan rekening bank penarikan di Pengaturan akun terlebih dahulu sebelum mengajukan penarikan.",
              "Save your payout bank account in Account Settings before requesting a withdrawal.",
            )
      }
      footer={
        payoutBank ? (
          <>
            <button type="button" onClick={onClose} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={busy || hasActiveWithdrawal || belowMinimum}
              onClick={() => void submit()}
              className="cx-order-action cx-primary cursor-pointer disabled:opacity-50"
            >
              {busy ? t("Mengirim…", "Submitting…") : t("Ajukan penarikan", "Submit withdrawal")}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onClose} className="cx-order-secondary cursor-pointer">
              {t("Tutup", "Close")}
            </button>
            <Link
              href="/akun/pengaturan#rekening-bank"
              onClick={onClose}
              className="cx-order-action cx-primary"
            >
              {t("Atur Rekening Bank", "Set Bank Account")}
              <ArrowUpRight size={14} aria-hidden />
            </Link>
          </>
        )
      }
    >
      {!payoutBank ? (
        <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 text-[13px] leading-relaxed text-stone-700">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-stone-200 bg-white text-stone-700">
              <Landmark size={16} aria-hidden />
            </span>
            <div className="space-y-1">
              <p className="font-semibold text-stone-900">
                {t("Rekening tujuan belum diatur", "No payout bank configured")}
              </p>
              <p className="text-xs text-stone-600">
                {t(
                  "Tambahkan rekening bank atau e-wallet di menu Pengaturan → Rekening Bank. Data dikunci permanen untuk melindungi saldo komisi Anda.",
                  "Add a bank or e-wallet account in Settings → Bank Account. It locks permanently to protect your commissions.",
                )}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-stone-600">{t("Rekening tujuan", "Destination account")}</span>
              <Badge tone="success">{t("Terkunci", "Locked")}</Badge>
            </div>
            <p className="mt-1.5 font-semibold text-stone-900">{payoutBank.bankLabel}</p>
            <p className="mt-0.5 font-mono text-[13px] font-medium text-stone-900">{payoutBank.accountNumber}</p>
            <p className="mt-0.5 text-stone-600">a.n. {payoutBank.accountName}</p>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs text-stone-700">
            <span>{t("Saldo Affiliate tersedia", "Available Affiliate Balance")}</span>
            <strong className="cx-num text-stone-900">{fmt(affiliateBalance)}</strong>
          </div>

          {hasActiveWithdrawal ? (
            <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {t(
                "Anda masih memiliki pengajuan penarikan yang sedang menunggu atau diproses admin. Tunggu hingga selesai sebelum mengajukan lagi.",
                "You already have a pending or processing withdrawal request. Wait until it completes before submitting another.",
              )}
            </div>
          ) : belowMinimum ? (
            <div role="status" className="rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs text-stone-600">
              {t(
                `Minimal penarikan ke rekening bank adalah ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)}. Untuk nominal mulai Rp1.000, Anda bisa memindahkan Saldo Affiliate ke Saldo Belanja.`,
                `Minimum bank withdrawal is ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)}. For amounts from Rp1,000, you can transfer to Shopping Balance instead.`,
              )}
            </div>
          ) : (
            <>
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="withdraw-amount" className="text-xs font-medium text-stone-900">
                    {t("Nominal penarikan (Rp)", "Withdrawal amount (IDR)")}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAmountInput(String(maxAllowed));
                      keyRef.current = makeWithdrawKey();
                      setError("");
                    }}
                    className="cursor-pointer text-xs font-semibold text-teal-800 hover:underline"
                  >
                    {t("Tarik semua", "Withdraw max")}
                  </button>
                </div>
                <input
                  id="withdraw-amount"
                  inputMode="numeric"
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value.replace(/\D/g, ""));
                    keyRef.current = makeWithdrawKey();
                    setError("");
                  }}
                  placeholder={String(MIN_AFFILIATE_WITHDRAWAL_RP)}
                  className={`${inputCls} cx-num`}
                />
                <p className="mt-1 text-[11px] text-stone-500">
                  {t(
                    `Min. ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)} · Maks. ${fmt(MAX_AFFILIATE_WITHDRAWAL_RP)} per pengajuan`,
                    `Min. ${fmt(MIN_AFFILIATE_WITHDRAWAL_RP)} · Max. ${fmt(MAX_AFFILIATE_WITHDRAWAL_RP)} per request`,
                  )}
                </p>
              </div>

              {profile?.hasPin && (
                <div>
                  <label htmlFor="withdraw-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
                    {t("PIN Transaksi (6 angka)", "Transaction PIN (6 digits)")}
                  </label>
                  <input
                    id="withdraw-pin"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
                    placeholder="••••••"
                    value={pin}
                    onChange={(e) => {
                      setPin(e.target.value.replace(/\D/g, ""));
                      setError("");
                    }}
                    className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
                  />
                </div>
              )}
            </>
          )}

          {error && <FieldError id="withdraw-err">{error}</FieldError>}
        </div>
      )}
    </Sheet>
  );
}
