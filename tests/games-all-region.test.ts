import { describe, expect, it } from "vitest";
import {
  ALL_REGION_LABEL,
  allRegionNote,
  buildRegionBuckets,
  nominalKey,
  parseAllRegionExclusions,
  type RegionBucketProduct,
} from "@/lib/games/all-region";

const ID_DESC = "Berlaku untuk semua region kecuali Malaysia, Singapura, dan Rusia.";
const EN_DESC = "Valid for all regions except Malaysia, Singapore, and Russia.";

let seq = 0;
function sku(name: string, price: number, type: string | null, region: string | null, description: string | null = null, order: number | null = null): RegionBucketProduct {
  seq += 1;
  return { buyer_sku_code: `sk:${seq}`, name, price, display_order: order, type_label: type, region_code: region, description };
}
const allRegion = (name: string, price: number, description: string | null = ID_DESC) => sku(name, price, null, null, description);

describe("parseAllRegionExclusions", () => {
  it.each<[string | null, string[]]>([
    [ID_DESC, ["MY", "SG", "RU"]],
    [EN_DESC, ["MY", "SG", "RU"]],
    ["ALL REGION KECUALI ❌ MY / SG / RU tidak didukung.", ["MY", "SG", "RU"]],
    ["All region kecuali id dan my", ["ID", "MY"]],
    ["Khusus akun region luar negeri. Akun region Indonesia, Filipina, Malaysia, Singapura, dan Rusia tidak didukung.", ["ID", "PH", "MY", "SG", "RU"]],
    ["For overseas-region accounts only. Indonesia, Philippines, Malaysia, Singapore, and Russia accounts are not supported.", ["ID", "PH", "MY", "SG", "RU"]],
    ["Proses instant", []],
    ["Isi kolom ID dengan nomor HP untuk menerima kode voucher.", []],
    [null, []],
  ])("%s", (description, expected) => {
    expect(parseAllRegionExclusions(description)).toEqual(expected);
  });
});

describe("allRegionNote", () => {
  it("states exclusions in both locales", () => {
    expect(allRegionNote(["MY", "SG", "RU"], "id")).toBe("Berlaku semua region kecuali MY, SG, RU");
    expect(allRegionNote(["MY", "SG", "RU"], "en")).toBe("Valid for all regions except MY, SG, RU");
    expect(allRegionNote([], "id")).toBe("Berlaku semua region");
    expect(allRegionNote([], "en")).toBe("Valid for all regions");
  });
});

describe("nominalKey", () => {
  it.each([
    ["5 Diamond", "5 Diamonds (Indonesia)"],
    ["3 DM", "3 Diamonds (Malaysia)"],
    ["1.000 Diamonds", "1000 Diamond"],
    ["Weekly Diamond Pass", "WDP (Indonesia)"],
    ["Mobilelegend - 10 Diamond", "10 diamonds"],
  ])("%s == %s", (a, b) => expect(nominalKey(a)).toBe(nominalKey(b)));

  it("keeps different quantities and items apart", () => {
    expect(nominalKey("5 Diamond")).not.toBe(nominalKey("50 Diamond"));
    expect(nominalKey("60 UC")).not.toBe(nominalKey("60 Diamond"));
    expect(nominalKey("Twilight Pass")).not.toBe(nominalKey("Weekly Diamond Pass"));
  });
});

