import { describe, expect, it } from "vitest";
import { translateVariantLabel } from "@/lib/i18n/variant-copy";
import { translateProductName } from "@/lib/i18n/product-name";
import { catalogWarranty } from "@/lib/i18n/catalog-copy";
import { formatVariantLabel } from "@/lib/catalog";

describe("variant label EN dictionary", () => {
  it.each([
    ["No Garansi - Lifetime Hari", "No warranty - Lifetime"],
    ["Garansi - Lifetime Hari", "Warranty - Lifetime"],
    ["Versi 2019 - Selamanya", "Version 2019 - Lifetime"],
    ["Custom username garansi - Lifetime Hari", "Custom username warranty - Lifetime"],
    ["Akun baru · 14 hari · Backfree", "New account · 14 Days · Backfree"],
    ["Account 31B Token (tanpa warranty)", "Account 31B Token (no warranty)"],
    ["Pro (tanpa garansi)", "Pro (no warranty)"],
    ["Permanen", "Permanent"],
    ["3x24 Jam", "3x24 hours"],
    ["24 Jam", "24 Hours"],
    ["2 Minggu", "2 Weeks"],
    ["1 Tahun", "1 Year"],
  ])("%s -> %s", (id, en) => {
    expect(translateVariantLabel(id, "en")).toBe(en);
    expect(translateVariantLabel(id, "id")).toBe(id);
  });

  it("translates product names with durations", () => {
    expect(translateProductName("ChatGPT Go 3 Bulan", "en")).toBe("ChatGPT Go 3 Months");
    expect(translateProductName("ChatGPT Go 3 Bulan", "id")).toBe("ChatGPT Go 3 Bulan");
  });

  it.each([
    [{ warranty_type: "custom", warranty_label: "No Garansi" }, "No warranty"],
    [{ warranty_type: "full", warranty_label: "Full Garansi 1 Bulan" }, "Full warranty 1 month"],
    [{ warranty_type: "custom", warranty_label: "Garansi 25 Hari" }, "Warranty 25 days"],
  ])("catalogWarranty %j", (v, en) => {
    expect(catalogWarranty({ ...v, warranty_value: null, warranty_unit: null } as never, "en")).toBe(en);
    expect(catalogWarranty({ ...v, warranty_value: null, warranty_unit: null } as never, "id")).toBe(v.warranty_label);
  });

  it("does not duplicate the duration already in the label", () => {
    const v = { label: "Akun baru · 14 hari · Backfree", duration_label: "14 Hari", wr_variant_id: "w1" } as never;
    expect(formatVariantLabel(v, "en")).toBe("New account · 14 Days · Backfree");
    expect(formatVariantLabel(v, "id")).toBe("Akun baru · 14 hari · Backfree");
  });
});
