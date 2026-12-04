import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { queryAll, queryFirst } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { findMissingFulfillmentLines, recordManualHandoverDetailed } from "@/lib/fulfillment/deliver";
import { orderLineLabel } from "@/lib/fulfillment/delivery/buyer-email";
import { renderHandoverTemplate } from "@/lib/fulfillment/handover-template";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const handoverSchema = z.object({
  item_index: z.number().int().min(0).max(100),
  note: z.string().trim().max(500).optional().nullable(),
  // Isi yang dikirim ke pembeli (email/DM + halaman pesanan), terenkripsi.
  buyer_message: z.string().trim().max(4000).optional().nullable(),
});

// GET — daftar item fulfillment satu order beserta status handover.
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { code } = await params;
  // Pedia never uses Market handover: reject AXP safely before the AXV regex
  // (409, no manual flow touched). AXV behavior unchanged below.
  if (/^AXP-\d{8}-[A-Z0-9]{8}$/.test(String(code || "").trim().toUpperCase())) {
    return NextResponse.json({ error: "pedia_not_handover", message: "Pesanan Pedia tidak memakai serah terima manual. Tindak lanjut via Admin → Pedia → Pesanan." }, { status: 409 });
  }
  if (!code || !/^AXV-\d{8}-[A-Z0-9]{8}$/.test(code)) return NextResponse.json({ error: "Kode tidak valid" }, { status: 400 });
  const order = await queryFirst(
    "SELECT code, status, payment_status, fulfillment_status, sales_channel, order_kind, customer_name, customer_email, items FROM orders WHERE code=?", code,
  );
  if (!order) return NextResponse.json({ error: "Pesanan tidak ditemukan" }, { status: 404 });
  // Defense in depth: a Pedia row behind an AXV-shaped code still rejects.
  if (String(order.order_kind || "apps") === "pedia") {
    return NextResponse.json({ error: "pedia_not_handover", message: "Pesanan Pedia tidak memakai serah terima manual. Tindak lanjut via Admin → Pedia → Pesanan." }, { status: 409 });
  }
  if (String(order.order_kind || "apps") === "wallet_topup") {
    return NextResponse.json({ error: "wallet_topup_not_handover", message: "Top-up Wallet tidak memakai serah terima manual." }, { status: 409 });
  }
  const rows = await queryAll(
    `SELECT fi.item_index, fi.product_id, fi.variant_id, fi.qty, fi.fulfillment_mode, fi.status, fi.recipient_channel,
            fi.last_error, fi.updated_at, (fi.delivered_ciphertext IS NOT NULL) AS has_content, pv.handover_template
     FROM fulfillment_items fi LEFT JOIN product_variants pv ON pv.id=fi.variant_id
     WHERE fi.order_code=? ORDER BY fi.item_index ASC`, code,
  );
  // Template varian diisi di server (email/nama/kode sudah nyata) supaya
  // admin melihat teks final di dialog dan tinggal menyunting bila perlu.
  const items = rows.map((row) => {
    const label = orderLineLabel(order.items, Number(row.item_index));
    const { handover_template: template, ...rest } = row;
    return {
      ...rest,
      label,
      has_content: Number(row.has_content ?? 0) === 1,
      template_text: renderHandoverTemplate(String(template ?? ""), {
        email: String(order.customer_email ?? ""),
        name: String(order.customer_name ?? ""),
        code,
        product: label,
      }),
    };
  });
  return NextResponse.json({
    ok: true, code,
    order: {
      code: order.code, status: order.status, payment_status: order.payment_status,
      fulfillment_status: order.fulfillment_status, sales_channel: order.sales_channel,
      customer_email: order.customer_email ?? null,
    },
    items,
  });
}