describe("buildRegionBuckets (Mobile Legends shape)", () => {
  const mlProducts = () => [
    allRegion("3 Diamond", 1000),
    allRegion("5 Diamond", 1500),
    allRegion("10 Diamond", 2900),
    sku("5 Diamonds (Indonesia)", 1600, "Indonesia", "ID"),
    sku("12 Diamonds (Indonesia)", 3400, "Indonesia", "ID"),
    sku("5 Diamonds (Malaysia)", 1700, "Malaysia", "MY"),
    sku("5 Diamonds (Filipina)", 1800, "Filipina", "PH"),
    sku("20 Diamonds (Filipina)", 5000, "Filipina", "PH"),
    sku("5 Diamonds (Global)", 1900, "Global", "GLOBAL"),
    sku("5 Diamonds (Singapura)", 1750, "Singapura", "SG"),
    sku("5 Diamonds (Rusia)", 1850, "Rusia", "RU"),
    sku("Starlight Member", 150000, "Membership", null),
  ];
  const names = (b: { products: RegionBucketProduct[] }) => b.products.map((p) => p.name);
  const find = (buckets: ReturnType<typeof buildRegionBuckets>, label: string) => buckets.find((b) => b.label === label)!;

  it("orders Indonesia, All Region, then the rest by size", () => {
    const buckets = buildRegionBuckets(mlProducts(), "id");
    expect(buckets.map((b) => b.label).slice(0, 3)).toEqual(["Indonesia", ALL_REGION_LABEL, "Filipina"]);
    expect(buckets[1]).toMatchObject({ allRegion: true, regionCode: "GLOBAL" });
  });

  it("puts All Region first when the game has no Indonesia tab", () => {
    const buckets = buildRegionBuckets(mlProducts().filter((p) => p.type_label !== "Indonesia"), "id");
    expect(buckets[0].label).toBe(ALL_REGION_LABEL);
  });

  it("describes the All Region tab in ID and EN", () => {
    expect(find(buildRegionBuckets(mlProducts(), "id"), ALL_REGION_LABEL).note).toBe("Berlaku semua region kecuali MY, SG, RU");
    const en = [allRegion("3 Diamond", 1000, EN_DESC), allRegion("5 Diamond", 1500, EN_DESC)];
    expect(buildRegionBuckets(en, "en")[0].note).toBe("Valid for all regions except MY, SG, RU");
    expect(buildRegionBuckets([allRegion("3 Diamond", 1000, null)], "id")[0].note).toBe("Berlaku semua region");
  });

  it("merges all-region nominals into country tabs and skips same-nominal duplicates", () => {
    const buckets = buildRegionBuckets(mlProducts(), "id");
    // 5 Diamond duplicates "5 Diamonds (Indonesia)" -> only 3 and 10 are added, price-sorted.
    const indonesia = find(buckets, "Indonesia");
    expect(names(indonesia)).toEqual(["3 Diamond", "5 Diamonds (Indonesia)", "10 Diamond", "12 Diamonds (Indonesia)"]);
    expect(indonesia.mergedSkus.size).toBe(2);
    expect(names(find(buckets, "Filipina"))).toEqual(["3 Diamond", "5 Diamonds (Filipina)", "10 Diamond", "20 Diamonds (Filipina)"]);
    expect(names(find(buckets, "Global"))).toEqual(["3 Diamond", "5 Diamonds (Global)", "10 Diamond"]);
  });

  it("does not merge into excluded countries (MY/SG/RU)", () => {
    const buckets = buildRegionBuckets(mlProducts(), "id");
    for (const label of ["Malaysia", "Singapura", "Rusia"]) {
      expect(names(find(buckets, label))).toHaveLength(1);
      expect(find(buckets, label).mergedSkus.size).toBe(0);
    }
  });

  it("does not merge into non-country tabs such as Membership", () => {
    const membership = find(buildRegionBuckets(mlProducts(), "id"), "Membership");
    expect(names(membership)).toEqual(["Starlight Member"]);
  });

  it("keeps the all-region tab itself unmerged and complete", () => {
    expect(names(find(buildRegionBuckets(mlProducts(), "id"), ALL_REGION_LABEL))).toEqual(["3 Diamond", "5 Diamond", "10 Diamond"]);
  });

  it("keeps display_order before price when merging", () => {
    const products = [
      allRegion("3 Diamond", 1000),
      sku("5 Diamonds (Indonesia)", 5000, "Indonesia", "ID", null, 1),
      sku("12 Diamonds (Indonesia)", 3000, "Indonesia", "ID", null, 2),
    ];
    expect(names(buildRegionBuckets(products, "id")[0])).toEqual(["5 Diamonds (Indonesia)", "12 Diamonds (Indonesia)", "3 Diamond"]);
  });

  it("returns a single All Region tab when every SKU is untyped", () => {
    const buckets = buildRegionBuckets([allRegion("60 Gems", 10000, null), allRegion("120 Gems", 20000, null)], "en");
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ label: ALL_REGION_LABEL, allRegion: true });
    expect(buckets[0].products).toHaveLength(2);
  });

  it("never mutates the typed buckets when the game has no untyped SKU", () => {
    const buckets = buildRegionBuckets([sku("5 Diamonds (Indonesia)", 1600, "Indonesia", "ID")], "id");
    expect(buckets).toHaveLength(1);
    expect(buckets[0].allRegion).toBe(false);
    expect(buckets[0].mergedSkus.size).toBe(0);
  });
});

describe("compactSkuButtonLabel all-region marker", () => {
  it("adds a small globe only for merged all-region nominals", async () => {
    const { compactSkuButtonLabel } = await import("@/lib/telegram/handlers/games");
    const ctx = { locale: "id", displayCurrency: "IDR" } as never;
    expect(compactSkuButtonLabel("3 Diamond", 1000, ctx, { allRegion: true })).toMatch(/^3 DM 🌏 · /);
    expect(compactSkuButtonLabel("3 Diamond", 1000, ctx)).toMatch(/^3 DM · /);
    expect(compactSkuButtonLabel("5 Diamonds (Malaysia)", 1500, ctx, { allRegion: true })).toMatch(/^5 DM 🇲🇾 · /);
  });
});
