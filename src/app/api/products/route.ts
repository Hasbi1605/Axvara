import { productTabCounts } from "@/lib/product-lifecycle";
import { hardDeleteReasonSql } from "@/lib/product-archive";
import { wrNewSaleSql } from "@/lib/warung-rebahan/new-sales";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { manualCopyUpdate } from "@/lib/product-copy/manual-write";
import { VARIANT_COPY_MAX_CHARS } from "@/lib/product-copy/format";
import { queryAll, queryFirst, execRun, getD1, isD1Mode } from "@/lib/db";
import { isVariantsReadEnabled } from "@/lib/catalog";
import { effectiveVariantStockSql, purchasableStockSql } from "@/lib/catalog-availability";
import { needsCopyReview, resolveVariantCopyDetailed } from "@/lib/product-copy/resolve";
import { isEnglishCopyMissing } from "@/lib/product-copy/en-missing";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { rateLimit, rateLimitKey } from "@/lib/rateLimit";
import { resolveCategorySlug } from "@/lib/products";
import { displaySoldCountSql, groupCardNameSql, mergedGroupCardJoinSql, mergedGroupVariantOwnerSql, notLoserProductSql, notLoserSlotVariantSql } from "@/lib/product-groups";
import { computeProductLiveStatusMap, type ProductLiveStatusInfo } from "@/lib/product-live-status";

export const runtime = "edge";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = new URL(req.url).searchParams;
  const rawActive = params.get("active");
  if (rawActive !== "1") {
    const admin = await requireAdmin(req);
    if (admin) return readProducts(req, true);
    if (rawActive !== null || params.get("all") === "1") {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }
    return readProducts(req, false);
  }
  const slug = (params.get("slug") ?? "").trim().slice(0, 80);
  const key = new URLSearchParams({
    v: String(isVariantsReadEnabled()),
    q: (params.get("q") ?? "").toLowerCase().trim().slice(0, 40),
    cat: params.get("cat") ?? "",
    slug,
  });
  const { cachePublicCatalog } = await import("@/lib/catalog-cache");
  return cachePublicCatalog(`products:${key}`, slug ? 120 : 300, () => readProducts(req, false), "market");
}

