// @vitest-environment jsdom
//
// tests/pdp-loading.behavior.test.tsx — PDP di jaringan lambat:
// - data dari server (page.tsx) dipakai langsung, tanpa dua fetch klien +
//   skeleton kedua;
// - sticky bar mobile nonaktif selama varian dimuat (dulu klik cepat
//   membawa ke checkout TANPA varian → buntu);
// - varian gagal dimuat: ada Coba lagi, dan Beli membuka modal, bukan checkout.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Product } from "@/lib/products";
import { resolveVariantCopy } from "@/lib/product-copy/resolve";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "netflix-premium" }),
  usePathname: () => "/produk/netflix-premium",
  useRouter: () => ({ push: nav.push, replace: vi.fn(), back: vi.fn() }),
}));

import ProductDetailClient from "@/app/(shop)/produk/[slug]/product-detail-client";

const product = {
  id: "1", slug: "netflix-premium", name: "Netflix Premium", description: "Streaming premium.", price: 25_000,
  categorySlug: "streaming", image: "/brand/axvara-mark.svg", images: [], stock: 5, variantCount: 2,
} as unknown as Product;
const variants = [
  { id: 11, label: "1 Bulan", price: 25_000, compare_price: null, stock: 5, min_qty: 1, is_active: 1, warranty_type: "none", wr_delivery_class: "restock" },
  { id: 12, label: "3 Bulan", price: 65_000, compare_price: null, stock: 5, min_qty: 1, is_active: 1, warranty_type: "none", wr_delivery_class: "restock" },
];
const catalog = { slug: "netflix-premium", product: { id: 1, slug: "netflix-premium", name: "Netflix Premium", variants }, variantsEnabled: true };

