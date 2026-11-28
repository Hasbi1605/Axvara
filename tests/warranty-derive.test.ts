// tests/warranty-derive.test.ts — badge garansi turunan dari S&K ID bila kolom
// terstruktur kosong (28 Nov 2026): fungsi murni, payload web, review bot, EN.
import { describe, expect, it, vi } from "vitest";
import type { VariantSummary } from "@/lib/catalog";
import { buyerWarrantyLabel } from "@/lib/catalog";
import { catalogWarranty } from "@/lib/i18n/catalog-copy";
import type { CopySection, VariantCopy } from "@/lib/product-copy/format";
import { withVariantCopy } from "@/lib/product-copy/resolve";
import { deriveWarrantyDetailed, deriveWarrantyFromCopy, effectiveWarranty } from "@/lib/product-copy/warranty-derive";

vi.mock("@/lib/telegram/api", () => ({
  sendMessage: vi.fn(),
  sendPhoto: vi.fn(),
  sendChatAction: vi.fn(async () => ({ ok: true })),
  showLoadingBar: vi.fn(async () => {}),
  withLoadingIndicator: vi.fn(),
  safeEditOrSend: vi.fn(),
}));
import { buildReviewCopySections } from "@/lib/telegram/handlers/catalog";

const copyOf = (garansi: string[], paket: string[] = []): VariantCopy => ({
  source: "pemasok",
  sections: [
    ...(paket.length ? [{ kind: "paket" as const, items: paket }] : []),
    ...(garansi.length ? [{ kind: "garansi" as const, items: garansi }] : []),
  ],
  activation: [],
  notes: [],
});
const derive = (garansi: string[], paket?: string[]) => deriveWarrantyFromCopy(copyOf(garansi, paket));
const badge = (garansi: string[], paket?: string[]) => {
  const w = derive(garansi, paket);
  return w ? buyerWarrantyLabel({ ...w } as never) : null;
};

describe("deriveWarrantyFromCopy — positives", () => {
  it.each([
    [["GARANSI 20 HARI"], "Garansi 20 Hari"],
    [["Garansi 30 hari."], "Garansi 30 Hari"],
    [["Garansi: 2 Hari"], "Garansi 2 Hari"],
    [["20 hari garansi"], "Garansi 20 Hari"],
    [["Garansi 1 bulan (25 hari); akun nonaktif tidak ditanggung"], "Garansi 1 Bulan"],
    [["Garansi 25 hari sejak pesanan dikirim."], "Garansi 25 Hari"],
    [["Garansi 2 minggu"], "Garansi 14 Hari"],
    [["Garansi penuh 30 hari."], "Full Garansi 30 Hari"],
    [["Garansi 6 bulan", "Legal dan bergaransi"], "Garansi 6 Bulan"],
    [["Garansi 25 hari", "Garansi 25 hari."], "Garansi 25 Hari"],
    [["Garansi penuh selama masa aktif."], "Full Garansi"],
    [["Garansi full"], "Full Garansi"],
    [["Full garansi"], "Full Garansi"],
    [["Bergaransi penuh"], "Full Garansi"],
    [["Garansi penuh sampai masa aktif habis"], "Full Garansi"],
    [["Bergaransi selama masa aktif bila aturan dipatuhi."], "Full Garansi"],
    [["Legal dan bergaransi", "Garansi penuh selama masa aktif."], "Full Garansi"],
    [["Legal dan bergaransi"], "Bergaransi"],
    [["Garansi hanya backfree"], "Garansi Backfree"],
    [["Garansi apabila BF"], "Garansi Backfree"],
    [["Garansi hanya berlaku bila akun kembali ke versi gratis (backfree)."], "Garansi Backfree"],
    [["GARANSI HANYA UNTUK BACKFREE"], "Garansi Backfree"],
    [["Garansi 30 hari khusus bila akun kembali ke versi gratis (backfree)."], "Garansi Backfree"],
    // Tidak ada ketentuan lain yang membatalkan sinyal positif di baris lain.
    [["Tidak ada garansi jika akun suspend", "Garansi 15 hari."], "Garansi 15 Hari"],
    [["Garansi hangus bila ganti password", "Garansi 10 hari"], "Garansi 10 Hari"],
  ])("%j -> %s", (lines, expected) => {
    expect(badge(lines)).toBe(expected);
  });

  it("memberi tipe/nilai/unit terstruktur", () => {
    expect(derive(["Garansi penuh 30 hari"])).toEqual({ warranty_type: "full", warranty_value: 30, warranty_unit: "day", warranty_label: null });
    expect(derive(["Garansi 2 bulan"])).toEqual({ warranty_type: "limited", warranty_value: 2, warranty_unit: "month", warranty_label: null });
    expect(derive(["Garansi 1 tahun"])).toEqual({ warranty_type: "limited", warranty_value: 1, warranty_unit: "year", warranty_label: null });
    expect(derive(["Garansi full"])).toEqual({ warranty_type: "full", warranty_value: null, warranty_unit: null, warranty_label: null });
    expect(derive(["Legal dan bergaransi"])).toEqual({ warranty_type: "custom", warranty_value: null, warranty_unit: null, warranty_label: "Bergaransi" });
    expect(derive(["Garansi hanya backfree"])).toEqual({ warranty_type: "custom", warranty_value: null, warranty_unit: null, warranty_label: "Garansi Backfree" });
  });

  it("memakai baris cakupan garansi murni di Detail paket", () => {
    expect(badge([], ["Legal dan bergaransi"])).toBe("Bergaransi");
    expect(badge([], ["Akun Netflix legal, 4 profil, login mudah"])).toBeNull();
  });
});

