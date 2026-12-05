import type { ReactNode } from "react";
import BuyerClerkProvider from "@/components/console/BuyerClerkProvider";
import AuthLayoutClient from "@/components/console/AuthLayoutClient";
import { requestConsoleTheme, requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const [initialLocale, initialTheme] = await Promise.all([requestLocale(), requestConsoleTheme()]);
  return (
    <BuyerClerkProvider locale={initialLocale}>
      <AuthLayoutClient initialLocale={initialLocale} initialTheme={initialTheme}>{children}</AuthLayoutClient>
    </BuyerClerkProvider>
  );
}
