// N10 — PDP kartu stabil merge_variants: slug anggota non-kartu dialihkan ke
// slug kartu (prefer), title/H1/JSON-LD memakai nama grup.
import { afterEach, expect, it, vi } from "vitest";
import { createD1Fixture } from "./helpers/d1-fixture";
import { createDatabaseAccess } from "@/lib/db-access";
import { decideAllGroups } from "@/lib/product-groups";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "axvara-synth/1.0" }) }));
vi.mock("@/lib/i18n/server-locale", () => ({ requestLocale: async () => "id" }));
vi.mock("@/app/(shop)/produk/[slug]/product-detail-client", () => ({ default: () => null }));
vi.mock("@/app/api/products/route", () => ({ GET: async () => Response.json({ products: [] }) }));
vi.mock("@/app/api/catalog/route", () => ({ GET: async () => Response.json({ product: {}, variantsEnabled: true }) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("slug anggota non-kartu → redirect ke kartu prefer; metadata + JSON-LD kartu = nama grup", async () => {
  const f = createD1Fixture();
  vi.stubEnv("STOREBAT_ENABLED", "true");
  try {
    f.sql.exec(`
      INSERT INTO products(id,name,slug,price,stock,is_active,storebat_family,image_url) VALUES
        (1,'Disney Hotstar (SB)','disney-sb',1,1,1,'d_a','/r2/products/disney.webp'),
        (2,'DISNEY+ HOTSTAR 1 BULAN','disney-other',1,1,1,'d_b','/r2/products/other.webp');
      INSERT INTO product_variants(id,product_id,sku,label,price,stock,min_qty,is_active,storebat_product_id,storebat_cost_usd,storebat_fx_idr_per_usd,fulfillment_mode) VALUES
        (11,1,'SB-11','1 Bulan',30000,5,1,1,11,2.0,16000,'manual'),
        (21,2,'SB-21','1 Bulan',25000,5,1,1,21,1.0,16000,'manual');
      INSERT INTO product_groups(id,name,mode,prefer_product_id,prefer_margin) VALUES(1,'Disney+ Hotstar','merge_variants',1,0);
      INSERT INTO product_group_members(group_id,product_id,position) VALUES(1,2,0),(1,1,1);
    `);
    await decideAllGroups(createDatabaseAccess(f.db));
    const { generateMetadata, default: page } = await import("@/app/(shop)/produk/[slug]/page");
    // Anggota lebih murah tetap bukan kartu: URL-nya dialihkan ke slug prefer.
    await expect(page({ params: Promise.resolve({ slug: "disney-other" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/produk/disney-sb;307;" });
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: "disney-sb" }) });
    expect(metadata.title).toBe("Disney+ Hotstar | AXVARA");
    const rendered = await page({ params: Promise.resolve({ slug: "disney-sb" }) });
    const ld = rendered.props.children.find((el: { props?: { type?: string } }) => el?.props?.type === "application/ld+json");
    expect(JSON.parse(ld.props.dangerouslySetInnerHTML.__html).name).toBe("Disney+ Hotstar");
  } finally { f.close(); }
});
