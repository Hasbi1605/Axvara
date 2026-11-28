// @vitest-environment jsdom
//
// tests/copy-en-missing.test.tsx — "EN belum ada": varian yang S&K Inggrisnya
// identik dengan Indonesia (tanpa suntingan EN admin, tanpa kurasi EN).
import { useState } from "react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { render } from "./setup/admin-render";
import { ProductsSection } from "@/components/admin/sections/ProductsSection";
import { CopyVariantTable } from "@/components/admin/sections/copy/CopyVariantTable";
import { isEnglishCopyMissing } from "@/lib/product-copy/en-missing";
import type { VariantCopyEntry } from "@/lib/product-copy/format";
import type { Prod } from "@/components/admin/product-types";
import { createD1Fixture } from "./helpers/d1-fixture";

vi.mock("@/lib/auth", () => ({ requireAdmin: vi.fn(async () => ({ email: "fixture@example.test" })) }));

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("isEnglishCopyMissing", () => {
  it("is true for raw supplier text and for a variant with only an Indonesian admin override", () => {
    expect(isEnglishCopyMissing("Garansi 30 hari\nTidak bisa refund", "Login lalu pakai", null)).toBe(true);
    expect(isEnglishCopyMissing("Garansi 30 hari", null, { terms: "Aturan admin", activation: null, fingerprint: null })).toBe(true);
  });

  it("is false once the admin fills any English override", () => {
    const admin = { terms: null, activation: null, fingerprint: null };
    expect(isEnglishCopyMissing("Garansi 30 hari", null, { ...admin, termsEn: "30-day warranty" })).toBe(false);
    expect(isEnglishCopyMissing("Garansi 30 hari", null, { ...admin, activationEn: "Log in then use" })).toBe(false);
  });

  it("is false when there is nothing to translate", () => {
    expect(isEnglishCopyMissing(null, null, null)).toBe(false);
    expect(isEnglishCopyMissing("", "  ", { terms: null, activation: null, fingerprint: null })).toBe(false);
  });
});

describe("admin products API exposes copyEnMissing and the variant-copy API exposes enMissing", () => {
  let fx: ReturnType<typeof createD1Fixture>;
  beforeEach(() => {
    vi.stubEnv("PRODUCT_VARIANTS_READ", "true");
    fx = createD1Fixture();
    fx.sql.exec(`
      INSERT INTO products (id, category_id, name, slug, description, price, stock, is_active) VALUES (1, 2, 'EN Fixture', 'en-fixture', 'x', 10000, 5, 1);
      INSERT INTO product_variants (id, product_id, sku, label, price, stock, is_active, sort_order, sk_variant_id) VALUES
        (1, 1, 'EN-1', 'No EN', 10000, 5, 1, 0, 'sk-1'),
        (2, 1, 'EN-2', 'Has EN', 10000, 5, 1, 1, 'sk-2');
      INSERT INTO sk_products (sk_variant_id, sk_product_id, sk_product_name, sk_variant_name, sk_price, sk_description) VALUES
        ('sk-1', 'p1', 'EN Fixture', 'No EN', 5000, 'Garansi 30 hari tanpa refund'),
        ('sk-2', 'p1', 'EN Fixture', 'Has EN', 5000, 'Garansi 14 hari');
      UPDATE product_variants SET admin_terms_en='14-day warranty', admin_copy_fingerprint='x' WHERE id=2;
    `);
  });
  afterEach(() => fx.close());

  it("counts only active variants whose English copy is missing", async () => {
    const { GET } = await import("@/app/api/products/route");
    const list = await (await GET(new NextRequest("http://localhost/api/products"))).json();
    expect(list.products.find((p: { slug: string }) => p.slug === "en-fixture")).toMatchObject({ copyEnMissing: 1 });
    fx.sql.exec("UPDATE product_variants SET is_active=0 WHERE id=1");
    const after = await (await GET(new NextRequest("http://localhost/api/products"))).json();
    expect(after.products.find((p: { slug: string }) => p.slug === "en-fixture")).toMatchObject({ copyEnMissing: 0 });
  });

  it("marks each variant entry in the editor list", async () => {
    const { GET } = await import("@/app/api/admin/variant-copy/route");
    const res = await GET(new NextRequest("http://localhost/api/admin/variant-copy?product_id=1"));
    const variants = (await res.json()).variants as VariantCopyEntry[];
    expect(variants.map(entry => [entry.variantId, entry.enMissing])).toEqual([[1, true], [2, false]]);
  });
});