// POST — catat penyerahan manual satu item (handover admin yang nyata).
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { code } = await params;
  // Pedia never uses Market handover: reject AXP safely before the AXV regex.
  if (/^AXP-\d{8}-[A-Z0-9]{8}$/.test(String(code || "").trim().toUpperCase())) {
    return NextResponse.json({ error: "pedia_not_handover", message: "Pesanan Pedia tidak memakai serah terima manual. Tindak lanjut via Admin → Pedia → Pesanan." }, { status: 409 });
  }
  if (!code || !/^AXV-\d{8}-[A-Z0-9]{8}$/.test(code)) return NextResponse.json({ error: "Kode tidak valid" }, { status: 400 });
  const bounded = await readJsonBody(req, 8_000);
  if (!bounded.ok) return bounded.response;
  const body = bounded.data;
  const parsed = handoverSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Validasi gagal" }, { status: 400 });

  const order = await queryFirst(
    "SELECT code, status, payment_status, order_kind FROM orders WHERE code=?", code,
  );
  if (!order) return NextResponse.json({ error: "Pesanan tidak ditemukan" }, { status: 404 });
  // Defense in depth: a Pedia row behind an AXV-shaped code still rejects.
  if (String(order.order_kind || "apps") === "pedia") {
    return NextResponse.json({ error: "pedia_not_handover", message: "Pesanan Pedia tidak memakai serah terima manual. Tindak lanjut via Admin → Pedia → Pesanan." }, { status: 409 });
  }
  if (String(order.order_kind || "apps") === "wallet_topup") {
    return NextResponse.json({ error: "wallet_topup_not_handover", message: "Top-up Wallet tidak memakai serah terima manual." }, { status: 409 });
  }
  if (String(order.status) !== "lunas" || String(order.payment_status) !== "paid") {
    return NextResponse.json(
      { error: "handover_requires_paid", message: "Serah terima hanya untuk pesanan lunas." },
      { status: 409 },
    );
  }
  const item = await queryFirst(
    "SELECT item_index, status FROM fulfillment_items WHERE order_code=? AND item_index=?",
    code, parsed.data.item_index,
  );
  if (!item) return NextResponse.json({ error: "Item tidak ditemukan pada pesanan ini" }, { status: 404 });

  let result: Awaited<ReturnType<typeof recordManualHandoverDetailed>>;
  try {
    result = await recordManualHandoverDetailed(
      code, parsed.data.item_index, admin.email, parsed.data.note ?? null, undefined,
      { buyerMessage: parsed.data.buyer_message ?? null },
    );
  } catch {
    // An item row alone cannot prove that audit, inventory and aggregates committed.
    return NextResponse.json({ error: "Gagal memulihkan serah terima. Muat ulang dan coba lagi." }, { status: 500 });
  }

  if (!result.ok) {
    // RR3-02: manifest belum lengkap — laporkan kondisi belum selesai
    // dengan jelas (409), bukan 200 seolah tuntas. Item yang diserahkan
    // tetap tercatat; admin diminta memulihkan baris yang hilang lalu
    // menyerahkan sisanya.
    if (result.reason === "incomplete_manifest") {
      const missing = await findMissingFulfillmentLines(code).catch(() => [] as number[]);
      return NextResponse.json(
        {
          error: "handover_incomplete",
          message: `Rincian atau jumlah barang belum cocok (baris: ${missing.join(", ") || "?"}). Penyerahan yang sudah tercatat tetap disimpan; periksa kekurangan sebelum menyelesaikan pesanan.`,
          missing_item_indexes: missing,
        },
        { status: 409 },
      );
    }
    // RR4-03: item sudah delivered tetapi agregat/audit belum konsisten
    // (fault masih aktif). 409 + status bisnis kini — UI memanggil ulang
    // sebagai pemulihan setelah storage sehat.
    if (result.reason === "reconcile_failed") {
      const freshOrder = await queryFirst(
        "SELECT fulfillment_status FROM orders WHERE code=?", code,
      ).catch(() => null);
      const freshItem = await queryFirst(
        "SELECT status FROM fulfillment_items WHERE order_code=? AND item_index=?",
        code, parsed.data.item_index,
      ).catch(() => null);
      return NextResponse.json(
        {
          error: "handover_recovery_pending",
          message: "Item sudah tercatat diserahkan, tetapi status pesanan belum konsisten (penulisan lanjutan gagal). Ulangi setelah penyimpanan pulih — tidak ada pengiriman ganda.",
          item_status: String(freshItem?.status ?? "delivered"),
          fulfillment_status: String(freshOrder?.fulfillment_status ?? ""),
        },
        { status: 409 },
      );
    }
    if (result.reason === "storage_error") {
      return NextResponse.json({ error: "Gagal mencatat serah terima." }, { status: 500 });
    }
    if (result.reason === "not_paid") {
      return NextResponse.json(
        { error: "handover_requires_paid", message: "Serah terima hanya untuk pesanan lunas." },
        { status: 409 },
      );
    }
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Item tidak ditemukan pada pesanan ini" }, { status: 404 });
    }
    return NextResponse.json(
      { error: "handover_rejected", message: "Item tidak dalam status menunggu serah terima." },
      { status: 409 },
    );
  }
  const freshOrder = await queryFirst(
    "SELECT code, status, payment_status, fulfillment_status FROM orders WHERE code=?", code,
  );
  const freshItem = await queryFirst(
    "SELECT item_index, status FROM fulfillment_items WHERE order_code=? AND item_index=?",
    code, parsed.data.item_index,
  );
  // Kabari pembeli (2026-09-23). Sebelumnya serah terima manual menandai item
  // `delivered` tanpa satu pun pesan, padahal pesan lunas Telegram sudah
  // berjanji "Produk akan dikirim admin melalui DM Telegram pribadi ini" —
  // pembeli menunggu selamanya. Hanya saat seluruh item tuntas, agar order
  // multi-item tidak mengirim kabar "selesai" sebelum waktunya.
  // `buyer_notified` dilaporkan ke admin (audit ronde 4, T-M5): dulu hasilnya
  // dibuang sehingga admin mengira pembeli sudah dikabari padahal belum.
  let buyerNotified: boolean | null = null;
  if (result.complete) {
    const { notifyBuyerHandover } = await import("@/lib/notify-buyer");
    buyerNotified = await notifyBuyerHandover(code).catch(() => false);
  }
  // Idempoten: klik dua kali mengembalikan hasil yang sama tanpa efek ganda.
  return NextResponse.json({
    ok: true, complete: result.complete, code, item_index: parsed.data.item_index,
    item_status: String(freshItem?.status ?? "delivered"),
    fulfillment_status: String(freshOrder?.fulfillment_status ?? ""),
    buyer_notified: buyerNotified,
  });
}
