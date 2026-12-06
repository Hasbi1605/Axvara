import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import ConsoleSectionSwitch from "@/components/console/ConsoleSectionSwitch";
import {
  isLegacyPediaHubPathname,
  resolveServerAccountSection,
  type ConsoleSectionKey,
} from "@/lib/console/sections";
import { requestLocale } from "@/lib/i18n/server-locale";
import { walletBotUrl } from "@/lib/wallet/bot-url";

type Props = {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ request?: string | string[] }>;
};

const SECTION_TITLES: Record<ConsoleSectionKey, { id: string; en: string }> = {
  overview: { id: "Overview", en: "Overview" },
  pesanan: { id: "Pesanan Saya", en: "My orders" },
  saldo: { id: "Saldo & Mutasi", en: "Balances & activity" },
  topup: { id: "Top Up Saldo", en: "Top Up Balance" },
  affiliate: { id: "Affiliate", en: "Affiliate" },
  keamanan: { id: "Keamanan & PIN", en: "Security & PIN" },
  pengaturan: { id: "Pengaturan", en: "Settings" },
  telegram: { id: "Hubungkan Telegram", en: "Link Telegram" },
};

async function readSafePathnameHeader(): Promise<string | null> {
  try {
    const hdrs = await headers();
    return hdrs.get("x-axv-pathname");
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ section: paramsSection }, headerPathname, locale] = await Promise.all([
    params,
    readSafePathnameHeader(),
    requestLocale(),
  ]);
  const section = resolveServerAccountSection(paramsSection, headerPathname);
  if (section === "not_found") {
    return {};
  }
  const copy = SECTION_TITLES[section];
  const title = locale === "en" ? copy.en : copy.id;
  if (section === "telegram") {
    return { title, referrer: "no-referrer" };
  }
  return { title };
}

export default async function ConsoleAccountPage({ params, searchParams }: Props) {
  const [{ section: paramsSection }, headerPathname] = await Promise.all([
    params,
    readSafePathnameHeader(),
  ]);
  if (isLegacyPediaHubPathname(paramsSection, headerPathname)) {
    redirect("/pedia/monitoring");
  }
  const section = resolveServerAccountSection(paramsSection, headerPathname);
  if (section === "not_found") {
    notFound();
  }
  const rawReq = section === "telegram" ? (await searchParams).request : undefined;
  return (
    <ConsoleSectionSwitch
      initialSection={section}
      initialRequest={typeof rawReq === "string" ? rawReq : ""}
      botUrl={walletBotUrl("wallet")}
    />
  );
}