async function readProducts(req: NextRequest, adminVerified = false) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.toLowerCase().trim() ?? "";
  const cat = searchParams.get("cat") ?? "";
  const active = searchParams.get("active");
  const slug = searchParams.get("slug")?.trim() ?? "";
  // The explicit active=1 path is public and always returns the same safe
  // subset, so it can skip auth work and be cached independently.
  const isPublicCatalog = active === "1" || !adminVerified;
  const isAdminRequest = isPublicCatalog ? false : adminVerified;
  const variantCatalog = !isAdminRequest && isD1Mode() && isVariantsReadEnabled();

  // Stok kartu = varian yang BISA DIBELI (lihat catalog-availability): varian
  // stok 3 min 50 dulu membuat kartu "tersedia" padahal PDP menolaknya.
  const buyable = purchasableStockSql("pv");
  // Stok EFEKTIF per varian untuk angka total kartu (revisi sore 2026-10-02):
  // unique memakai min(kolom, available) — varian stock=1/available=0
  // menyumbang 0, bukan 1. Pola sama dengan /api/catalog?slug= (PDP) agar
  // "Stok: 21" padahal Head HABIS tidak terulang (1+20=21 → 0+20=20).
  const effective = effectiveVariantStockSql("pv");
  let sql = variantCatalog
    ? `SELECT p.*, c.slug as cat_slug,
              ${groupCardNameSql("p")} AS group_card_name,
              MIN(pv.price) as min_price,
              COALESCE(MAX(CASE WHEN ${buyable} THEN pv.price END), MAX(pv.price)) as max_price,
              CASE
                WHEN SUM(CASE WHEN ${buyable} THEN 1 ELSE 0 END) > 0
                THEN SUM(CASE WHEN ${buyable} THEN 1 ELSE 0 END)
                ELSE COUNT(pv.id)
              END as variant_count,
              CASE
                WHEN MAX(CASE WHEN ${effective}=-1 THEN 1 ELSE 0 END)=1 THEN -1
                ELSE SUM(CASE WHEN ${buyable} THEN ${effective} ELSE 0 END)
              END as variant_stock,
              -- Harga kartu harus milik varian yang BISA DIBELI. MIN(price)
              -- polos memakai varian termurah walau stoknya habis, sehingga
              -- kartu menjanjikan harga yang tidak tersedia di modal varian.
              -- NULL bila semua varian habis; fallback ke min_price di mapper.
              MIN(CASE WHEN ${buyable} THEN pv.price END) as available_min_price,
              -- Compare price dipasangkan dari varian harga-terendah yang sama
              -- (issue #10): MIN(price)+MAX(compare_price) lintas varian dapat
              -- membentuk diskon fiktif yang tak dimiliki varian mana pun.
              -- Prioritas: varian TERSEDIA termurah; bila semua habis, jatuh ke
              -- varian termurah keseluruhan agar kartu tetap menampilkan coret
              -- (harga tampilnya pun fallback ke min_price — pasangan konsisten).
              (SELECT pv2.compare_price FROM product_variants pv2
                  WHERE ${mergedGroupVariantOwnerSql("p.id", "pv2")} AND pv2.is_active=1 AND ${wrNewSaleSql("pv2")} AND ${notLoserSlotVariantSql("pv2")}
                  ORDER BY ${purchasableStockSql("pv2")} DESC, pv2.price ASC, pv2.id ASC LIMIT 1
              ) as variant_compare_price
       FROM products p
       LEFT JOIN categories c ON c.id=p.category_id
       ${mergedGroupCardJoinSql("p", "gmap")}
       INNER JOIN product_variants pv ON pv.product_id=gmap.member_id AND pv.is_active=1 AND ${wrNewSaleSql("pv")} AND ${notLoserSlotVariantSql("pv")}
       WHERE 1=1`
    : `SELECT p.*, c.slug as cat_slug FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE 1=1`;
  if (isAdminRequest && isD1Mode()) sql = sql.replace("SELECT p.*", `SELECT CASE WHEN p.archived_at IS NOT NULL THEN (${hardDeleteReasonSql}) ELSE 'Arsipkan produk dulu.' END AS hard_delete_reason, p.*`);
  sql = sql.replace("p.*,", `p.*, ${displaySoldCountSql("p")} AS display_sold_count,${isAdminRequest ? " (SELECT 1 FROM product_group_members g0 WHERE g0.product_id=p.id) AS in_group," : ""}`);
  const params: unknown[] = [];
  // F08: public always is_active=1, admin can see all
  if (!isAdminRequest || active === "1") sql += ` AND p.is_active=1 AND p.archived_at IS NULL`;
  else if (active === "0") sql += ` AND p.is_active=0`;
  // Pemenang pasangan WR vs SK (migrasi 0053, keputusan owner 2026-09-30):
  // katalog PUBLIK menyembunyikan pecundang. BUKAN is_active (itu milik
  // admin — sync/pairs tidak menimpanya). Admin (?tanpa active=1) tetap
  // melihat semua + badge pemenang di UI.
  //
  // Produk habis (REVISI 2026-10-01, keputusan owner — mengubah revisi
  // 2026-09-30): kartu habis TAMPIL LAGI di daftar publik, diurutkan di
  // bagian akhir via sortProductsForDisplay (ready → habis), dengan overlay
  // "STOK HABIS" + foto abu-abu di ProductCard. Alasan: katalog besar tanpa
  // kartu habis terlihat seperti produk disuntikmati (trust turun). Stok
  // tetap dihitung live tiap request (variant_stock / available_min_price);
  // checkout/quote tetap menolak varian habis — tampil ≠ bisa dibeli.
  // PDP langsung (?slug=) + search (?q=) tidak berubah.
  if (isPublicCatalog && variantCatalog) {
    // Grup produk lintas supplier (16 Nov 2026): katalog publik hanya
    // menampilkan winner tiap grup. Grup tanpa winner tidak menyembunyikan
    // apa pun. BUKAN is_active (itu milik admin).
    sql += ` AND ${notLoserProductSql("p")}`;
    // Daftar publik tidak memfilter stok-habis (2026-10-01): kartu habis
    // tampil di akhir dengan overlay. Pecundang grup tetap disaring.
  }
  // Slug kategori lama (?cat= bookmark) dipetakan ke slug baru (migrasi 0046)
  // agar filter lama tidak 404/kosong.
  if (cat && cat !== "semua") { sql += ` AND c.slug=?`; params.push(resolveCategorySlug(cat)); }
  // Exact slug (issue #14): PDP/checkout hanya butuh 1 produk — jangan kirim
  // seluruh katalog (rows-read + JSON + memori) untuk satu halaman.
  if (slug) { sql += ` AND p.slug=?`; params.push(slug.slice(0, 80)); }
  // D1 LIKE/GLOB max 50 byte (issue #14): potong pola agar query search
  // tidak gagal untuk input panjang.
  if (q) {
    // Kartu gabungan publik juga dicari lewat nama grupnya (nama kartu).
    const groupNameMatch = variantCatalog ? ` OR lower(COALESCE(${groupCardNameSql("p")},'')) LIKE ?` : "";
    sql += ` AND (lower(p.name) LIKE ? OR lower(COALESCE(p.admin_description_override, p.description)) LIKE ? OR lower(COALESCE(p.name_en,'')) LIKE ? OR lower(p.slug) LIKE ? OR lower(COALESCE(p.badge,'')) LIKE ?${groupNameMatch})`;
    const like=`%${q.slice(0, 40)}%`;
    params.push(like,like,like,like,like);
    if (groupNameMatch) params.push(like);
  }
  if (variantCatalog) sql += ` GROUP BY p.id`;
  sql += ` ORDER BY p.sort_order ASC, p.id ASC`;
  const rows = await queryAll(sql, ...params);
  // Jumlah varian tipis per produk, hanya untuk admin. Satuannya sengaja
  // sama dengan Ringkasan (varian is_active dengan stok 0..5) supaya satu
  // label "Stok menipis" tidak lagi menampilkan dua angka berbeda di dua
  // layar. Query terpisah agar tidak mengubah GROUP BY katalog publik.
  const lowStockByProduct = new Map<string, number>();
  if (isAdminRequest && isD1Mode()) {
    const lowRows = await queryAll(
      "SELECT product_id, COUNT(*) AS count FROM product_variants WHERE is_active=1 AND stock BETWEEN 0 AND 5 GROUP BY product_id",
    ).catch(() => [] as Record<string, unknown>[]);
    for (const row of lowRows) lowStockByProduct.set(String(row.product_id), Number(row.count || 0));
  }
  // Asal supplier untuk badge admin (keputusan owner 2026-09-30: pembeli
  // hanya melihat nama bersih; WR/SK/Manual hanya dibedakan di admin + slug).
  // SK = sk_product_id NOT NULL (source tetap 'manual' karena CHECK D1 lama);
  // WR = source warung_rebahan ATAU wr_product_id NOT NULL; selainnya Manual.
  type AdminSupplier = "WR" | "SK" | "TUNVN" | "AIVault" | "StoreBat" | "Mirai" | "Pixel" | "Manual";
  const supplierOfRow = (row: Record<string, unknown>): AdminSupplier => {
    if (row.tunvn_family != null) return "TUNVN";
    if (row.storebat_family != null) return "StoreBat";
    if (row.mirai_family != null) return "Mirai";
    if (row.aivault_family != null) return "AIVault";
    if (row.pixelverif_family != null) return "Pixel";
    if (row.sk_product_id != null) return "SK";
    if (String(row.source ?? "") === "warung_rebahan" || row.wr_product_id != null) return "WR";
    return "Manual";
  };
  const supplierByProduct = new Map<string, AdminSupplier>();
  type MergedCardSummary = {
    groupId: number;
    groupName: string;
    suppliers: AdminSupplier[];
    minPrice?: number;
    stock?: number;
    variantCount: number;
  };
  const mergedSummaryByWinner = new Map<string, MergedCardSummary>();
  if (isAdminRequest) {
    const supRows = await queryAll(
      `SELECT id, source, wr_product_id, sk_product_id, tunvn_family, aivault_family, storebat_family, mirai_family, pixelverif_family FROM products`,
    ).catch(() => [] as Record<string, unknown>[]);
    for (const row of supRows) {
      supplierByProduct.set(String(row.id), supplierOfRow(row));
    }
    if (isD1Mode()) {
      const mergedRows = await queryAll(
        `SELECT g.winner_product_id AS winner_id, g.id AS group_id, g.name AS group_name,
                p.id AS member_id, p.source, p.wr_product_id, p.sk_product_id,
                p.tunvn_family, p.aivault_family, p.storebat_family, p.mirai_family, p.pixelverif_family,
                pv.price, ${effective} AS eff_stock,
                CASE WHEN ${buyable} THEN 1 ELSE 0 END AS is_buyable
         FROM product_groups g
         JOIN product_group_members gm ON gm.group_id = g.id
         JOIN products p ON p.id = gm.product_id AND p.is_active = 1 AND p.archived_at IS NULL
         JOIN product_variants pv ON pv.product_id = p.id AND pv.is_active = 1 AND ${wrNewSaleSql("pv")} AND ${notLoserSlotVariantSql("pv")}
         WHERE g.mode = 'merge_variants' AND g.winner_product_id IS NOT NULL`,
      ).catch(() => [] as Record<string, unknown>[]);
      const byWinner = new Map<string, {
        groupId: number;
        groupName: string;
        buyableSuppliers: Set<AdminSupplier>;
        allSuppliers: Set<AdminSupplier>;
        buyableMinPrice: number | null;
        allMinPrice: number | null;
        unlimited: boolean;
        buyableStock: number;
        buyableCount: number;
        totalCount: number;
      }>();
      for (const mr of mergedRows) {
        const wKey = String(mr.winner_id ?? "");
        if (!wKey) continue;
        let agg = byWinner.get(wKey);
        if (!agg) {
          agg = {
            groupId: Number(mr.group_id),
            groupName: String(mr.group_name ?? ""),
            buyableSuppliers: new Set(),
            allSuppliers: new Set(),
            buyableMinPrice: null,
            allMinPrice: null,
            unlimited: false,
            buyableStock: 0,
            buyableCount: 0,
            totalCount: 0,
          };
          byWinner.set(wKey, agg);
        }
        const sup = supplierOfRow(mr);
        const priceNum = Number(mr.price ?? 0);
        const effStock = Number(mr.eff_stock ?? 0);
        const isBuyable = Number(mr.is_buyable ?? 0) === 1;
        agg.allSuppliers.add(sup);
        agg.totalCount += 1;
        if (agg.allMinPrice === null || priceNum < agg.allMinPrice) agg.allMinPrice = priceNum;
        if (isBuyable) {
          agg.buyableSuppliers.add(sup);
          agg.buyableCount += 1;
          if (agg.buyableMinPrice === null || priceNum < agg.buyableMinPrice) agg.buyableMinPrice = priceNum;
          if (effStock === -1) agg.unlimited = true;
          else if (effStock > 0) agg.buyableStock += effStock;
        }
      }
      for (const [wKey, agg] of byWinner) {
        const primary = supplierByProduct.get(wKey);
        const pool = agg.buyableSuppliers.size > 0 ? agg.buyableSuppliers : agg.allSuppliers;
        const ordered: AdminSupplier[] = [];
        if (primary) ordered.push(primary);
        for (const s of pool) if (!ordered.includes(s)) ordered.push(s);
        mergedSummaryByWinner.set(wKey, {
          groupId: agg.groupId,
          groupName: agg.groupName,
          suppliers: ordered,
          minPrice: agg.buyableMinPrice ?? agg.allMinPrice ?? undefined,
          stock: agg.unlimited ? -1 : agg.buyableStock,
          variantCount: agg.buyableCount > 0 ? agg.buyableCount : agg.totalCount,
        });
      }
    }
  }
  // Status toko per produk — HANYA admin (keputusan owner 2026-10-01):
  // menjawab "mana yang live" dalam 1 detik tanpa menebak dari 3 sinyal
  // terpisah (is_active + stok + pemenang pasangan). Cermin aturan katalog
  // publik: nonaktif manual > kalah pasangan > habis > live.
  // Dikirim sebagai `live_status` + `live_reason` per produk; storefront
  // tidak menerimanya (tidak bocor ke pembeli).
  const liveStatusByProduct: Map<string, ProductLiveStatusInfo> = isAdminRequest
    ? await computeProductLiveStatusMap(rows)
    : new Map();
  // Varian aktif yang S&K-nya perlu ditinjau admin (teks WR belum punya versi
  // Axvara, atau suntingan admin dijeda karena WR mengubah teks). Hanya admin.
  const copyReviewByProduct = new Map<string, number>();
  const copyReviewChangedByProduct = new Map<string, number>();
  const copyReviewRawByProduct = new Map<string, number>();
  // Varian aktif yang S&K Inggrisnya belum ada (pembeli EN melihat teks yang sama dengan ID).
  const copyEnMissingByProduct = new Map<string, number>();
  if (isAdminRequest && isD1Mode()) {
    const copyRows = await queryAll(
      `SELECT pv.product_id, pv.admin_terms, pv.admin_activation, pv.admin_terms_en, pv.admin_activation_en, pv.admin_copy_fingerprint,
               wv.wr_terms, wv.wr_delivery_terms, sp.sk_description, sp.sk_seller_note
         FROM product_variants pv
          LEFT JOIN wr_variants wv ON wv.wr_variant_id = pv.wr_variant_id
          LEFT JOIN sk_products sp ON sp.sk_variant_id = pv.sk_variant_id
        WHERE pv.is_active=1
          AND (wv.wr_variant_id IS NOT NULL OR sp.sk_variant_id IS NOT NULL OR pv.admin_terms IS NOT NULL OR pv.admin_activation IS NOT NULL
               OR pv.admin_terms_en IS NOT NULL OR pv.admin_activation_en IS NOT NULL)`,
    ).catch(() => [] as Record<string, unknown>[]);
    for (const row of copyRows) {
      const resolution = resolveVariantCopyDetailed(
        (row.wr_terms as string | null)?.trim() ? row.wr_terms as string : row.sk_description as string | null,
        (row.wr_delivery_terms as string | null)?.trim() ? row.wr_delivery_terms as string : row.sk_seller_note as string | null,
        {
          terms: row.admin_terms as string | null,
          activation: row.admin_activation as string | null,
          termsEn: row.admin_terms_en as string | null,
          activationEn: row.admin_activation_en as string | null,
          fingerprint: row.admin_copy_fingerprint == null ? null : String(row.admin_copy_fingerprint),
        },
      );
      const key = String(row.product_id);
      if (isEnglishCopyMissing(
        (row.wr_terms as string | null)?.trim() ? row.wr_terms as string : row.sk_description as string | null,
        (row.wr_delivery_terms as string | null)?.trim() ? row.wr_delivery_terms as string : row.sk_seller_note as string | null,
        {
          terms: row.admin_terms as string | null,
          activation: row.admin_activation as string | null,
          termsEn: row.admin_terms_en as string | null,
          activationEn: row.admin_activation_en as string | null,
          fingerprint: null,
        },
      )) copyEnMissingByProduct.set(key, (copyEnMissingByProduct.get(key) ?? 0) + 1);
      if (!needsCopyReview(resolution)) continue;
      copyReviewByProduct.set(key, (copyReviewByProduct.get(key) ?? 0) + 1);
      if (resolution.reviewKind === "changed") copyReviewChangedByProduct.set(key, (copyReviewChangedByProduct.get(key) ?? 0) + 1);
      else copyReviewRawByProduct.set(key, (copyReviewRawByProduct.get(key) ?? 0) + 1);
    }
  }
  const data = rows.map((r: Record<string, unknown>) => {
    let images: string[] = [];
    let aliases: string[] = [];
    try { images = r.images ? JSON.parse(String(r.images)) : []; } catch { images = []; }
    try { aliases = r.aliases ? JSON.parse(String(r.aliases)) : []; } catch { aliases = []; }
    const primary = (r.image_url as string) ?? images[0] ?? "";
    if (primary && !images.includes(primary)) images.unshift(primary);
    const variantCount = variantCatalog ? Number(r.variant_count || 0) : undefined;
    // Varian tersedia lebih dulu; bila semua habis, kartu jatuh kembali ke
    // harga terendah keseluruhan agar tetap punya angka untuk ditampilkan.
    const availableMin = variantCatalog && r.available_min_price != null ? Number(r.available_min_price) : null;
    const price = variantCatalog ? (availableMin ?? Number(r.min_price)) : Number(r.price);
    // Pasangan compare_price sudah dari varian harga-terendah yang sama
    // (lihat subquery di atas). Jangan tampilkan harga coret yang tidak
    // membentuk diskon valid (<= harga tampil): itu sisa data lama / varian
    // termurah tanpa diskon, bukan klaim diskon.
    const rawCompare = variantCatalog
      ? (r.variant_compare_price == null ? undefined : Number(r.variant_compare_price))
      : (r.compare_price as number | null | undefined) ?? undefined;
    return {
      ...(isAdminRequest ? { archivedAt: r.archived_at == null ? null : String(r.archived_at), canHardDelete: !!r.archived_at && r.hard_delete_reason === null, hardDeleteReason: r.hard_delete_reason == null ? null : String(r.hard_delete_reason), aivault_family: (r.aivault_family as string | null) ?? null, storebat_family: (r.storebat_family as string | null) ?? null, mirai_family: (r.mirai_family as string | null) ?? null, pixelverif_family: (r.pixelverif_family as string | null) ?? null } : {}),
      id: String(r.id),
      slug: r.slug,
      // Kartu gabungan merge_variants: nama grup untuk kedua bahasa (hanya katalog publik).
      name: variantCatalog && r.group_card_name != null ? r.group_card_name : r.name,
      nameEn: variantCatalog && r.group_card_name != null ? String(r.group_card_name) : String(r.name_en ?? "").trim() || null,
      whatsappAlias: String(r.whatsapp_alias || "").trim() || undefined,
      aliases: Array.isArray(aliases) ? aliases.map(String) : [],
      description: r.admin_description_override ?? r.description ?? "",
      descriptionEn: String(r.description_en ?? "").trim() || (r.admin_description_override ?? r.description ?? ""),
      wrManaged: Number(r.wr_auto_managed ?? 0) === 1 || String(r.source ?? "") === "warung_rebahan",
      price,
      minPrice: variantCatalog ? price : undefined,
      maxPrice: variantCatalog ? Number(r.max_price) : undefined,
      variantCount,
      comparePrice: rawCompare != null && rawCompare > price ? rawCompare : undefined,
      categorySlug: (r.cat_slug as string) ?? "produktivitas-office",
      image: primary,
      images: images.slice(0,8),
      badge: (r.badge as string) ?? undefined,
      soldCount: isAdminRequest ? ((r.sold_count as number) ?? 0) : Number(r.display_sold_count ?? r.sold_count ?? 0),
      ...(isAdminRequest && r.in_group != null ? { groupSoldCount: Number(r.display_sold_count ?? 0) } : {}),
      stock: variantCatalog ? Number(r.variant_stock ?? 0) : (r.stock as number) ?? -1,
      // Hanya dikirim bila benar-benar dihitung (mode D1). Mengirim 0 di mode
      // dev tanpa D1 akan menindih fallback per-produk di admin dan membuat
      // "stok menipis" selalu nol.
      lowStockVariants: isAdminRequest && isD1Mode() ? (lowStockByProduct.get(String(r.id)) ?? 0) : undefined,
      copyReview: isAdminRequest && isD1Mode() ? (copyReviewByProduct.get(String(r.id)) ?? 0) : undefined,
      copyReviewChanged: isAdminRequest && isD1Mode() ? (copyReviewChangedByProduct.get(String(r.id)) ?? 0) : undefined,
      copyReviewRaw: isAdminRequest && isD1Mode() ? (copyReviewRawByProduct.get(String(r.id)) ?? 0) : undefined,
      copyEnMissing: isAdminRequest && isD1Mode() ? (copyEnMissingByProduct.get(String(r.id)) ?? 0) : undefined,
      // Badge asal supplier — HANYA admin (keputusan owner 2026-09-30).
      // Storefront tidak menerima field ini sehingga tidak bisa bocor ke pembeli.
      supplier: isAdminRequest ? (supplierByProduct.get(String(r.id)) ?? "Manual") : undefined,
      ...(isAdminRequest && mergedSummaryByWinner.has(String(r.id))
        ? (() => {
            const ms = mergedSummaryByWinner.get(String(r.id))!;
            return {
              mergedSuppliers: ms.suppliers,
              mergedGroupId: ms.groupId,
              mergedGroupName: ms.groupName,
              ...(ms.minPrice !== undefined ? { mergedMinPrice: ms.minPrice } : {}),
              ...(ms.stock !== undefined ? { mergedStock: ms.stock } : {}),
              mergedVariantCount: ms.variantCount,
            };
          })()
        : {}),
      // Status toko — HANYA admin (keputusan owner 2026-10-01). Storefront
      // tidak menerima field ini.
      liveStatus: isAdminRequest ? (liveStatusByProduct.get(String(r.id))?.status ?? "live") : undefined,
      liveReason: isAdminRequest ? (liveStatusByProduct.get(String(r.id))?.reason ?? "") : undefined,
      isActive: (r.is_active as number) !== 0,
      // sort_order DB (snake_case) → sortOrder API (camelCase). WAJIB ada:
      // tanpanya admin menerima undefined → tampil 0 semua dan tombol ↑↓
      // menukar nilai yang sama (regresi reorder 2026-09-29: PUT tersimpan
      // benar, tetapi daftar tak pernah menampilkannya). Normalisasi Number
      // karena D1 mengembalikan integer, fallback dev string.
      sortOrder: r.sort_order == null ? 0 : Number(r.sort_order),
    };
  });
  // Edge cache (120 dtk slug / 300 dtk daftar) diinvalidasi via catalog_revision_market;
  // respons publik ke browser diset no-cache oleh cachePublicCatalog. Jalur admin tetap private, no-store.
  const cacheControl = !isPublicCatalog
    ? "private, no-store, max-age=0"
    : "public, no-cache";
  return NextResponse.json(
    { products: data, ...(isAdminRequest ? { counts: productTabCounts(data) } : {}) },
    {
      headers: {
        "Cache-Control": cacheControl,
      },
    }
  );
}

