"use client";

import { Suspense } from "react";
import * as NextNavigation from "next/navigation";
import ConsoleOverviewView from "@/components/console/views/ConsoleOverviewView";
import ConsoleOrdersView from "@/components/console/views/ConsoleOrdersView";
import ConsolePediaHubView from "@/components/console/views/ConsolePediaHubView";
import ConsoleAffiliateView from "@/components/console/views/ConsoleAffiliateView";
import ConsoleSettingsView from "@/components/console/views/ConsoleSettingsView";
import ConsoleSecurityView from "@/components/console/ConsoleSecurityView";
import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import { TelegramLinkPanel } from "@/components/console/TelegramLinkPanel";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";

export type ConsoleSectionKey =
  | "overview"
  | "pesanan"
  | "pedia-hub"
  | "saldo"
  | "topup"
  | "affiliate"
  | "keamanan"
  | "pengaturan"
  | "telegram";

const VALID_SECTIONS = new Set<ConsoleSectionKey>([
  "pesanan",
  "pedia-hub",
  "saldo",
  "topup",
  "affiliate",
  "keamanan",
  "pengaturan",
  "telegram",
]);

/** Resolve canonical buyer-console section key from a pathname string. */
export function parseAccountPathname(
  pathname: string | null | undefined,
): ConsoleSectionKey | "not_found" {
  if (!pathname) return "overview";
  const withoutRsc = pathname.replace(/\.rsc$/i, "");
  const clean =
    withoutRsc.length > 1 && withoutRsc.endsWith("/")
      ? withoutRsc.slice(0, -1)
      : withoutRsc;
  if (clean === "/akun") return "overview";
  const match = clean.match(/^\/akun\/([^/]+)$/);
  if (!match) return "not_found";
  const seg = match[1];
  return VALID_SECTIONS.has(seg as ConsoleSectionKey)
    ? (seg as ConsoleSectionKey)
    : "not_found";
}

/**
 * Resolve the requested console section using Next.js params first, falling back
 * to the middleware-propagated `x-axv-pathname` header when Next.js 15 Edge
 * optional catch-all inside route groups drops `params.section`.
 */
export function resolveServerAccountSection(
  paramsSection: string[] | undefined,
  headerPathname: string | null,
): ConsoleSectionKey | "not_found" {
  if (paramsSection && paramsSection.length > 0) {
    return paramsSection.length === 1
      ? parseAccountPathname(`/akun/${paramsSection[0]}`)
      : "not_found";
  }
  if (headerPathname) {
    return parseAccountPathname(headerPathname);
  }
  return "overview";
}

const useOptionalPathname: () => string | null =
  typeof NextNavigation.usePathname === "function"
    ? NextNavigation.usePathname
    : () => null;

const useOptionalSearchParams: () => URLSearchParams | null =
  typeof NextNavigation.useSearchParams === "function"
    ? NextNavigation.useSearchParams
    : () => null;

function TelegramSectionLive({ initialRequest }: { initialRequest: string }) {
  const reqToken = useOptionalSearchParams()?.get("request") ?? initialRequest;
  return <TelegramLinkPanel key={reqToken} request={reqToken} />;
}

/**
 * Dual-layer section switcher so `/akun/*` works identically under Next.js 15 Edge
 * optional catch-all SSR and instant client-side sidebar navigation.
 */
export default function ConsoleSectionSwitch({
  initialSection,
  initialRequest = "",
  botUrl,
}: {
  initialSection: ConsoleSectionKey;
  initialRequest?: string;
  botUrl: string | null;
}) {
  const pathname = useOptionalPathname();
  const { t } = useConsolePreferences();
  const parsed = pathname ? parseAccountPathname(pathname) : null;
  const activeSection: ConsoleSectionKey =
    parsed && parsed !== "not_found" ? parsed : initialSection;

  let view: React.ReactNode;
  switch (activeSection) {
    case "pesanan":
      view = <ConsoleOrdersView />;
      break;
    case "pedia-hub":
      view = <ConsolePediaHubView />;
      break;
    case "saldo":
      view = <BuyerWalletPanel key="saldo" botUrl={botUrl} />;
      break;
    case "topup":
      view = <BuyerWalletPanel key="topup" botUrl={botUrl} topup />;
      break;
    case "affiliate":
      view = <ConsoleAffiliateView />;
      break;
    case "keamanan":
      view = <ConsoleSecurityView />;
      break;
    case "pengaturan":
      view = <ConsoleSettingsView />;
      break;
    case "telegram":
      view = (
        <Suspense
          fallback={
            <div className="p-6 text-sm text-stone-500">
              {t("Memuat tautan Telegram…", "Loading Telegram link…")}
            </div>
          }
        >
          <TelegramSectionLive initialRequest={initialRequest} />
        </Suspense>
      );
      break;
    case "overview":
    default:
      view = <ConsoleOverviewView />;
      break;
  }

  return (
    <div key={activeSection} data-console-section={activeSection}>
      {view}
    </div>
  );
}
