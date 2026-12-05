import { Suspense } from "react";
import type { Metadata } from "next";
import DualAuthView, { AuthRouteFallback } from "@/components/console/DualAuthView";
import { requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";

export async function generateMetadata(): Promise<Metadata> {
  return (await requestLocale()) === "en" ? {
    title: "Sign in — AXVARA", description: "Sign in to manage your orders, Shopping Balance, and Affiliate Balance.",
  } : {
  title: "Masuk — AXVARA",
  description: "Masuk ke akun AXVARA untuk mengelola pesanan, Saldo Belanja, dan Affiliate.",
  };
}

export default function MasukPage() {
  return (
    <Suspense fallback={<AuthRouteFallback mode="masuk" />}>
      <DualAuthView mode="masuk" />
    </Suspense>
  );
}
