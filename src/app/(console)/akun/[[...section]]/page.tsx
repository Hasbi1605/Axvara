import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ConsoleOverviewView from "@/components/console/views/ConsoleOverviewView";
import ConsoleOrdersView from "@/components/console/views/ConsoleOrdersView";
import ConsoleAffiliateView from "@/components/console/views/ConsoleAffiliateView";
import ConsoleSettingsView from "@/components/console/views/ConsoleSettingsView";
import ConsoleSecurityView from "@/components/console/ConsoleSecurityView";
import { BuyerWalletPanel } from "@/components/console/BuyerWalletPanel";
import { TelegramLinkPanel } from "@/components/console/TelegramLinkPanel";
import { requestLocale } from "@/lib/i18n/server-locale";
import { walletBotUrl } from "@/lib/wallet/bot-url";

type Props = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ request?: string | string[] }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { section } = await params;
  if (section?.length === 1 && section[0] === "telegram") {
    return {
      title: (await requestLocale()) === "en" ? "Link Telegram" : "Hubungkan Telegram",
      referrer: "no-referrer",
    };
  }
  return {};
}

export default async function ConsoleAccountPage({ params, searchParams }: Props) {
  const { section } = await params;
  const segments = section ?? [];
  if (segments.length === 0) {
    return <ConsoleOverviewView />;
  }
  if (segments.length > 1) {
    notFound();
  }
  switch (segments[0]) {
    case "pesanan":
      return <ConsoleOrdersView />;
    case "saldo":
      return <BuyerWalletPanel botUrl={walletBotUrl("wallet")} />;
    case "topup":
      return <BuyerWalletPanel botUrl={walletBotUrl("wallet")} topup />;
    case "affiliate":
      return <ConsoleAffiliateView />;
    case "keamanan":
      return <ConsoleSecurityView />;
    case "pengaturan":
      return <ConsoleSettingsView />;
    case "telegram": {
      const request = (await searchParams).request;
      return (
        <TelegramLinkPanel
          key={String(request)}
          request={typeof request === "string" ? request : ""}
        />
      );
    }
    default:
      notFound();
  }
}