const variantInputSchema = z.object({
  admin_terms: z.string().max(VARIANT_COPY_MAX_CHARS).optional(),
  admin_activation: z.string().max(VARIANT_COPY_MAX_CHARS).optional(),
  id: z.coerce.number().int().positive().optional(),
  sku: z.string().trim().min(1).max(50).optional(),
  label: z.string().trim().min(1).max(100),
  price: z.coerce.number().int().min(0).max(999_999_999),
  comparePrice: z.coerce.number().int().min(0).max(999_999_999).nullable().optional(),
  stock: z.coerce.number().int().min(-1).max(999999).default(-1),
  // Minimum pembelian (migrasi 0034, generik — GSuite = 50, plafon 100).
  min_qty: z.coerce.number().int().min(1).max(100).optional(),
  // Modal manual per unit (migrasi 0058, milik admin — sync tak menyentuh).
  manual_cost: z.coerce.number().int().min(0).max(999_999_999).optional(),
  duration_value: z.coerce.number().int().nonnegative().nullable().optional(),
  duration_unit: z.enum(["day", "month", "year", "lifetime", "custom"]).nullable().optional(),
  duration_label: z.string().trim().max(100).nullable().optional(),
  warranty_type: z.enum(["none", "limited", "full", "custom"]).default("none"),
  warranty_value: z.coerce.number().int().nonnegative().nullable().optional(),
  warranty_unit: z.enum(["day", "month", "year", "lifetime"]).nullable().optional(),
  warranty_label: z.string().trim().max(100).nullable().optional(),
  fulfillment_mode: z.enum(["manual", "shared", "unique"]).default("manual"),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
  sort_order: z.coerce.number().int().min(0).max(999999).default(0),
});

