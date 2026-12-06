"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  ChevronDown,
  LayoutDashboard,
  Package,
  Plus,
  ShieldCheck,
  Sparkles,
  UserRound,
  Wallet,
} from "lucide-react";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import {
  buildBuyerPortalHref,
  formatHeaderBalance,
  isCrossSubdomainHost,
  useMemberNavSession,
} from "@/hooks/useMemberNavSession";
import { safeBuyerRedirectPath } from "@/lib/buyer-account/config";

const FOCUS =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00E5FF]";

type AccountNavMenuProps = {
  enabled?: boolean;
  locale?: "id" | "en";
};

// Always use a native document navigation (`<a>`) when crossing from storefront
// routes into the buyer auth/console CSP zone (`/masuk`, `/daftar`, `/akun*`) so
// the browser loads the Clerk-enabled CSP header and SSR script tags cleanly.
function PortalLink({
  href,
  crossHost,
  className,
  onClick,
  ariaLabel,
  role,
  children,
}: {
  href: string;
  crossHost: boolean;
  className?: string;
  onClick?: () => void;
  ariaLabel?: string;
  role?: string;
  children: React.ReactNode;
}) {
  const targetHref = crossHost ? buildBuyerPortalHref(href) : href;
  return (
    <a href={targetHref} className={className} onClick={onClick} aria-label={ariaLabel} role={role}>
      {children}
    </a>
  );
}

