"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { Badge, FieldError, Panel, PanelHeader, Sheet, Skeleton, cx } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { cacheConsoleSessionUser, useConsoleProfile } from "@/components/console/useConsoleProfile";
import { accountAdapter, type AccountSession, type AuthAdapter } from "@/lib/console/auth-adapter";
import type { BuyerNotifPrefs } from "@/lib/buyer-account/store";
import { useConsoleWallet } from "./useConsoleWallet";
import { useOptionalToast } from "@/components/ui/Toast";

type NotifPrefs = BuyerNotifPrefs;

function SwitchToggle({
  id,
  checked,
  disabled = false,
  onToggle,
  label,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onToggle?: () => void;
  label: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={cx(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-transparent transition-colors",
        checked ? "bg-teal-700" : "bg-stone-300",
        disabled ? "cursor-not-allowed opacity-75" : "cursor-pointer",
      )}
    >
      <span
        aria-hidden
        className={cx(
          "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-6" : "translate-x-1",
        )}
      />
    </button>
  );
}

export default function ConsoleSecurityView({
  adapter = accountAdapter,
  botUrl = null,
}: {
  adapter?: AuthAdapter;
  botUrl?: string | null;
}) {
  const { t } = useConsolePreferences();
  const { profile, refreshProfile } = useConsoleProfile();
  const toast = useOptionalToast();
  const { wallet } = useConsoleWallet();

  // Account identity & server security flags
  const [userEmail, setUserEmail] = useState<string>(profile?.email ?? "");
  const [hasGoogle, setHasGoogle] = useState<boolean>(Boolean(profile?.hasGoogle));
  const [hasPassword, setHasPassword] = useState<boolean>(Boolean(profile?.hasPassword));
  const [hasPin, setHasPin] = useState<boolean>(Boolean(profile?.hasPin));
  const [totpEnabled, setTotpEnabled] = useState<boolean>(Boolean(profile?.totpEnabled));
  const [sessionLoaded, setSessionLoaded] = useState(Boolean(profile));

  // PIN change/create state
  const [pinSheetOpen, setPinSheetOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinError, setPinError] = useState("");
  const [pinUpdated, setPinUpdated] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);

  // PIN reset ("Lupa PIN") state with email OTP step-up
  const [resetSheetOpen, setResetSheetOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetOtp, setResetOtp] = useState("");
  const [resetChallengeToken, setResetChallengeToken] = useState("");
  const [resetOtpSent, setResetOtpSent] = useState(false);
  const [resetOtpInfo, setResetOtpInfo] = useState("");
  const [resetOtpBusy, setResetOtpBusy] = useState(false);
  const [resetOtpCooldown, setResetOtpCooldown] = useState(0);
  const [resetPinVal, setResetPinVal] = useState("");
  const [resetPinConfirm, setResetPinConfirm] = useState("");
  const [resetError, setResetError] = useState("");
  const [resetBusy, setResetBusy] = useState(false);

  // Sessions state (Clerk active sessions)
  const [sessions, setSessions] = useState<AccountSession[]>([]);
  const [sessionsState, setSessionsState] = useState<"loading" | "ready" | "error">("loading");
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);

  // Notification preferences
  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs>(
    profile?.notifPrefs ?? { orders: true, topup: true, affiliate: true },
  );
  const [notifBusy, setNotifBusy] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setUserEmail(profile.email);
    setHasGoogle(profile.hasGoogle);
    setHasPassword(profile.hasPassword);
    setHasPin(profile.hasPin);
    setTotpEnabled(profile.totpEnabled);
    setNotifPrefs(profile.notifPrefs);
    setSessionLoaded(true);
  }, [profile]);

  const loadSessions = useCallback(async () => {
    setSessionsState("loading");
    const sessionsRes = await adapter.loadSessions();
    if (sessionsRes.kind === "sessions") {
      setSessions(sessionsRes.sessions);
      setSessionsState("ready");
    } else {
      setSessionsState("error");
    }
  }, [adapter]);

  const refreshAccountState = useCallback(async () => {
    if (adapter !== accountAdapter || !profile) {
      const sessionRes = await adapter.loadSession();
      if (sessionRes.kind === "authenticated") {
        cacheConsoleSessionUser(sessionRes.user);
        setUserEmail(sessionRes.user.email);
        setHasGoogle(sessionRes.user.hasGoogle);
        setHasPassword(sessionRes.user.hasPassword);
        setHasPin(sessionRes.user.hasPin);
        setTotpEnabled(sessionRes.user.totpEnabled);
        setNotifPrefs(sessionRes.user.notifPrefs);
      }
      setSessionLoaded(true);
    } else {
      await refreshProfile();
    }
    await loadSessions();
  }, [adapter, loadSessions, profile, refreshProfile]);

  useEffect(() => {
    if (adapter !== accountAdapter) {
      void refreshAccountState();
    } else {
      void loadSessions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter]);

  useEffect(() => {
    if (resetOtpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetOtpCooldown]);

  const closePinSheet = () => {
    setPinSheetOpen(false);
    setCurrentPin("");
    setPin("");
    setPinConfirm("");
    setPinError("");
  };

  const closeResetSheet = () => {
    setResetSheetOpen(false);
    setResetEmail("");
    setResetOtp("");
    setResetChallengeToken("");
    setResetOtpSent(false);
    setResetOtpInfo("");
    setResetOtpCooldown(0);
    setResetPinVal("");
    setResetPinConfirm("");
    setResetError("");
  };

  const toggleNotif = async (key: keyof NotifPrefs) => {
    if (notifBusy) return;
    const previous = notifPrefs;
    const next = { ...previous, [key]: !previous[key] };
    setNotifPrefs(next);
    setNotifBusy(true);
    try {
      const res = await adapter.updateProfile({ notifPrefs: next });
      if (res.kind === "ok") {
        cacheConsoleSessionUser(res.user);
        toast.success(t("Preferensi notifikasi disimpan.", "Notification preferences saved."));
      } else {
        setNotifPrefs(previous);
        toast.error(t("Gagal menyimpan preferensi notifikasi.", "Could not save notification preferences."));
      }
    } catch {
      setNotifPrefs(previous);
      toast.error(t("Gagal menyimpan preferensi notifikasi.", "Could not save notification preferences."));
    } finally {
      setNotifBusy(false);
    }
  };

  const submitPin = async () => {
    if (hasPin && !/^\d{6}$/.test(currentPin)) {
      setPinError(t("Masukkan PIN saat ini (6 angka).", "Enter your current 6-digit PIN."));
      return;
    }
    if (!/^\d{6}$/.test(pin)) {
      setPinError(t("PIN baru harus terdiri dari 6 angka.", "New PIN must be 6 digits."));
      return;
    }
    if (pin !== pinConfirm) {
      setPinError(t("Konfirmasi PIN tidak cocok.", "PIN confirmation does not match."));
      return;
    }
    setPinBusy(true);
    setPinError("");
    try {
      const result = await adapter.updatePin(pin, hasPin ? currentPin : undefined);
      if (result.kind === "authenticated") {
        setHasPin(true);
        setPinUpdated(true);
        closePinSheet();
        toast.success(t("PIN Transaksi berhasil diperbarui.", "Transaction PIN updated."));
        await refreshAccountState();
      } else if (result.kind === "unavailable") {
        setPinError(
          t("Layanan akun sedang tidak tersedia. Coba sebentar lagi.", "Account service is unavailable. Try again shortly."),
        );
      } else if (result.reason === "invalid_current_pin") {
        setPinError(t("PIN saat ini tidak cocok.", "Current PIN does not match."));
      } else if (result.reason === "current_pin_required") {
        setHasPin(true);
        setPinError(t("Masukkan PIN saat ini (6 angka).", "Enter your current 6-digit PIN."));
      } else if (result.reason === "locked") {
        setPinError(
          t("Terlalu banyak percobaan PIN salah. Tunggu hingga 15 menit atau gunakan Reset PIN.", "Too many wrong PIN attempts. Wait up to 15 minutes or use Reset PIN."),
        );
      } else {
        setPinError(
          t("Gunakan kombinasi PIN yang tidak berurutan atau angka kembar.", "Avoid sequential or repeated-digit PINs."),
        );
      }
    } finally {
      setPinBusy(false);
    }
  };

  const requestResetOtp = async () => {
    if (resetOtpBusy || resetOtpCooldown > 0) return;
    if (!adapter.requestPinResetOtp) {
      setResetError(t("Layanan pengiriman OTP belum tersedia saat ini.", "OTP delivery service is currently unavailable."));
      return;
    }
    setResetOtpBusy(true);
    setResetError("");
    setResetOtpInfo("");
    try {
      const result = await adapter.requestPinResetOtp();
      if (result.kind === "ok") {
        setResetChallengeToken(result.challengeToken);
        setResetOtpSent(true);
        setResetOtpCooldown(Math.max(1, Math.round(result.cooldownSeconds)));
        const mins = Math.max(1, Math.round(result.expiresInSeconds / 60));
        setResetOtpInfo(
          t(
            `Kode OTP 6 digit telah dikirim ke ${userEmail || "email akun Anda"}. Berlaku ${mins} menit.`,
            `A 6-digit OTP code has been sent to ${userEmail || "your account email"}. Valid for ${mins} minutes.`,
          ),
        );
        toast.success(t("Kode OTP terkirim ke email akun.", "OTP code sent to your account email."));
      } else if (result.kind === "unavailable") {
        setResetError(t("Layanan akun atau email sedang tidak tersedia. Coba sebentar lagi.", "Account or email service is unavailable. Try again shortly."));
      } else if (result.reason === "cooldown" || result.reason === "rate_limited" || result.reason === "locked") {
        if (result.retryAfterSeconds && result.retryAfterSeconds > 0) {
          setResetOtpCooldown(Math.round(result.retryAfterSeconds));
        }
        setResetError(
          result.message ||
            t("Tunggu sebentar sebelum meminta kode OTP baru.", "Please wait before requesting a new OTP code."),
        );
      } else if (result.reason === "reauth_required" || result.reason === "step_up_failed") {
        setResetError(
          t("Verifikasi sesi gagal. Silakan masuk ulang lalu coba reset PIN kembali.", "Session verification failed. Please sign in again before resetting your PIN."),
        );
      } else {
        setResetError(
          result.message || t("Gagal mengirim kode OTP ke email. Coba lagi.", "Could not send OTP code to email. Please try again."),
        );
      }
    } finally {
      setResetOtpBusy(false);
    }
  };

  const submitResetPin = async () => {
    if (!resetChallengeToken) {
      setResetError(t("Kirim kode OTP ke email akun terlebih dahulu.", "Send the OTP code to your account email first."));
      return;
    }
    if (!/^\d{6}$/.test(resetOtp)) {
      setResetError(t("Masukkan kode OTP 6 angka dari email Anda.", "Enter the 6-digit OTP code from your email."));
      return;
    }
    if (!resetEmail.trim()) {
      setResetError(t("Ketik email akun Anda untuk konfirmasi.", "Enter your account email to confirm."));
      return;
    }
    if (!/^\d{6}$/.test(resetPinVal)) {
      setResetError(t("PIN baru harus terdiri dari 6 angka.", "New PIN must be 6 digits."));
      return;
    }
    if (resetPinVal !== resetPinConfirm) {
      setResetError(t("Konfirmasi PIN baru tidak cocok.", "New PIN confirmation does not match."));
      return;
    }
    setResetBusy(true);
    setResetError("");
    try {
      const result = await adapter.resetPin(resetPinVal, resetEmail.trim(), resetOtp, resetChallengeToken);
      if (result.kind === "authenticated") {
        setHasPin(true);
        setPinUpdated(true);
        closeResetSheet();
        toast.success(t("PIN Transaksi berhasil direset.", "Transaction PIN has been reset."));
        await refreshAccountState();
      } else if (result.kind === "unavailable") {
        setResetError(t("Layanan akun sedang tidak tersedia.", "Account service is unavailable."));
      } else if (result.reason === "email_mismatch") {
        setResetError(t("Email konfirmasi tidak cocok dengan email akun.", "Confirmation email does not match your account email."));
      } else if (result.reason === "invalid_otp" || result.reason === "otp_invalid" || result.reason === "otp_mismatch") {
        setResetError(t("Kode OTP 6 angka salah. Periksa email terbaru Anda.", "Invalid 6-digit OTP code. Check your latest email."));
      } else if (result.reason === "otp_expired" || result.reason === "challenge_expired" || result.reason === "expired") {
        setResetChallengeToken("");
        setResetOtpSent(false);
        setResetError(t("Kode OTP sudah kedaluwarsa. Silakan kirim ulang kode OTP baru.", "OTP code has expired. Please request a new OTP code."));
      } else if (result.reason === "cooldown" || result.reason === "locked" || result.reason === "rate_limited") {
        setResetError(t("Terlalu banyak percobaan gagal. Tunggu beberapa menit sebelum mencoba lagi.", "Too many failed attempts. Wait a few minutes before trying again."));
      } else if (result.reason === "reauth_required" || result.reason === "step_up_failed") {
        setResetError(t("Verifikasi sesi tidak valid. Silakan masuk ulang lalu ulangi reset PIN.", "Session step-up verification failed. Please sign in again and retry."));
      } else {
        setResetError(
          result.message || t("Gunakan kombinasi 6 angka yang tidak lemah atau berurutan.", "Choose a strong 6-digit PIN."),
        );
      }
    } finally {
      setResetBusy(false);
    }
  };

  const revokeOne = async (id: string) => {
    try {
      const next = await adapter.revokeSession(id);
      setSessions(next);
      toast.success(t("Sesi perangkat dikeluarkan.", "Device session signed out."));
    } catch {
      toast.error(t("Gagal mengeluarkan sesi perangkat.", "Could not sign out device session."));
    }
  };

  const revokeOthers = async () => {
    try {
      const next = await adapter.revokeOtherSessions();
      setSessions(next);
      setRevokeAllOpen(false);
      toast.success(t("Semua perangkat lain telah dikeluarkan.", "All other devices signed out."));
    } catch {
      toast.error(t("Gagal mengeluarkan sesi perangkat lain.", "Could not sign out other devices."));
    }
  };

  const inputCls =
    "h-10 w-full rounded-lg border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500";
  const otherSessionsCount = sessions.filter((s) => !s.current).length;

  return (
    <div className="space-y-5" data-session-loaded={sessionLoaded ? "true" : "false"}>
      <div className="pb-1">
        <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
          {t("Keamanan & PIN", "Security & PIN")}
        </h1>
      </div>

      {/* 1. Metode masuk & akun terhubung */}
      <Panel labelledBy="signin-methods-title">
        <PanelHeader
          id="signin-methods-title"
          title={t("Metode masuk & akun terhubung", "Sign-in methods & linked accounts")}
          desc={t(
            "Cara masuk terverifikasi lewat Clerk dan integrasi Wallet bot Telegram.",
            "Verified Clerk sign-in methods and Telegram bot Wallet integration.",
          )}
        />
        <ul className="divide-y divide-stone-200">
          <li className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-stone-200 bg-white"
                style={{ backgroundColor: "#ffffff" }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand/google-g.svg" alt="" width={20} height={20} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-stone-900">Google</p>
                <p className="truncate text-xs text-stone-600">
                  {hasGoogle
                    ? userEmail || t("Akun Google terhubung", "Google account connected")
                    : t("Masuk lewat Google dengan email ini untuk menautkan", "Sign in with Google using this email to link")}
                </p>
              </div>
            </div>
            <Badge tone={hasGoogle ? "success" : "neutral"}>
              {hasGoogle ? t("Terhubung", "Connected") : t("Belum terhubung", "Not connected")}
            </Badge>
          </li>

          <li className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <div className="flex items-center gap-3 min-w-0">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-stone-200 bg-stone-50 text-stone-700">
                <Mail size={18} strokeWidth={1.6} aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-stone-900">
                  {hasPassword ? t("Email OTP & Kata Sandi", "Email OTP & Password") : "Email OTP"}
                </p>
                <p className="truncate text-xs text-stone-600">
                  {userEmail ? `${userEmail} · ` : ""}
                  {hasPassword
                    ? t("Kode email sekali pakai & kata sandi aktif", "One-time email code & password active")
                    : t("Masuk dengan kode verifikasi 6 angka via Clerk (tanpa kata sandi)", "6-digit email verification code via Clerk (passwordless)")}
                </p>
              </div>
            </div>
            <Badge tone="success">{t("Aktif", "Active")}</Badge>
          </li>

          <li id="telegram-linked-row" className="flex flex-wrap items-center justify-between gap-3 py-3.5 last:pb-0">
            <div className="flex items-center gap-3 min-w-0">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-stone-200 bg-stone-50">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand/telegram.svg" alt="" width={22} height={22} />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-stone-900">Telegram</p>
                  <Badge tone={wallet?.linked ? "success" : "neutral"}>
                    {wallet ? (wallet.linked ? t("Terhubung", "Connected") : t("Belum terhubung", "Not connected")) : "—"}
                  </Badge>
                </div>
                <p className="text-xs text-stone-600">
                  {wallet?.linked
                    ? t(
                        "Saldo Belanja & Affiliate Anda sinkron dengan chat pribadi bot Telegram AXVARA.",
                        "Your Shopping and Affiliate balances are synced with your private AXVARA Telegram bot chat.",
                      )
                    : t(
                        "Untuk memakai saldo dari bot, buka Wallet → Hubungkan akun di chat pribadi Telegram.",
                        "To use your balance from the bot, open Wallet → Link account in your private Telegram chat.",
                      )}
                </p>
              </div>
            </div>
            {botUrl ? (
              <a
                href={botUrl}
                rel="noreferrer"
                className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-semibold text-stone-900 transition hover:bg-stone-100"
              >
                {t("Buka Wallet di Telegram", "Open Wallet in Telegram")}
              </a>
            ) : (
              <span className="shrink-0 text-xs text-stone-600">
                {t("Perintah bot:", "Bot command:")} <code className="font-mono text-stone-900">{t("/saldo", "/wallet")}</code>
              </span>
            )}
          </li>
        </ul>
      </Panel>

      {/* 2. Perlindungan Login (Clerk) & PIN Transaksi */}
      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <Panel labelledBy="clerk-security-title">
          <PanelHeader
            id="clerk-security-title"
            title={t("Perlindungan Login (Clerk)", "Sign-in Protection (Clerk)")}
            desc={t(
              "Autentikasi sesi, verifikasi email, dan deteksi brute-force dikelola terpusat oleh Clerk.",
              "Session authentication, email verification, and brute-force protection managed by Clerk.",
            )}
            action={<Badge tone="success">{t("Aktif", "Active")}</Badge>}
          />

          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden />
              <div>
                <p className="font-semibold text-stone-900">
                  {t("Sesi & proteksi serangan aktif", "Session & attack protection enabled")}
                </p>
                <p className="mt-0.5 leading-relaxed text-stone-600">
                  {t(
                    "Token sesi bertanda tangan RS256, lockout otomatis percobaan gagal, serta pemeriksaan kata sandi bocor aktif melindungi akun Anda.",
                    "RS256-signed session tokens, failed-attempt lockout, and breached-password checks actively protect your account.",
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-teal-700" aria-hidden />
              <div>
                <p className="font-semibold text-stone-900">
                  {totpEnabled
                    ? t("Autentikator 2FA Clerk aktif", "Clerk 2FA Authenticator enabled")
                    : t("Autentikator 2FA & Passkey", "2FA Authenticator & Passkeys")}
                </p>
                <p className="mt-0.5 leading-relaxed text-stone-600">
                  {totpEnabled
                    ? t(
                        "Verifikasi dua langkah aktif pada login Clerk akun Anda.",
                        "Two-step verification is active on your Clerk account login.",
                      )
                    : t(
                        "Opsi 2FA Authenticator & Passkey dikelola terpusat melalui kebijakan Clerk saat diaktifkan.",
                        "Optional 2FA Authenticator & Passkey verification is managed centrally by Clerk when enabled.",
                      )}
                </p>
              </div>
            </div>
          </div>
        </Panel>

        <Panel labelledBy="pin-title">
          <PanelHeader
            id="pin-title"
            title={t("PIN Transaksi", "Transaction PIN")}
            desc={t(
              "6 angka untuk konfirmasi checkout Saldo Belanja, pemindahan Saldo Affiliate, dan penghapusan akun.",
              "6 digits required to confirm Shopping Balance checkout, Affiliate transfers, and account deletion.",
            )}
            action={
              <Badge tone={pinUpdated || hasPin ? "success" : "neutral"}>
                {pinUpdated ? t("Diperbarui", "Updated") : hasPin ? t("Aktif", "Active") : t("Belum diatur", "Not set")}
              </Badge>
            }
          />
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-stone-200 bg-stone-50 p-3.5 text-xs text-stone-600">
              <KeyRound size={16} className="mt-0.5 shrink-0 text-stone-700" aria-hidden />
              <p>
                {t(
                  "Gunakan kombinasi 6 angka yang unik. Hindari tanggal lahir atau urutan angka seperti 123456.",
                  "Use a unique 6-digit combination. Avoid birthdates or simple sequences such as 123456.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCurrentPin("");
                  setPin("");
                  setPinConfirm("");
                  setPinError("");
                  setPinSheetOpen(true);
                }}
                className="min-h-10 cursor-pointer rounded-lg border border-stone-200 bg-stone-50 px-4 text-[13px] font-semibold text-stone-900 hover:bg-stone-100"
              >
                {hasPin ? t("Ubah PIN Transaksi", "Change Transaction PIN") : t("Buat PIN Transaksi", "Set Transaction PIN")}
              </button>
              {hasPin && (
                <button
                  type="button"
                  onClick={() => {
                    setResetEmail("");
                    setResetOtp("");
                    setResetChallengeToken("");
                    setResetOtpSent(false);
                    setResetOtpInfo("");
                    setResetOtpCooldown(0);
                    setResetPinVal("");
                    setResetPinConfirm("");
                    setResetError("");
                    setResetSheetOpen(true);
                  }}
                  className="min-h-10 cursor-pointer rounded-lg px-3 text-[13px] font-medium text-teal-800 hover:bg-stone-100"
                >
                  {t("Lupa PIN? Reset PIN", "Forgot PIN? Reset PIN")}
                </button>
              )}
            </div>
          </div>
        </Panel>
      </div>

      {/* 3. Perangkat aktif & Preferensi notifikasi */}
      <div className="grid min-w-0 gap-5 xl:grid-cols-2">
        <Panel labelledBy="devices-title">
          <PanelHeader
            id="devices-title"
            title={t("Perangkat & sesi aktif", "Devices & active sessions")}
            desc={t("Daftar perangkat yang saat ini masuk ke akun AXVARA Anda.", "Devices currently signed in to your AXVARA account.")}
            action={
              otherSessionsCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setRevokeAllOpen(true)}
                  className="cursor-pointer text-xs font-semibold text-rose-700 hover:underline"
                >
                  {t("Keluar semua lain", "Sign out others")}
                </button>
              ) : undefined
            }
          />
          {sessionsState === "loading" ? (
            <div role="status" aria-live="polite" className="divide-y divide-stone-200">
              <span className="sr-only">
                {t("Memuat daftar perangkat aktif…", "Loading active device sessions…")}
              </span>
              {[0, 1].map((i) => (
                <div key={i} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0" aria-hidden="true">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-36 max-w-[65%] rounded-md" />
                    <Skeleton className="h-3 w-28 max-w-[50%] rounded-md" />
                  </div>
                </div>
              ))}
            </div>
          ) : sessionsState === "error" ? (
            <div className="space-y-2 text-xs text-stone-600">
              <p>{t("Daftar perangkat belum dapat dimuat.", "Could not load active device sessions.")}</p>
              <button type="button" onClick={() => void loadSessions()} className="cursor-pointer font-semibold text-teal-800 underline">
                {t("Coba lagi", "Try again")}
              </button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="cx-fade-in text-xs text-stone-500">
              {t("Tidak ada daftar sesi aktif lain yang tercatat.", "No active device sessions reported.")}
            </p>
          ) : (
            <ul className="cx-fade-in divide-y divide-stone-200">
              {sessions.map((session) => (
                <li key={session.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-stone-200 bg-stone-50 text-stone-600">
                      <Smartphone size={16} aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium text-stone-900">{session.label}</p>
                        {session.current && <Badge tone="success">{t("Sesi ini", "This session")}</Badge>}
                      </div>
                      <p className="truncate text-xs text-stone-500">
                        {session.location}
                        {session.lastActive ? ` · ${session.lastActive}` : ""}
                      </p>
                    </div>
                  </div>
                  {!session.current && (
                    <button
                      type="button"
                      onClick={() => void revokeOne(session.id)}
                      className="shrink-0 cursor-pointer rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                    >
                      {t("Keluarkan", "Sign out")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel labelledBy="notif-prefs-title">
          <PanelHeader
            id="notif-prefs-title"
            title={t("Preferensi notifikasi", "Notification preferences")}
            desc={t(
              "Pengaturan tersimpan di profil akun Anda untuk pemberitahuan via email. Notifikasi bot Telegram mengikuti status tautan Wallet Telegram.",
              "Saved to your account profile for email notifications. Telegram bot notifications follow your linked Telegram Wallet status.",
            )}
          />
          <ul className="divide-y divide-stone-200">
            {[
              {
                key: "orders" as const,
                title: t("Pesanan & pengiriman", "Orders & delivery"),
                desc: t("Pembaruan status bayar, pengiriman kredensial, dan refund via email.", "Payment updates, credential delivery, and refunds by email."),
              },
              {
                key: "topup" as const,
                title: t("Top up & saldo", "Top-up & balances"),
                desc: t("Konfirmasi top up masuk dan pemindahan Saldo Affiliate via email.", "Top-up confirmations and Affiliate Balance transfers by email."),
              },
              {
                key: "affiliate" as const,
                title: t("Komisi affiliate", "Affiliate commissions"),
                desc: t("Pemberitahuan saat komisi referral masuk ke akun via email.", "Alerts when referral commissions are credited by email."),
              },
            ].map((item) => (
              <li key={item.key} className="flex items-center justify-between gap-4 py-3 first:pt-0">
                <div className="min-w-0">
                  <label htmlFor={`notif-${item.key}`} className="block text-sm font-medium text-stone-900">
                    {item.title}
                  </label>
                  <p className="mt-0.5 text-xs text-stone-500">{item.desc}</p>
                </div>
                <SwitchToggle
                  id={`notif-${item.key}`}
                  checked={notifPrefs[item.key]}
                  disabled={notifBusy}
                  onToggle={() => void toggleNotif(item.key)}
                  label={item.title}
                />
              </li>
            ))}
            <li className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-stone-900">{t("Peringatan keamanan", "Security alerts")}</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500">
                    <Lock size={11} aria-hidden /> {t("Wajib aktif", "Required")}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-stone-500">
                  {t("Selalu aktif untuk login perangkat baru, OTP reset PIN, dan perubahan keamanan akun.", "Always enabled for new device sign-ins, PIN reset OTPs, and security updates.")}
                </p>
              </div>
              <SwitchToggle id="notif-security" checked disabled label={t("Peringatan keamanan", "Security alerts")} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-stone-900">{t("Kanal bot Telegram", "Telegram bot channel")}</span>
                  <Badge tone={wallet?.linked ? "success" : "neutral"}>
                    {wallet ? (wallet.linked ? t("Aktif di chat bot", "Active in bot chat") : t("Belum ditautkan", "Not linked")) : "—"}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-stone-500">
                  {wallet?.linked
                    ? t("Pemberitahuan transaksi bot tetap dikirim langsung ke chat pribadi Telegram yang terhubung.", "Bot transaction notices are delivered directly to your linked private Telegram chat.")
                    : t("Tautkan Wallet dari chat bot Telegram jika ingin menerima ringkasan transaksi di Telegram.", "Link your Wallet from the Telegram bot chat to receive transaction updates on Telegram.")}
                </p>
              </div>
              {botUrl ? (
                <a href={botUrl} rel="noreferrer" className="shrink-0 text-xs font-medium text-teal-800 underline">
                  {t("Buka bot Telegram", "Open Telegram bot")}
                </a>
              ) : (
                <a href="#telegram-linked-row" className="shrink-0 text-xs font-medium text-teal-800 underline">
                  {t("Lihat status", "View status")}
                </a>
              )}
            </li>
          </ul>
        </Panel>
      </div>

      {/* Sheet: Ubah / Buat PIN */}
      <Sheet
        open={pinSheetOpen}
        onClose={closePinSheet}
        title={hasPin ? t("Ubah PIN Transaksi", "Change Transaction PIN") : t("Buat PIN Transaksi", "Set Transaction PIN")}
        desc={t("Masukkan 6 angka PIN baru untuk mengamankan transaksi saldo Anda.", "Enter a new 6-digit PIN to protect balance transactions.")}
        footer={
          <>
            <button type="button" onClick={closePinSheet} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button type="button" disabled={pinBusy} onClick={() => void submitPin()} className="cx-order-action cx-primary cursor-pointer">
              {pinBusy ? t("Menyimpan…", "Saving…") : t("Simpan PIN", "Save PIN")}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {hasPin && (
            <div>
              <label htmlFor="current-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
                {t("PIN saat ini (6 angka)", "Current PIN (6 digits)")}
              </label>
              <input
                id="current-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                placeholder="••••••"
                value={currentPin}
                onChange={(e) => { setCurrentPin(e.target.value.replace(/\D/g, "")); setPinError(""); }}
                className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
              />
            </div>
          )}
          <div>
            <label htmlFor="new-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("PIN baru (6 angka)", "New PIN (6 digits)")}
            </label>
            <input
              id="new-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="••••••"
              value={pin}
              onChange={(e) => { setPin(e.target.value.replace(/\D/g, "")); setPinError(""); }}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>
          <div>
            <label htmlFor="confirm-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Ulangi PIN baru", "Confirm new PIN")}
            </label>
            <input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="••••••"
              value={pinConfirm}
              onChange={(e) => { setPinConfirm(e.target.value.replace(/\D/g, "")); setPinError(""); }}
              aria-describedby={pinError ? "pin-error" : undefined}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>
          {pinError && <FieldError id="pin-error">{pinError}</FieldError>}
        </div>
      </Sheet>

      {/* Sheet: Lupa PIN / Reset PIN */}
      <Sheet
        open={resetSheetOpen}
        onClose={closeResetSheet}
        title={t("Reset PIN Transaksi", "Reset Transaction PIN")}
        desc={t(
          "Kirim kode OTP 6 digit ke email akun Anda, lalu konfirmasi email dan atur PIN 6 angka yang baru.",
          "Send a 6-digit OTP code to your account email, then confirm your email and set a new 6-digit PIN.",
        )}
        footer={
          <>
            <button type="button" onClick={closeResetSheet} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              disabled={resetBusy || !resetChallengeToken}
              onClick={() => void submitResetPin()}
              className="cx-order-action cx-primary cursor-pointer disabled:opacity-50"
            >
              {resetBusy ? t("Mereset…", "Resetting…") : t("Reset PIN", "Reset PIN")}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-stone-900">
                  {t("1. Verifikasi OTP Email", "1. Email OTP Verification")}
                </p>
                <p className="truncate text-[11px] text-stone-600">
                  {userEmail || t("Email akun terdaftar", "Registered account email")}
                </p>
              </div>
              <button
                type="button"
                disabled={resetOtpBusy || resetOtpCooldown > 0}
                onClick={() => void requestResetOtp()}
                className="min-h-9 shrink-0 cursor-pointer rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-900 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-55"
              >
                {resetOtpBusy
                  ? t("Mengirim…", "Sending…")
                  : resetOtpCooldown > 0
                    ? t(`Kirim ulang (${resetOtpCooldown} dtk)`, `Resend (${resetOtpCooldown}s)`)
                    : resetOtpSent
                      ? t("Kirim Ulang OTP", "Resend OTP")
                      : t("Kirim Kode OTP ke Email", "Send OTP Code to Email")}
              </button>
            </div>
            {resetOtpInfo && (
              <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                {resetOtpInfo}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="reset-pin-otp" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Kode OTP email (6 angka)", "Email OTP code (6 digits)")}
            </label>
            <input
              id="reset-pin-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={resetOtp}
              onChange={(e) => { setResetOtp(e.target.value.replace(/\D/g, "")); setResetError(""); }}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>

          <div>
            <label htmlFor="reset-pin-email" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Konfirmasi email akun", "Confirm account email")}
            </label>
            <input
              id="reset-pin-email"
              type="email"
              autoComplete="off"
              placeholder={userEmail || "nama@email.com"}
              value={resetEmail}
              onChange={(e) => { setResetEmail(e.target.value); setResetError(""); }}
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="reset-new-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("PIN baru (6 angka)", "New PIN (6 digits)")}
            </label>
            <input
              id="reset-new-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="••••••"
              value={resetPinVal}
              onChange={(e) => { setResetPinVal(e.target.value.replace(/\D/g, "")); setResetError(""); }}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>
          <div>
            <label htmlFor="reset-confirm-pin" className="mb-1.5 block text-xs font-medium text-stone-900">
              {t("Ulangi PIN baru", "Confirm new PIN")}
            </label>
            <input
              id="reset-confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="••••••"
              value={resetPinConfirm}
              onChange={(e) => { setResetPinConfirm(e.target.value.replace(/\D/g, "")); setResetError(""); }}
              aria-describedby={resetError ? "reset-pin-error" : undefined}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>
          {resetError && <FieldError id="reset-pin-error">{resetError}</FieldError>}
        </div>
      </Sheet>

      {/* Sheet: Keluar semua perangkat lain */}
      <Sheet
        open={revokeAllOpen}
        onClose={() => setRevokeAllOpen(false)}
        title={t("Keluar semua perangkat lain?", "Sign out all other devices?")}
        footer={
          <>
            <button type="button" onClick={() => setRevokeAllOpen(false)} className="cx-order-secondary cursor-pointer">
              {t("Batal", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => void revokeOthers()}
              className="cx-order-action cursor-pointer border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
            >
              {t("Ya, keluarkan semua", "Yes, sign out all")}
            </button>
          </>
        }
      >
        <p className="text-sm text-stone-600">
          {t(
            "Semua perangkat lain akan langsung keluar dari akun web. Sesi ini dan tautan Wallet Telegram tetap aktif.",
            "All other devices will be signed out immediately. This session and your Telegram Wallet link remain active.",
          )}
        </p>
      </Sheet>
    </div>
  );
}