const productSchema = z.object({
  name: z.string().trim().min(3).max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug format invalid").min(3).max(80),
  description: z.string().trim().max(2000).optional().default(""),
  whatsappAlias: z.string().trim().max(50).nullable().optional(),
  price: z.coerce.number().int().min(0).max(999_999_999).optional().default(0),
  comparePrice: z.coerce.number().int().min(0).max(999_999_999).nullable().optional(),
  categorySlug: z.string().trim().max(40).optional().default("produktivitas-office"),
  imageUrl: z.string().trim().max(600).nullable().optional(),
  images: z.array(z.string().trim().max(600)).max(8).optional().default([]),
  badge: z.string().trim().max(32).nullable().optional(),
  soldCount: z.coerce.number().int().min(0).max(999999).optional().default(0),
  stock: z.coerce.number().int().min(-1).max(999999).optional().default(-1),
  isActive: z.boolean().optional().default(true),
  sortOrder: z.coerce.number().int().min(0).max(999999).optional(),
  // Toggle email wajib (migrasi 0033). Dulu tidak ada di skema ini, sehingga
  // produk baru selalu tersimpan require_email=0 walau dicentang.
  requireEmail: z.boolean().optional().default(false),
  variants: z.array(variantInputSchema).optional(),
});

export async function POST(req: NextRequest) {
  if (!rateLimit(rateLimitKey(req, "products:write"), 20)) return NextResponse.json({ error: "Terlalu banyak permintaan, coba lagi 1 menit." }, { status: 429, headers: { "Retry-After": "60" } });
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const bounded = await readJsonBody(req, 512_000);
  if (!bounded.ok) return bounded.response.status === 413 ? bounded.response : NextResponse.json({ error: "Body tidak valid" }, { status: 400 });
  const parsed = productSchema.safeParse(bounded.data);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Validasi gagal" }, { status: 400 });
  const { name, slug, description, whatsappAlias, price, comparePrice, categorySlug, imageUrl, images, badge, soldCount, stock, isActive, sortOrder, requireEmail, variants } = parsed.data as z.infer<typeof productSchema> & { comparePrice?: number | null };

  const hasExplicitVariants = Array.isArray(variants) && variants.length > 0;
  if (hasExplicitVariants) {
    const activeVars = variants.filter(v => (v.is_active ?? 1) !== 0);
    if (activeVars.length === 0) {
      return NextResponse.json({ error: "Minimal satu varian harus aktif." }, { status: 400 });
    }
  }

  const effectivePrice = hasExplicitVariants
    ? Math.min(...variants.filter(v => (v.is_active ?? 1) !== 0).map(v => v.price))
    : Number(price);

  if (comparePrice && comparePrice <= effectivePrice) return NextResponse.json({ error: "Harga coret harus lebih besar dari harga jual" }, { status: 400 });

  const catRow = await queryFirst("SELECT id FROM categories WHERE slug=?", resolveCategorySlug(categorySlug ?? "produktivitas-office")) as { id: number } | undefined;
  if (!catRow) return NextResponse.json({ error: "Kategori tidak dikenal. Buat atau pilih kategori yang tersedia." }, { status: 400 });
  const category_id = catRow.id;
  const imgArr = Array.isArray(images) ? images.slice(0,8) : [];
  // F10: strict allowlist — only /r2/*, first-party /brand/catalog/products/*, or known CDNs
  const urlOk = (u: string) => {
    if (u.startsWith("/r2/")) return true;
    if (/^\/brand\/catalog\/products\/[a-z0-9][a-z0-9._-]*\.(?:webp|png|jpe?g|avif|svg)$/i.test(u) && !u.includes("..")) return true;
    try {
      const url = new URL(u);
      return ["images.unsplash.com", "picsum.photos"].includes(url.hostname) && url.protocol === "https:";
    } catch { return false; }
  };
  if (imgArr.some(u => !urlOk(u))) return NextResponse.json({ error: "URL gambar tidak diizinkan — hanya /r2/* atau CDN resmi" }, { status: 400 });
  if (imageUrl && !urlOk(imageUrl)) return NextResponse.json({ error: "URL gambar utama tidak diizinkan" }, { status: 400 });
  const primary = imageUrl ?? imgArr[0] ?? null;
  try {
    // Request lama/agent yang tidak membawa urutan harus masuk akhir, bukan 0
    // (0 membuat produk baru meloncat ke puncak dan menabrak key existing).
    const currentMaxOrder = await queryFirst("SELECT MAX(sort_order) AS max_order FROM products") as { max_order?: number } | undefined;
    const effectiveSortOrder = sortOrder ?? Math.min(999999, Number(currentMaxOrder?.max_order ?? 0) + 10);
    const values = [
      category_id, name, slug, description ?? "", whatsappAlias || null, Number(effectivePrice),
      comparePrice ? Number(comparePrice) : null, primary, JSON.stringify(imgArr),
      badge ?? null, soldCount ? Number(soldCount) : 0,
      stock != null ? Number(stock) : -1, isActive === false ? 0 : 1,
       Number(effectiveSortOrder),
      requireEmail ? 1 : 0,
    ];
    // require_email sengaja kolom TERAKHIR: adaptor dev in-memory membaca
    // parameter INSERT ini berdasarkan posisi.
    const insertSql = `INSERT INTO products (
      category_id,name,slug,description,whatsapp_alias,price,compare_price,image_url,images,
      badge,sold_count,stock,is_active,sort_order,require_email
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
    const d1 = getD1();
    if (d1) {
      const statements = [
        d1.prepare(insertSql).bind(...values),
      ];

      if (hasExplicitVariants) {
        variants.forEach((v, idx) => {
          const autoSku = (v.sku?.trim() || `${slug.toUpperCase()}-${idx + 1}`).replace(/[^A-Z0-9-]/g, "");
          // min_qty milik admin (bukan WR-owned) — default 1 bila tak dikirim.
          // manual_cost milik admin (migrasi 0058) — default 0.
          const vMinQty = Math.max(1, Math.min(100, Number(v.min_qty ?? 1) || 1));
          const vManualCost = Math.max(0, Math.floor(Number(v.manual_cost ?? 0) || 0));
          statements.push(
            d1.prepare(
              `INSERT INTO product_variants (
                 product_id, sku, label, duration_value, duration_unit, duration_label,
                 warranty_type, warranty_value, warranty_unit, warranty_label,
                 price, compare_price, stock, min_qty, manual_cost, fulfillment_mode, is_active, sort_order
               )
               SELECT p.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               FROM products p WHERE p.slug=?`
            ).bind(
              autoSku,
              v.label.trim(),
              v.duration_value ?? null,
              v.duration_unit || null,
              v.duration_label?.trim() || null,
              v.warranty_type || "none",
              v.warranty_value ?? null,
              v.warranty_unit || null,
              v.warranty_label?.trim() || null,
              Number(v.price),
              v.comparePrice ? Number(v.comparePrice) : null,
              v.stock != null ? Number(v.stock) : -1,
              vMinQty,
              vManualCost,
              v.fulfillment_mode || "manual",
              v.is_active ?? 1,
              v.sort_order ?? idx,
              slug
            )
          );
          const copyWrite = manualCopyUpdate(slug, autoSku, v, true);
          if (copyWrite) statements.push(d1.prepare(copyWrite.sql).bind(...copyWrite.params));
        });
      } else {
        statements.push(
          d1.prepare(
            `INSERT INTO product_variants (
               product_id, sku, label, price, compare_price, stock,
               fulfillment_mode, is_active, sort_order
             )
             SELECT p.id, 'DEFAULT-' || p.id, 'Default', p.price, p.compare_price,
                    p.stock, 'manual', p.is_active, 0
             FROM products p WHERE p.slug=?`,
          ).bind(slug),
        );
      }

      const results = await d1.batch(statements);
      const { bumpCatalogRevision } = await import("@/lib/catalog-cache");
      await bumpCatalogRevision("market", d1);
      return NextResponse.json({ id: results[0]?.meta?.last_row_id });
    }

    const res = await execRun(insertSql, ...values);
    const newId = res.lastInsertRowid;
    if (hasExplicitVariants) {
      for (let idx = 0; idx < variants.length; idx++) {
        const v = variants[idx];
        const autoSku = (v.sku?.trim() || `${slug.toUpperCase()}-${idx + 1}`).replace(/[^A-Z0-9-]/g, "");
        const vMinQty = Math.max(1, Math.min(100, Number(v.min_qty ?? 1) || 1));
        const vManualCost = Math.max(0, Math.floor(Number(v.manual_cost ?? 0) || 0));
        await execRun(
          `INSERT INTO product_variants (
             product_id, sku, label, duration_value, duration_unit, duration_label,
             warranty_type, warranty_value, warranty_unit, warranty_label,
             price, compare_price, stock, min_qty, manual_cost, fulfillment_mode, is_active, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId,
          autoSku,
          v.label.trim(),
          v.duration_value ?? null,
          v.duration_unit || null,
          v.duration_label?.trim() || null,
          v.warranty_type || "none",
          v.warranty_value ?? null,
          v.warranty_unit || null,
          v.warranty_label?.trim() || null,
          Number(v.price),
          v.comparePrice ? Number(v.comparePrice) : null,
          v.stock != null ? Number(v.stock) : -1,
          vMinQty,
          vManualCost,
          v.fulfillment_mode || "manual",
          v.is_active ?? 1,
          v.sort_order ?? idx
        );
      }
    } else {
      await execRun(
        `INSERT INTO product_variants (
           product_id, sku, label, price, compare_price, stock,
           fulfillment_mode, is_active, sort_order
         ) VALUES (?, ?, 'Default', ?, ?, ?, 'manual', ?, 0)`,
        newId,
        `DEFAULT-${newId}`,
        price,
        comparePrice ? Number(comparePrice) : null,
        stock != null ? Number(stock) : -1,
        isActive === false ? 0 : 1
      );
    }
    return NextResponse.json({ id: newId });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("UNIQUE")) return NextResponse.json({ error: "slug sudah dipakai" }, { status: 409 });
    console.error("500 src/app/api/products/route.ts :", msg);
    return NextResponse.json({ error: "Terjadi kesalahan pada server. Coba lagi." }, { status: 500 });
  }
}
