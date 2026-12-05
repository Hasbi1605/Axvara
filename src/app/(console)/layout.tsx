import type { Metadata } from "next";
import type { ReactNode } from "react";
import BuyerClerkProvider from "@/components/console/BuyerClerkProvider";
import ConsoleShell from "@/components/console/ConsoleShell";
import { requestConsoleTheme, requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const en = (await requestLocale()) === "en";
  return {
    title: { default: en ? "Account — AXVARA" : "Akun — AXVARA", template: "%s — AXVARA" },
    description: en ? "Manage orders, balances, top-ups, and account security at AXVARA." : "Kelola pesanan, Saldo Belanja, Saldo Affiliate, top up, dan keamanan akun AXVARA.",
    robots: { index: false, follow: false },
  };
}

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const [initialLocale, initialTheme] = await Promise.all([requestLocale(), requestConsoleTheme()]);
  return (
    <BuyerClerkProvider locale={initialLocale}>
      <ConsoleShell initialLocale={initialLocale} initialTheme={initialTheme}>{children}</ConsoleShell>
    </BuyerClerkProvider>
  );
}
