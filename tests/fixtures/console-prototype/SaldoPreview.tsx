"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Landmark,
} from "lucide-react";
import {
  DUMMY_REFERRALS,
  DUMMY_LEDGER,
  WITHDRAW_FREE_LIMIT,
  WITHDRAW_MIN,
  type LedgerEntry,
  type LedgerKind,
  type WalletKind,
} from "@/lib/console/dummy";
import { englishFixture, formatRp, formatSignedRp, LEDGER_KIND_META } from "@/lib/console/dummy-format";
import { Badge, FieldError, Segmented, Sheet, cx } from "@/components/console/ui";
import { CxIcon } from "@/components/console/CxIcon";
import { walletLedgerEntries } from "@/lib/console/wallet-state";
import { useConsoleWallet } from "./usePreviewWallet";
import { WalletCard } from "@/components/console/WalletCard";
import walletStyles from "@/components/console/WalletCard.module.css";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useOptionalToast } from "@/components/ui/Toast";

type WalletFilter = "semua" | WalletKind;
type KindFilter = "semua" | LedgerKind;

const WALLET_OPTIONS: Array<{ value: WalletFilter; label: string }> = [
  { value: "semua", label: "Semua saldo" },
  { value: "belanja", label: "Saldo Belanja" },
  { value: "affiliate", label: "Saldo Affiliate" },
];

const KIND_OPTIONS: Array<{ value: KindFilter; label: string }> = [
  { value: "semua", label: "Semua" },
  { value: "topup", label: "Top up" },
  { value: "belanja", label: "Belanja" },
  { value: "komisi_masuk", label: "Komisi" },
  { value: "transfer_masuk", label: "Transfer" },
  { value: "tarik", label: "Penarikan" },
  { value: "refund", label: "Refund" },
];

const WITHDRAW_CHANNELS = [
  { id: "bca", label: "BCA", logo: "/payments/bca.svg", kind: "Bank" },
  { id: "bri", label: "BRI", logo: "/payments/bri.svg", kind: "Bank" },
  { id: "bni", label: "BNI", logo: "/payments/bni.svg", kind: "Bank" },
  { id: "mandiri", label: "Mandiri", logo: "/payments/mandiri.svg", kind: "Bank" },
  { id: "seabank", label: "SeaBank", logo: "/payments/seabank.svg", kind: "Bank" },
  { id: "dana", label: "DANA", logo: "/payments/dana.svg", kind: "E-Wallet" },
  { id: "gopay", label: "GoPay", logo: "/payments/gopay.svg", kind: "E-Wallet" },
  { id: "ovo", label: "OVO", logo: "/payments/ovo.svg", kind: "E-Wallet" },
  { id: "shopeepay", label: "ShopeePay", logo: "/payments/shopeepay.svg", kind: "E-Wallet" },
] as const;

function parseAmount(raw: string): number {
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw.trim())) return 0;
  return Number(raw.replace(/\./g, ""));
}

function TransferSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { wallet, transfer } = useConsoleWallet();
  const { t } = useConsolePreferences();
  const toast = useOptionalToast();
  const [amountRaw, setAmountRaw] = useState("25.000");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const amount = parseAmount(amountRaw);

  const reset = () => {
    setDone(false);
    setAmountRaw(wallet.affiliate >= 25_000 ? "25.000" : wallet.affiliate > 0 ? wallet.affiliate.toLocaleString("id-ID") : "0");
    setError(null);
  };

  const submit = () => {
    if (wallet.affiliate <= 0) return setError(t("Saldo Affiliate sedang kosong.", "Affiliate Balance is currently empty."));
    if (!amount) return setError(t("Isi nominal yang ingin dipindahkan.", "Enter an amount to transfer."));
    if (amount > wallet.affiliate) {
      return setError(`${t("Saldo Affiliate tidak cukup. Tersedia", "Insufficient Affiliate Balance. Available")} ${formatRp(wallet.affiliate)}.`);
    }
    try {
      transfer(amount);
      setError(null);
      setDone(true);
    } catch {
      setError(t("Pemindahan gagal diproses. Coba lagi.", "Could not process the transfer. Try again."));
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => { onClose(); reset(); }}
      title={done ? t("Saldo berhasil dipindahkan", "Balance transferred") : t("Pindah ke Saldo Belanja", "Transfer to Shopping Balance")}
      desc={done ? undefined : t("Pemindahan ke Saldo Belanja berlangsung instan tanpa biaya admin.", "Transfers to Shopping Balance are instant with zero admin fee.")}
      footer={
        done ? (
          <button
            type="button"
            onClick={() => {
              onClose();
              reset();
              toast.success(t("Saldo Affiliate dipindahkan ke Saldo Belanja.", "Affiliate Balance transferred to Shopping Balance."));
            }}
            className="inline-flex min-h-10 items-center justify-center rounded-[10px] bg-amber-800 px-4 text-[13px] font-semibold text-white transition hover:bg-amber-900 active:translate-y-px"
          >
            {t("Selesai", "Done")}
          </button>
        ) : (
          <>
            <button type="button" onClick={() => { onClose(); reset(); }} className="inline-flex min-h-10 items-center justify-center rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-200 active:translate-y-px">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={wallet.affiliate <= 0}
              onClick={submit}
              className="inline-flex min-h-10 items-center justify-center rounded-[10px] bg-amber-800 px-4 text-[13px] font-semibold text-white transition hover:bg-amber-900 active:translate-y-px disabled:opacity-50"
            >
              {t("Pindahkan saldo", "Transfer balance")}
            </button>
          </>
        )
      }
    >
      {done ? (
        <dl className="divide-y divide-stone-200">
          {[
            [t("Dipindahkan", "Transferred"), formatRp(amount)],
            [t("Saldo Affiliate tersisa", "Remaining Affiliate Balance"), formatRp(wallet.affiliate)],
            [t("Saldo Belanja menjadi", "New Shopping Balance"), formatRp(wallet.shopping)],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 py-3 text-[13px]">
              <dt className="text-stone-600">{k}</dt>
              <dd className="cx-num font-medium text-stone-900">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="space-y-4">
          {wallet.affiliate <= 0 ? (
            <p className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600">
              {t("Saldo Affiliate saat ini Rp0. Bagikan link referral agar komisi yang sudah cair bisa dipindah ke sini.", "Your Affiliate Balance is Rp0. Share your referral link to earn commissions.")}
            </p>
          ) : (
            <>
              <div>
                <label htmlFor="tf-amount" className="mb-1.5 block text-[13px] font-medium text-stone-900">{t("Nominal pemindahan", "Transfer amount")}</label>
                <div className="relative">
                  <span aria-hidden className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-stone-500">Rp</span>
                  <input
                    id="tf-amount"
                    inputMode="numeric"
                    value={amountRaw}
                    onChange={(e) => { setAmountRaw(e.target.value); setError(null); }}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? "tf-error" : "tf-help"}
                    className="cx-num h-11 w-full rounded-[10px] border border-stone-200 bg-stone-50 pl-11 pr-20 font-display text-lg font-semibold text-stone-900"
                  />
                  <button
                    type="button"
                    onClick={() => { setAmountRaw(wallet.affiliate.toLocaleString("id-ID")); setError(null); }}
                    className="absolute right-2 top-1/2 min-h-8 -translate-y-1/2 rounded-[8px] bg-stone-100 px-2.5 text-xs font-semibold text-amber-900 transition hover:bg-stone-200"
                  >
                    {t("Semua", "All")}
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[10_000, 25_000].filter((val) => val <= wallet.affiliate).map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => { setAmountRaw(val.toLocaleString("id-ID")); setError(null); }}
                      className="rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100"
                    >
                      {formatRp(val)}
                    </button>
                  ))}
                </div>
                {error ? (
                  <FieldError id="tf-error">{error}</FieldError>
                ) : (
                  <p id="tf-help" className="mt-1.5 text-xs text-stone-500">
                    {t("Saldo Affiliate tersedia", "Affiliate Balance available")} {formatRp(wallet.affiliate)}. {t("Tidak ada biaya pemindahan.", "No transfer fee.")}
                  </p>
                )}
              </div>
              <dl className="divide-y divide-stone-200">
                {[
                  [t("Saldo Affiliate tersisa", "Remaining Affiliate Balance"), amount && amount <= wallet.affiliate ? formatRp(wallet.affiliate - amount) : "—"],
                  [t("Saldo Belanja menjadi", "New Shopping Balance"), amount && amount <= wallet.affiliate ? formatRp(wallet.shopping + amount) : "—"],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-4 py-3 text-[13px]">
                    <dt className="text-stone-600">{k}</dt>
                    <dd className="cx-num font-medium text-stone-900">{v}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

function WithdrawSheet({
  open,
  onClose,
  onSwitchToTransfer,
}: {
  open: boolean;
  onClose: () => void;
  onSwitchToTransfer: () => void;
}) {
  const { t } = useConsolePreferences();
  const { wallet, withdraw } = useConsoleWallet();
  const toast = useOptionalToast();

  const [step, setStep] = useState<"form" | "pin" | "done">("form");
  const [channelId, setChannelId] = useState<string>("dana");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  const [rawAmount, setRawAmount] = useState("50.000");
  const [pin, setPin] = useState("");
  const [errors, setErrors] = useState<{ account?: string; name?: string; amount?: string; pin?: string }>({});
  const [receiptCode, setReceiptCode] = useState("");

  const channel = WITHDRAW_CHANNELS.find((c) => c.id === channelId) ?? WITHDRAW_CHANNELS[0];
  const amount = parseAmount(rawAmount);
  const canWithdraw = wallet.affiliate >= WITHDRAW_MIN;
  const shortfall = Math.max(0, WITHDRAW_MIN - wallet.affiliate);

  const reset = () => {
    setStep("form");
    setErrors({});
    setPin("");
  };

  const closeAndReset = () => {
    onClose();
    reset();
  };

  const proceedToPin = () => {
    const nextErrors: typeof errors = {};
    if (!canWithdraw) {
      nextErrors.amount = t(
        `Saldo Affiliate belum memenuhi minimum ${formatRp(WITHDRAW_MIN)}.`,
        `Affiliate Balance has not reached the ${formatRp(WITHDRAW_MIN)} minimum.`,
      );
    } else if (amount < WITHDRAW_MIN || amount > wallet.affiliate) {
      nextErrors.amount = t(
        `Masukkan nominal antara ${formatRp(WITHDRAW_MIN)} dan ${formatRp(wallet.affiliate)}.`,
        `Enter an amount between ${formatRp(WITHDRAW_MIN)} and ${formatRp(wallet.affiliate)}.`,
      );
    }
    if (accountNumber.replace(/\D/g, "").length < 8) {
      nextErrors.account = t("Masukkan nomor rekening atau HP tujuan minimal 8 angka.", "Enter a valid account or phone number (at least 8 digits).");
    }
    if (accountName.trim().length < 2) {
      nextErrors.name = t("Masukkan nama pemilik rekening.", "Enter the account holder name.");
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length === 0) {
      setStep("pin");
    }
  };

  const confirmWithdraw = () => {
    if (!/^\d{6}$/.test(pin)) {
      setErrors({ pin: t("Masukkan PIN Transaksi 6 angka.", "Enter your 6-digit Transaction PIN.") });
      return;
    }
    try {
      const updated = withdraw({
        amount,
        bankLabel: channel.label,
        accountNumber,
        accountName,
      });
      setReceiptCode(updated.withdrawals?.[0]?.code ?? "WD-OK");
      setErrors({});
      setStep("done");
      toast.success(t("Permintaan penarikan dikirim untuk diproses.", "Withdrawal request submitted for processing."));
    } catch {
      setErrors({ pin: t("Penarikan gagal diproses. Periksa kembali nominal dan tujuan.", "Could not process withdrawal. Check amount and destination.") });
    }
  };

  return (
    <Sheet
      open={open}
      onClose={closeAndReset}
      title={
        step === "done"
          ? t("Permintaan penarikan diproses", "Withdrawal request submitted")
          : t("Tarik Saldo Affiliate", "Withdraw Affiliate Balance")
      }
      desc={
        step === "done"
          ? undefined
          : t(
              `Minimum ${formatRp(WITHDRAW_MIN)} · Bebas biaya admin s.d. ${formatRp(WITHDRAW_FREE_LIMIT)}/bulan.`,
              `Minimum ${formatRp(WITHDRAW_MIN)} · Free admin fee up to ${formatRp(WITHDRAW_FREE_LIMIT)}/month.`,
            )
      }
      footer={
        step === "done" ? (
          <button type="button" onClick={closeAndReset} className="cx-order-action cx-primary">
            {t("Selesai", "Done")}
          </button>
        ) : step === "pin" ? (
          <>
            <button type="button" onClick={() => setStep("form")} className="cx-order-secondary">
              {t("Kembali", "Back")}
            </button>
            <button type="button" onClick={confirmWithdraw} className="cx-order-action cx-primary">
              {t("Konfirmasi penarikan", "Confirm withdrawal")}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={closeAndReset} className="cx-order-secondary">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={!canWithdraw}
              onClick={proceedToPin}
              className="cx-order-action cx-primary disabled:opacity-50"
            >
              {t("Lanjutkan ke konfirmasi PIN", "Continue to PIN check")}
            </button>
          </>
        )
      }
    >
      {step === "done" ? (
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden />
            <div>
              <p className="font-semibold">{t("Penarikan sedang diproses", "Withdrawal is being processed")}</p>
              <p className="mt-0.5 text-xs">{t("Estimasi dana masuk 1–15 menit kerja.", "Estimated arrival in 1–15 business minutes.")}</p>
            </div>
          </div>
          <dl className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-4 text-[13px]">
            {[
              [t("Kode referensi", "Reference code"), receiptCode],
              [t("Tujuan", "Destination"), `${channel.label} · ${accountNumber}`],
              [t("Atas nama", "Account holder"), accountName],
              [t("Diterima bersih", "Net received"), formatRp(amount)],
              [t("Saldo Affiliate tersisa", "Remaining Affiliate Balance"), formatRp(wallet.affiliate)],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-2.5">
                <dt className="text-stone-600">{k}</dt>
                <dd className="cx-num text-right font-medium text-stone-900">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : step === "pin" ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs text-stone-700">
            <p className="font-semibold text-stone-900">{formatRp(amount)} → {channel.label} ({accountNumber})</p>
            <p className="mt-0.5">{t("Atas nama", "Account holder")}: {accountName} · {t("Biaya admin Rp0", "Admin fee Rp0")}</p>
          </div>
          <div>
            <label htmlFor="withdraw-pin" className="mb-1.5 block text-[13px] font-medium text-stone-900">
              {t("PIN Transaksi (6 angka)", "Transaction PIN (6 digits)")}
            </label>
            <input
              id="withdraw-pin"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="••••••"
              value={pin}
              onChange={(e) => { setPin(e.target.value.replace(/\D/g, "")); setErrors({}); }}
              aria-invalid={Boolean(errors.pin)}
              aria-describedby={errors.pin ? "wd-pin-err" : undefined}
              className="cx-num h-11 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-center font-mono text-lg tracking-[0.35em] text-stone-900"
            />
            {errors.pin && <FieldError id="wd-pin-err">{errors.pin}</FieldError>}
          </div>
        </div>
      ) : (
        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs">
            <span className="text-stone-600">{t("Saldo Affiliate tersedia", "Available Affiliate Balance")}</span>
            <strong className="cx-num text-sm text-stone-900">{formatRp(wallet.affiliate)}</strong>
          </div>

          {!canWithdraw && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900" role="status">
              <p className="font-semibold">
                {t(
                  `Kurang ${formatRp(shortfall)} lagi untuk memenuhi minimum penarikan ${formatRp(WITHDRAW_MIN)}.`,
                  `${formatRp(shortfall)} more needed to meet the ${formatRp(WITHDRAW_MIN)} minimum withdrawal.`,
                )}
              </p>
              <p className="mt-1 opacity-90">
                {t(
                  "Saldo di bawah minimum tetap bisa dipindahkan ke Saldo Belanja tanpa minimum.",
                  "Balances below the withdrawal minimum can still be transferred to Shopping Balance with no minimum.",
                )}
              </p>
              <button
                type="button"
                onClick={onSwitchToTransfer}
                className="mt-2.5 inline-flex items-center gap-1 font-semibold underline"
              >
                {t("Pindah ke Saldo Belanja saja", "Transfer to Shopping Balance instead")}
                <ArrowRight size={13} aria-hidden />
              </button>
            </div>
          )}

          <div>
            <p className="mb-2 text-[13px] font-medium text-stone-900">{t("Tujuan bank atau e-wallet", "Bank or e-wallet destination")}</p>
            <div className="grid grid-cols-3 gap-2">
              {WITHDRAW_CHANNELS.map((item) => {
                const active = channelId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setChannelId(item.id)}
                    className={cx(
                      "flex min-h-11 items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition",
                      active
                        ? "border-stone-900 bg-stone-100 text-stone-900 ring-1 ring-stone-900"
                        : "border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100",
                    )}
                  >
                    <span className="grid h-6 w-8 shrink-0 place-items-center rounded bg-white p-0.5" style={{ backgroundColor: "#ffffff" }}>
                      <img src={item.logo} alt="" className="h-4 w-full object-contain" />
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="withdraw-acct" className="mb-1 block text-xs font-medium text-stone-900">
                {channel.kind === "E-Wallet" ? t("Nomor HP tujuan", "Destination phone") : t("Nomor rekening", "Account number")}
              </label>
              <input
                id="withdraw-acct"
                inputMode="numeric"
                placeholder={channel.kind === "E-Wallet" ? "0812xxxxxxxx" : "1234567890"}
                value={accountNumber}
                onChange={(e) => { setAccountNumber(e.target.value.replace(/[^\d\s]/g, "")); setErrors((prev) => ({ ...prev, account: undefined })); }}
                className="cx-num h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500"
              />
              {errors.account && <FieldError id="wd-acct-err">{errors.account}</FieldError>}
            </div>
            <div>
              <label htmlFor="withdraw-holder" className="mb-1 block text-xs font-medium text-stone-900">{t("Nama pemilik rekening", "Account holder name")}</label>
              <input
                id="withdraw-holder"
                placeholder="Terry Delvon"
                value={accountName}
                onChange={(e) => { setAccountName(e.target.value); setErrors((prev) => ({ ...prev, name: undefined })); }}
                className="h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500"
              />
              {errors.name && <FieldError id="wd-name-err">{errors.name}</FieldError>}
            </div>
          </div>

          <div>
            <label htmlFor="withdraw-amount" className="mb-1 block text-xs font-medium text-stone-900">{t("Nominal penarikan", "Withdrawal amount")}</label>
            <div className="relative">
              <span aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-stone-500">Rp</span>
              <input
                id="withdraw-amount"
                inputMode="numeric"
                value={rawAmount}
                onChange={(e) => { setRawAmount(e.target.value); setErrors((prev) => ({ ...prev, amount: undefined })); }}
                aria-invalid={Boolean(errors.amount)}
                className="cx-num h-11 w-full rounded-[10px] border border-stone-200 bg-stone-50 pl-10 pr-20 font-display text-lg font-semibold text-stone-900"
                placeholder="50.000"
              />
              <button
                type="button"
                disabled={!canWithdraw}
                onClick={() => { setRawAmount(wallet.affiliate.toLocaleString("id-ID")); setErrors((prev) => ({ ...prev, amount: undefined })); }}
                className="absolute right-2 top-1/2 min-h-8 -translate-y-1/2 rounded-md bg-stone-100 px-2.5 text-xs font-semibold text-stone-800 hover:bg-stone-200 disabled:opacity-50"
              >
                {t("Semua", "All")}
              </button>
            </div>
            {errors.amount && <FieldError id="wd-amt-err">{errors.amount}</FieldError>}
          </div>

          <dl className="divide-y divide-stone-200 border-t border-stone-200 text-xs">
            <div className="flex justify-between py-2.5"><dt className="text-stone-600">{t("Biaya admin", "Admin fee")}</dt><dd className="cx-num font-medium text-stone-900">Rp0</dd></div>
            <div className="flex justify-between py-2.5"><dt className="font-medium text-stone-900">{t("Diterima bersih", "Net received")}</dt><dd className="cx-num font-semibold text-stone-900">{amount > 0 ? formatRp(amount) : "—"}</dd></div>
          </dl>
        </div>
      )}
    </Sheet>
  );
}

export default function ConsoleSaldoPage() {
  const { t, locale } = useConsolePreferences();
  const { wallet: balances } = useConsoleWallet();
  const [wallet, setWallet] = useState<WalletFilter>("semua");
  const [kind, setKind] = useState<KindFilter>("semua");
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<LedgerEntry | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const selectedWallet = params.get("wallet");
    const selectedKind = params.get("kind");
    if (selectedWallet === "affiliate" || selectedWallet === "belanja") setWallet(selectedWallet);
    if (selectedKind && KIND_OPTIONS.some((option) => option.value === selectedKind)) setKind(selectedKind as KindFilter);
  }, []);

  const allEntries = useMemo(() => [...walletLedgerEntries(balances), ...DUMMY_LEDGER], [balances]);

  const entries = useMemo(
    () =>
      allEntries.filter((e) => {
        if (wallet !== "semua" && e.wallet !== wallet) return false;
        if (kind === "semua") return true;
        if (kind === "transfer_masuk") return e.kind === "transfer_masuk" || e.kind === "transfer_keluar";
        return e.kind === kind || (kind === "komisi_masuk" && e.kind === "komisi_pending");
      }),
    [allEntries, wallet, kind],
  );

  const translate = (value: string) => (locale === "en" ? englishFixture(value) : value);

  return (
    <div className="min-w-0">
      <div className="pb-1">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">{t("Saldo & Mutasi", "Balance & Activity")}</h1>
      </div>

      <div className="mt-5 grid min-w-0 gap-4 xl:grid-cols-2">
        <WalletCard title={t("Saldo Belanja", "Shopping Balance")} tag={t("BELANJA", "SHOPPING")} amount={formatRp(balances.shopping)} description={t("Untuk checkout semua lini · tidak dapat ditarik.", "For checkout across all stores · cannot be withdrawn.")}>
          <Link href="/akun/topup" className={walletStyles.primaryAction}><CxIcon icon={ArrowDownToLine} /> Top up</Link>
          <a href="#mutasi-title" onClick={() => { setWallet("belanja"); setKind("semua"); }} className={walletStyles.secondaryAction}>{t("Lihat mutasi belanja", "View shopping activity")}</a>
        </WalletCard>
        <WalletCard bronze title={t("Saldo Affiliate", "Affiliate Balance")} amount={formatRp(balances.affiliate)} description={`${t("Dapat dipindah ke Belanja atau ditarik.", "Transfer to Shopping or withdraw.")} ${t("Komisi menunggu garansi:", "Commission pending warranty:")} ${formatRp(DUMMY_REFERRALS.filter(r => r.state === "menunggu").reduce((sum, r) => sum + r.commission, 0))}`}>
          <button type="button" onClick={() => setTransferOpen(true)} className={walletStyles.primaryAction}>{t("Pindah ke Belanja", "Transfer to Shopping")} <CxIcon icon={ArrowRight} /></button>
          <button type="button" onClick={() => setWithdrawOpen(true)} className={walletStyles.secondaryAction}><CxIcon icon={Landmark} /> {t("Tarik saldo", "Withdraw funds")}</button>
          <Link href="/akun/affiliate" className={walletStyles.secondaryAction}>{t("Dashboard affiliate", "Affiliate dashboard")}</Link>
        </WalletCard>
      </div>

      <section aria-labelledby="mutasi-title" className="mt-4 overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-5 sm:px-6">
          <div>
            <h2 id="mutasi-title" tabIndex={-1} className="scroll-mt-24 text-base font-semibold tracking-tight text-stone-900">{t("Mutasi dua saldo", "Balance activity")}</h2>
          </div>
          <Segmented label={t("Filter kantong saldo", "Filter balance")} value={wallet} onChange={setWallet} options={WALLET_OPTIONS.map(o => ({ ...o, label: locale === "en" ? ({ "Semua saldo": "All balances", "Saldo Belanja": "Shopping Balance", "Saldo Affiliate": "Affiliate Balance" } as Record<string, string>)[o.label] : o.label }))} />
        </div>
        <div className="border-t border-stone-200 px-5 py-3.5 sm:px-6">
          <Segmented label={t("Filter jenis mutasi", "Filter activity type")} value={kind} onChange={setKind} options={KIND_OPTIONS.map(o => ({ ...o, label: locale === "en" ? ({ "Semua": "All", "Belanja": "Shopping", "Komisi": "Commission", "Penarikan": "Withdrawal" } as Record<string, string>)[o.label] || o.label : o.label }))} />
        </div>

        {entries.length === 0 ? (
          <div className="border-t border-stone-200 px-6 py-12 text-center">
            <p className="text-[13px] font-medium text-stone-900">{t("Belum ada mutasi pada filter ini.", "No activity for this filter.")}</p>
            <button
              type="button"
              onClick={() => { setWallet("semua"); setKind("semua"); }}
              className="mt-3 inline-flex min-h-9 items-center rounded-md border border-stone-200 bg-stone-50 px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              {t("Atur ulang filter", "Reset filters")}
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-stone-200 border-t border-stone-200">
            {entries.map((entry) => {
              const pending = entry.kind === "komisi_pending";
              const affiliate = entry.wallet === "affiliate";
              const flow = pending ? "pending" : entry.amount >= 0 ? "in" : "out";
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedEntry(entry)}
                    className="flex w-full items-center gap-3.5 px-5 py-4 text-left transition hover:bg-stone-50 sm:px-6"
                  >
                    <span
                      aria-hidden
                      className="cx-ledger-icon"
                      data-flow={flow}
                    >
                      <CxIcon icon={pending ? Clock3 : entry.amount >= 0 ? ArrowDownLeft : ArrowUpRight} size={18} strokeWidth={2.2} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="truncate text-[13px] font-semibold leading-snug text-stone-900">{translate(entry.title)}</span>
                        <span className="cx-ledger-wallet">
                          <span aria-hidden className={cx("h-1.5 w-1.5 rounded-full", affiliate ? "bg-amber-500" : "bg-stone-400")} />
                          {affiliate ? t("Saldo Affiliate", "Affiliate Balance") : t("Saldo Belanja", "Shopping Balance")}
                        </span>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] leading-normal text-stone-500">
                        <span>{translate(entry.note)}</span>
                        <span aria-hidden className="opacity-40">•</span>
                        <span>{translate(entry.timeLabel)} WIB</span>
                        {entry.refCode ? (
                          <>
                            <span aria-hidden className="opacity-40">•</span>
                            <span className="cx-num font-mono text-[11.5px]">{entry.refCode}</span>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="cx-num cx-ledger-amount text-[13px] font-semibold tracking-tight" data-flow={flow}>{formatSignedRp(entry.amount)}</p>
                      <p className="cx-num mt-1 text-[12px] text-stone-500">
                        {pending ? t("Menunggu garansi", "Pending warranty") : `${t("Saldo", "Balance")} ${formatRp(entry.balanceAfter)}`}
                      </p>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Sheet
        open={selectedEntry !== null}
        onClose={() => setSelectedEntry(null)}
        title={selectedEntry ? translate(selectedEntry.title) : ""}
        desc={selectedEntry ? translate(selectedEntry.note) : undefined}
        footer={
          selectedEntry ? (
            <>
              <button type="button" onClick={() => setSelectedEntry(null)} className="cx-order-secondary">{t("Tutup", "Close")}</button>
              {selectedEntry.refCode && /^AX[VGP]-/.test(selectedEntry.refCode) && (
                <Link href={`/akun/pesanan?q=${encodeURIComponent(selectedEntry.refCode)}`} className="cx-order-action cx-primary">
                  {t("Lihat pesanan", "View order")} <ArrowRight size={14} aria-hidden />
                </Link>
              )}
            </>
          ) : undefined
        }
      >
        {selectedEntry && (
          <div className="cx-receipt">
            <div className="cx-receipt-amount">
              <span className="text-xs text-stone-600">{t("Nominal mutasi", "Transaction amount")}</span>
              <strong
                className="cx-num cx-ledger-amount font-display text-[28px] font-semibold tracking-tight"
                data-flow={selectedEntry.kind === "komisi_pending" ? "pending" : selectedEntry.amount >= 0 ? "in" : "out"}
              >
                {formatSignedRp(selectedEntry.amount)}
              </strong>
              <Badge tone={LEDGER_KIND_META[selectedEntry.kind].tone === "in" ? "success" : LEDGER_KIND_META[selectedEntry.kind].tone === "pending" ? "gold" : "neutral"}>
                {t(LEDGER_KIND_META[selectedEntry.kind].label, LEDGER_KIND_META[selectedEntry.kind].english)}
              </Badge>
            </div>
            <dl className="cx-receipt-rows">
              <div><dt>{t("Kantong saldo", "Wallet")}</dt><dd>{selectedEntry.wallet === "affiliate" ? "Saldo Affiliate" : t("Saldo Belanja", "Shopping Balance")}</dd></div>
              <div><dt>{t("Waktu", "Time")}</dt><dd>{translate(selectedEntry.timeLabel)} WIB</dd></div>
              {selectedEntry.refCode && <div><dt>{t("Referensi", "Reference")}</dt><dd className="font-mono text-xs">{selectedEntry.refCode}</dd></div>}
              <div>
                <dt>{t("Saldo setelahnya", "Balance after")}</dt>
                <dd>{selectedEntry.kind === "komisi_pending" ? t("Menunggu garansi selesai", "Awaiting warranty completion") : formatRp(selectedEntry.balanceAfter)}</dd>
              </div>
            </dl>
          </div>
        )}
      </Sheet>

      <TransferSheet open={transferOpen} onClose={() => setTransferOpen(false)} />
      <WithdrawSheet
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        onSwitchToTransfer={() => {
          setWithdrawOpen(false);
          setTransferOpen(true);
        }}
      />
    </div>
  );
}
