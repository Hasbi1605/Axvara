"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import * as NextNavigation from "next/navigation";
import { ArrowLeft, Check, Gift, ShieldCheck } from "lucide-react";
import { SignIn, SignUp } from "@clerk/nextjs";
import AuthCollection from "./AuthCollection";
import styles from "./AuthForm.module.css";
import { useBuyerAuth } from "./ClerkRuntimeContext";
import { PreferenceControls, useConsolePreferences } from "./ConsolePreferences";
import { PrismMark } from "./BrandMark";
import { markAuthHandoff, type AuthHandoffKind } from "./auth-handoff";
import { safeBuyerRedirectPath, sanitizeReferralCode } from "@/lib/buyer-account/config";

function AuthHandoffCard({ kind }: { kind: AuthHandoffKind }) {
  const { t } = useConsolePreferences();
  const stepDone =
    kind === "google"
      ? t("Akun Google berhasil terhubung", "Google account connected")
      : kind === "signup"
        ? t("Akun AXVARA berhasil dibuat", "AXVARA account created")
        : t("Sesi akun terverifikasi", "Session verified");
  const stepActive = t("Mengalihkan ke dashboard…", "Redirecting to dashboard…");

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-auth-handoff={kind}
      className={styles.handoffCard}
    >
      <div className={styles.skeletonProgressTrack} aria-hidden>
        <div className={styles.skeletonProgressBar} />
      </div>
      <div className={styles.handoffBody}>
        <div className={styles.handoffOrb} aria-hidden>
          <span className={styles.handoffOrbRing} />
          <PrismMark className="h-[26px] w-[28px] text-[var(--ink)]" strokeWidth={4.2} />
        </div>
        <div className={styles.handoffSteps}>
          <div className={styles.handoffStepRow}>
            <span className={styles.handoffDoneBadge} aria-hidden>
              <Check size={12} strokeWidth={2.5} />
            </span>
            <span className="font-medium">{stepDone}</span>
          </div>
          <div className={styles.handoffStepRow}>
            <span className={styles.skeletonSpinner} aria-hidden />
            <span className="opacity-80">{stepActive}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function AuthCardSkeleton({
  isDaftar,
  label,
  retryLabel,
  onRetry,
}: {
  isDaftar: boolean;
  label: string;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      data-auth-skeleton
      className={styles.skeletonCard}
    >
      <div className={styles.skeletonProgressTrack} aria-hidden>
        <div className={styles.skeletonProgressBar} />
      </div>
      <div className={styles.skeletonBody}>
        <div className={styles.skeletonHeader}>
          <PrismMark className={styles.skeletonPrism} strokeWidth={4.2} />
          <p className={styles.skeletonStatus}>
            <span className={styles.skeletonSpinner} aria-hidden />
            <span>{label}</span>
          </p>
          {retryLabel && onRetry ? (
            <button type="button" onClick={onRetry} className={styles.skeletonRetryBtn}>
              {retryLabel}
            </button>
          ) : null}
        </div>

        <div className={`${styles.shimmer} h-11 w-full rounded-[10px]`} aria-hidden />

        <div className={styles.skeletonDivider} aria-hidden>
          <span className={styles.skeletonRule} />
          <span className={`${styles.shimmer} h-3 w-6 rounded-full`} />
          <span className={styles.skeletonRule} />
        </div>

        <div className="flex flex-col gap-2" aria-hidden>
          <span className={`${styles.shimmer} block h-3 w-24`} />
          <span className={`${styles.shimmer} block h-10 w-full rounded-[10px]`} />
          {isDaftar && (
            <>
              <span className={`${styles.shimmer} mt-2 block h-3 w-20`} />
              <span className={`${styles.shimmer} block h-10 w-full rounded-[10px]`} />
            </>
          )}
        </div>

        <div className={`${styles.shimmerCta} h-10 w-full`} aria-hidden />
      </div>

      <div className={styles.skeletonFooter} aria-hidden>
        <span className={`${styles.shimmer} block h-3 w-44`} />
        <span className={`${styles.shimmer} block h-3 w-28`} />
      </div>
    </div>
  );
}

export function AuthRouteFallback({ mode }: { mode: "masuk" | "daftar" }) {
  const { t } = useConsolePreferences();
  const isDaftar = mode === "daftar";
  const label = isDaftar
    ? t("Menyiapkan form daftar…", "Loading sign-up form…")
    : t("Menyiapkan form masuk…", "Loading sign-in form…");
  return (
    <div className={styles.page}>
      <AuthCollection />
      <section className="cx-auth-canvas flex min-w-0 flex-col justify-between px-4 py-4 sm:px-8 sm:py-6">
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
          </div>
          <AuthCardSkeleton isDaftar={isDaftar} label={label} />
        </main>
        <div />
      </section>
    </div>
  );
}

const useOptionalPathname: () => string | null =
  typeof NextNavigation.usePathname === "function"
    ? NextNavigation.usePathname
    : () => null;

export default function DualAuthView({ mode }: { mode: "masuk" | "daftar" }) {
  const { theme, t } = useConsolePreferences();
  const { clerkEnabled, isSignedIn } = useBuyerAuth();
  const searchParams = NextNavigation.useSearchParams();
  const pathname = useOptionalPathname() ?? "";

  const isDaftar = mode === "daftar";
  const isDark = theme === "dark";
  const [slowLoad, setSlowLoad] = useState(false);

  const isSsoCallback = pathname.endsWith("/sso-callback");
  const isHandoffActive = clerkEnabled && (isSsoCallback || Boolean(isSignedIn));
  const handoffKind: AuthHandoffKind = isSsoCallback
    ? "google"
    : isDaftar
      ? "signup"
      : "signin";

  useEffect(() => {
    if (isHandoffActive) {
      markAuthHandoff(handoffKind);
    }
  }, [isHandoffActive, handoffKind]);

  // Defense-in-depth: if a browser ever enters `/masuk` or `/daftar` via soft
  // navigation under a stale non-Clerk CSP (blocking clerk.browser.js), reload
  // the document once so it receives the Clerk-enabled CSP header immediately.
  useEffect(() => {
    if (!clerkEnabled) return;
    const CSP_RELOAD_KEY = "axv_clerk_csp_reload";
    const onCspViolation = (event: SecurityPolicyViolationEvent) => {
      const blocked = String(event.blockedURI || "").toLowerCase();
      if (!blocked.includes("clerk")) return;
      try {
        const marker = `${window.location.pathname}${window.location.search}`;
        if (sessionStorage.getItem(CSP_RELOAD_KEY) === marker) return;
        sessionStorage.setItem(CSP_RELOAD_KEY, marker);
      } catch {
        return;
      }
      window.location.reload();
    };
    window.addEventListener("securitypolicyviolation", onCspViolation);
    const timer = window.setTimeout(() => {
      const clerkRuntime = (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk;
      if (!clerkRuntime?.loaded) setSlowLoad(true);
    }, 8000);
    return () => {
      window.removeEventListener("securitypolicyviolation", onCspViolation);
      window.clearTimeout(timer);
    };
  }, [clerkEnabled]);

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
              {isHandoffActive
                ? handoffKind === "google"
                  ? t("AUTENTIKASI GOOGLE", "GOOGLE CONNECTED")
                  : handoffKind === "signup"
                    ? t("AKUN BARU SIAP", "ACCOUNT CREATED")
                    : t("BERHASIL MASUK", "SIGNED IN")
                : isDaftar
                  ? t("BUAT AKUN BARU", "GET STARTED")
                  : t("SELAMAT DATANG KEMBALI", "WELCOME BACK")}
            </p>
            <h1 className="mt-1 font-display text-[26px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[28px]">
              {isHandoffActive
                ? handoffKind === "google"
                  ? t("Menyambungkan ke dashboard…", "Connecting to your dashboard…")
                  : handoffKind === "signup"
                    ? t("Menyiapkan akun baru Anda…", "Setting up your new account…")
                    : t("Membuka dashboard AXVARA…", "Opening your AXVARA dashboard…")
                : isDaftar
                  ? t("Buat akun AXVARA", "Create your AXVARA account")
                  : t("Masuk ke dashboard", "Sign in to your account")}
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-stone-600">
              {isHandoffActive
                ? handoffKind === "google"
                  ? t(
                      "Sesi Google terverifikasi. Menyiapkan ruang akun AXVARA Anda…",
                      "Google session verified. Preparing your AXVARA workspace…",
                    )
                  : handoffKind === "signup"
                    ? t(
                        "Menyiapkan Saldo Belanja, kode referral, dan dashboard AXVARA…",
                        "Preparing your balance, referral link, and AXVARA dashboard…",
                      )
                    : t(
                        "Memuat profil, riwayat pesanan, dan Saldo Belanja Anda…",
                        "Loading your profile, orders, and balance…",
                      )
                : isDaftar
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

          {!isHandoffActive && isDaftar && refCode && (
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

          {clerkEnabled ? (() => {
            const loadingLabel = isDaftar
              ? t("Menyiapkan form daftar…", "Loading sign-up form…")
              : t("Menyiapkan form masuk…", "Loading sign-in form…");
            const authFallback = (
              <AuthCardSkeleton
                isDaftar={isDaftar}
                label={loadingLabel}
                retryLabel={slowLoad ? t("Muat ulang form", "Reload form") : undefined}
                onRetry={slowLoad ? () => window.location.reload() : undefined}
              />
            );
            const clerkNode = (
              <Suspense fallback={isHandoffActive ? null : authFallback}>
                {isDaftar ? (
                  <SignUp
                    path="/daftar"
                    routing="path"
                    signInUrl={redirectTarget === "/akun" ? "/masuk" : `/masuk?redirect_url=${encodeURIComponent(redirectTarget)}`}
                    forceRedirectUrl={redirectTarget}
                    signInForceRedirectUrl={redirectTarget}
                    appearance={clerkAppearance}
                    fallback={isHandoffActive ? null : authFallback}
                  />
                ) : (
                  <SignIn
                    path="/masuk"
                    routing="path"
                    signUpUrl={redirectTarget === "/akun" ? "/daftar" : `/daftar?redirect_url=${encodeURIComponent(redirectTarget)}`}
                    forceRedirectUrl={redirectTarget}
                    signUpForceRedirectUrl={redirectTarget}
                    appearance={clerkAppearance}
                    fallback={isHandoffActive ? null : authFallback}
                  />
                )}
              </Suspense>
            );
            if (isHandoffActive) {
              return (
                <>
                  <AuthHandoffCard kind={handoffKind} />
                  <div className={styles.ssoCallbackMount}>{clerkNode}</div>
                </>
              );
            }
            return clerkNode;
          })() : (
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
