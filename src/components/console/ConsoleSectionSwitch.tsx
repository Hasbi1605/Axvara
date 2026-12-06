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
import { BuyerTopupPanel } from "@/components/console/BuyerTopupPanel";
import { TelegramLinkPanel } from "@/components/console/TelegramLinkPanel";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import {
  parseAccountPathname,
  resolveServerAccountSection,
  type ConsoleSectionKey,
} from "@/lib/console/sections";

export {
  parseAccountPathname,
  resolveServerAccountSection,
  type ConsoleSectionKey,
};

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
      view = <BuyerWalletPanel key="saldo" />;
      break;
    case "topup":
      view = <BuyerTopupPanel key="topup" />;
      break;
    case "affiliate":
      view = <ConsoleAffiliateView />;
      break;
    case "keamanan":
      view = <ConsoleSecurityView botUrl={botUrl} />;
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
