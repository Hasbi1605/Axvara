"use client";

import Link from "next/link";
import { Activity, ArrowRight } from "lucide-react";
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
    <div className="mx-auto -mt-1 mb-6 max-w-[1280px] px-4 sm:mb-10 sm:px-6 lg:px-8">
      <PediaServiceCards />
      {buyerAccountEnabled && (
        <div
          data-pedia-member-bar=""
          aria-label={en ? "AI & Monitoring access" : "Akses AI & Monitoring"}
          className="mt-2 flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-3 sm:mt-3 sm:flex-row sm:items-center sm:justify-between sm:px-4"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-white/85"
            >
              <Activity className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold leading-5 text-white sm:text-sm">
                  AI &amp; Monitoring
                </span>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-white/50">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${isMember ? "bg-emerald-400" : "bg-white/35"}`}
                    aria-hidden="true"
                  />
                  {isMember
                    ? en
                      ? "Active"
                      : "Member aktif"
                    : en
                      ? "Members only"
                      : "Khusus member"}
                </span>
              </div>
              <p className="text-[11px] leading-[1.4] text-white/55 sm:text-xs sm:leading-5">
                {isMember
                  ? en
                    ? "AI service picks, live status, price updates, and refill tickets."
                    : "Rekomendasi layanan, status katalog live, update harga, serta refill dan tiket."
                  : en
                    ? "Sign in for AI service picks, live monitoring, price updates, and support tickets."
                    : "Masuk untuk rekomendasi layanan, monitoring live, update harga, dan tiket bantuan."}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
            {isMember && (
              <nav
                aria-label={en ? "Monitoring shortcuts" : "Pintasan AI & Monitoring"}
                className="hidden items-center gap-0.5 xl:flex"
              >
                {[
                  { tab: "recommended", label: en ? "AI Picks" : "Rekomendasi" },
                  { tab: "live", label: "Live" },
                  { tab: "updates", label: en ? "Updates" : "Update" },
                  { tab: "tickets", label: en ? "Refill & Tickets" : "Refill & Tiket" },
                ].map((item) => (
                  <Link
                    key={item.tab}
                    prefetch={false}
                    href={`/pedia/monitoring?tab=${item.tab}`}
                    className="rounded-full px-2.5 py-1.5 text-xs font-medium text-white/60 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF]"
                  >
                    {item.label}
                  </Link>
                ))}
                <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-white/10" />
              </nav>
            )}
            <Link
              prefetch={false}
              href="/pedia/monitoring"
              className={`inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full px-4 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF] sm:w-auto ${
                isMember
                  ? "bg-white text-[#080C1E] hover:bg-white/90"
                  : "border border-white/[0.14] bg-white/[0.06] text-white hover:border-white/25 hover:bg-white/[0.11]"
              }`}
            >
              {isMember
                ? en
                  ? "Open"
                  : "Buka"
                : en
                  ? "Sign in"
                  : "Masuk"}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}
    </div>
    <PlatformCatalog products={products} />
  </>;
}