export function AccountNavMenu({ enabled = false, locale }: AccountNavMenuProps) {
  const displayLocale = useDisplayLocale();
  const lang = locale ?? displayLocale;
  const en = lang === "en";
  const pathname = usePathname() ?? "/";
  const session = useMemberNavSession(enabled);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [currentSearch, setCurrentSearch] = useState("");
  const [avatarFailed, setAvatarFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const avatarUrl = session.status === "member" ? session.user.avatarUrl : null;

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  useEffect(() => {
    setMounted(true);
    if (typeof window !== "undefined") setCurrentSearch(window.location.search);
  }, []);

  useEffect(() => {
    setOpen(false);
    if (typeof window !== "undefined") setCurrentSearch(window.location.search);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  if (!enabled) return null;

  const crossHost = mounted && isCrossSubdomainHost();
  const returnTarget =
    crossHost && typeof window !== "undefined"
      ? `${window.location.origin}${pathname}${currentSearch}`
      : safeBuyerRedirectPath(`${pathname}${currentSearch}`);
  const loginHref =
    returnTarget === "/akun"
      ? "/masuk"
      : `/masuk?redirect_url=${encodeURIComponent(returnTarget)}`;

  if (session.status === "loading") {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        data-account-nav-loading
        aria-label={en ? "Loading account session" : "Memuat sesi akun"}
        className="flex h-11 w-11 md:h-10 md:w-[104px] shrink-0 items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-1.5 md:pl-1.5 md:pr-3"
      >
        <span className="h-8 w-8 md:h-7 md:w-7 shrink-0 animate-pulse rounded-full bg-white/15 ring-1 ring-white/15" aria-hidden />
        <span className="hidden md:block h-3 w-12 animate-pulse rounded-full bg-white/15" aria-hidden />
      </div>
    );
  }

  if (session.status !== "member") {
    return (
      <PortalLink
        href={loginHref}
        crossHost={crossHost}
        ariaLabel={en ? "Sign in or create account" : "Masuk atau daftar akun"}
        className={`flex h-11 w-11 md:h-10 md:w-auto md:px-3 shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-medium text-white/85 transition hover:bg-white/[0.08] hover:text-white ${FOCUS}`}
      >
        <UserRound className="h-4 w-4 shrink-0 text-white/75" aria-hidden />
        <span className="hidden md:inline whitespace-nowrap">{en ? "Sign in" : "Masuk"}</span>
      </PortalLink>
    );
  }

  const balanceText = formatHeaderBalance(session.shopping, lang);
  const onPediaSubdomain =
    mounted &&
    typeof window !== "undefined" &&
    window.location.hostname.toLowerCase().startsWith("pedia.");
  const onPediaPath = pathname === "/pedia" || pathname.startsWith("/pedia/");
  const pediaHubHref = onPediaSubdomain ? "/monitoring" : onPediaPath ? "/pedia/monitoring" : "/akun/pedia-hub";
  const pediaHubCrossHost = onPediaSubdomain || onPediaPath ? false : crossHost;
  const menuItems = [
    { href: "/akun", label: en ? "Account dashboard" : "Dashboard akun", icon: LayoutDashboard, cross: crossHost },
    { href: pediaHubHref, label: en ? "Pedia AI & Monitoring" : "Pedia AI & Monitoring", icon: Sparkles, cross: pediaHubCrossHost },
    { href: "/akun/pesanan", label: en ? "My orders" : "Pesanan saya", icon: Package, cross: crossHost },
    { href: "/akun/saldo", label: en ? "Balance & activity" : "Saldo & mutasi", icon: Wallet, cross: crossHost },
    { href: "/akun/keamanan", label: en ? "Security & PIN" : "Keamanan & PIN", icon: ShieldCheck, cross: crossHost },
  ];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={en ? `Account menu, balance ${balanceText}` : `Menu akun, saldo ${balanceText}`}
        onClick={() => setOpen((value) => !value)}
        className={`flex h-11 md:h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-1.5 md:pl-1.5 md:pr-2.5 text-white transition hover:border-white/20 hover:bg-white/[0.09] ${FOCUS}`}
      >
        <span className="flex h-8 w-8 md:h-7 md:w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/12 text-xs font-semibold tracking-tight text-white ring-1 ring-white/15">
          {session.user.avatarUrl && !avatarFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={(el) => {
                if (el && el.complete && el.naturalWidth === 0) setAvatarFailed(true);
              }}
              src={session.user.avatarUrl}
              alt=""
              width={32}
              height={32}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
              draggable={false}
              onError={() => setAvatarFailed(true)}
            />
          ) : (
            session.user.initials
          )}
        </span>
        <span className="hidden md:flex items-center gap-1.5 text-[13px] font-semibold tabular-nums text-white/95 whitespace-nowrap">
          <Wallet className="h-3.5 w-3.5 text-[#00E5FF]" aria-hidden />
          <span>{balanceText}</span>
        </span>
        <ChevronDown
          aria-hidden
          className={`hidden md:block h-3.5 w-3.5 text-white/60 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          id={panelId}
          role="menu"
          aria-label={en ? "Account menu" : "Menu akun"}
          className="fixed right-3 top-[72px] z-[60] w-[min(300px,calc(100vw-1.5rem))] rounded-2xl border border-white/12 bg-[#0B1025] p-2 text-left shadow-[0_24px_64px_rgba(0,0,0,0.6)] sm:absolute sm:right-0 sm:top-[calc(100%+8px)]"
        >
          <div className="px-2.5 py-2">
            <p className="truncate text-sm font-semibold text-white">{session.user.name}</p>
            {session.user.email && (
              <p className="truncate text-xs text-white/55">{session.user.email}</p>
            )}
          </div>

          <div className="mx-1 mb-2 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-white/55">
                {en ? "Shopping Balance" : "Saldo Belanja"}
              </p>
              <p className="truncate text-sm font-semibold tabular-nums text-white">
                {balanceText}
              </p>
            </div>
            <PortalLink
              href="/akun/topup"
              crossHost={crossHost}
              role="menuitem"
              onClick={() => setOpen(false)}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[#00E5FF]/35 bg-[#00E5FF]/12 px-2.5 text-xs font-semibold text-[#7DF3FF] transition hover:bg-[#00E5FF]/20 ${FOCUS}`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              <span>{en ? "Top up" : "Isi saldo"}</span>
            </PortalLink>
          </div>

          <div className="space-y-0.5">
            {menuItems.map((item) => {
              const Icon = item.icon;
              return (
                <PortalLink
                  key={item.href}
                  href={item.href}
                  crossHost={item.cross}
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className={`flex min-h-10 items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] font-medium text-white/80 transition hover:bg-white/[0.07] hover:text-white ${FOCUS}`}
                >
                  <Icon className="h-4 w-4 shrink-0 text-white/55" aria-hidden />
                  <span>{item.label}</span>
                </PortalLink>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
