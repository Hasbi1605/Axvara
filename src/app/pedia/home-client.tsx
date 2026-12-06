"use client";

import Link from "next/link";
import { ArrowRight, Sparkles } from "lucide-react";
import { PediaOrbit } from "@/components/pedia/PediaOrbit";
import { PediaServiceCards } from "@/components/pedia/PediaServiceCards";
import { PediaWhatsAppLink } from "@/components/pedia/PediaWhatsAppLink";
import { PlatformCatalog } from "@/components/pedia/PlatformCatalog";
import { useBuyerAccountEnabled } from "@/components/shared/BuyerAccountContext";
import { ScrollRope } from "@/components/storefront/ScrollRope";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { useMemberNavSession } from "@/hooks/useMemberNavSession";
import { pediaCopy } from "@/lib/pedia/copy";
import type { PediaCatalogSummary } from "@/lib/pedia/catalog-summary";
import { HeroTrustRow } from "@/components/storefront/HeroTrustRow";

export function PediaHomeClient({ products }: { products: PediaCatalogSummary[] }) {
  const locale = useDisplayLocale();
  const en = locale === "en";
  const t = pediaCopy(locale);
  const buyerAccountEnabled = useBuyerAccountEnabled();
  const memberSession = useMemberNavSession(buyerAccountEnabled);
  const isMember = memberSession.status === "member";
  return <>
    <ScrollRope />
    <section className="relative overflow-hidden mx-auto max-w-[1280px] px-4 pb-4 pt-10 sm:px-6 sm:pt-14 lg:px-8">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(0,229,255,0.08),transparent_65%)]" />
      <div className="relative grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-8">
        <div className="min-w-0 max-w-3xl">
          <h1 className="font-display text-[clamp(32px,9.3vw,40px)] font-bold leading-[1.08] tracking-[-0.02em] text-white sm:text-[56px] lg:text-[clamp(48px,4.85vw,62px)]"><span className="block">{t.heroLine1}</span><span className="block">{t.heroLine2}</span></h1>
          <p className="mt-4 max-w-[46ch] text-[15px] leading-6 text-white/60">{t.heroBody}</p>
          <div className="mt-6 flex flex-wrap gap-3"><a href="#pedia-catalog" className="inline-flex min-h-11 items-center rounded-full bg-white px-6 text-sm font-semibold text-[#080C1E]">{t.browse}</a><PediaWhatsAppLink className="inline-flex min-h-11 items-center rounded-full border border-white/15 bg-white/5 px-6 text-sm font-medium text-white/85">{t.contactAdmin}</PediaWhatsAppLink></div>
          <HeroTrustRow items={[t.heroTrustFast, t.heroTrustRefill, t.heroTrustSupport]} />
        </div>
        <div className="flex min-w-0 justify-center lg:justify-end shrink-0 mt-6 lg:mt-0"><PediaOrbit /></div>
      </div>
    </section>
    <div className="mx-auto -mt-1 mb-6 max-w-[1280px] px-4 sm:mb-10 sm:px-6 lg:px-8"><PediaServiceCards /></div>
    {buyerAccountEnabled && (
      <section className="mx-auto mb-6 max-w-[1280px] px-4 sm:mb-8 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-[#00E5FF]/25 bg-gradient-to-r from-[#0C132D] via-[#0B1126] to-[#090E22] p-5 sm:flex-row sm:items-center sm:px-6">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7DF3FF]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              {isMember
                ? en
                  ? "AXVARA Pedia Member Tools Unlocked"
                  : "Fitur Member AXVARA Pedia Aktif"
                : en
                  ? "Member-Only Smart Pedia Hub"
                  : "Khusus Member Login"}
            </p>
            <p className="text-sm font-medium text-white">
              {isMember
                ? en
                  ? "Open AI Service Picks, Live Monitoring, Service Updates, and 1-click Auto Refill/Cancel."
                  : "Buka Rekomendasi Layanan by AI, Monitoring Layanan Live, Update Layanan, dan Refill/Cancel Otomatis."
                : en
                  ? "Sign in to view AI Service Recommendations, Live Service Monitoring, Auto Refill/Cancel, and Support Tickets."
                  : "Login untuk melihat Rekomendasi Layanan by AI, Monitoring Layanan Live, Update Layanan, Refill Otomatis, dan Tiket Bantuan."}
            </p>
          </div>
          <Link
            prefetch={false}
            href="/pedia/monitoring"
            className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#00E5FF] px-5 text-xs font-semibold text-[#080C1E] transition hover:bg-[#5CEDFF]"
          >
            {isMember
              ? en
                ? "Open AI & Monitoring"
                : "Buka AI & Monitoring"
              : en
                ? "Sign in & Explore"
                : "Login & Lihat Fitur"}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </section>
    )}
    <PlatformCatalog products={products} />
  </>;
}
