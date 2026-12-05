"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { IosIcon, type IosIconName } from "@/components/ui/IosIcon";
import { ServicesMenu } from "@/components/shared/ServicesMenu";
import { PreferenceControls } from "@/components/storefront/PreferenceControls";
import { AccountNavMenu } from "@/components/shared/AccountNavMenu";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { gamesCopy } from "@/lib/games/copy";
import type { GamesCatalogGame } from "@/lib/games/catalog";
import { GameImage } from "./GameImage";
import { GamesCategorySheet, requestGamesGenre } from "./GamesCategorySheet";
import { GAMES_GENRES, GAMES_GENRE_BY_SLUG, type GamesGenre } from "@/lib/games/genres";

export function GamesNavbar({ games, buyerAccountEnabled = false }: { games: GamesCatalogGame[]; buyerAccountEnabled?: boolean }) {
  const t = gamesCopy(useDisplayLocale());
  const [mobileSearch, setMobileSearch] = useState(false);
  const [query, setQuery] = useState("");
  const desktopSearch = useRef<HTMLDivElement>(null);
  const mobilePanel = useRef<HTMLDivElement>(null);
  const mobileToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobileSearch && !query) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || [desktopSearch.current, mobilePanel.current, mobileToggle.current].some((node) => node?.contains(event.target as Node))) return;
      setQuery(""); setMobileSearch(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [mobileSearch, query]);
  const matches = query.trim() ? games.filter((game) => game.name.toLowerCase().includes(query.trim().toLowerCase())) : [];
  const onSearch = (v: string) => {
    setQuery(v);
    if (v.trim()) document.getElementById("games-catalog")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  const search = (mobile = false) => <div className="relative w-full" onKeyDown={(event) => {
    if (event.key !== "Escape" || (!query && !mobile)) return;
    event.preventDefault(); event.stopPropagation(); setQuery("");
    if (mobile) { setMobileSearch(false); mobileToggle.current?.focus(); }
    else desktopSearch.current?.querySelector("input")?.focus();
  }}>
    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 opacity-60"><IosIcon name="search" size={16} tint="white" /></span>
    <input aria-label={mobile ? t.searchToggle : t.searchAria} type="search" value={query} onChange={(event) => onSearch(event.target.value)} placeholder={mobile ? t.searchShort : t.searchPlaceholder} className={`w-full ${mobile ? "h-11 text-base" : "h-10 text-sm"} pl-10 pr-10 rounded-full bg-white/[0.06] border border-white/10 text-white placeholder:text-white/40 focus:outline-none focus:border-[#00E5FF]/40 ${mobile ? "" : "focus:bg-white/[0.08]"} transition`} />
    {query && <button type="button" onClick={(event) => { setQuery(""); event.currentTarget.parentElement?.querySelector("input")?.focus(); }} className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center hover:bg-white/10 transition" aria-label={t.clear}><X className="w-3.5 h-3.5 text-white/70" /></button>}
    {query.trim() && <div className="absolute left-0 right-0 top-full z-50 mt-2 rounded-2xl border border-white/15 bg-[#0F1430] p-2 shadow-xl">{matches.length ? matches.map((game) => <Link prefetch={false} key={game.slug} href={`/games/${game.slug}`} onClick={() => { setQuery(""); setMobileSearch(false); }} className="flex min-h-11 items-center rounded-xl px-3 text-sm hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF]">{game.name}</Link>) : <p className="px-3 py-3 text-sm text-white/60">{t.noResults}</p>}</div>}
  </div>;
  return <header className="ax-glass-strong ax-glass-lite-mobile sticky top-0 z-50 border-b border-white/10">
    <div className="mx-auto flex h-[64px] max-w-[1280px] items-center gap-2 px-3 sm:gap-3 sm:px-6 lg:gap-4 lg:px-8">
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
        <Link prefetch={false} href="/games" className="flex min-w-0 shrink items-center gap-2 sm:gap-2.5 xl:gap-3" aria-label={`AXVARA Games ${t.home}`}>
          {/* 2026-11-10 (PM final, owner-delegated): mark Games = analog stick on the
              clean Pedia frame. File: public/brand/games-mark.svg (viewBox 144×128).
              currentColor tak turun ke <img>, jadi svg difilter putih via CSS
              (brightness(0) invert(1)) — pola sama persis dengan PediaNavbar. */}
          <GameImage src="/brand/games-mark.svg" name="AXVARA Games" framed={false} className="h-[32px] w-[36px] !bg-transparent" imageClassName="brightness-0 invert object-contain" eager />
          <span className="hidden whitespace-nowrap font-display text-[18px] xl:text-[22px] font-[300] leading-none tracking-[0.12em] xl:tracking-[0.16em] text-white md:inline">AXVARA GAMES</span>
          <span className={`${buyerAccountEnabled ? "max-[429px]:hidden" : "max-[343px]:hidden"} max-w-[130px] truncate whitespace-nowrap font-display text-[15px] font-[300] leading-none tracking-[0.12em] text-white md:hidden`}>AXVARA GAMES</span>
        </Link>
        <span aria-hidden="true" className="hidden lg:block h-4 w-px bg-white/[0.14] mx-0.5 shrink-0" />
        <ServicesMenu active="games" />
      </div>
      <div ref={desktopSearch} className="hidden lg:flex min-w-0 flex-1 max-w-[440px] mx-auto">{search()}</div>
      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
        <button ref={mobileToggle} type="button" onClick={() => { if (mobileSearch) setQuery(""); setMobileSearch(!mobileSearch); }} className="lg:hidden shrink-0 w-11 h-11 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-white/75 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF]" aria-label={t.searchToggle} aria-expanded={mobileSearch}>{mobileSearch ? <X className="w-4 h-4" /> : <IosIcon name="search" size={16} tint="white" />}</button>
        <nav aria-label={t.navigation} className="hidden items-center gap-0.5 text-sm text-white/70 md:flex"><Link prefetch={false} href="/games/lacak" className="whitespace-nowrap rounded-full px-2.5 lg:px-3 py-2 transition hover:bg-white/[0.08] hover:text-white">{t.trackFull}</Link><Link prefetch={false} href="/games/bantuan" className="hidden xl:inline-flex whitespace-nowrap rounded-full px-3 py-2 transition hover:bg-white/[0.08] hover:text-white">{t.help}</Link></nav>
        <PreferenceControls />
        {buyerAccountEnabled && <span aria-hidden="true" className="hidden md:block h-4 w-px bg-white/[0.14] mx-0.5 lg:mx-1 shrink-0" />}
        <AccountNavMenu enabled={buyerAccountEnabled} />
      </div>
    </div>{mobileSearch && <div ref={mobilePanel} className="lg:hidden px-4 pb-3">{search(true)}</div>}
  </header>;
}

export function GamesBottomNav({ games }: { games?: readonly Pick<GamesCatalogGame, "slug">[] }) {
  const t = gamesCopy(useDisplayLocale());
  const path = usePathname() ?? "/";
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  // Order bar (±64px + safe-area) replaces the global bottom nav only on game slug
  // pages (/games/[slug]); status/lacak/bantuan pages keep the nav (Lacak active on /pesanan/*).
  if (/^\/(?:games\/)?[a-z0-9-]+$/.test(path) && !["/games", "/lacak", "/bantuan", "/ketentuan", "/games/lacak", "/games/bantuan", "/games/ketentuan"].includes(path)) return null;
  const normalized = path.replace(/^\/games(?=\/|$)/, "") || "/";
  // Same genre list as the homepage chips: All + genres that have at least one game.
  const genres = games ? GAMES_GENRES.filter((key) => key === "all" || games.some((game) => GAMES_GENRE_BY_SLUG[game.slug] === key)) : GAMES_GENRES;
  const pick = (genre: GamesGenre) => {
    setSheetOpen(false);
    if (normalized === "/") {
      requestGamesGenre(genre);
      document.getElementById("games-catalog")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    } else router.push(`/games?genre=${genre}#games-catalog`);
  };
  const tab = (label: string, icon: IosIconName, active: boolean) => <span className={`flex flex-col items-center justify-center rounded-xl px-2.5 py-1 transition-all duration-200 ${active ? "text-[#00E5FF]" : "text-white/55 hover:text-white/90 active:scale-95"}`}><span aria-hidden className="relative flex h-6 w-6 items-center justify-center"><IosIcon name={icon} size={20} tint={active ? "#00E5FF" : "white"} className={active ? "" : "opacity-55"} /></span><span className={`mt-1 text-[10.5px] leading-none tracking-tight ${active ? "font-bold text-[#00E5FF]" : "font-medium"}`}>{label}</span>{active && <span aria-hidden className="mt-1 h-1 w-1 rounded-full bg-[#00E5FF] shadow-[0_0_4px_#00E5FF]" />}</span>;
  const link = (href: string, label: string, icon: IosIconName, active: boolean) => <Link prefetch={false} key={href} href={href} aria-current={active ? "page" : undefined} className="flex flex-1 justify-center">{tab(label, icon, active)}</Link>;
  return <nav aria-label={t.navigation} className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#080C1E]/95 px-2 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 shadow-[0_-8px_24px_rgba(0,0,0,0.6)] md:hidden"><div className="flex items-center justify-around">
    {link("/games", t.home, "home", normalized === "/" && !sheetOpen)}
    {/* Kategori = popup genre (bukan link): filter katalog tanpa meninggalkan halaman. */}
    <button type="button" onClick={() => setSheetOpen(true)} aria-haspopup="dialog" aria-expanded={sheetOpen} className="flex flex-1 justify-center">{tab(t.gamesTab, "category", sheetOpen)}</button>
    {link("/games/lacak", t.track, "purchase-order", normalized === "/lacak" || normalized.startsWith("/pesanan/"))}
    {link("/games/bantuan", t.help, "chat", normalized === "/bantuan")}
  </div>{sheetOpen && <GamesCategorySheet genres={genres} onPick={pick} onClose={() => setSheetOpen(false)} />}</nav>;
}
