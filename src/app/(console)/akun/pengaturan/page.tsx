"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, CheckCircle2, ChevronDown, CircleAlert, Trash2 } from "lucide-react";
import { Collapse } from "@/components/ui/Collapse";
import { CxIcon } from "@/components/console/CxIcon";
import { DUMMY_ORDERS, DUMMY_USER } from "@/lib/console/dummy";
import { Badge, FieldError, Panel, PanelHeader, Sheet } from "@/components/console/ui";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { useConsoleProfile } from "@/components/console/useConsoleProfile";
import { useConsoleWallet } from "@/components/console/useConsoleWallet";
import { accountAdapter } from "@/lib/console/auth-adapter";
import { walletAmount } from "@/lib/i18n/wallet";
import { useOptionalToast } from "@/components/ui/Toast";

const CLAIMED_KEY = "axvara.console.claimed.orders.v1";

export default function ConsoleSettingsPage() {
  const toast = useOptionalToast();
  const { profile, saveProfile: persistProfile } = useConsoleProfile();
  const { wallet } = useConsoleWallet();
  const { locale, setLocale, t } = useConsolePreferences();

  const [accountAction, setAccountAction] = useState<"sessions" | "delete" | null>(null);
  const [name, setName] = useState<string>(profile.name || DUMMY_USER.name);
  const [wa, setWa] = useState<string>(profile.wa ?? DUMMY_USER.wa);
  const email = profile.email || DUMMY_USER.email;
  const [nameError, setNameError] = useState("");
  const [waError, setWaError] = useState("");

  // Guest order claim state
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimCode, setClaimCode] = useState("");
  const [claimContact, setClaimContact] = useState("");
  const [claimError, setClaimError] = useState("");
  const [claimResult, setClaimResult] = useState<{ kind: "existing" | "linked"; code: string } | null>(null);
  const [claimedOrders, setClaimedOrders] = useState<string[]>([]);

  // Delete account confirmation
  const [deleteWord, setDeleteWord] = useState("");
  const [deletedFlag, setDeletedFlag] = useState(false);

  useEffect(() => {
    setName(profile.name);
    setWa(profile.wa);
  }, [profile]);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(CLAIMED_KEY) || "null");
      if (Array.isArray(saved)) setClaimedOrders(saved);
    } catch { /* ignore */ }
  }, []);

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
    if (
      trimmedWa.length > 0 &&
      (!/^[+\d\s()-]+$/.test(trimmedWa) || trimmedWa.replace(/\D/g, "").length < 8 || trimmedWa.replace(/\D/g, "").length > 15)
    ) {
      setWaError(t("Masukkan nomor WhatsApp yang valid (8–15 angka).", "Enter a valid WhatsApp number (8–15 digits)."));
      hasErr = true;
    } else {
      setWaError("");
    }
    if (hasErr) return;

    try {
      await Promise.resolve(persistProfile({ name: trimmedName, wa: trimmedWa }));
      toast.success(t("Perubahan profil berhasil disimpan.", "Profile changes saved."));
    } catch {
      toast.error(t("Gagal menyimpan perubahan profil.", "Could not save profile changes."));
    }
  };

  const submitClaim = () => {
    const code = claimCode.trim().toUpperCase();
    const contact = claimContact.trim();
    if (!/^AX[VGP]-[A-Z0-9-]{6,}$/.test(code)) {
      setClaimError(t("Format kode pesanan harus diawali AXV-, AXG-, atau AXP-.", "Order code must start with AXV-, AXG-, or AXP-."));
      setClaimResult(null);
      return;
    }
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
    const digits = contact.replace(/\D/g, "").length;
    const isPhone = digits >= 8 && digits <= 15;
    if (!isEmail && !isPhone) {
      setClaimError(t("Masukkan email atau nomor WhatsApp yang dipakai saat checkout.", "Enter the email or WhatsApp number used at checkout."));
      setClaimResult(null);
      return;
    }

    setClaimError("");
    const alreadyInAccount = DUMMY_ORDERS.some((o) => o.code === code) || claimedOrders.includes(code);
    if (alreadyInAccount) {
      setClaimResult({ kind: "existing", code });
      return;
    }

    const next = [code, ...claimedOrders];
    setClaimedOrders(next);
    try {
      window.sessionStorage.setItem(CLAIMED_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
    setClaimResult({ kind: "linked", code });
    setClaimCode("");
    setClaimContact("");
    toast.success(t(`Pesanan ${code} ditautkan ke akun.`, `Order ${code} linked to your account.`));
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

  const activeOrdersCount = DUMMY_ORDERS.filter((o) =>
    ["menunggu_bayar", "pembayaran_diperiksa", "diproses", "perlu_bantuan", "refund_diproses"].includes(o.status),
  ).length;
  const zeroShopping = wallet?.shopping === 0;
  const zeroAffiliate = wallet?.affiliate === 0;
  const noActiveOrders = activeOrdersCount === 0;
  const expectedWord = locale === "en" ? "DELETE" : "HAPUS";
  const canDelete = zeroShopping && zeroAffiliate && noActiveOrders && deleteWord.trim().toUpperCase() === expectedWord;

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
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-stone-200 font-display text-base font-bold text-stone-700">
                {name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "AX"}
              </span>
              <div>
                <p className="text-[13px] font-medium text-stone-900">{name}</p>
                <p className="mt-0.5 text-sm text-stone-600">{t("Member sejak Okt 2026", "Member since Oct 2026")}</p>
              </div>
            </div>
            <div>
              <label htmlFor="pf-name" className="mb-1.5 block text-[13px] font-medium text-stone-900">{t("Nama", "Name")}</label>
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
              <label htmlFor="pf-wa" className="mb-1.5 block text-[13px] font-medium text-stone-900">{t("Nomor WhatsApp", "WhatsApp number")}</label>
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
                <Badge tone="success">{t("Terverifikasi", "Verified")}</Badge>
              </div>
              <input id="pf-email" value={email} readOnly aria-readonly="true" className={inputCls + " opacity-75"} />
            </div>
            <button type="button" onClick={saveProfile} className="inline-flex min-h-10 items-center gap-2 rounded-md cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700 active:translate-y-px">
              {t("Simpan profil", "Save profile")}
            </button>
          </div>
        </Panel>

        <div className="min-w-0 space-y-5">
          <section className="cx-panel p-5 sm:p-6" aria-labelledby="claim-guest-title">
            <button
              type="button"
              id="claim-guest-title"
              aria-expanded={claimOpen}
              aria-controls="claim-guest-panel"
              onClick={() => setClaimOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-3 text-left font-semibold text-stone-900"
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
                    "Pernah checkout sebelum punya akun? Masukkan nomor invoice dan kontak checkout untuk menggabungkannya ke riwayat pesanan Anda.",
                    "Checked out as a guest before signing up? Enter your invoice number and checkout contact to add it to your order history.",
                  )}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="claim-code" className="mb-1 block text-xs font-medium text-stone-900">{t("Nomor invoice", "Invoice number")}</label>
                    <input
                      id="claim-code"
                      value={claimCode}
                      onChange={(e) => { setClaimCode(e.target.value.toUpperCase()); setClaimError(""); }}
                      placeholder="AXV-20261202-..."
                      className={`${inputCls} font-mono uppercase`}
                    />
                  </div>
                  <div>
                    <label htmlFor="claim-contact" className="mb-1 block text-xs font-medium text-stone-900">{t("Email / WhatsApp checkout", "Checkout email / WhatsApp")}</label>
                    <input
                      id="claim-contact"
                      value={claimContact}
                      onChange={(e) => { setClaimContact(e.target.value); setClaimError(""); }}
                      placeholder="0812… / nama@email.com"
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
                    onClick={submitClaim}
                    className="inline-flex min-h-9 items-center rounded-md cx-primary px-3.5 text-xs font-semibold text-white"
                  >
                    {t("Verifikasi & tautkan", "Verify & link")}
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
                <label htmlFor="pref-locale" className="mb-1.5 block text-[13px] font-medium text-stone-900">{t("Bahasa", "Language")}</label>
                <select id="pref-locale" value={locale} onChange={(e) => { setLocale(e.target.value as "id" | "en"); }} className="h-10 w-full rounded-md border border-stone-200 bg-stone-50 px-3.5 text-[13px] text-stone-900">
                  <option value="id">Indonesia</option>
                  <option value="en">English</option>
                </select>
              </div>
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-stone-900">{t("Mata uang", "Currency")}</p>
                <p className="text-[13px] text-stone-600">Rupiah (IDR)</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-stone-500">{t("Saldo dan harga ditampilkan dalam Rupiah.", "Balances and prices are displayed in rupiah.")}</p>
          </Panel>
        </div>
      </div>

      <section aria-labelledby="zona-title" className="rounded-lg border border-rose-200 bg-rose-50 p-4 sm:p-5">
        <h2 id="zona-title" className="text-base font-semibold text-rose-800">{t("Zona akun", "Account management")}</h2>
        <p className="mt-1 text-[13px] text-stone-600">{t("Penghapusan akun memerlukan seluruh saldo kosong dan tanpa pesanan berjalan.", "Deleting your account requires zero balances and no active orders.")}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => setAccountAction("sessions")} className="inline-flex min-h-10 items-center rounded-md border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:bg-stone-200 active:translate-y-px">
            {t("Keluar semua perangkat lain", "Sign out all other devices")}
          </button>
          <button
            type="button"
            onClick={() => { setDeleteWord(""); setDeletedFlag(false); setAccountAction("delete"); }}
            className="inline-flex min-h-10 items-center gap-2 rounded-md border border-rose-300 bg-rose-50 px-4 text-sm font-semibold text-rose-800 transition hover:bg-rose-100 active:translate-y-px"
          >
            <CxIcon icon={Trash2} /> {t("Hapus akun", "Delete account")}
          </button>
        </div>
      </section>

      <Sheet
        open={accountAction !== null}
        onClose={() => setAccountAction(null)}
        title={accountAction === "delete" ? t("Hapus akun", "Delete account") : t("Keluar semua perangkat lain", "Sign out all other devices")}
        footer={
          accountAction === "sessions" ? (
            <>
              <button type="button" onClick={() => setAccountAction(null)} className="cx-order-secondary">{t("Batal", "Cancel")}</button>
              <button type="button" onClick={() => void revokeAllDevices()} className="cx-order-action cx-primary">
                {t("Ya, keluarkan semua", "Yes, sign out all")}
              </button>
            </>
          ) : accountAction === "delete" && !deletedFlag ? (
            <>
              <button type="button" onClick={() => setAccountAction(null)} className="cx-order-secondary">{t("Batal", "Cancel")}</button>
              <button
                type="button"
                disabled={!canDelete}
                onClick={() => { setDeletedFlag(true); toast.info(t("Permintaan hapus akun dikirim.", "Account deletion request sent.")); }}
                className="cx-order-action border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100 disabled:opacity-50"
              >
                {t("Hapus akun permanen", "Delete account permanently")}
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setAccountAction(null)} className="cx-order-action cx-primary">{t("Tutup", "Close")}</button>
          )
        }
      >
        {accountAction === "delete" ? (
          deletedFlag ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" aria-hidden />
              <p>{t("Permintaan penghapusan akun dicatat dan sedang diproses.", "Your account deletion request has been recorded.")}</p>
            </div>
          ) : (
            <div className="space-y-4 text-sm text-stone-600">
              <p>{t("Penghapusan akun bersifat permanen. Penuhi seluruh syarat berikut sebelum melanjutkan:", "Account deletion is permanent. Meet all requirements below before continuing:")}</p>
              <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 px-3.5 text-xs">
                <li className="flex items-center justify-between gap-2 py-2.5">
                  <span className="flex items-center gap-2">
                    {zeroShopping ? <Check size={14} className="text-emerald-700" /> : <CircleAlert size={14} className="text-amber-700" />}
                    {t("Saldo Belanja Rp0", "Shopping Balance Rp0")}
                  </span>
                  {zeroShopping ? (
                    <Badge tone="success">{t("Terpenuhi", "Met")}</Badge>
                  ) : (
                    <Link href="/akun/saldo" className="font-semibold text-teal-800 underline">{wallet ? walletAmount(wallet.shopping, locale) : "—"}</Link>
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
                    <Link href="/akun/saldo?wallet=affiliate" className="font-semibold text-teal-800 underline">{wallet ? walletAmount(wallet.affiliate, locale) : "—"}</Link>
                  )}
                </li>
                <li className="flex items-center justify-between gap-2 py-2.5">
                  <span className="flex items-center gap-2">
                    {noActiveOrders ? <Check size={14} className="text-emerald-700" /> : <CircleAlert size={14} className="text-amber-700" />}
                    {t("Tidak ada pesanan aktif", "No active orders")}
                  </span>
                  {noActiveOrders ? (
                    <Badge tone="success">{t("Terpenuhi", "Met")}</Badge>
                  ) : (
                    <Link href="/akun/pesanan" className="font-semibold text-teal-800 underline">{activeOrdersCount} {t("aktif", "active")}</Link>
                  )}
                </li>
              </ul>
              <div>
                <label htmlFor="delete-confirm-word" className="mb-1.5 block text-xs font-medium text-stone-900">
                  {t(`Ketik "${expectedWord}" untuk konfirmasi`, `Type "${expectedWord}" to confirm`)}
                </label>
                <input
                  id="delete-confirm-word"
                  value={deleteWord}
                  onChange={(e) => setDeleteWord(e.target.value)}
                  placeholder={expectedWord}
                  className={inputCls}
                />
              </div>
            </div>
          )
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