describe("deriveWarrantyFromCopy — negatives", () => {
  it.each([
    ["Tanpa garansi", "unconditional_no_warranty"],
    ["No garansi", "unconditional_no_warranty"],
    ["Tidak ada garansi", "unconditional_no_warranty"],
    ["Tanpa garansi dan tanpa komplain", "unconditional_no_warranty"],
  ])("tanpa garansi tanpa syarat: %s", (line, reason) => {
    const d = deriveWarrantyDetailed(copyOf([line]));
    expect(d.warranty).toBeNull();
    expect(d.reason).toBe(reason);
  });

  it("tanpa garansi tanpa syarat mengalahkan baris positif lain", () => {
    expect(derive(["Tanpa garansi", "Legal dan bergaransi"])).toBeNull();
  });

  it.each([
    "Tidak ada garansi jika akun suspend",
    "Tidak ada garansi / refund setelah aktivasi berhasil",
    "Garansi hangus bila melanggar aturan",
    "Garansi hangus jika password diganti",
    "Garansi login awal saat akun dikirim.",
    "Klaim garansi diproses 1x24 jam",
    "Garansi 1x24 jam sejak pesanan dikirim.",
    "Garansi 72 Jam jika akun terkena banned",
    "Proses garansi maksimal 3 hari kerja",
    "Garansi 28–30 hari bila aturan dipatuhi",
    "Garansi 25-30 hari pemakaian",
  ])("tanpa badge: %s", (line) => {
    const d = deriveWarrantyDetailed(copyOf([line]));
    expect(d.warranty).toBeNull();
    expect(["no_signal", "unconditional_no_warranty"]).toContain(d.reason);
  });

  it("beberapa durasi berbeda → null", () => {
    const d = deriveWarrantyDetailed(copyOf(["Garansi 7 hari", "Garansi 1 bulan"]));
    expect(d).toMatchObject({ warranty: null, reason: "multiple_durations" });
  });

  it("backfree bertentangan dengan sinyal positif lain → null", () => {
    expect(deriveWarrantyDetailed(copyOf(["Garansi hanya backfree", "Garansi penuh"]))).toMatchObject({ warranty: null, reason: "conflict" });
    expect(deriveWarrantyDetailed(copyOf(["Garansi hanya backfree", "Garansi 30 hari"]))).toMatchObject({ warranty: null, reason: "conflict" });
  });

  it("tanpa salinan atau tanpa baris garansi", () => {
    expect(deriveWarrantyFromCopy(null)).toBeNull();
    expect(deriveWarrantyDetailed(copyOf([])).reason).toBe("no_signal");
  });
});

describe("effectiveWarranty", () => {
  const copy = copyOf(["GARANSI 20 HARI"]);
  it("menurunkan hanya saat tipe none/NULL dan label kosong", () => {
    for (const v of [{ warranty_type: "none" }, { warranty_type: null }, { warranty_type: "none", warranty_label: "  " }]) {
      expect(effectiveWarranty(v, copy)).toMatchObject({ warranty_type: "limited", warranty_value: 20, warranty_unit: "day", warranty_derived: true });
    }
  });
  it("tidak pernah menimpa label atau tipe yang diisi (bahkan No Garansi)", () => {
    expect(effectiveWarranty({ warranty_type: "none", warranty_label: "No Garansi" }, copy)).toMatchObject({ warranty_type: "none", warranty_label: "No Garansi", warranty_derived: false });
    expect(effectiveWarranty({ warranty_type: "custom", warranty_label: "Garansi 7 Hari" }, copy).warranty_derived).toBe(false);
    expect(effectiveWarranty({ warranty_type: "full", warranty_value: 1, warranty_unit: "month" }, copy)).toMatchObject({ warranty_type: "full", warranty_value: 1, warranty_derived: false });
  });
  it("tanpa turunan mengembalikan nilai asli", () => {
    expect(effectiveWarranty({ warranty_type: "none" }, null)).toMatchObject({ warranty_type: "none", warranty_derived: false });
  });
});

