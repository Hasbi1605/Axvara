"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ConsolePreferences, PreferenceControls, useConsolePreferences } from "./ConsolePreferences";
import { clearAuthHandoff, consumeRecentAuthHandoff, type AuthHandoffKind } from "./auth-handoff";
import { usePathname, useRouter } from "next/navigation";
import type { ConsoleTheme, Locale } from "@/lib/i18n/locale";
import {
  AlertTriangle,
  ArrowDownToLine,
  ChevronDown,
  Gamepad2,
  CirclePercent,
  LayoutGrid,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import { safeBuyerRedirectPath } from "@/lib/buyer-account/config";
import { useBuyerAuth } from "./ClerkRuntimeContext";
import { ToastProvider } from "@/components/ui/Toast";
import {
  ConsoleProfileProvider,
  clearConsoleCachedProfile,
  useConsoleProfile,
} from "./useConsoleProfile";
import { ConsoleWalletProvider } from "./useConsoleWallet";
import BrandMark, { PrismMark } from "./BrandMark";
import { CxIcon } from "./CxIcon";
import { cx, useConsoleDialog } from "./ui";

type NavItem = { href: string; label: string; icon: typeof LayoutGrid };
type NavGroup = { label: string; items: NavItem[] };

const NAV: NavGroup[] = [
  {
    label: "Mulai",
    items: [
      { href: "/akun", label: "Overview", icon: LayoutGrid },
      { href: "/akun/pesanan", label: "Pesanan Saya", icon: ReceiptText },
    ],
  },
  {
    label: "Saldo & Reward",
    items: [
      { href: "/akun/saldo", label: "Saldo & Mutasi", icon: Wallet },
      { href: "/akun/topup", label: "Top Up Saldo", icon: ArrowDownToLine },
      { href: "/akun/affiliate", label: "Affiliate", icon: CirclePercent },
    ],
  },
  {
    label: "Akun",
    items: [
      { href: "/akun/keamanan", label: "Keamanan & PIN", icon: ShieldCheck },
      { href: "/akun/pengaturan", label: "Pengaturan", icon: Settings },
    ],
  },
];

const SHOP_NAV: NavGroup = {
  label: "Belanja",
  items: [
    { href: "/", label: "Market", icon: ShoppingBag },
    { href: "/games", label: "Games", icon: Gamepad2 },
    { href: "/pedia", label: "Pedia", icon: TrendingUp },
  ],
};

const EN_NAV: Record<string, string> = {
  "Mulai": "Home",
  "Saldo & Reward": "Wallet & rewards",
  "Akun": "Account",
  "Belanja": "Shop",
  "Pesanan Saya": "My orders",
  "Saldo & Mutasi": "Balances & activity",
  "Hubungkan Telegram": "Link Telegram",
  "Top Up Saldo": "Top Up Balance",
  "Keamanan & PIN": "Security & PIN",
  "Pengaturan": "Settings",
  "Pesanan": "Orders",
  "Saldo": "Balances",
};

const TITLES: Record<string, string> = {
  "/akun": "Overview",
  "/akun/pesanan": "Pesanan Saya",
  "/akun/saldo": "Saldo & Mutasi",
  "/akun/telegram": "Hubungkan Telegram",
  "/akun/topup": "Top Up Saldo",
  "/akun/affiliate": "Affiliate",
  "/akun/keamanan": "Keamanan & PIN",
  "/akun/pengaturan": "Pengaturan",
};

const MOBILE_NAV: NavItem[] = [
  { href: "/akun", label: "Overview", icon: LayoutGrid },
  { href: "/akun/pesanan", label: "Pesanan", icon: ReceiptText },
  { href: "/akun/saldo", label: "Saldo", icon: Wallet },
  { href: "/akun/affiliate", label: "Affiliate", icon: CirclePercent },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/akun") return pathname === "/akun";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavGroupBlock({ group, pathname, onNavigate }: { group: NavGroup; pathname: string; onNavigate?: () => void }) {
  const { t } = useConsolePreferences();
  return (
    <div className="mb-6 last:mb-0">
      <p className="px-3 pb-2 text-[11px] font-medium tracking-[0.02em] text-stone-500">
        {t(group.label, EN_NAV[group.label] ?? group.label)}
      </p>
      <ul className="space-y-px">
        {group.items.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-10 items-center gap-3 rounded-[10px] px-3 text-[13.5px] transition",
                  active ? "cx-nav-active font-medium" : "font-normal text-stone-700 hover:bg-stone-200 hover:text-stone-900",
                )}
              >
                <CxIcon icon={Icon} className={active ? "text-stone-100" : "text-stone-500"} />
                <span className="min-w-0 flex-1 truncate">{t(item.label, EN_NAV[item.label] ?? item.label)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SidebarContent({ onNavigate, onSignOut }: { onNavigate?: () => void; onSignOut?: () => void }) {
  const pathname = usePathname();
  const { t } = useConsolePreferences();
  return (
    <div className="cx-sidebar flex h-full flex-col">
      <div className="flex h-20 shrink-0 items-center gap-3 px-5">
        <BrandMark />
      </div>

      <nav aria-label={t("Navigasi akun", "Account navigation")} className="cx-scroll-thin flex-1 overflow-y-auto px-3 py-4">
        {NAV.map((group) => (
          <NavGroupBlock key={group.label} group={group} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </nav>

      <div className="border-t border-stone-200 px-3 pb-4 pt-4">
        <NavGroupBlock group={SHOP_NAV} pathname={pathname} onNavigate={onNavigate} />
      </div>

      <div className="flex items-center justify-between border-t border-stone-200 p-3">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            onSignOut?.();
          }}
          className="flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] text-stone-600 transition hover:bg-stone-50 hover:text-stone-900"
        >
          <CxIcon icon={LogOut} className="text-stone-500" /> {t("Keluar", "Sign out")}
        </button>
      </div>
    </div>
  );
}

function Topbar({ onOpenMenu, onSignOut }: { onOpenMenu: () => void; onSignOut: () => void }) {
  const pathname = usePathname();
  const { profile } = useConsoleProfile();
  const { t } = useConsolePreferences();
  const title = TITLES[pathname] ?? "Overview";

  const displayName = profile?.name?.trim() || "";
  const avatarUrl = profile?.imageUrl?.trim() || null;
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  const initials = displayName
    ? displayName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase()
    : "··";

  return (
    <header className="sticky top-0 z-40 sm:rounded-t-2xl border-b border-stone-200 bg-white/95 backdrop-blur-md">
      <div className="flex h-[60px] w-full items-center gap-2 px-4 sm:px-6">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label={t("Buka menu akun", "Open account menu")}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-stone-200 bg-stone-50 text-stone-700 lg:hidden"
        >
          <CxIcon icon={Menu} size={18} />
        </button>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
          <span className="hidden text-stone-500 sm:block">{t("Akun", "Account")}</span>
          <span aria-hidden className="hidden text-stone-400 sm:block">›</span>
          <span className="truncate font-medium text-stone-900">{t(title, EN_NAV[title] ?? title)}</span>
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <PreferenceControls />

          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button type="button" className="cx-tool flex items-center gap-2 px-1 sm:px-2" aria-label={t("Menu profil", "Profile menu")}>
                <span
                  aria-hidden
                  className="grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-full bg-stone-200 text-[10px] font-bold text-stone-700"
                >
                  {avatarUrl && !avatarFailed ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      ref={(el) => {
                        if (el && el.complete && el.naturalWidth === 0) setAvatarFailed(true);
                      }}
                      src={avatarUrl}
                      alt=""
                      width={28}
                      height={28}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                      draggable={false}
                      onError={() => setAvatarFailed(true)}
                    />
                  ) : (
                    initials
                  )}
                </span>
                <span className="hidden max-w-[140px] truncate text-[13px] font-medium xl:block">
                  {displayName || t("Akun saya", "My account")}
                </span>
                <CxIcon icon={ChevronDown} size={14} className="hidden sm:block" />
              </button>
            </Dropdown.Trigger>
            <Dropdown.Content align="end" sideOffset={8} collisionPadding={12} className="cx-profile-menu">
              <Dropdown.Label className="px-3 py-2">
                <strong className="block text-sm">{displayName || t("Akun AXVARA", "AXVARA Account")}</strong>
                {profile?.email ? <span className="block text-xs text-stone-600">{profile.email}</span> : null}
              </Dropdown.Label>
              <Dropdown.Separator className="my-1 border-t border-stone-200" />
              <Dropdown.Item asChild>
                <Link href="/akun/pengaturan">
                  <CxIcon icon={Settings} />
                  {t("Pengaturan profil", "Profile settings")}
                </Link>
              </Dropdown.Item>
              <Dropdown.Item asChild>
                <Link href="/akun/keamanan">
                  <CxIcon icon={ShieldCheck} />
                  {t("Keamanan & PIN", "Security & PIN")}
                </Link>
              </Dropdown.Item>
              <Dropdown.Separator className="my-1 border-t border-stone-200" />
              <Dropdown.Item asChild>
                <button type="button" onClick={onSignOut} className="w-full cursor-pointer text-left">
                  <CxIcon icon={LogOut} />
                  {t("Keluar", "Sign out")}
                </button>
              </Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Root>
        </div>
      </div>
    </header>
  );
}

function MobileNav() {
  const { t } = useConsolePreferences();
  const pathname = usePathname();
  return (
    <nav aria-label={t("Navigasi akun mobile", "Mobile account navigation")} className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="mx-auto grid max-w-[560px] grid-cols-4">
        {MOBILE_NAV.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "relative flex min-h-[56px] flex-col items-center justify-center gap-1 text-[11px] transition",
                  active ? "font-semibold text-teal-800" : "font-normal text-stone-500",
                )}
              >
                {active && <span aria-hidden className="absolute top-0 h-[2px] w-8 rounded-b-full bg-current" />}
                <CxIcon icon={Icon} size={18} />
                {t(item.label, EN_NAV[item.label] ?? item.label)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export default function ConsoleShell({
  children,
  initialLocale,
  initialTheme = "dark",
}: {
  children: ReactNode;
  initialLocale?: Locale;
  initialTheme?: ConsoleTheme;
}) {
  return (
    <ConsolePreferences initialLocale={initialLocale} initialTheme={initialTheme} className="min-h-[100dvh]">
      <ToastProvider variant="console">
        <ShellBody>{children}</ShellBody>
      </ToastProvider>
    </ConsolePreferences>
  );
}

function ConsoleArrivalCurtain() {
  const { loading: profileLoading, profile } = useConsoleProfile();
  const { theme, t } = useConsolePreferences();
  const [kind, setKind] = useState<AuthHandoffKind | null>(null);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    const recent = consumeRecentAuthHandoff();
    if (!recent) return;
    setKind(recent);
    const maxTimer = window.setTimeout(() => {
      setClosing(true);
    }, 1600);
    return () => window.clearTimeout(maxTimer);
  }, []);

  useEffect(() => {
    if (!kind) return;
    if (!profileLoading || profile) {
      const doneTimer = window.setTimeout(() => {
        setClosing(true);
      }, 120);
      return () => window.clearTimeout(doneTimer);
    }
  }, [kind, profileLoading, profile]);

  useEffect(() => {
    if (!closing || !kind) return;
    const hideTimer = window.setTimeout(() => {
      clearAuthHandoff();
      setKind(null);
      setClosing(false);
    }, 180);
    return () => window.clearTimeout(hideTimer);
  }, [closing, kind]);

  if (!kind) return null;

  const isDark = theme === "dark";
  const label =
    kind === "signup"
      ? t("Menyiapkan akun baru Anda…", "Setting up your new account…")
      : t("Memuat dashboard AXVARA…", "Loading your AXVARA dashboard…");

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy={!closing}
      data-console-handoff={kind}
      className={cx(
        "fixed inset-0 z-50 flex items-center justify-center px-4 transition-opacity duration-200 ease-out",
        closing ? "pointer-events-none opacity-0" : "opacity-100",
        isDark ? "bg-[#121315]/90 backdrop-blur-md" : "bg-[#f6f5f2]/90 backdrop-blur-md",
      )}
    >
      <div
        className={cx(
          "flex w-full max-w-[320px] flex-col items-center gap-4 rounded-2xl border p-7 text-center shadow-xl transition-transform duration-200 ease-out",
          closing ? "scale-[0.98]" : "scale-100",
          isDark
            ? "border-[#2f3136] bg-[#191a1c] text-[#f5f3ef]"
            : "border-[#e4e1da] bg-white text-[#1f1e1b]",
        )}
      >
        <div
          className={cx(
            "relative grid h-14 w-14 place-items-center rounded-full border",
            isDark ? "border-[#323438] bg-[#222427]" : "border-[#e4e1da] bg-[#faf9f6]",
          )}
          aria-hidden
        >
          <span
            className={cx(
              "absolute -inset-1 animate-spin rounded-full border-2 border-transparent",
              isDark ? "border-t-[#e6c08e]" : "border-t-[#147269]",
            )}
          />
          <PrismMark className="h-6 w-6" strokeWidth={4.2} />
        </div>
        <p className="text-[13.5px] font-medium tracking-tight">{label}</p>
      </div>
    </div>
  );
}

function formatWibSuspensionEnd(raw: string | null | undefined, locale: Locale): string | null {
  if (!raw) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return `${new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d)} WIB`;
  } catch {
    return null;
  }
}

function SuspendedAccountBanner() {
  const { profile } = useConsoleProfile();
  const { t, locale } = useConsolePreferences();
  if (profile?.accountStatus !== "suspended") return null;
  const untilLabel = formatWibSuspensionEnd(profile.suspendedUntil, locale);
  return (
    <div
      role="alert"
      data-account-suspended-banner
      className="mb-4 flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:text-amber-100"
    >
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <p className="font-semibold">
          {untilLabel
            ? t(`Akun Anda disuspend sementara hingga ${untilLabel}`, `Your account is temporarily suspended until ${untilLabel}`)
            : t("Akun Anda sedang disuspend sementara", "Your account is currently suspended")}
        </p>
        {profile.statusReason ? (
          <p className="opacity-90">
            {t("Alasan:", "Reason:")} {profile.statusReason}
          </p>
        ) : null}
        <p className="opacity-80">
          {t(
            "Anda tetap dapat melihat riwayat pesanan dan mutasi saldo (mode baca saja). Pembelian saldo, top up, dan perubahan akun dinonaktifkan sementara.",
            "You can still view your order history and balance activity in read-only mode. Wallet purchases, top-ups, and account changes are temporarily paused.",
          )}
        </p>
      </div>
    </div>
  );
}

function ShellBody({ children }: { children: ReactNode }) {
  const { t } = useConsolePreferences();
  const buyerAuth = useBuyerAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const drawerRef = useConsoleDialog(menuOpen);

  const handleUnauthenticated = useCallback(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    const next = encodeURIComponent(safeBuyerRedirectPath(`${pathname || "/akun"}${search}`));
    router.replace(`/masuk?redirect_url=${next}`);
  }, [pathname, router]);

  const handleSignOut = async () => {
    setMenuOpen(false);
    clearAuthHandoff();
    clearConsoleCachedProfile();
    if (buyerAuth.clerkEnabled) {
      await buyerAuth.signOut("/masuk");
      return;
    }
    await buyerAuth.signOut("/masuk");
    router.replace("/masuk");
  };

  return (
    <ConsoleProfileProvider onUnauthenticated={handleUnauthenticated}>
      <ConsoleWalletProvider>
        <ConsoleArrivalCurtain />
        <aside className="fixed inset-y-0 left-0 z-40 hidden w-[226px] lg:block" aria-label={t("Sidebar akun", "Account sidebar")}>
          <SidebarContent onSignOut={() => void handleSignOut()} />
        </aside>
        {menuOpen ? (
          <dialog
            ref={drawerRef}
            aria-label={t("Menu akun", "Account menu")}
            onCancel={(e) => {
              e.preventDefault();
              setMenuOpen(false);
            }}
            className="cx-dialog"
          >
            <div aria-hidden onClick={() => setMenuOpen(false)} className="absolute inset-0" />
            <div className="cx-sheet absolute inset-y-0 left-0 w-[272px] max-w-[88vw] border-r border-stone-200 shadow-2xl">
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label={t("Tutup menu akun", "Close account menu")}
                className="absolute right-2.5 top-6 z-10 grid h-8 w-8 place-items-center rounded-md border border-stone-200 bg-white text-stone-700"
              >
                <CxIcon icon={X} />
              </button>
              <SidebarContent onNavigate={() => setMenuOpen(false)} onSignOut={() => void handleSignOut()} />
            </div>
          </dialog>
        ) : null}
        <div className="sm:p-4 lg:pl-[226px]">
          <div className="cx-workspace">
            <Topbar onOpenMenu={() => setMenuOpen(true)} onSignOut={() => void handleSignOut()} />
            <main className="w-full p-4 pb-24 sm:p-6 sm:pb-24 lg:pb-8">
              <SuspendedAccountBanner />
              {children}
            </main>
          </div>
        </div>
        <MobileNav />
      </ConsoleWalletProvider>
    </ConsoleProfileProvider>
  );
}
