// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { render } from "./setup/admin-render";
import { ProductVariantRows } from "@/components/admin/sections/ProductVariantRows";
import type { FormVariant } from "@/components/admin/product-types";
import { ToastProvider } from "@/components/ui/Toast";

afterEach(cleanup);

function Fixture({ sku, slug }: { sku: string; slug: string }) {
  const [variants, setVariants] = useState<FormVariant[]>([{ id: 1, sku, label: "Buff", price: 2000, stock: -1, is_active: 1 }]);
  return <ToastProvider><ProductVariantRows form={{ slug }} formVariants={variants} onSetFormVariants={setVariants} editing={false} /></ToastProvider>;
}

it.each(["muse-ai-1-miliar-token", "renamed-muse"])("shows automatic fulfillment for Buff SKU with slug %s", (slug) => {
  render(<Fixture sku="TUNVN-BUFF-1B" slug={slug} />);
  expect(screen.getByText(/Diproses otomatis setelah pembayaran dikonfirmasi/)).toBeTruthy();
  expect(screen.queryByLabelText("Cara pengiriman")).toBeNull();
});

it("retains manual fulfillment controls for an unrelated variant", () => {
  render(<Fixture sku="MANUAL-1" slug="renamed-muse" />);
  expect(screen.getByLabelText("Cara pengiriman")).toBeTruthy();
});