describe("web publicVariant", () => {
  const variant = (over: Partial<VariantSummary>) => ({
    id: 1, product_id: 1, sku: "S", label: "Std", duration_value: 1, duration_unit: "month", duration_label: null,
    warranty_type: "none", warranty_value: null, warranty_unit: null, warranty_label: null,
    terms: "Garansi 20 hari\nDilarang ganti password", delivery_terms: null,
    price: 1000, compare_price: null, stock: 5, min_qty: 1, max_qty: null, buyer_field_key: null, fulfillment_mode: "manual",
    is_active: 1, bulk_pricing_enabled: false, bulk_pricing_tiers: [], bulk_pricing_invalid: false, inventory_available: 5,
    ...over,
  }) as unknown as VariantSummary;
  const detail = (v: VariantSummary) => withVariantCopy({ variants: [v] } as never).variants[0];

  it("menurunkan badge dan menandai warranty_derived", () => {
    const out = detail(variant({}));
    expect(out).toMatchObject({ warranty_type: "limited", warranty_value: 20, warranty_unit: "day", warranty_derived: true });
    expect(catalogWarranty(out, "id")).toBe("Garansi 20 Hari");
    expect(catalogWarranty(out, "en")).toBe("Warranty 20 days");
  });

  it("tidak menurunkan bila kolom terstruktur diisi dan tanpa flag", () => {
    const out = detail(variant({ warranty_type: "custom", warranty_label: "No Garansi" }));
    expect(out).toMatchObject({ warranty_type: "custom", warranty_label: "No Garansi" });
    expect(out).not.toHaveProperty("warranty_derived");
    const none = detail(variant({ terms: "Dilarang ganti password" }));
    expect(none.warranty_type).toBe("none");
    expect(none).not.toHaveProperty("warranty_derived");
  });
});

describe("EN badge", () => {
  it.each([
    [{ warranty_type: "custom", warranty_label: "Garansi Backfree" }, "Backfree warranty"],
    [{ warranty_type: "custom", warranty_label: "Bergaransi" }, "With warranty"],
    [{ warranty_type: "full", warranty_label: null }, "Full warranty"],
    [{ warranty_type: "full", warranty_value: 30, warranty_unit: "day", warranty_label: null }, "Full warranty 30 days"],
  ])("%j -> %s", (v, en) => {
    expect(catalogWarranty({ warranty_value: null, warranty_unit: null, ...v } as never, "en")).toBe(en);
  });
});

describe("bot review label", () => {
  const variant = (over: Partial<VariantSummary> = {}) =>
    ({ warranty_type: "none", warranty_value: null, warranty_unit: null, warranty_label: null, terms: "GARANSI 20 HARI\nDilarang ganti password", delivery_terms: null, ...over }) as unknown as VariantSummary;
  const build = (locale: "id" | "en", v: VariantSummary, sections: CopySection[]) =>
    buildReviewCopySections({
      locale,
      variant: v as never,
      merged: { sections, activation: [], notes: [], fromVariant: true },
      parsedDesc: { blocks: [], sections: [], terms: [], activation: [] },
    });
  const lines = (out: ReturnType<typeof build>) => out.find((s) => s.kind === "warranty_terms")?.lines ?? [];

  it("label turunan dan butir 'GARANSI 20 Hari' tampil sekali", () => {
    const out = build("id", variant(), [{ kind: "garansi", items: ["GARANSI 20 Hari"] }]);
    expect(lines(out)).toEqual(["• GARANSI 20 Hari"]);
  });

  it("label turunan tampil bila tidak ada butir garansi yang sama", () => {
    const out = build("id", variant(), [{ kind: "aturan", items: ["Dilarang ganti password"] }]);
    expect(lines(out)[0]).toBe("• Garansi 20 Hari");
  });

  it("EN memakai terjemahan label turunan", () => {
    const out = build("en", variant({ terms: "Garansi hanya backfree" }), []);
    expect(lines(out)).toEqual(["• Backfree warranty"]);
  });

  it("kolom terstruktur 'No Garansi' tidak ditimpa dan tanpa data tetap kosong", () => {
    const noWarranty = build("id", variant({ warranty_type: "custom", warranty_label: "No Garansi" }), []);
    expect(lines(noWarranty)).toEqual(["• No Garansi"]);
    const empty = build("id", variant({ terms: "Dilarang ganti password" }), []);
    expect(lines(empty)).toEqual([]);
  });
});
