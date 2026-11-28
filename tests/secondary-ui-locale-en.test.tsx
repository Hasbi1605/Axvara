import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({ locale: "id" as "id" | "en" }));
vi.mock("@/hooks/useDisplayPrices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useDisplayPrices")>()),
  useDisplayLocale: () => state.locale,
}));

import { CheckoutSkeleton, OrderStatusSkeleton, ContentPageSkeleton, PediaOrderSkeleton } from "@/components/storefront/Skeletons";
import { ManualOrderPanel, PaymentMaintenanceNotice } from "@/components/shared/PaymentMaintenanceNotice";
import { PAYMENT_MAINTENANCE_MESSAGE, PAYMENT_MAINTENANCE_MESSAGE_EN } from "@/lib/payment-maintenance";
import { gamesTypeLabel, gamesTypeLabelForLocale } from "@/lib/games/variant-kind";

beforeEach(() => { state.locale = "id"; });

describe("skeleton defaults follow the display locale", () => {
  it("keeps Indonesian defaults byte-identical", () => {
    expect(renderToStaticMarkup(<CheckoutSkeleton />)).toContain("Memuat checkout…");
    expect(renderToStaticMarkup(<OrderStatusSkeleton />)).toContain("Memuat pesanan…");
    expect(renderToStaticMarkup(<ContentPageSkeleton />)).toContain("Memuat halaman…");
  });
  it("renders English defaults when locale is en and honours explicit labels", () => {
    state.locale = "en";
    const checkout = renderToStaticMarkup(<CheckoutSkeleton />);
    expect(checkout).toContain("Loading checkout…");
    expect(checkout).not.toContain("Memuat");
    expect(renderToStaticMarkup(<OrderStatusSkeleton />)).toContain("Loading order…");
    expect(renderToStaticMarkup(<PediaOrderSkeleton />)).toContain("Loading order…");
    expect(renderToStaticMarkup(<ContentPageSkeleton />)).toContain("Loading page…");
    expect(renderToStaticMarkup(<CheckoutSkeleton label="Custom" />)).toContain("Custom");
  });
});

describe("payment maintenance notice", () => {
  it("is Indonesian by default", () => {
    const html = renderToStaticMarkup(<><PaymentMaintenanceNotice /><ManualOrderPanel /></>);
    expect(html).toContain(PAYMENT_MAINTENANCE_MESSAGE);
    expect(html).toContain("Pembayaran sedang maintenance");
  });
  it("is English when locale is en", () => {
    state.locale = "en";
    const html = renderToStaticMarkup(<><PaymentMaintenanceNotice /><ManualOrderPanel /></>);
    expect(html).toContain(PAYMENT_MAINTENANCE_MESSAGE_EN);
    expect(html).toContain("Payments are under maintenance");
    expect(html).toContain(">Contact admin</a>");
    expect(html).toContain("Already paid?");
    expect(html).not.toContain("Hubungi admin");
  });
});

describe("games region names", () => {
  it.each([
    ["Filipina", "Philippines"], ["Rusia", "Russia"], ["Turki", "Turkey"], ["Singapura", "Singapore"], ["Brasil", "Brazil"],
  ])("maps %s to %s only for en", (id, en) => {
    expect(gamesTypeLabelForLocale(id, "en")).toBe(en);
    expect(gamesTypeLabelForLocale(id, "id")).toBe(id);
  });
  it("leaves unknown, global and empty labels alone", () => {
    expect(gamesTypeLabelForLocale("Indonesia", "en")).toBe("Indonesia");
    expect(gamesTypeLabelForLocale("Big Cat Coins", "en")).toBe("Big Cat Coins");
    expect(gamesTypeLabelForLocale(null, "en")).toBeNull();
    expect(gamesTypeLabelForLocale(gamesTypeLabel("Philippines"), "en")).toBe("Philippines");
  });
});
