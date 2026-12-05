"use client";
import Link from "next/link";
import { X } from "lucide-react";
import { useCart } from "@/stores/cart";
import { useSearch } from "@/stores/search";
import { useState, useEffect, useRef, type FormEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { IosIcon } from "@/components/ui/IosIcon";
import { useStoreSettings } from "@/hooks/useStoreSettings";
import { ServicesMenu } from "@/components/shared/ServicesMenu";
import { PreferenceControls } from "@/components/storefront/PreferenceControls";
import { AccountNavMenu } from "@/components/shared/AccountNavMenu";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { catalogCopy } from "@/lib/i18n/catalog-copy";

export function Navbar({ buyerAccountEnabled = false }: { buyerAccountEnabled?: boolean } = {}) {
  const pathname = usePathname();
  const router = useRouter();
  const isAdmin = pathname?.startsWith("/admin");
  // Badge = jumlah BARIS varian (lineCount), bukan sum qty — GSuite min 50
  // dalam 1 baris tampil "1". Animasi shake mengikuti perubahan baris.
  const count = useCart((s) => s.items.length);
  const setDrawer = useCart((s) => s.setDrawer);
  const q = useSearch((s) => s.q);
  const setQ = useSearch((s) => s.setQ);
  const [mobileSearch, setMobileSearch] = useState(false);
  const [shake, setShake] = useState(false);
  const [mounted, setMounted] = useState(false);
  const storeSettings = useStoreSettings();
  const displayLocale = useDisplayLocale();
  const t = catalogCopy(displayLocale);
  const visibleCount = mounted ? count : 0;
  const prevCount = useRef(0);
  useEffect(() => {
    setMounted(true);
    prevCount.current = useCart.getState().items.length;
  }, []);
  useEffect(() => {
    if (!mounted) return;
    if (count > prevCount.current) {
      setShake(true);
      const timer = setTimeout(() => setShake(false), 600);
      prevCount.current = count;
      return () => clearTimeout(timer);
    }
    prevCount.current = count;
  }, [count, mounted]);

  const scrollToCatalog = () => document.getElementById("katalog")?.scrollIntoView({
    behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    block: "start",
  });
  const onSearch = (v: string) => {
    setQ(v);
    if (pathname === "/" && v.trim() && !q.trim()) scrollToCatalog();
  };
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!q.trim()) return;
    if (pathname !== "/") router.push("/#katalog");
    else scrollToCatalog();
  };

  if (isAdmin) return null;
  // Halaman link-in-bio (/link) + hub WA (/wa) tampil tanpa chrome global agar fokus.
  if (pathname === "/link" || pathname === "/wa") return null;

  return (
    <header data-store-navbar className="sticky top-0 z-50 ax-glass-strong border-b border-white/10">
      <div className="mx-auto max-w-[1280px] px-3 sm:px-6 lg:px-8 h-[64px] flex items-center gap-2 sm:gap-3 lg:gap-4">
        <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
          <Link prefetch={false} href="/" className="flex min-w-0 items-center gap-2 sm:gap-2.5 xl:gap-3 shrink-0 group" aria-label={storeSettings.name}>
            {/* Prism mark — wireframe, precise from chosen reference */}
            {storeSettings.logoUrl ? <span className="flex h-[32px] w-[36px] items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={storeSettings.logoUrl} alt="" className="h-full w-full object-contain" />
            </span> : <span className="w-[36px] h-[32px] text-white flex items-center justify-center">
              <svg viewBox="0 0 120 110" className="w-full h-full" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" shapeRendering="geometricPrecision" aria-hidden>
                <path d="M60 4 L6.5 104 L113.5 104 Z" />
                <path d="M60 4 L60 49.5" />
                <path d="M60 49.5 L35.8 78.5 L84.2 78.5 Z" />
                <path d="M35.8 78.5 L84.2 78.5" />
                <path d="M35.8 78.5 L6.5 104" />
                <path d="M84.2 78.5 L113.5 104" />
              </svg>
            </span>}
            <span className={`${buyerAccountEnabled ? "max-[439px]:hidden" : "max-[374px]:hidden"} max-w-[88px] sm:max-w-[180px] truncate font-display font-[300] text-[18px] xl:text-[22px] tracking-[0.1em] xl:tracking-[0.16em] text-white leading-none`}>{storeSettings.name}</span>
            {/* VAULT badge removed */}
          </Link>
          <span aria-hidden="true" className="hidden lg:block h-4 w-px bg-white/[0.14] mx-0.5 shrink-0" />
          <ServicesMenu active="market" locale={displayLocale} />
        </div>

        <form role="search" onSubmit={submitSearch} className="hidden lg:flex min-w-0 flex-1 max-w-[440px] mx-auto">
          <div className="relative w-full">
            <button type="submit" aria-label={t.searchSubmit} className="absolute left-0 top-0 flex h-full w-11 items-center justify-center text-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF] rounded-full">
              <IosIcon name="search" size={16} tint="white" />
            </button>
            <input type="search" enterKeyHint="search" aria-label={t.searchAria} value={q} onChange={(e) => onSearch(e.target.value)} placeholder={t.searchPlaceholder} className="w-full h-10 pl-10 pr-11 rounded-full bg-white/[0.06] border border-white/10 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[#00E5FF]/40 focus:bg-white/[0.08] transition" />
            {q && (
              <button type="button" onClick={() => setQ("")} className="absolute right-0 top-0 w-11 h-full rounded-full flex items-center justify-center hover:bg-white/10 transition" aria-label={t.searchClear}>
                <X className="w-3.5 h-3.5 text-white/70" />
              </button>
            )}
          </div>
        </form>

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button onClick={() => setMobileSearch((v) => !v)} className="lg:hidden shrink-0 w-11 h-11 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-white/75 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF]" aria-label={t.searchToggle} aria-expanded={mobileSearch}>
            {mobileSearch ? <X className="w-4 h-4" /> : <IosIcon name="search" size={16} tint="white" />}
          </button>
          <nav aria-label={displayLocale === "en" ? "Market navigation" : "Navigasi Market"} className="hidden md:flex items-center text-sm text-white/70">
            <Link prefetch={false} href="/lacak-pesanan" aria-current={pathname === "/lacak-pesanan" ? "page" : undefined} className="whitespace-nowrap px-2.5 lg:px-3 py-2 rounded-full hover:text-white hover:bg-white/[0.08] transition">{t.navTrack}</Link>
          </nav>
          <PreferenceControls />
          <span aria-hidden="true" className="hidden md:block h-4 w-px bg-white/[0.14] mx-0.5 lg:mx-1 shrink-0" />
          <AccountNavMenu enabled={buyerAccountEnabled} locale={displayLocale} />
          <button
            onClick={() => setDrawer(true)}
            className={`relative shrink-0 w-11 h-11 sm:w-auto sm:px-3.5 md:h-10 md:px-4 rounded-full bg-[#00E5FF] text-[#080C1E] flex items-center justify-center gap-2 font-semibold text-sm shadow-[0_0_12px_rgba(0,229,255,0.26)] hover:bg-[#33ECFF] hover:shadow-[0_0_18px_rgba(0,229,255,0.38)] transition ${shake ? "motion-safe:animate-[cartShake_0.55s_cubic-bezier(0.34,1.56,0.64,1)]" : ""}`}
            aria-label={t.cart}
          >
            <IosIcon name="shopping-bag" size={14} tint="black" />
            <span className="hidden sm:inline">{t.cart}</span>
            {visibleCount > 0 && (
              <span className={`absolute -top-1 -right-1 sm:static sm:ml-0.5 min-w-[20px] h-5 px-1 rounded-full bg-[#FFB800] text-[#080C1E] text-xs font-bold flex items-center justify-center ${shake ? "motion-safe:animate-[cartPop_0.45s_ease-out]" : ""}`}>{visibleCount}</span>
            )}
          </button>
        </div>
      </div>
      {mobileSearch && (
        <form role="search" onSubmit={submitSearch} className="lg:hidden px-4 pb-3">
          <div className="relative">
            <button type="submit" aria-label={t.searchSubmit} className="absolute left-0 top-0 flex h-full w-11 items-center justify-center text-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF] rounded-full">
              <IosIcon name="search" size={16} tint="white" />
            </button>
            <input type="search" enterKeyHint="search" aria-label={t.searchAria} autoFocus value={q} onChange={(e) => onSearch(e.target.value)} placeholder={t.searchPlaceholderShort} className="w-full h-11 pl-10 pr-11 rounded-full bg-white/[0.06] border border-white/10 text-base text-white placeholder:text-white/40 focus:outline-none focus:border-[#00E5FF]/40" />
            {q && (
              <button type="button" onClick={() => setQ("")} className="absolute right-0 top-0 w-11 h-full rounded-full flex items-center justify-center hover:bg-white/10 transition" aria-label={t.searchClear}>
                <X className="w-3.5 h-3.5 text-white/70" />
              </button>
            )}
          </div>
        </form>
      )}
    </header>
  );
}
