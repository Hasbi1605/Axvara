import { Suspense } from "react";
import type { Metadata } from "next";
import DualAuthView, { AuthRouteFallback } from "@/components/console/DualAuthView";
import { requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";

export async function generateMetadata(): Promise<Metadata> {
  return (await requestLocale()) === "en" ? {
    title: "Create an account — AXVARA", description: "Create an account to track orders and manage your Shopping Balance and Affiliate Balance.",
  } : {
  title: "Daftar — AXVARA",
  description: "Buat akun AXVARA untuk melacak pesanan otomatis dan mengelola Saldo Belanja serta Affiliate.",
  };
}

export default function DaftarPage() {
  return (
    <Suspense fallback={<AuthRouteFallback mode="daftar" />}>
      <DualAuthView mode="daftar" />
    </Suspense>
  );
}