beforeEach(() => { nav.push.mockClear(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PDP loading", () => {
  it("foto kedua dan seterusnya tampil utuh lewat panah maupun thumbnail; cover tetap", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ products: [] }) })));
    const photos = [product.image, "/portrait.webp", "/landscape.webp"];
    render(<ProductDetailClient slug="netflix-premium" initialProducts={[{ ...product, images: photos }]} initialCatalog={catalog as never} />);
    const main = () => screen.getByRole("img", { name: product.name });
    const thumb = (photo: number, pressed: boolean) => screen.getByRole("button", { name: `${product.name} foto ${photo}`, pressed });
    expect(main().className).toContain("object-cover");
    expect(thumb(1, true)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Foto berikutnya" }));
    expect(main().getAttribute("src")).toBe(photos[1]);
    expect(main().className).toContain("h-auto object-contain");
    expect(main().className).not.toContain("aspect-");
    expect(thumb(2, true)).toBeTruthy();
    fireEvent.click(thumb(3, false));
    expect(main().getAttribute("src")).toBe(photos[2]);
    expect(main().className).toContain("object-contain");
    expect(thumb(3, true)).toBeTruthy();
    const secondThumbnail = thumb(2, false).querySelector("img");
    expect(secondThumbnail?.getAttribute("alt")).toBe("");
    expect(secondThumbnail?.className).toContain("object-contain");
    fireEvent.click(screen.getByRole("button", { name: "Foto berikutnya" }));
    expect(main().getAttribute("src")).toBe(photos[0]);
    expect(main().className).toContain("aspect-[4/3] object-cover");
    expect(thumb(1, true)).toBeTruthy();
    await act(async () => {});
  });

  it("data server dipakai langsung: tanpa fetch produk/varian di klien", async () => {
    // Kategori sama mengembalikan 4 ready → fallback katalog penuh TIDAK
    // ke-trigger (hemat D1; kontrak 2026-10-01). Tepat 1 request Serupa.
    const four = [1, 2, 3, 4].map((i) => ({
      id: String(10 + i), slug: `rel-${i}`, name: `Rel ${i}`, description: "",
      price: 1000, categorySlug: "streaming", image: "", images: [],
      soldCount: 0, stock: 5, isActive: true, sortOrder: i, variantCount: 1,
    }));
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ products: four }) }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ProductDetailClient slug="netflix-premium" initialProducts={[product]} initialCatalog={catalog as never} />);
    expect(screen.getAllByText("Netflix Premium").length).toBeGreaterThan(0);
    expect(screen.queryByText("Memuat detail produk…")).toBeNull();
    await waitFor(() => expect(fetchMock.mock.calls.some((call) => String((call as unknown[])[0]).includes("cat=streaming"))).toBe(true));
    const urls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(urls.some((u) => u.startsWith("/api/catalog?") || u === "/api/catalog")).toBe(false);
    expect(urls.some((u) => u.includes("slug="))).toBe(false);
    // Hanya "Produk Serupa" (+ cek revisi ringan saat mount), tanpa fetch detail/varian produk.
    const nonRevision = urls.filter((u) => !u.startsWith("/api/catalog/revision"));
    expect(nonRevision).toHaveLength(1);
    expect(nonRevision[0]).toContain("cat=streaming");
  });

  it("Produk Serupa: stok habis tidak tampil; fallback katalog lain bila < 4", async () => {
    const ready = (id: number, slug: string, stock: number, cat = "streaming") => ({
      id: String(id), slug, name: slug, description: "", price: 1000,
      categorySlug: cat, image: "", images: [], soldCount: 0, stock,
      isActive: true, sortOrder: id, variantCount: 1,
    });
    const current = { ...ready(1, "netflix-premium", 5), categorySlug: "streaming" };
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/catalog")) return { ok: true, status: 200, json: async () => catalog };
      if (url.includes("slug=")) return { ok: true, status: 200, json: async () => ({ products: [current] }) };
      // Kategori sama: 1 ready + 3 habis → hanya 1 yang lolos (< 4).
      if (url.includes("cat=")) {
        return {
          ok: true, status: 200,
          json: async () => ({ products: [current, ready(2, "ready-sama", 5), ready(3, "habis-a", 0), ready(4, "habis-b", 0), ready(5, "habis-c", 0)] }),
        };
      }
      // Katalog penuh: 2 ready beda kategori sebagai filler.
      return {
        ok: true, status: 200,
        json: async () => ({ products: [current, ready(6, "filler-satu", 5, "ai-chatbot"), ready(7, "filler-dua", 5, "produktivitas-office"), ready(8, "habis-lain", 0, "ai-chatbot")] }),
      };
    }));
    render(<ProductDetailClient slug="netflix-premium" />);
    // Tunggu rel selesai dimuat (kartu ready-sama muncul sebagai h3).
    await waitFor(() => expect(screen.getAllByText("ready-sama").length).toBeGreaterThan(0));
    // Habis tidak tampil di Serupa — dari kategori mana pun. (queryAll
    // karena nama juga ada di placeholder gambar tersembunyi.)
    expect(screen.queryAllByText("habis-a")).toHaveLength(0);
    expect(screen.queryAllByText("habis-b")).toHaveLength(0);
    expect(screen.queryAllByText("habis-c")).toHaveLength(0);
    expect(screen.queryAllByText("habis-lain")).toHaveLength(0);
    // Fallback katalog lain menutup kekurangan (< 4 dari kategori sama).
    expect(screen.getAllByText("filler-satu").length).toBeGreaterThan(0);
    expect(screen.getAllByText("filler-dua").length).toBeGreaterThan(0);
  });

  it("sticky bar mobile nonaktif + spinner selama varian dimuat", async () => {
    vi.stubGlobal("fetch", vi.fn((input: string) => {
      const url = String(input);
      if (url.startsWith("/api/catalog")) return new Promise(() => undefined);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ products: url.includes("slug=") ? [product] : [] }) });
    }));
    render(<ProductDetailClient slug="netflix-premium" />);
    const buy = await screen.findByRole("button", { name: /Memuat varian/ });
    expect((buy as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(buy);
    expect(nav.push).not.toHaveBeenCalled();
    expect(screen.getByText("Memuat pilihan varian…")).toBeTruthy();
  });

  it("varian gagal dimuat: Coba lagi memuat ulang; Beli membuka pilih varian, bukan checkout", async () => {
    let catalogCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith("/api/catalog")) {
        catalogCalls += 1;
        return { ok: false, status: 503, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ products: url.includes("slug=") ? [product] : [] }) };
    }));
    render(<ProductDetailClient slug="netflix-premium" />);
    fireEvent.click(await screen.findByRole("button", { name: "Coba lagi" }));
    await waitFor(() => expect(catalogCalls).toBe(2));
    fireEvent.click(await screen.findByRole("button", { name: /Beli Sekarang/ }));
    expect(nav.push).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("Beli Langsung berputar sampai checkout tampil", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ products: [] }) })));
    const single = { ...catalog, product: { ...catalog.product, variants: [variants[0]] } };
    render(<ProductDetailClient slug="netflix-premium" initialProducts={[product]} initialCatalog={single as never} />);
    fireEvent.click(screen.getByRole("button", { name: /Beli Langsung/ }));
    expect(nav.push).toHaveBeenCalledWith("/checkout?buy=netflix-premium&variant=11&qty=1");
    const pending = screen.getAllByRole("button", { name: /Membuka checkout/ });
    expect(pending.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });

  it("Opsi B Hybrid PDP: melipat varian habis secara default tertutup saat ada varian siap beli, tetapi tetap bisa diklik untuk melihat S&K, cara aktivasi, dan deskripsi sambil tombol beli nonaktif", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ products: [] }) })));
    const readyVariant = {
      ...variants[0],
      copy: resolveVariantCopy("S&K khusus varian 1 Bulan tersedia", "Aktivasi 1 Bulan via email"),
    };
    const soldOutVariant = {
      ...variants[0],
      id: 99,
      label: "Plus 1 Bulan (Full Garansi)",
      price: 128_000,
      stock: 0,
      is_active: 1,
      warranty_type: "full",
      warranty_value: 30,
      warranty_unit: "day",
      copy: resolveVariantCopy("S&K khusus varian habis Plus Full Garansi", "Aktivasi Plus Full Garansi lewat tautan invite"),
    };
    const secondSoldOutVariant = {
      ...soldOutVariant,
      id: 100,
      label: "Plus 3 Bulan (Private)",
      price: 340_000,
      copy: resolveVariantCopy("S&K khusus varian habis 3 Bulan Private", "Aktivasi 3 Bulan Private dengan OTP"),
    };
    const mixed = { ...catalog, product: { ...catalog.product, variants: [readyVariant, soldOutVariant] } };
    const first = render(<ProductDetailClient slug="netflix-premium" initialProducts={[product]} initialCatalog={mixed as never} />);
    const disclosure = screen.getByTestId("soldout-variants-disclosure") as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).toContain("Lihat 1 paket sedang habis");
    expect(disclosure.textContent).toContain("Plus 1 Bulan (Full Garansi)");
    expect(disclosure.textContent).toContain("HABIS");
    const soldOutBtn = within(disclosure).getByRole("button", { name: /Plus 1 Bulan \(Full Garansi\)/ }) as HTMLButtonElement;
    expect(soldOutBtn.disabled).toBe(false);
    fireEvent.click(soldOutBtn);
    expect(soldOutBtn.getAttribute("aria-pressed")).toBe("true");
    const detailsCard = screen.getByTestId("pdp-variant-details");
    expect(detailsCard.textContent).toContain("Plus 1 Bulan (Full Garansi)");
    expect(detailsCard.textContent).toContain("HABIS");
    expect(detailsCard.textContent).toContain("S&K khusus varian habis Plus Full Garansi");
    expect(detailsCard.textContent).toContain("Aktivasi Plus Full Garansi lewat tautan invite");
    expect(screen.getAllByText("Streaming premium.").length).toBeGreaterThan(0);
    // Saat menginspeksi varian habis, stepper & tombol beli tidak bisa dipakai.
    expect(screen.queryByRole("button", { name: /Beli Langsung/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Tambah ke Keranjang/ })).toBeNull();
    expect(screen.queryByLabelText(/Jumlah pembelian/)).toBeNull();
    expect(screen.getAllByText("Stok Habis").length).toBeGreaterThan(0);
    // Klik kembali varian tersedia → tombol beli kembali aktif.
    fireEvent.click(screen.getByRole("button", { name: /1 Bulan.*Sisa 5/ }));
    expect((screen.getByRole("button", { name: /Beli Langsung/ }) as HTMLButtonElement).disabled).toBe(false);
    first.unmount();

    // Semua habis → fallback tampil terbuka tanpa lipatan ganda, tetap bisa diklik untuk baca S&K tiap varian.
    const allOut = { ...catalog, product: { ...catalog.product, variants: [soldOutVariant, secondSoldOutVariant] } };
    render(<ProductDetailClient slug="netflix-premium" initialProducts={[product]} initialCatalog={allOut as never} />);
    expect(screen.queryByTestId("soldout-variants-disclosure")).toBeNull();
    const outBtn1 = screen.getByRole("button", { name: /Plus 1 Bulan \(Full Garansi\)/ }) as HTMLButtonElement;
    const outBtn2 = screen.getByRole("button", { name: /Plus 3 Bulan \(Private\)/ }) as HTMLButtonElement;
    expect(outBtn1.disabled).toBe(false);
    expect(outBtn2.disabled).toBe(false);
    fireEvent.click(outBtn1);
    expect(screen.getByTestId("pdp-variant-details").textContent).toContain("S&K khusus varian habis Plus Full Garansi");
    expect(screen.getByTestId("pdp-variant-details").textContent).toContain("Aktivasi Plus Full Garansi lewat tautan invite");
    fireEvent.click(outBtn2);
    expect(screen.getByTestId("pdp-variant-details").textContent).toContain("S&K khusus varian habis 3 Bulan Private");
    expect(screen.getByTestId("pdp-variant-details").textContent).toContain("Aktivasi 3 Bulan Private dengan OTP");
    expect(screen.queryByRole("button", { name: /Beli Langsung/ })).toBeNull();
    expect(screen.getByText("Stok Habis")).toBeTruthy();
  });

  it("kartu varian desktop memakai gap-3 anti-nabrak, harga tabular-nums nowrap, dan batas scroll saat >6 varian", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ products: [] }) })));
    const nineVariants = Array.from({ length: 9 }, (_, i) => ({
      id: 200 + i,
      label: i === 0 ? "All Models (GPT + Claude) · 10M (1 Hari)" : `Paket Varian ${i + 1} · 100M (30 Hari)`,
      price: 7_300 + i * 25_000,
      compare_price: null,
      stock: -1,
      min_qty: 1,
      is_active: 1,
      warranty_type: i === 1 ? "full" : "none",
      warranty_value: i === 1 ? 30 : null,
      warranty_unit: i === 1 ? "day" : null,
      wr_delivery_class: "restock",
    }));
    const many = { ...catalog, product: { ...catalog.product, variants: nineVariants } };
    render(<ProductDetailClient slug="netflix-premium" initialProducts={[product]} initialCatalog={many as never} />);

    const firstBtn = screen.getByRole("button", { name: /All Models \(GPT \+ Claude\)/ });
    const listContainer = firstBtn.parentElement;
    expect(listContainer?.className).toContain("max-h-[400px]");
    expect(listContainer?.className).toContain("overflow-y-auto");

    const topRow = firstBtn.firstElementChild as HTMLElement | null;
    expect(topRow?.className).toContain("gap-3");
    const priceEl = firstBtn.querySelector(".tabular-nums.whitespace-nowrap");
    expect(priceEl).not.toBeNull();

    // Klik varian ke-2 (bergaransi) → terpilih dengan aria-pressed="true" dan menampilkan garansi inline
    const secondBtn = screen.getByRole("button", { name: /Paket Varian 2/ });
    expect(secondBtn.textContent).toContain("Full Garansi");
    fireEvent.click(secondBtn);
    expect(secondBtn.getAttribute("aria-pressed")).toBe("true");
  });
});
