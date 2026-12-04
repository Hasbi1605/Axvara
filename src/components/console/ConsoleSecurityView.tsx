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
import { Badge, FieldError, Panel, PanelHeader, Sheet, cx } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { cacheConsoleSessionUser, useConsoleProfile } from "@/components/console/useConsoleProfile";
import { accountAdapter, type AccountSession, type AuthAdapter } from "@/lib/console/auth-adapter";
import type { BuyerNotifPrefs } from "@/lib/buyer-account/store";
import { DUMMY_USER } from "@/lib/console/dummy";
import Link from "next/link";
import { useConsoleWallet } from "./useConsoleWallet";
import { useOptionalToast } from "@/components/ui/Toast";

type NotifPrefs = BuyerNotifPrefs;

const NOTIF_PREFS_KEY = "axvara.console.notif.prefs.v1";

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
}: {
  adapter?: AuthAdapter;
}) {
  const { t } = useConsolePreferences();
  const { profile } = useConsoleProfile();
  const toast = useOptionalToast();

  // Account identity & server security flags
  const [userEmail, setUserEmail] = useState<string>(profile.email || DUMMY_USER.email);
  const [hasGoogle, setHasGoogle] = useState<boolean>(Boolean(profile.hasGoogle));
  const [hasPassword, setHasPassword] = useState<boolean>(Boolean(profile.hasPassword));
  const [hasPin, setHasPin] = useState<boolean>(Boolean(profile.hasPin));
  const [totpEnabled, setTotpEnabled] = useState<boolean>(Boolean(profile.totpEnabled));
  const [sessionLoaded, setSessionLoaded] = useState(false);

  const { wallet } = useConsoleWallet();

  // PIN state
  const [pinSheetOpen, setPinSheetOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinError, setPinError] = useState("");
  const [pinUpdated, setPinUpdated] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);

  // Sessions state (Clerk active sessions)
  const [sessions, setSessions] = useState<AccountSession[]>([]);
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);

  // Notification preferences
  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs>({
    orders: true,
    topup: true,
    affiliate: true,
  });

  const refreshAccountState = useCallback(async () => {
    const [sessionRes, sessionsRes] = await Promise.all([
      adapter.loadSession(),
      adapter.loadSessions(),
    ]);
    if (sessionRes.kind === "authenticated") {
      cacheConsoleSessionUser(sessionRes.user);
      setUserEmail(sessionRes.user.email);
      setHasGoogle(sessionRes.user.hasGoogle);
      setHasPassword(sessionRes.user.hasPassword);
      setHasPin(sessionRes.user.hasPin);
      setTotpEnabled(sessionRes.user.totpEnabled);
      setNotifPrefs(sessionRes.user.notifPrefs);
    }
    if (sessionsRes.kind === "sessions") {
      setSessions(sessionsRes.sessions);
    }
    setSessionLoaded(true);
  }, [adapter]);

  useEffect(() => {
    try {
      const rawPrefs = window.localStorage.getItem(NOTIF_PREFS_KEY);
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs) as Partial<NotifPrefs>;
        setNotifPrefs({
          orders: parsed.orders !== false,
          topup: parsed.topup !== false,
          affiliate: parsed.affiliate !== false,
        });
      }
    } catch { /* ignore */ }
    void refreshAccountState();
  }, [refreshAccountState]);

  const toggleNotif = (key: keyof NotifPrefs) => {
    const next = { ...notifPrefs, [key]: !notifPrefs[key] };
    setNotifPrefs(next);
    try {
      window.localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
    toast.success(t("Preferensi notifikasi disimpan.", "Notification preferences saved."));
    void adapter.updateProfile({ notifPrefs: next }).then((res) => {
      if (res.kind === "ok") cacheConsoleSessionUser(res.user);
    });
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
        setCurrentPin("");
        setPin("");
        setPinConfirm("");
        setPinSheetOpen(false);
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
          t("Terlalu banyak percobaan PIN salah. Tunggu hingga 15 menit.", "Too many wrong PIN attempts. Wait up to 15 minutes."),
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
            "Cara masuk terverifikasi lewat Clerk dan integrasi notifikasi bot Telegram.",
            "Verified Clerk sign-in methods and Telegram bot notifications.",
          )}
        />
        <ul className="divide-y divide-stone-200">
          <li className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-stone-200 bg-white"
                style={{ backgroundColor: "#ffffff" }}
              >
                <img src="/brand/google-g.svg" alt="" width={20} height={20} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-stone-900">Google</p>
                <p className="truncate text-xs text-stone-600">
                  {hasGoogle
                    ? userEmail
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
                <p className="text-sm font-semibold text-stone-900">Email OTP & Password</p>
                <p className="truncate text-xs text-stone-600">
                  {userEmail} ·{" "}
                  {hasPassword
                    ? t("Kode email sekali pakai & kata sandi aktif", "One-time email code & password active")
                    : t("Kode verifikasi 6 angka via Clerk", "6-digit verification code via Clerk")}
                </p>
              </div>
            </div>
            <Badge tone="success">{t("Aktif", "Active")}</Badge>
          </li>

          <li className="flex flex-wrap items-center justify-between gap-3 py-3.5 last:pb-0">
            <div className="flex items-center gap-3 min-w-0">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-stone-200 bg-stone-50">
                <img src="/brand/telegram.svg" alt="" width={22} height={22} />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-stone-900">Telegram</p>
                  <Badge tone={wallet?.linked ? "success" : "neutral"}>
                    {wallet ? (wallet.linked ? t("Terhubung", "Connected") : t("Belum terhubung", "Not connected")) : "—"}
                  </Badge>
                </div>
                <p className="text-xs text-stone-600">{t("Penautan Wallet dikonfirmasi di chat pribadi.", "Wallet linking is confirmed in your private chat.")}</p>
              </div>
            </div>
            <Link href="/akun/saldo" className="inline-flex min-h-11 items-center px-3 text-sm underline">{t("Lihat Wallet", "View Wallet")}</Link>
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
              "6 angka untuk konfirmasi penarikan Saldo Affiliate dan perubahan keamanan.",
              "6 digits required to confirm Affiliate Balance withdrawals and security changes.",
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
          {sessions.length === 0 ? (
            <p className="text-xs text-stone-500">
              {t("Memuat daftar perangkat aktif…", "Loading active device sessions…")}
            </p>
          ) : (
            <ul className="divide-y divide-stone-200">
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
            desc={t("Pilih pembaruan yang dikirim ke dashboard dan email akun.", "Choose which updates are sent to your account dashboard and email.")}
          />
          <ul className="divide-y divide-stone-200">
            {[
              {
                key: "orders" as const,
                title: t("Pesanan & pengiriman", "Orders & delivery"),
                desc: t("Pembaruan status bayar, pengiriman kredensial, dan refund.", "Payment updates, credential delivery, and refunds."),
              },
              {
                key: "topup" as const,
                title: t("Top up & saldo", "Top-up & balances"),
                desc: t("Konfirmasi top up masuk dan status penarikan Affiliate.", "Top-up confirmations and Affiliate withdrawal updates."),
              },
              {
                key: "affiliate" as const,
                title: t("Komisi affiliate", "Affiliate commissions"),
                desc: t("Pemberitahuan saat komisi referral masuk atau cair.", "Alerts when referral commissions arrive or settle."),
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
                  onToggle={() => toggleNotif(item.key)}
                  label={item.title}
                />
              </li>
            ))}
            <li className="flex items-center justify-between gap-4 py-3 last:pb-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-stone-900">{t("Peringatan keamanan", "Security alerts")}</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500">
                    <Lock size={11} aria-hidden /> {t("Wajib aktif", "Required")}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-stone-500">
                  {t("Selalu aktif untuk login perangkat baru dan perubahan keamanan akun.", "Always enabled for new device sign-ins and security updates.")}
                </p>
              </div>
              <SwitchToggle
                id="notif-security"
                checked
                disabled
                label={t("Peringatan keamanan", "Security alerts")}
              />
            </li>
          </ul>
        </Panel>
      </div>

      {/* Sheet: Ubah / Buat PIN */}
      <Sheet
        open={pinSheetOpen}
        onClose={() => setPinSheetOpen(false)}
        title={hasPin ? t("Ubah PIN Transaksi", "Change Transaction PIN") : t("Buat PIN Transaksi", "Set Transaction PIN")}
        desc={t("Masukkan 6 angka PIN baru untuk mengamankan penarikan saldo.", "Enter a new 6-digit PIN to protect balance withdrawals.")}
        footer={
          <>
            <button type="button" onClick={() => setPinSheetOpen(false)} className="cx-order-secondary cursor-pointer">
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
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="••••••"
                value={currentPin}
                onChange={(e) => { setCurrentPin(e.target.value.replace(/\D/g, "")); setPinError(""); }}
                className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
              />
            </div>
          )}
          <div>
            <label htmlFor="new-pin" className="mb-1.5 block text-xs font-medium text-stone-900">{t("PIN baru (6 angka)", "New PIN (6 digits)")}</label>
            <input
              id="new-pin"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="••••••"
              value={pin}
              onChange={(e) => { setPin(e.target.value.replace(/\D/g, "")); setPinError(""); }}
              className={`${inputCls} cx-num text-center font-mono tracking-[0.35em]`}
            />
          </div>
          <div>
            <label htmlFor="confirm-pin" className="mb-1.5 block text-xs font-medium text-stone-900">{t("Ulangi PIN baru", "Confirm new PIN")}</label>
            <input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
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

      {/* Sheet: Keluar semua perangkat lain */}
      <Sheet
        open={revokeAllOpen}
        onClose={() => setRevokeAllOpen(false)}
        title={t("Keluar semua perangkat lain?", "Sign out all other devices?")}
        footer={
          <>
            <button type="button" onClick={() => setRevokeAllOpen(false)} className="cx-order-secondary cursor-pointer">{t("Batal", "Cancel")}</button>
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
            `${otherSessionsCount} sesi perangkat lain akan langsung dikeluarkan. Perangkat yang sedang Anda pakai tetap masuk.`,
            `${otherSessionsCount} other active sessions will be signed out immediately. Your current session will stay signed in.`,
          )}
        </p>
      </Sheet>
    </div>
  );
}
