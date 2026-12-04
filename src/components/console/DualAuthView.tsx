"use client";

import { Suspense, useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Gift, ShieldCheck } from "lucide-react";
import { SignIn, SignUp } from "@clerk/nextjs";
import BrandMark from "./BrandMark";
import { useBuyerAuth } from "./ClerkRuntimeContext";
import { PreferenceControls, useConsolePreferences } from "./ConsolePreferences";
import { safeBuyerRedirectPath, sanitizeReferralCode } from "@/lib/buyer-account/config";

const ORBIT_TOOLS = [
  {
    name: "Claude AI",
    src: "/icons/anthropic.svg",
    pos: "top-3 left-3 xl:top-2 xl:left-4",
    tileCls: "bg-[#171923]/95 border-[#D4A27F]/35",
  },
  {
    name: "ChatGPT",
    src: "/icons/openai.svg",
    pos: "top-2 right-4 xl:top-1 xl:right-6",
    tileCls: "bg-white/95 border-white/70",
  },
  {
    name: "Perplexity",
    src: "/icons/perplexity.svg",
    pos: "top-[44%] -right-2 xl:right-0",
    tileCls: "bg-[#0F1B20]/95 border-[#1FB8CD]/40",
  },
  {
    name: "Canva",
    src: "/icons/canva.svg",
    pos: "bottom-5 right-4 xl:bottom-6 xl:right-8",
    tileCls: "bg-[#151824]/95 border-white/15",
  },
  {
    name: "Spotify",
    src: "/icons/spotify.svg",
    pos: "bottom-4 left-3 xl:bottom-5 xl:left-6",
    tileCls: "bg-[#101C16]/95 border-[#1DB954]/35",
  },
  {
    name: "Notion",
    src: "/icons/notion.svg",
    pos: "top-[41%] -left-2 xl:left-0",
    tileCls: "bg-white/95 border-white/70",
  },
] as const;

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
        socialButtonsBlockButton: isDark
          ? "h-10 rounded-[10px] border border-[#34363C] bg-[#222427] text-[13px] font-medium text-[#EFEDE8] hover:bg-[#2A2C30]"
          : "h-10 rounded-[10px] border border-[#DFDCD4] bg-white text-[13px] font-medium text-[#1F1E1B] hover:bg-[#F7F6F2]",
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

  const mascotSrc = isDaftar
    ? "/console/axvara-mascot-affiliate.webp"
    : "/console/axvara-mascot.webp";

  const steps = [
    {
      num: "01",
      label: t("Pilih tools & isi saldo", "Pick tools & top up"),
    },
    {
      num: "02",
      label: t("Lacak pesanan otomatis", "Track orders live"),
    },
    {
      num: "03",
      label: t("Pantau komisi affiliate", "Track affiliate earnings"),
    },
  ];

  return (
    <div className="min-h-[100dvh] lg:grid lg:grid-cols-[1.12fr_0.88fr] xl:grid-cols-[1.16fr_0.84fr]">
      {/* Panel kiri — AXVARA Mascot Showcase (Desktop lg+) */}
      <aside
        aria-label={t("Sorotan platform AXVARA", "AXVARA platform highlights")}
        className="cx-auth-showcase relative hidden flex-col justify-between overflow-hidden border-r border-white/[0.08] p-9 text-[#F5F4F0] lg:flex xl:p-12"
      >
        <div aria-hidden className="cx-auth-grid pointer-events-none absolute inset-0" />

        {/* Header kiri */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <Link href="/" className="inline-flex items-center rounded-lg focus-visible:outline-none">
            <BrandMark tone="inverse" />
          </Link>
          <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11.5px] font-medium text-[#D6D3CB] backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-[#00E5FF] shadow-[0_0_8px_#00E5FF]" aria-hidden />
            {t("Gerbang Tools Premium", "Premium Tools Gateway")}
          </span>
        </div>

        {/* Centerpiece: Headline + Maskot 3D Orbiting Tools */}
        <div className="relative z-10 my-auto flex flex-col-reverse gap-6 py-6 xl:grid xl:grid-cols-[minmax(0,1fr)_310px] xl:items-center xl:gap-8">
          <div className="max-w-[420px]">
            <h2 className="font-display text-[32px] font-semibold leading-[1.09] tracking-[-0.03em] text-[#F7F6F2] xl:text-[40px]">
              {isDaftar
                ? t("Mulai hemat tools premium hari ini.", "Start saving on premium tools today.")
                : t("Satu akun untuk semua tools premium.", "One account for all your premium tools.")}
            </h2>
            <p className="mt-3.5 text-[14px] leading-relaxed text-[#A8A49B] xl:text-[15px]">
              {isDaftar
                ? t(
                    "Buat akun gratis untuk melacak pesanan, mengisi Saldo Belanja, dan melihat komisi referral.",
                    "Create a free account to track orders, top up your Shopping Balance, and view referral earnings.",
                  )
                : t(
                    "Kelola pesanan otomatis, Saldo Belanja, dan komisi Affiliate dari dashboard pembeli yang cepat dan terpusat.",
                    "Manage automated orders, shopping balance, and affiliate commissions from one fast buyer workspace.",
                  )}
            </p>
          </div>

          {/* Mascot & Orbiting Product Tools */}
          <div className="relative mx-auto flex h-[270px] w-[280px] shrink-0 items-center justify-center xl:h-[320px] xl:w-[310px]">
            {/* Ambient prism + gold studio glow behind mascot */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-4 rounded-full opacity-90 blur-2xl"
              style={{
                background:
                  "radial-gradient(circle at 48% 58%, rgba(0,229,255,0.24) 0%, rgba(255,184,0,0.14) 48%, transparent 74%)",
              }}
            />
            {/* Concentric orbital rings */}
            <div
              aria-hidden
              className="pointer-events-none absolute h-[240px] w-[240px] rounded-full border border-white/[0.08] xl:h-[280px] xl:w-[280px]"
            />
            <div
              aria-hidden
              className="pointer-events-none absolute h-[182px] w-[182px] rounded-full border border-dashed border-white/[0.07] xl:h-[214px] xl:w-[214px]"
            />

            {/* Transparent 3D AXVARA Mascot */}
            <img
              src={mascotSrc}
              alt={t("Maskot AXVARA", "AXVARA Mascot")}
              width={260}
              height={260}
              className="cx-mascot-float relative z-10 h-auto w-[198px] select-none object-contain drop-shadow-[0_24px_42px_rgba(0,0,0,0.75)] xl:w-[238px]"
            />

            {/* Soft ground contact shadow */}
            <div
              aria-hidden
              className="pointer-events-none absolute bottom-6 h-4 w-[132px] rounded-full bg-black/65 blur-md"
            />

            {/* Orbiting tool icon tiles */}
            {ORBIT_TOOLS.map((tool) => (
              <div
                key={tool.name}
                aria-hidden
                title={tool.name}
                className={`pointer-events-none absolute z-20 flex h-10 w-10 items-center justify-center rounded-xl border shadow-[0_10px_24px_rgba(0,0,0,0.45)] backdrop-blur-md xl:h-11 xl:w-11 ${tool.pos} ${tool.tileCls}`}
              >
                <img src={tool.src} alt="" width={20} height={20} className="h-5 w-5 object-contain" />
              </div>
            ))}
          </div>
        </div>

        {/* Footer 3 step value strip */}
        <div className="relative z-10 grid grid-cols-3 gap-3">
          {steps.map((step) => (
            <div
              key={step.num}
              className="rounded-xl border border-white/[0.09] bg-white/[0.03] px-3.5 py-3 backdrop-blur-sm"
            >
              <p className="font-mono text-[11px] font-medium text-[#00E5FF]/85">{step.num}</p>
              <p className="mt-1 text-[12.5px] font-medium leading-snug text-[#ECE9E2]">
                {step.label}
              </p>
            </div>
          ))}
        </div>
      </aside>

      {/* Panel kanan — Area Form Clerk terfokus */}
      <section className="cx-auth-canvas flex min-h-[100dvh] flex-col justify-between px-4 py-4 sm:px-8 sm:py-6">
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
        <main className="mx-auto my-auto flex w-full max-w-[416px] flex-col py-6">
          {/* Mobile / tablet compact brand hero */}
          <div
            className={`mb-5 flex items-center gap-3 rounded-2xl border px-3.5 py-2.5 shadow-sm lg:hidden ${
              isDark ? "border-[#323438] bg-[#191A1C]" : "border-stone-200 bg-white"
            }`}
          >
            <img
              src={mascotSrc}
              alt={t("Maskot AXVARA", "AXVARA Mascot")}
              width={44}
              height={44}
              className="h-11 w-11 shrink-0 object-contain"
            />
            <div className="min-w-0">
              <p className="font-display text-[13px] font-bold tracking-[0.14em] text-stone-900">
                AXVARA
              </p>
              <p className="truncate text-[12px] text-stone-500">
                {t("Akun pembeli & lacak pesanan", "Buyer account & order tracking")}
              </p>
            </div>
          </div>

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
                  fallbackRedirectUrl={redirectTarget}
                  appearance={clerkAppearance}
                />
              ) : (
                <SignIn
                  path="/masuk"
                  routing="path"
                  signUpUrl={redirectTarget === "/akun" ? "/daftar" : `/daftar?redirect_url=${encodeURIComponent(redirectTarget)}`}
                  fallbackRedirectUrl={redirectTarget}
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
                {t("Autentikasi Clerk belum dikonfigurasi", "Clerk authentication is not configured")}
              </p>
              <p className="mt-1 text-[13px] text-stone-600">
                {t(
                  "Tambahkan NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY dan CLERK_SECRET_KEY untuk mengaktifkan login.",
                  "Configure NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY to enable sign-in.",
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
