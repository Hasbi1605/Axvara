"use client";

import { Suspense, useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Gift, ShieldCheck } from "lucide-react";
import { SignIn, SignUp } from "@clerk/nextjs";
import AuthCollection from "./AuthCollection";
import styles from "./AuthForm.module.css";
import { useBuyerAuth } from "./ClerkRuntimeContext";
import { PreferenceControls, useConsolePreferences } from "./ConsolePreferences";
import { safeBuyerRedirectPath, sanitizeReferralCode } from "@/lib/buyer-account/config";

export default function DualAuthView({ mode }: { mode: "masuk" | "daftar" }) {
  const { theme, t } = useConsolePreferences();
  const { clerkEnabled } = useBuyerAuth();
  const searchParams = useSearchParams();

  const isDaftar = mode === "daftar";
  const isDark = theme === "dark";

  const redirectTarget = useMemo(() => {
    const raw = searchParams.get("redirect_url") ?? searchParams.get("next");
    return safeBuyerRedirectPath(raw);
  }, [searchParams]);

  const refCode = useMemo(
    () => sanitizeReferralCode(searchParams.get("ref")),
    [searchParams],
  );

  const clerkAppearance = useMemo(
    () => ({
      variables: isDark
        ? {
            colorPrimary: "#E6C08E",
            colorPrimaryForeground: "#191714",
            colorBackground: "#191A1C",
            colorForeground: "#EFEDE8",
            colorMutedForeground: "#A8A49B",
            colorInput: "#222427",
            colorInputForeground: "#EFEDE8",
            colorBorder: "#323438",
            colorNeutral: "#EFEDE8",
            borderRadius: "0.625rem",
            fontFamily: "var(--font-ax-sans), sans-serif",
          }
        : {
            colorPrimary: "#242320",
            colorPrimaryForeground: "#FFFFFF",
            colorBackground: "#FFFFFF",
            colorForeground: "#1F1E1B",
            colorMutedForeground: "#645F59",
            colorInput: "#FAF9F6",
            colorInputForeground: "#1F1E1B",
            colorBorder: "#E4E1DA",
            colorNeutral: "#242320",
            borderRadius: "0.625rem",
            fontFamily: "var(--font-ax-sans), sans-serif",
          },
      elements: {
        rootBox: "w-full",
        cardBox: isDark
          ? "w-full overflow-hidden rounded-2xl border border-[#2F3136] bg-[#191A1C] shadow-[0_22px_48px_-20px_rgba(0,0,0,0.7)]"
          : "w-full overflow-hidden rounded-2xl border border-[#E4E1DA] bg-white shadow-[0_14px_34px_-18px_rgba(30,27,20,0.16)]",
        card: isDark
          ? "w-full rounded-none border-0 bg-[#191A1C] p-6 sm:p-7 shadow-none"
          : "w-full rounded-none border-0 bg-white p-6 sm:p-7 shadow-none",
        header: "gap-1 pb-2 text-left",
        headerTitle: isDark
          ? "text-[16px] font-semibold tracking-tight text-[#EFEDE8]"
          : "text-[16px] font-semibold tracking-tight text-[#1F1E1B]",
        headerSubtitle: isDark
          ? "text-[13px] text-[#A8A49B]"
          : "text-[13px] text-[#645F59]",
        socialButtonsBlockButton: styles.social,
        socialButtonsBlockButtonText: styles.socialText,
        dividerLine: styles.dividerLine,
        footerItem: styles.credit,
        formFieldLabel: isDark
          ? "text-[12.5px] font-medium text-[#D6D3CB]"
          : "text-[12.5px] font-medium text-[#2C2A26]",
        formFieldInput: isDark
          ? "h-10 rounded-[10px] border border-[#36383E] bg-[#222427] text-[13px] text-[#EFEDE8] placeholder:text-[#837F77]"
          : "h-10 rounded-[10px] border border-[#DFDCD4] bg-[#FAF9F6] text-[13px] text-[#1F1E1B] placeholder:text-[#8A847C]",
        formButtonPrimary: isDark
          ? "h-10 rounded-[10px] bg-[#E6C08E] text-[13px] font-semibold text-[#191714] hover:bg-[#EDCCA0] shadow-none"
          : "h-10 rounded-[10px] bg-[#242320] text-[13px] font-semibold text-white hover:bg-[#35332E] shadow-none",
        footer: isDark
          ? "border-t border-[#2A2C30] bg-[#151618]"
          : "border-t border-[#ECE9E2] bg-[#FAF9F6]",
        footerActionText: isDark ? "text-[13px] text-[#A8A49B]" : "text-[13px] text-[#645F59]",
        footerActionLink: isDark
          ? "text-[13px] font-semibold text-[#E6C08E] hover:underline"
          : "text-[13px] font-semibold text-[#147269] hover:underline",
      },
    }),
    [isDark],
  );

  return (
    <div className={styles.page}>
      <AuthCollection />

      {/* Panel kanan — Area Form Clerk terfokus */}
      <section className="cx-auth-canvas flex min-w-0 flex-col justify-between px-4 py-4 sm:px-8 sm:py-6">
        {/* Top bar kanan */}
        <header className="flex items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex h-[38px] items-center gap-1.5 rounded-[9px] border border-stone-200 bg-white px-3 text-[13px] font-medium text-stone-700 transition hover:bg-stone-50 hover:text-stone-900"
          >
            <ArrowLeft size={14} strokeWidth={1.6} aria-hidden />
            {t("Kembali ke toko", "Back to store")}
          </Link>
          <PreferenceControls />
        </header>

        {/* Centered auth container */}
        <main className={`${styles.form} mx-auto my-auto flex w-full max-w-[416px] flex-col py-6`}>
          <div className="mb-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-teal-800">
              {isDaftar
                ? t("BUAT AKUN BARU", "GET STARTED")
                : t("SELAMAT DATANG KEMBALI", "WELCOME BACK")}
            </p>
            <h1 className="mt-1 font-display text-[26px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[28px]">
              {isDaftar
                ? t("Buat akun AXVARA", "Create your AXVARA account")
                : t("Masuk ke dashboard", "Sign in to your account")}
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-stone-600">
              {isDaftar
                ? t(
                    "Lacak pesanan otomatis, top up Saldo Belanja, dan pantau Affiliate.",
                    "Track orders automatically, top up credit, and follow affiliate earnings.",
                  )
                : t(
                    "Akses riwayat pesanan, Saldo Belanja, dan komisi Affiliate Anda.",
                    "Access order history, shopping credit, and your affiliate balance.",
                  )}
            </p>
          </div>

          {isDaftar && refCode && (
            <div
              role="status"
              className={`mb-3.5 flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[12.5px] font-medium ${
                isDark
                  ? "border-emerald-800/60 bg-emerald-950/50 text-emerald-200"
                  : "border-teal-200 bg-teal-50 text-teal-800"
              }`}
            >
              <Gift size={14} className="shrink-0" aria-hidden />
              <span>
                {t(`Kode referral ${refCode} diterapkan otomatis.`, `Referral code ${refCode} applied automatically.`)}
              </span>
            </div>
          )}

          {clerkEnabled ? (
            <Suspense
              fallback={
                <div className="rounded-2xl border border-stone-200 bg-white p-7 text-center text-[13px] text-stone-500">
                  {t("Menyiapkan panel autentikasi aman…", "Loading secure sign-in…")}
                </div>
              }
            >
              {isDaftar ? (
                <SignUp
                  path="/daftar"
                  routing="path"
                  signInUrl={redirectTarget === "/akun" ? "/masuk" : `/masuk?redirect_url=${encodeURIComponent(redirectTarget)}`}
                  forceRedirectUrl={redirectTarget}
                  appearance={clerkAppearance}
                />
              ) : (
                <SignIn
                  path="/masuk"
                  routing="path"
                  signUpUrl={redirectTarget === "/akun" ? "/daftar" : `/daftar?redirect_url=${encodeURIComponent(redirectTarget)}`}
                  forceRedirectUrl={redirectTarget}
                  appearance={clerkAppearance}
                />
              )}
            </Suspense>
          ) : (
            <div
              role="region"
              aria-label={t("Layanan autentikasi belum siap", "Authentication service not configured")}
              className="rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm"
            >
              <ShieldCheck size={24} className="mx-auto text-teal-800" aria-hidden />
              <p className="mt-2.5 text-sm font-semibold text-stone-900">
                {t("Layanan akun sedang tidak tersedia", "Account sign-in is temporarily unavailable")}
              </p>
              <p className="mt-1 text-[13px] text-stone-600">
                {t(
                  "Sistem login member belum aktif. Anda tetap bisa berbelanja langsung melalui checkout tamu.",
                  "Member sign-in is not enabled yet. You can continue shopping directly via guest checkout.",
                )}
              </p>
            </div>
          )}
        </main>

        {/* Bottom subtle note */}
        <footer className="pb-1 pt-4 text-center text-[12px] text-stone-500">
          {t("Checkout tamu tetap tersedia tanpa perlu login.", "Guest checkout remains available without signing in.")}
        </footer>
      </section>
    </div>
  );
}
