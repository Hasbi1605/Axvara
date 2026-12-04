import { isPaymentMaintenanceEnabled } from "@/lib/payment-maintenance";
import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { BuyerAccountProvider } from "@/components/shared/BuyerAccountContext";
import { PaymentMaintenanceNotice } from "@/components/shared/PaymentMaintenanceNotice";
import { Navbar } from "@/components/storefront/Navbar";
import { Footer } from "@/components/storefront/Footer";
import { CartDrawer } from "@/components/storefront/CartDrawer";
import { MobileBottomNav } from "@/components/storefront/MobileBottomNav";
import { Spotlight } from "@/components/ui/Spotlight";
import { ToastProvider } from "@/components/ui/Toast";
import { NavigationProgress } from "@/components/ui/NavigationProgress";
import { CrossAppTransition } from "@/components/ui/CrossAppTransition";
import { PopupBanner } from "@/components/storefront/PopupBanner";
import { PendingOrderReminder } from "@/components/storefront/PendingOrderReminder";
import { DisplayPreferencesProvider } from "@/hooks/useDisplayPrices";
import { Suspense } from "react";
import type { Metadata } from "next";

// Layout toko pusat (2026-10-08): chrome toko yang dulu di root layout.
// Hanya berlaku untuk route (shop) — Pedia punya layout sendiri.
//
// Default metadata toko. JANGAN taruh `alternates.canonical`/`openGraph.url`
// di sini: halaman tanpa override akan mewarisinya dan menunjuk ke beranda.
const SITE_TITLE = "AXVARA — Tools premium, top up game & sosmed";
const SITE_DESCRIPTION = "Netflix, ChatGPT, Canva, top up Mobile Legends & Free Fire, sampai followers Instagram & TikTok. Bayar QRIS, terkirim otomatis 24/7, bergaransi.";
const OG_IMAGE = { url: "/og/axvara-og-2026-11.png", width: 1200, height: 630, alt: "AXVARA — Tools premium, top up game & sosmed" };

export const metadata: Metadata = {
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "AXVARA",
    locale: "id_ID",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [OG_IMAGE.url],
  },
};

// Layout toko pusat (2026-10-08): chrome toko yang dulu di root layout.
// Hanya berlaku untuk route (shop) — Pedia punya layout sendiri.
export default function ShopLayout({ children }: { children: React.ReactNode }) {
  const buyerAccountEnabled = isBuyerAccountEnabled();
  return (
    <BuyerAccountProvider enabled={buyerAccountEnabled}>
    <ToastProvider>
      <DisplayPreferencesProvider>
      <Spotlight />
      <Navbar buyerAccountEnabled={buyerAccountEnabled} />
      {isPaymentMaintenanceEnabled() && <PaymentMaintenanceNotice />}
      <CartDrawer />
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <CrossAppTransition />
      <PopupBanner />
      <main className="flex-1 min-h-[50vh]">{children}</main>
      <Footer />
      <MobileBottomNav />
      <PendingOrderReminder />
      </DisplayPreferencesProvider>
    </ToastProvider>
    </BuyerAccountProvider>
  );
}