describe("admin UI", () => {
  const prod = (id: string, extra: Partial<Prod> = {}): Prod => ({ id, slug: id, name: `Produk ${id}`, description: "", price: 1000, categorySlug: "akun-premium", image: "", images: [], soldCount: 0, stock: 1, isActive: true, ...extra });

  it("adds an 'EN belum ada' filter option with a count, a per-product badge and a resettable chip", () => {
    const list = [
      prod("a", { copyReview: 0, copyReviewChanged: 0, copyReviewRaw: 0, copyEnMissing: 2 }),
      prod("b", { copyReview: 0, copyReviewChanged: 0, copyReviewRaw: 0, copyEnMissing: 0 }),
      prod("c", { copyReview: 1, copyReviewChanged: 0, copyReviewRaw: 1, copyEnMissing: 1 }),
      prod("d", { archivedAt: "2026-11-15", copyEnMissing: 3 }),
    ];
    function List() {
      const [page, setPage] = useState(1);
      return <ProductsSection prods={list} filtered={list} paged={list} q="" safePage={page} totalPages={1} perPage={20}
        loadingList={false} toggling={null} activeProducts={3} lowStock={0} soldProducts={0} onQueryChange={vi.fn()} onPageChange={setPage} onlyLowStock={false} onClearLowStock={vi.fn()}
        supplierFilter="all" onSupplierFilterChange={vi.fn()} liveProducts={3} hiddenProducts={0} offProducts={0} liveTab="all" onLiveTabChange={vi.fn()} perPageAdmin={20} onPerPageChange={vi.fn()}
        onNew={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} onToggleActive={vi.fn()} reordering={null} onMove={vi.fn()} onJump={vi.fn()} onSoldCount={vi.fn()} />;
    }
    render(<List />);
    expect(screen.getAllByText("EN belum ada · 2 varian").length).toBeGreaterThan(0);
    expect(screen.getAllByText("EN belum ada · 1 varian").length).toBeGreaterThan(0);
    const filter = screen.getByRole("combobox", { name: "Tinjauan S&K" });
    expect(within(filter).getByRole("option", { name: "EN belum ada (2)" })).toBeTruthy(); // archived excluded
    fireEvent.change(filter, { target: { value: "en_missing" } });
    expect(screen.getByText("Filter aktif")).toBeTruthy();
    expect(screen.queryAllByText("Produk b")).toHaveLength(0);
    expect(screen.getAllByText("Produk a").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Produk c").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Reset tinjauan S&K" }).textContent).toContain("EN belum ada");
    fireEvent.click(screen.getByRole("button", { name: "Reset tinjauan S&K" }));
    expect(filter).toHaveProperty("value", "all");
  });

  it("shows an 'EN belum ada' badge on variant rows flagged enMissing", () => {
    const entry = { variantId: 5, label: "V", isActive: true, wrManaged: false, supplier: "SK", supplierKey: "k", effectiveTerms: "", effectiveActivation: "",
      status: "pemasok", adminStale: false, needsReview: false, reviewKind: "raw", reviewed: false, enMissing: true, hasOverride: false, adminTerms: "", adminActivation: "",
      autoTerms: "", autoActivation: "", supplierTerms: "", supplierActivation: "" } as VariantCopyEntry;
    const variants = [{ id: 5, label: "V", is_active: 1 }, { id: 6, label: "W", is_active: 1 }] as never;
    render(<CopyVariantTable variants={variants} hasMultiVariants productName="P" lang="id" loading={false} loadingVariants={false} error={null}
      entries={new Map([[5, entry], [6, { ...entry, variantId: 6, enMissing: false }]])} productCopySummary="" productHasEn={false}
      onEditProductCopy={vi.fn()} onEditVariant={vi.fn()} />);
    expect(screen.getAllByText("EN belum ada")).toHaveLength(1);
  });
});
