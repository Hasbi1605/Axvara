"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, CircleAlert, Landmark, Lock, Trash2 } from "lucide-react";
import { Collapse } from "@/components/ui/Collapse";
import { CxIcon } from "@/components/console/CxIcon";
import { Badge, FieldError, Panel, PanelHeader, Sheet, Skeleton } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { clearConsoleCachedProfile, useConsoleProfile } from "@/components/console/useConsoleProfile";
import { useConsoleWallet } from "@/components/console/useConsoleWallet";
import { useBuyerAuth } from "@/components/console/ClerkRuntimeContext";
import { accountAdapter } from "@/lib/console/auth-adapter";
import { walletAmount } from "@/lib/i18n/wallet";
import { formatWibDateTime, formatWibMonthYear, type AccountOrdersResponse } from "@/lib/console/orders";
import { isValidWaNumber } from "@/lib/order-contact";
import { PAYOUT_BANK_OPTIONS, payoutBankLabel } from "@/lib/wallet/payout-banks";
import { useOptionalToast } from "@/components/ui/Toast";

export default function ConsoleSettingsPage() {
  const router = useRouter();
  const buyerAuth = useBuyerAuth();
  const toast = useOptionalToast();
  const { profile, loading: profileLoading, saveProfile: persistProfile, savePayoutBank } = useConsoleProfile();
  const { wallet } = useConsoleWallet();
  const { locale, setLocale, t } = useConsolePreferences();

  const [accountAction, setAccountAction] = useState<"sessions" | "delete" | null>(null);
  const [name, setName] = useState<string>(profile?.name ?? "");
  const [wa, setWa] = useState<string>(profile?.wa ?? "");
  const email = profile?.email ?? "";
  const avatarUrl = profile?.imageUrl?.trim() || null;
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [nameError, setNameError] = useState("");
  const [waError, setWaError] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  // Payout bank card state
  const [bankCode, setBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  const [bankError, setBankError] = useState("");
  const [bankConfirmOpen, setBankConfirmOpen] = useState(false);
  const [savingBank, setSavingBank] = useState(false);

  // Real active orders count for delete-account guard
  const [activeOrdersCount, setActiveOrdersCount] = useState<number | null>(null);

  // Guest order claim state
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimCode, setClaimCode] = useState("");
  const [claimAccessCode, setClaimAccessCode] = useState("");
  const [claimError, setClaimError] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimResult, setClaimResult] = useState<{ kind: "existing" | "linked"; code: string } | null>(null);

  // Delete account confirmation
  const [deleteEmail, setDeleteEmail] = useState("");
  const [deletePin, setDeletePin] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  useEffect(() => {
    if (!profile) return;
    setName(profile.name);
    setWa(profile.wa);
  }, [profile]);

  useEffect(() => {
    if (accountAction !== "delete") return;
    let active = true;
    void fetch("/api/account/orders?limit=1", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AccountOrdersResponse | null) => {
        if (active && data?.ok) setActiveOrdersCount(data.summary.activeOrders);
      })
      .catch(() => {
        if (active) setActiveOrdersCount(null);
      });
    return () => {
      active = false;
    };
  }, [accountAction]);

  const saveProfile = async () => {
    let hasErr = false;
    const trimmedName = name.trim();
    const trimmedWa = wa.trim();
    if (trimmedName.length < 2) {
      setNameError(t("Masukkan nama minimal 2 karakter.", "Enter a name with at least 2 characters."));
      hasErr = true;
    } else {
      setNameError("");
    }
    if (!trimmedWa) {
      setWaError(t("Nomor WhatsApp wajib diisi dan tidak dapat dikosongkan.", "A WhatsApp number is required and cannot be empty."));
      hasErr = true;
    } else if (!isValidWaNumber(trimmedWa)) {
      setWaError(t("Masukkan nomor WhatsApp yang valid (08… atau format internasional +62…).", "Enter a valid WhatsApp number (08… or international +62…)."));
      hasErr = true;
    } else {
      setWaError("");
    }
    if (hasErr) return;

    setSavingProfile(true);
    try {
      await persistProfile({ name: trimmedName, wa: trimmedWa });
      toast.success(t("Perubahan profil berhasil disimpan.", "Profile changes saved."));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      toast.error(
        msg && msg !== "profile_update_failed" && msg !== "profile_service_unavailable"
          ? msg
          : t("Gagal menyimpan perubahan profil.", "Could not save profile changes."),
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const requestSaveBank = () => {
    const cleanNumber = accountNumber.replace(/[\s-]+/g, "").trim();
    const cleanName = accountName.replace(/\s+/g, " ").trim();
    if (!bankCode) {
      setBankError(t("Pilih nama bank atau e-wallet terlebih dahulu.", "Please choose a bank or e-wallet."));
      return;
    }
    if (!/^\d{8,20}$/.test(cleanNumber)) {
      setBankError(t("Nomor rekening harus berupa 8–20 digit angka.", "Account number must be 8–20 digits."));
      return;
    }
    if (cleanName.length < 2 || cleanName.length > 80) {
      setBankError(t("Masukkan nama pemilik rekening sesuai buku tabungan (min. 2 karakter).", "Enter account holder name (min. 2 characters)."));
      return;
    }
    setBankError("");
    setBankConfirmOpen(true);
  };

  const confirmSaveBank = async () => {
    const cleanNumber = accountNumber.replace(/[\s-]+/g, "").trim();
    const cleanName = accountName.replace(/\s+/g, " ").trim();
    setSavingBank(true);
    setBankError("");
    try {
      await savePayoutBank({
        bankCode,
        accountNumber: cleanNumber,
        accountName: cleanName,
      });
      setBankConfirmOpen(false);
      toast.success(t("Rekening bank tersimpan dan dikunci permanen.", "Bank account saved and permanently locked."));
    } catch (err) {
      setBankConfirmOpen(false);
      const msg = err instanceof Error ? err.message : "";
      setBankError(
        msg && msg !== "payout_bank_update_failed" && msg !== "profile_service_unavailable"
          ? msg
          : t("Gagal menyimpan rekening bank. Coba lagi sebentar.", "Could not save bank account. Please try again."),
      );
    } finally {
      setSavingBank(false);
    }
  };

  const submitClaim = async () => {
    const code = claimCode.trim().toUpperCase();
    if (!/^(?:AXV|AXG|AXP)-\d{8}-[A-Z0-9]{8}$/.test(code)) {
      setClaimError(t("Format kode pesanan harus AXV-/AXG-/AXP-YYYYMMDD-XXXXXXXX.", "Order code must match AXV-/AXG-/AXP-YYYYMMDD-XXXXXXXX."));
      setClaimResult(null);
      return;
    }
    setClaimBusy(true);
    setClaimError("");
    setClaimResult(null);
    try {
      const res = await accountAdapter.claimOrder(code, claimAccessCode.trim() || undefined);
      if (res.kind === "error") {
        setClaimError(res.message);
        return;
      }
      setClaimResult({ kind: res.alreadyClaimed ? "existing" : "linked", code: res.code });
      setClaimCode("");
      setClaimAccessCode("");
      toast.success(
        res.alreadyClaimed
          ? t(`Pesanan ${res.code} sudah ada di akun Anda.`, `Order ${res.code} is already linked.`)
          : t(`Pesanan ${res.code} ditautkan ke akun.`, `Order ${res.code} linked to your account.`),
      );
    } finally {
      setClaimBusy(false);
    }
  };

  const revokeAllDevices = async () => {
    try {
      await accountAdapter.revokeOtherSessions();
      setAccountAction(null);
      toast.success(t("Semua sesi perangkat lain telah dikeluarkan.", "All other device sessions signed out."));
    } catch {
      toast.error(t("Gagal mengeluarkan sesi perangkat lain.", "Could not sign out other device sessions."));
    }
  };

  const zeroShopping = wallet?.shopping === 0;
  const zeroAffiliate = wallet?.affiliate === 0;
  const noActiveOrders = activeOrdersCount === 0;
  const emailMatches = Boolean(email) && deleteEmail.trim().toLowerCase() === email.trim().toLowerCase();
  const pinReady = !profile?.hasPin || /^\d{6}$/.test(deletePin);
  const canDelete = zeroShopping && zeroAffiliate && noActiveOrders && emailMatches && pinReady;

  const submitDeleteAccount = async () => {
    if (!canDelete) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      const res = await accountAdapter.deleteAccount(deleteEmail.trim(), profile?.hasPin ? deletePin : undefined);
      if (res.kind === "error") {
        setDeleteError(res.message);
        return;
      }
      clearConsoleCachedProfile();
      toast.success(t("Akun Anda telah dihapus permanen.", "Your account has been permanently deleted."));
      if (buyerAuth.clerkEnabled) {
        await buyerAuth.signOut("/");
      } else {
        router.replace("/");
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  const joinedLabel = formatWibMonthYear(profile?.createdAt, locale);
  const payoutBank = profile?.payoutBank ?? null;
  const bankOptions = PAYOUT_BANK_OPTIONS.filter((opt) => opt.kind === "bank");
  const ewalletOptions = PAYOUT_BANK_OPTIONS.filter((opt) => opt.kind === "ewallet");
  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "AX";
  const inputCls =
    "h-10 w-full rounded-md border border-stone-200 bg-stone-50 px-3.5 text-[13px] text-stone-900 placeholder:text-stone-500";

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          {t("Pengaturan", "Settings")}
        </h1>
      </div>

      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <Panel labelledBy="profil-title">
          <PanelHeader id="profil-title" title={t("Profil", "Profile")} />
          <div className="space-y-4">
            <div className="flex items-center gap-4">
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-stone-200 font-display text-base font-bold text-stone-700">
                {avatarUrl && !avatarFailed ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    ref={(el) => {
                      if (el && el.complete && el.naturalWidth === 0) setAvatarFailed(true);
                    }}
                    src={avatarUrl}
                    alt=""
                    width={56}
                    height={56}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                    draggable={false}
                    onError={() => setAvatarFailed(true)}
                  />
                ) : (
                  initials
                )}
              </span>
              {profileLoading && !profile ? (
                <div className="space-y-2" role="status" aria-label={t("Memuat profil…", "Loading profile…")}>
                  <Skeleton className="h-4 w-36 rounded-md" />
                  <Skeleton className="h-3.5 w-28 rounded-md" />
                </div>
              ) : (
                <div className="cx-fade-in">
                  <p className="text-[13px] font-medium text-stone-900">{name || t("Akun AXVARA", "AXVARA Account")}</p>
                  {joinedLabel ? (
                    <p className="mt-0.5 text-sm text-stone-600">
                      {t(`Member sejak ${joinedLabel}`, `Member since ${joinedLabel}`)}
                    </p>
                  ) : null}
                </div>
              )}
            </div>
            <div>
              <label htmlFor="pf-name" className="mb-1.5 block text-[13px] font-medium text-stone-900">
                {t("Nama", "Name")}
              </label>
              <input
                id="pf-name"
                value={name}
                onChange={(e) => { setName(e.target.value); setNameError(""); }}
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? "pf-name-err" : undefined}
                className={inputCls}
                autoComplete="name"
              />
              {nameError && <FieldError id="pf-name-err">{nameError}</FieldError>}
            </div>
            <div>
              <label htmlFor="pf-wa" className="mb-1.5 block text-[13px] font-medium text-stone-900">
                {t("Nomor WhatsApp", "WhatsApp number")}
              </label>
              <input
                id="pf-wa"
                value={wa}
                onChange={(e) => { setWa(e.target.value); setWaError(""); }}
                aria-invalid={Boolean(waError)}
                aria-describedby={waError ? "pf-wa-err" : undefined}
                className={inputCls}
                autoComplete="tel"
                inputMode="tel"
              />
              {waError && <FieldError id="pf-wa-err">{waError}</FieldError>}
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="pf-email" className="text-[13px] font-medium text-stone-900">Email</label>
                {email ? <Badge tone="success">{t("Terverifikasi", "Verified")}</Badge> : null}
              </div>
              <input id="pf-email" value={email} readOnly aria-readonly="true" className={inputCls + " opacity-75"} />
            </div>
            <button
              type="button"
              disabled={savingProfile}
              onClick={() => void saveProfile()}
              className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700 active:translate-y-px disabled:opacity-60"
            >
              {savingProfile ? t("Menyimpan…", "Saving…") : t("Simpan profil", "Save profile")}
            </button>
          </div>
        </Panel>

        <div className="min-w-0 space-y-5">
          <section id="rekening-bank" aria-labelledby="bank-title" className="cx-panel min-w-0 p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] border border-stone-200 bg-stone-50 text-stone-700">
                  <CxIcon icon={Landmark} size={18} />
                </span>
                <div className="min-w-0">
                  <h2 id="bank-title" className="text-base font-semibold tracking-tight text-stone-900">
                    {t("Rekening Bank", "Bank Account")}
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-stone-600">
                    {t("Untuk penarikan komisi (Permanen)", "For commission withdrawals (Permanent)")}
                  </p>
                </div>
              </div>
              <Badge tone={payoutBank ? "success" : "neutral"}>
                {payoutBank ? t("Terkunci", "Locked") : t("Belum diatur", "Not set")}
              </Badge>
            </div>

            {payoutBank ? (
              <div className="space-y-4">
                <dl className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-stone-50 px-4 text-[13px]">
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="text-stone-600">{t("Bank / E-Wallet", "Bank / E-Wallet")}</dt>
                    <dd className="font-semibold text-stone-900">{payoutBank.bankLabel}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="text-stone-600">{t("Nomor Rekening", "Account Number")}</dt>
                    <dd className="cx-num font-mono font-semibold text-stone-900">{payoutBank.accountNumber}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 py-2.5">
                    <dt className="text-stone-600">{t("Nama Pemilik", "Account Holder")}</dt>
                    <dd className="font-medium text-stone-900">{payoutBank.accountName}</dd>
                  </div>
                  {payoutBank.lockedAt ? (
                    <div className="flex items-center justify-between gap-3 py-2.5 text-xs">
                      <dt className="text-stone-500">{t("Tersimpan sejak", "Saved since")}</dt>
                      <dd className="text-stone-600">{formatWibDateTime(payoutBank.lockedAt, locale)}</dd>
                    </div>
                  ) : null}
                </dl>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock size={13} className="shrink-0 text-stone-500" aria-hidden />
                    {t(
                      "Rekening dikunci permanen. Hubungi admin jika perlu perubahan.",
                      "Locked permanently. Contact admin if you need changes.",
                    )}
                  </span>
                  <Link href="/akun/affiliate" className="font-semibold text-teal-800 hover:underline">
                    {t("Tarik komisi →", "Withdraw commission →")}
                  </Link>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label htmlFor="bank-code" className="mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.04em] text-stone-600">
                    {t("Nama Bank", "Bank Name")}
                  </label>
                  <select
                    id="bank-code"
                    value={bankCode}
                    onChange={(e) => {
                      setBankCode(e.target.value);
                      if (bankError) setBankError("");
                    }}
                    className={inputCls}
                  >
                    <option value="">{t("Pilih Bank / E-Wallet", "Select Bank / E-Wallet")}</option>
                    <optgroup label={t("Bank", "Banks")}>
                      {bankOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="E-Wallet">
                      {ewalletOptions.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                <div>
                  <label htmlFor="bank-account-number" className="mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.04em] text-stone-600">
                    {t("Nomor Rekening", "Account Number")}
                  </label>
                  <input
                    id="bank-account-number"
                    inputMode="numeric"
                    autoComplete="off"
                    value={accountNumber}
                    onChange={(e) => {
                      setAccountNumber(e.target.value.replace(/[^\d\s-]/g, ""));
                      if (bankError) setBankError("");
                    }}
                    placeholder={t("Contoh: 1234567890", "Example: 1234567890")}
                    className={`${inputCls} cx-num font-mono`}
                  />
                </div>

                <div>
                  <label htmlFor="bank-account-name" className="mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.04em] text-stone-600">
                    {t("Nama Pemilik", "Account Holder Name")}
                  </label>
                  <input
                    id="bank-account-name"
                    autoComplete="name"
                    maxLength={80}
                    value={accountName}
                    onChange={(e) => {
                      setAccountName(e.target.value);
                      if (bankError) setBankError("");
                    }}
                    placeholder={t("Sesuai buku tabungan", "As shown on bank account")}
                    className={inputCls}
                  />
                </div>

                {bankError ? <FieldError id="bank-err">{bankError}</FieldError> : null}

                <p className="text-xs leading-relaxed text-stone-500">
                  {t(
                    "Pastikan data sesuai. Setelah disimpan, rekening akan dikunci permanen demi keamanan penarikan komisi.",
                    "Double-check your details. Once saved, the account locks permanently to protect your payouts.",
                  )}
                </p>

                <button
                  type="button"
                  disabled={savingBank}
                  onClick={requestSaveBank}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700 active:translate-y-px disabled:opacity-60"
                >
                  {savingBank ? t("Menyimpan…", "Saving…") : t("Simpan rekening", "Save bank account")}
                </button>
              </div>
            )}
          </section>

          <section className="cx-panel p-5 sm:p-6" aria-labelledby="claim-guest-title">
            <button
              type="button"
              id="claim-guest-title"
              aria-expanded={claimOpen}
              aria-controls="claim-guest-panel"
              onClick={() => setClaimOpen((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 text-left font-semibold text-stone-900"
            >
              <span>{t("Tautkan pesanan tamu", "Link a guest order")}</span>
              <ChevronDown
                aria-hidden
                size={16}
                className={`shrink-0 text-stone-500 transition-transform duration-200 ${claimOpen ? "rotate-180" : ""}`}
              />
            </button>
            <Collapse open={claimOpen} id="claim-guest-panel">
              <div className="mt-4 space-y-3 border-t border-stone-200 pt-4">
                <p className="text-xs leading-relaxed text-stone-600">
                  {t(
                    "Pernah checkout sebelum punya akun? Masukkan nomor invoice (dan kode akses jika email berbeda) untuk menggabungkannya ke riwayat pesanan Anda.",
                    "Checked out as a guest before signing up? Enter your invoice number (and order access code if the email differs) to add it to your account.",
                  )}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="claim-code" className="mb-1 block text-xs font-medium text-stone-900">
                      {t("Nomor invoice", "Invoice number")}
                    </label>
                    <input
                      id="claim-code"
                      value={claimCode}
                      onChange={(e) => { setClaimCode(e.target.value.toUpperCase()); setClaimError(""); }}
                      placeholder="AXV-20261204-XXXXXXXX"
                      className={`${inputCls} font-mono uppercase`}
                    />
                  </div>
                  <div>
                    <label htmlFor="claim-access" className="mb-1 block text-xs font-medium text-stone-900">
                      {t("PIN / Kode akses (opsional)", "Order PIN / code (optional)")}
                    </label>
                    <input
                      id="claim-access"
                      value={claimAccessCode}
                      onChange={(e) => { setClaimAccessCode(e.target.value); setClaimError(""); }}
                      autoComplete="off"
                      placeholder={t("Opsional jika email sama", "Optional if email matches")}
                      className={inputCls}
                    />
                  </div>
                </div>
                {claimError && <FieldError id="claim-err">{claimError}</FieldError>}
                {claimResult && (
                  <div
                    role="status"
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800"
                  >
                    <p className="font-semibold">
                      {claimResult.kind === "existing"
                        ? t(`Pesanan ${claimResult.code} sudah ada di riwayat akun Anda.`, `Order ${claimResult.code} is already in your account history.`)
                        : t(`Pesanan ${claimResult.code} berhasil ditautkan ke akun Anda.`, `Order ${claimResult.code} has been linked to your account.`)}
                    </p>
                    <Link href={`/akun/pesanan?q=${encodeURIComponent(claimResult.code)}`} className="mt-1 inline-block font-semibold underline">
                      {t("Lihat pesanan", "View order")} →
                    </Link>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={claimBusy}
                    onClick={() => void submitClaim()}
                    className="inline-flex min-h-9 cursor-pointer items-center rounded-md cx-primary px-3.5 text-xs font-semibold text-white disabled:opacity-60"
                  >
                    {claimBusy ? t("Memeriksa…", "Checking…") : t("Verifikasi & tautkan", "Verify & link")}
                  </button>
                  <Link href="/lacak-pesanan" className="text-xs font-semibold text-teal-800 underline">
                    {t("Lacak pesanan publik", "Public order tracker")}
                  </Link>
                </div>
              </div>
            </Collapse>
          </section>

          <Panel labelledBy="pref-title">
            <PanelHeader id="pref-title" title={t("Bahasa & mata uang", "Language & currency")} />
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="pref-locale" className="mb-1.5 block text-[13px] font-medium text-stone-900">
                  {t("Bahasa", "Language")}
                </label>
                <select
                  id="pref-locale"
                  value={locale}
                  onChange={(e) => { setLocale(e.target.value as "id" | "en"); }}
                  className="h-10 w-full rounded-md border border-stone-200 bg-stone-50 px-3.5 text-[13px] text-stone-900"
                >
                  <option value="id">Indonesia</option>
                  <option value="en">English</option>
                </select>
              </div>
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-stone-900">{t("Mata uang", "Currency")}</p>
                <p className="text-[13px] text-stone-600">Rupiah (IDR)</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-stone-500">
              {t("Saldo dan harga ditampilkan dalam Rupiah.", "Balances and prices are displayed in rupiah.")}
            </p>
          </Panel>
        </div>
      </div>

      <section aria-labelledby="zona-title" className="rounded-lg border border-rose-200 bg-rose-50 p-4 sm:p-5">
        <h2 id="zona-title" className="text-base font-semibold text-rose-800">{t("Zona akun", "Account management")}</h2>
        <p className="mt-1 text-[13px] text-stone-600">
          {t("Penghapusan akun memerlukan seluruh saldo Rp0 dan tanpa pesanan aktif.", "Deleting your account requires zero balances and no active orders.")}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAccountAction("sessions")}
            className="inline-flex min-h-10 cursor-pointer items-center rounded-md border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-200 active:translate-y-px"
          >
            {t("Keluar semua perangkat lain", "Sign out all other devices")}
          </button>
          <button
            type="button"
            onClick={() => {
              setDeleteEmail("");
              setDeletePin("");
              setDeleteError("");
              setAccountAction("delete");
            }}
            className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-rose-300 bg-rose-50 px-4 text-sm font-semibold text-rose-800 transition hover:bg-rose-100 active:translate-y-px"
          >
            <CxIcon icon={Trash2} /> {t("Hapus akun", "Delete account")}
          </button>
        </div>
      </section>

      <Sheet
        open={bankConfirmOpen}
        onClose={() => !savingBank && setBankConfirmOpen(false)}
        title={t("Simpan & kunci rekening permanen?", "Save & lock bank account permanently?")}
        desc={t(
          "Periksa kembali rincian rekening di bawah ini. Setelah dikonfirmasi, perubahan rekening hanya bisa dilakukan oleh admin AXVARA.",
          "Review the account details below. Once confirmed, only AXVARA admin can modify or reset it.",
        )}
        footer={
          <>
            <button
              type="button"
              disabled={savingBank}
              onClick={() => setBankConfirmOpen(false)}
              className="cx-order-secondary cursor-pointer"
            >
              {t("Periksa lagi", "Review again")}
            </button>
            <button
              type="button"
              disabled={savingBank}
              onClick={() => void confirmSaveBank()}
              className="cx-order-action cx-primary cursor-pointer"
            >
              {savingBank ? t("Menyimpan…", "Saving…") : t("Ya, simpan permanen", "Yes, lock permanently")}
            </button>
          </>
        }
      >
        <dl className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-stone-50 px-4 text-[13px]">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-600">{t("Bank / E-Wallet", "Bank / E-Wallet")}</dt>
            <dd className="font-semibold text-stone-900">{payoutBankLabel(bankCode)}</dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-600">{t("Nomor Rekening", "Account Number")}</dt>
            <dd className="cx-num font-mono font-semibold text-stone-900">
              {accountNumber.replace(/[\s-]+/g, "").trim()}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-stone-600">{t("Nama Pemilik", "Account Holder")}</dt>
            <dd className="font-medium text-stone-900">{accountName.replace(/\s+/g, " ").trim()}</dd>
          </div>
        </dl>
      </Sheet>

      <Sheet
        open={accountAction !== null}
        onClose={() => setAccountAction(null)}
        title={accountAction === "delete" ? t("Hapus akun permanen", "Delete account permanently") : t("Keluar semua perangkat lain", "Sign out all other devices")}
        footer={
          accountAction === "sessions" ? (
            <>
              <button type="button" onClick={() => setAccountAction(null)} className="cx-order-secondary cursor-pointer">
                {t("Batal", "Cancel")}
              </button>
              <button type="button" onClick={() => void revokeAllDevices()} className="cx-order-action cx-primary cursor-pointer">
                {t("Ya, keluarkan semua", "Yes, sign out all")}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => setAccountAction(null)} className="cx-order-secondary cursor-pointer">
                {t("Batal", "Cancel")}
              </button>
              <button
                type="button"
                disabled={!canDelete || deleteBusy}
                onClick={() => void submitDeleteAccount()}
                className="cx-order-action cursor-pointer border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100 disabled:opacity-50"
              >
                {deleteBusy ? t("Menghapus…", "Deleting…") : t("Hapus akun permanen", "Delete account permanently")}
              </button>
            </>
          )
        }
      >
        {accountAction === "delete" ? (
          <div className="space-y-4 text-sm text-stone-600">
            <p>
              {t(
                "Penghapusan akun bersifat permanen dan tidak bisa dibatalkan. Penuhi seluruh syarat berikut:",
                "Account deletion is permanent and irreversible. Meet all requirements below:",
              )}
            </p>
            <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-3.5 text-xs">
              <li className="flex items-center justify-between gap-2 py-2.5">
                <span className="flex items-center gap-2">
                  {zeroShopping ? <Check size={14} className="text-emerald-700" /> : <CircleAlert size={14} className="text-amber-700" />}
                  {t("Saldo Belanja Rp0", "Shopping Balance Rp0")}
                </span>
                {zeroShopping ? (
                  <Badge tone="success">{t("Terpenuhi", "Met")}</Badge>
                ) : (
                  <Link href="/akun/saldo" className="font-semibold text-teal-800 underline">
                    {wallet ? walletAmount(wallet.shopping, locale) : "—"}
                  </Link>
                )}
              </li>
              <li className="flex items-center justify-between gap-2 py-2.5">
                <span className="flex items-center gap-2">
                  {zeroAffiliate ? <Check size={14} className="text-emerald-700" /> : <CircleAlert size={14} className="text-amber-700" />}
                  {t("Saldo Affiliate Rp0", "Affiliate Balance Rp0")}
                </span>
                {zeroAffiliate ? (
                  <Badge tone="success">{t("Terpenuhi", "Met")}</Badge>
                ) : (
                  <Link href="/akun/saldo" className="font-semibold text-teal-800 underline">
                    {wallet ? walletAmount(wallet.affiliate, locale) : "—"}
                  </Link>
                )}
              </li>
              <li className="flex items-center justify-between gap-2 py-2.5">
                <span className="flex items-center gap-2">
                  {noActiveOrders ? <Check size={14} className="text-emerald-700" /> : <CircleAlert size={14} className="text-amber-700" />}
                  {t("Tidak ada pesanan aktif", "No active orders")}
                </span>
                {activeOrdersCount === null ? (
                  <span className="text-stone-500">{t("Memeriksa…", "Checking…")}</span>
                ) : noActiveOrders ? (
                  <Badge tone="success">{t("Terpenuhi", "Met")}</Badge>
                ) : (
                  <Link href="/akun/pesanan" className="font-semibold text-teal-800 underline">
                    {activeOrdersCount} {t("aktif", "active")}
                  </Link>
                )}
              </li>
            </ul>
            <div>
              <label htmlFor="delete-confirm-email" className="mb-1.5 block text-xs font-medium text-stone-900">
                {t("Ketik email akun Anda untuk konfirmasi", "Type your account email to confirm")}
              </label>
              <input
                id="delete-confirm-email"
                type="email"
                autoComplete="off"
                value={deleteEmail}
                onChange={(e) => { setDeleteEmail(e.target.value); setDeleteError(""); }}
                placeholder={email || "nama@email.com"}
                className={inputCls}
              />
            </div>
            {profile?.hasPin && (
              <div>
                <label htmlFor="delete-confirm-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
                  {t("PIN Transaksi (6 angka)", "Transaction PIN (6 digits)")}
                </label>
                <input
                  id="delete-confirm-pin"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  placeholder="••••••"
                  value={deletePin}
                  onChange={(e) => { setDeletePin(e.target.value.replace(/\D/g, "")); setDeleteError(""); }}
                  className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
                />
              </div>
            )}
            {deleteError && <FieldError id="delete-account-err">{deleteError}</FieldError>}
          </div>
        ) : (
          <p className="text-sm text-stone-600">
            {t(
              "Perangkat lain akan keluar dari akun web. Sesi ini dan tautan Wallet Telegram tetap aktif.",
              "Other web sessions will be signed out. This session and the Telegram Wallet link remain active.",
            )}
          </p>
        )}
      </Sheet>
    </div>
  );
}
