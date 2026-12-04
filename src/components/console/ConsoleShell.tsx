"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ConsolePreferences, PreferenceControls, useConsolePreferences } from "./ConsolePreferences";
import { usePathname, useRouter } from "next/navigation";
import type { Locale } from "@/lib/i18n/locale";
import {
  ArrowDownToLine,
  Bell,
  ChevronDown,
  Gamepad2,
  CirclePercent,
  LayoutGrid,
  LogOut,
  Menu,
  ReceiptText,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import { DUMMY_ORDERS, DUMMY_USER } from "@/lib/console/dummy";
import { accountAdapter } from "@/lib/console/auth-adapter";
import { safeBuyerRedirectPath } from "@/lib/buyer-account/config";
import { useBuyerAuth } from "./ClerkRuntimeContext";
import { ToastProvider } from "@/components/ui/Toast";
import { cacheConsoleSessionUser, clearConsoleCachedProfile, useConsoleProfile } from "./useConsoleProfile";
import BrandMark from "./BrandMark";
import { CxIcon } from "./CxIcon";
import { cx, useConsoleDialog } from "./ui";

type NavItem = { href: string; label: string; icon: typeof LayoutGrid; badge?: string };
type NavGroup = { label: string; items: NavItem[] };

const NAV: NavGroup[] = [
  { label: "Mulai", items: [
    { href: "/akun", label: "Overview", icon: LayoutGrid },
    { href: "/akun/pesanan", label: "Pesanan Saya", icon: ReceiptText, badge: String(DUMMY_ORDERS.length) },
  ]},
  { label: "Saldo & Reward", items: [
    { href: "/akun/saldo", label: "Saldo & Mutasi", icon: Wallet },
    { href: "/akun/topup", label: "Top Up Belanja", icon: ArrowDownToLine },
    { href: "/akun/affiliate", label: "Affiliate", icon: CirclePercent },
  ]},
  { label: "Akun", items: [
    { href: "/akun/keamanan", label: "Keamanan & PIN", icon: ShieldCheck },
    { href: "/akun/pengaturan", label: "Pengaturan", icon: Settings },
  ]},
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
  "Mulai": "Home", "Saldo & Reward": "Wallet & rewards", "Akun": "Account", "Belanja": "Shop",
  "Pesanan Saya": "My orders", "Saldo & Mutasi": "Balances & activity",
  "Hubungkan Telegram": "Link Telegram",
  "Top Up Belanja": "Top up", "Top Up Saldo Belanja": "Top up shopping balance",
  "Keamanan & PIN": "Security & PIN", "Pengaturan": "Settings", "Pesanan": "Orders", "Saldo": "Balances",
};

const TITLES: Record<string, string> = {
  "/akun": "Overview",
  "/akun/pesanan": "Pesanan Saya",
  "/akun/saldo": "Saldo & Mutasi",
  "/akun/telegram": "Hubungkan Telegram",
  "/akun/topup": "Top Up Saldo Belanja",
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
      <p className="px-3 pb-2 text-[11px] font-medium tracking-[0.02em] text-stone-500">{t(group.label, EN_NAV[group.label] ?? group.label)}</p>
      <ul className="space-y-px">
        {group.items.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link href={item.href} onClick={onNavigate} aria-current={active ? "page" : undefined} className={cx("flex min-h-10 items-center gap-3 rounded-[10px] px-3 text-[13.5px] transition", active ? "cx-nav-active font-medium" : "font-normal text-stone-700 hover:bg-stone-200 hover:text-stone-900")}>
                <CxIcon icon={Icon} className={active ? "text-stone-100" : "text-stone-500"} />
                <span className="min-w-0 flex-1 truncate">{t(item.label, EN_NAV[item.label] ?? item.label)}</span>
                {item.badge ? <span className="cx-nav-count cx-num">{item.badge}</span> : null}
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
  const router = useRouter();
  const { profile } = useConsoleProfile();
  const [search, setSearch] = useState("");
  const [notifOpen, setNotifOpen] = useState(false);
  const { t } = useConsolePreferences();
  const title = TITLES[pathname] ?? "Overview";

  return (
    <header className="sticky top-0 z-40 sm:rounded-t-2xl border-b border-stone-200 bg-white/95 backdrop-blur-md">
      <div className="flex h-[60px] w-full items-center gap-2 px-4 sm:px-6">
        <button type="button" onClick={onOpenMenu} aria-label={t("Buka menu akun", "Open account menu")} className="grid h-9 w-9 shrink-0 place-items-center rounded-md border border-stone-200 bg-stone-50 text-stone-700 lg:hidden">
          <CxIcon icon={Menu} size={18} />
        </button>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
          <span className="hidden text-stone-500 sm:block">{t("Akun", "Account")}</span>
          <span aria-hidden className="hidden text-stone-400 sm:block">›</span>
          <span className="truncate font-medium text-stone-900">{t(title, EN_NAV[title] ?? title)}</span>
        </nav>

        <form
          role="search"
          className="relative ml-auto hidden w-full max-w-[280px] md:block"
          onSubmit={(event) => {
            event.preventDefault();
            const q = search.trim();
            router.push(q ? `/akun/pesanan?q=${encodeURIComponent(q)}` : "/akun/pesanan");
          }}
        >
          <label className="sr-only" htmlFor="console-search">{t("Cari pesanan", "Search orders")}</label>
          <Search aria-hidden strokeWidth={1.5} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-500" />
          <input
            id="console-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Cari produk atau invoice…", "Search product or invoice…")}
            className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 pl-10 pr-3 text-[13px] text-stone-900 placeholder:text-stone-500"
          />
        </form>

        <div className="ml-auto md:ml-0"><PreferenceControls /></div>
        <Popover.Root open={notifOpen} onOpenChange={setNotifOpen}>
          <Popover.Trigger asChild>
            <button type="button" aria-label={t("Notifikasi", "Notifications")} className="relative grid h-10 w-10 place-items-center rounded-[10px] border border-stone-200 bg-stone-50 text-stone-700 transition hover:bg-stone-100">
              <CxIcon icon={Bell} />
            </button>
          </Popover.Trigger>
          <Popover.Content aria-label={t("Notifikasi", "Notifications")} align="end" sideOffset={8} collisionPadding={12} className="cx-profile-menu w-[320px]">
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-2.5 py-2">
              <strong className="text-sm">{t("Notifikasi", "Notifications")}</strong>
            </div>
            <Link href="/akun/saldo" onClick={() => setNotifOpen(false)} className="block rounded-md p-3 text-sm underline">
              {t("Lihat mutasi Wallet terbaru", "View recent wallet activity")}
            </Link>
          </Popover.Content>
        </Popover.Root>

        <Dropdown.Root onOpenChange={(open) => { if (open) setNotifOpen(false); }}>
          <Dropdown.Trigger asChild>
            <button type="button" className="cx-tool flex items-center gap-2 px-1 sm:px-2" aria-label={t("Menu profil", "Profile menu")}>
              <span aria-hidden className="grid h-7 w-7 place-items-center rounded-full bg-stone-200 text-[10px] font-bold text-stone-700">{profile.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()}</span>
              <span className="hidden max-w-[130px] truncate text-[13px] font-medium xl:block">{profile.name}</span>
              <CxIcon icon={ChevronDown} size={14} className="hidden sm:block" />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Content align="end" sideOffset={8} collisionPadding={12} className="cx-profile-menu">
            <Dropdown.Label className="px-3 py-2">
              <strong className="block text-sm">{profile.name}</strong>
              <span className="block text-xs text-stone-600">{profile.email || DUMMY_USER.email}</span>
            </Dropdown.Label>
            <Dropdown.Separator className="my-1 border-t border-stone-200" />
            <Dropdown.Item asChild><Link href="/akun/pengaturan"><CxIcon icon={Settings} />{t("Pengaturan profil", "Profile settings")}</Link></Dropdown.Item>
            <Dropdown.Item asChild><Link href="/akun/keamanan"><CxIcon icon={ShieldCheck} />{t("Keamanan & 2FA", "Security & 2FA")}</Link></Dropdown.Item>
            <Dropdown.Separator className="my-1 border-t border-stone-200" />
            <Dropdown.Item asChild>
              <button type="button" onClick={onSignOut} className="w-full cursor-pointer text-left">
                <CxIcon icon={LogOut} />{t("Keluar", "Sign out")}
              </button>
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Root>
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

export default function ConsoleShell({ children, initialLocale }: { children: ReactNode; initialLocale?: Locale }) {
  return (
    <ConsolePreferences initialLocale={initialLocale} className="min-h-[100dvh]">
      <ToastProvider variant="console">
        <ShellBody>{children}</ShellBody>
      </ToastProvider>
    </ConsolePreferences>
  );
}

function ShellBody({ children }: { children: ReactNode }) {
  const { t } = useConsolePreferences();
  const buyerAuth = useBuyerAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const drawerRef = useConsoleDialog(menuOpen);

  useEffect(() => {
    let active = true;
    void accountAdapter.loadSession().then((res) => {
      if (!active) return;
      if (res.kind === "unauthenticated") {
        clearConsoleCachedProfile();
        const next = encodeURIComponent(safeBuyerRedirectPath(`${pathname || "/akun"}${window.location.search}`));
        router.replace(`/masuk?redirect_url=${next}`);
        return;
      }
      if (res.kind === "authenticated") {
        cacheConsoleSessionUser(res.user);
      }
    });
    return () => {
      active = false;
    };
  }, [pathname, router]);

  const handleSignOut = async () => {
    setMenuOpen(false);
    clearConsoleCachedProfile();
    if (buyerAuth.clerkEnabled) {
      await buyerAuth.signOut("/masuk");
      return;
    }
    router.replace("/masuk");
  };

  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[226px] lg:block" aria-label={t("Sidebar akun", "Account sidebar")}>
        <SidebarContent onSignOut={() => void handleSignOut()} />
      </aside>
      {menuOpen ? (
        <dialog ref={drawerRef} aria-label={t("Menu akun", "Account menu")} onCancel={(e) => { e.preventDefault(); setMenuOpen(false); }} className="cx-dialog">
          <div aria-hidden onClick={() => setMenuOpen(false)} className="absolute inset-0" />
          <div className="cx-sheet absolute inset-y-0 left-0 w-[272px] max-w-[88vw] border-r border-stone-200 shadow-2xl">
            <button type="button" onClick={() => setMenuOpen(false)} aria-label={t("Tutup menu akun", "Close account menu")} className="absolute right-2.5 top-6 z-10 grid h-8 w-8 place-items-center rounded-md border border-stone-200 bg-white text-stone-700">
              <CxIcon icon={X} />
            </button>
            <SidebarContent onNavigate={() => setMenuOpen(false)} onSignOut={() => void handleSignOut()} />
          </div>
        </dialog>
      ) : null}
      <div className="sm:p-4 lg:pl-[226px]">
        <div className="cx-workspace">
          <Topbar onOpenMenu={() => setMenuOpen(true)} onSignOut={() => void handleSignOut()} />
          <main className="w-full p-4 pb-24 sm:p-6 sm:pb-24 lg:pb-8">{children}</main>
        </div>
      </div>
      <MobileNav />
    </>
  );
}
