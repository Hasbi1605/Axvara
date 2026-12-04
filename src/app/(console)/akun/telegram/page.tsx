import type { Metadata } from "next";
import { TelegramLinkPanel } from "@/components/console/TelegramLinkPanel";
import { requestLocale } from "@/lib/i18n/server-locale";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await requestLocale()) === "en" ? "Link Telegram" : "Hubungkan Telegram", referrer: "no-referrer" };
}
export default async function TelegramLinkPage({ searchParams }: { searchParams: Promise<{ request?: string | string[] }> }) {
  const request = (await searchParams).request;
  return <TelegramLinkPanel key={String(request)} request={typeof request === "string" ? request : ""} />;
}
