import type { ReactNode } from "react";
import BuyerClerkProvider from "@/components/console/BuyerClerkProvider";
import AuthLayoutClient from "@/components/console/AuthLayoutClient";
import { requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <BuyerClerkProvider>
      <AuthLayoutClient initialLocale={await requestLocale()}>{children}</AuthLayoutClient>
    </BuyerClerkProvider>
  );
}
