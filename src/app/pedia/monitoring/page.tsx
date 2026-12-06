import type { Metadata } from "next";
import { requestLocale } from "@/lib/i18n/server-locale";
import { pediaSiteMetadata } from "@/lib/pedia/metadata";
import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { PediaMemberHubClient } from "@/components/pedia/PediaMemberHubClient";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await requestLocale();
  const en = locale === "en";
  const site = pediaSiteMetadata(locale);
  const title = en
    ? "AI Picks & Live Monitoring"
    : "Rekomendasi AI & Monitoring Live";
  const description = en
    ? "Member-only AI service recommendations, live completion telemetry, service updates, auto refill/cancel, and support tickets."
    : "Rekomendasi layanan by AI, monitoring layanan live, pembaruan layanan otomatis, refill/cancel 1-klik, dan tiket bantuan khusus member login.";
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      type: "website",
      siteName: "Axvara Pedia",
      locale: site.ogLocale,
      title,
      description,
    },
  };
}

export default function PediaMonitoringPage() {
  return <PediaMemberHubClient buyerAccountEnabled={isBuyerAccountEnabled()} />;
}
