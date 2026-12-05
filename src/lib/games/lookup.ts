// src/lib/games/lookup.ts — lacak order Games via kode + kontak checkout.
// Pola lookup Pedia/Market: respons generik anti-oracle dan tanpa data
// modal/seller/kode cadangan.
import { NextResponse } from "next/server";
import { createDatabaseAccess, type DatabaseAccess } from "@/lib/db-access";
import {
  buyerOrderAccessMatches, createBuyerAccessSession, newOrderAccessFailure,
  orderAccessDenied, requiresOrderAccessCode,
} from "@/lib/order-access";
import { deriveNameFromEmail } from "@/lib/utils";
import { clientIp } from "@/lib/rateLimit";
import { contactAttemptLimited, recordContactFailure } from "@/lib/orders/contact-attempts";
import { gamesGameForBrand, gamesRegistryGame, gamesSlugify } from "./registry";
import { gamesBuyerStatus, isGamesManualRefundRequired } from "./status";
import { gamesVariantName } from "./display-name";

const QRIS_PROVIDERS = new Set(["dana", "gopay", "klikqris"]);

export type GamesOrderRow = Record<string, unknown>;
export type GamesItemRow = Record<string, unknown>;
export type GamesPaymentRow = Record<string, unknown>;

export async function loadGamesOrder(code: string): Promise<{
  db: ReturnType<typeof createDatabaseAccess>;
  order: GamesOrderRow;
  item: GamesItemRow;
  tx: GamesPaymentRow | null;
} | null> {
  const db = createDatabaseAccess();
  const order = await db.queryFirst(
    `SELECT * FROM orders WHERE code=? AND order_kind='games'`, code,
  ).catch(() => null);
  if (!order) return null;
  const item = await db.queryFirst(
    `SELECT i.*, p.product_name, p.game_brand, p.game_slug, p.sk_product_name,
            gm.display_name AS game_display_name, gm.publisher AS game_publisher
       FROM games_order_items i
       LEFT JOIN games_products p ON p.id=i.product_id
       LEFT JOIN games_meta gm ON gm.slug=p.game_slug
      WHERE i.order_code=?`, code,
  ).catch(() => null);
  if (!item) return null;
  const tx = await db.queryFirst(
    `SELECT provider,requested_amount,payable_amount,unique_code,qris_url,expires_at,status
       FROM payment_transactions WHERE order_code=? ORDER BY id DESC LIMIT 1`, code,
  ).catch(() => null);
  return { db, order, item, tx };
}

export function gamesQrisBlock(tx: GamesPaymentRow | null) {
  if (!tx || !QRIS_PROVIDERS.has(String(tx.provider ?? "dana"))) return null;
  return {
    payable_amount: tx.payable_amount,
    unique_code: tx.unique_code,
    image_url: tx.qris_url,
    expires_at: tx.expires_at,
    status: tx.status,
  };
}

/** Call only after the route's buyer proof, or immediately after its own claim. */
export async function gamesPaymentBlock(code: string, tx: GamesPaymentRow | null, db: DatabaseAccess) {
  if (tx?.provider !== "sekalipay_gateway" && tx?.provider !== "nowpayments" && tx?.provider !== "binance_pay") return null;
  const { buildSekalipayGatewayPaymentView, buildNowpaymentsPaymentView, buildBinancePayPaymentView } = await import("@/lib/payments/payment-view");
  if (tx?.provider === "sekalipay_gateway") return buildSekalipayGatewayPaymentView(code, db);
  if (tx?.provider === "nowpayments") return buildNowpaymentsPaymentView(code, db);
  if (tx?.provider === "binance_pay") return buildBinancePayPaymentView(code, db);
  return null;
}

export function maskedContact(order: GamesOrderRow) {
  const wa = String(order.customer_wa ?? "");
  const email = String(order.customer_email ?? "");
  return {
    customer_wa: wa.length >= 7 ? `${wa.slice(0, 5)}****${wa.slice(-4)}` : wa ? `${wa.slice(0, 3)}****` : "",
    customer_email: email.includes("@") ? email.replace(/(^.).+(@.*)/, (_, a, b) => `${a}***${b}`) : email ? "***" : null,
  };
}

/** Resolve metadata game untuk seluruh 48 game katalog (games_meta -> registry -> fallback SK/brand). */
export function resolveGamesOrderGame(item: GamesItemRow): { slug: string; name: string; publisher: string } | null {
  const rawSlug = String(item.game_slug ?? "").trim();
  const reg = (rawSlug ? gamesRegistryGame(rawSlug) : undefined) ?? gamesGameForBrand(item.game_brand);
  const slug = rawSlug || reg?.slug || (item.game_brand ? gamesSlugify(String(item.game_brand)) : "");
  const metaName = String(item.game_display_name ?? "").trim();
  const name = metaName || reg?.name || String(item.sk_product_name ?? item.game_brand ?? "").trim();
  const publisher = String(item.game_publisher ?? "").trim() || reg?.publisher || "";
  if (!slug && !name) return null;
  return { slug: slug || gamesSlugify(name), name: name || slug, publisher };
}

/** Baca total dana yang sudah dikembalikan ke Saldo AXVARA untuk pesanan Games lunas. */
export async function loadGamesWalletRefunded(
  db: DatabaseAccess,
  orderCode: string,
  orderStatus: unknown,
): Promise<number> {
  if (orderStatus !== "lunas") return 0;
  const row = await db
    .queryFirst(
      "SELECT COALESCE(SUM(amount), 0) AS amt FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0",
      orderCode,
    )
    .catch(() => null);
  return Math.max(0, Number(row?.amt ?? 0));
}

/** Lookup publik (POST /api/games/lookup). `request` wajib untuk bukti kontak. */
export async function lookupGamesOrder(code: string, contactRaw: string, request?: Request) {
  const loaded = await loadGamesOrder(code);
  if (!loaded) return orderAccessDenied();
  const { db, order, item, tx } = loaded;
  if (request) {
    const failure = await newOrderAccessFailure(request, order, contactRaw, { allowAdmin: false });
    if (failure) return failure;
  }
  if (!requiresOrderAccessCode(order)) {
    const ip = request ? clientIp(request) : "";
    if (request && await contactAttemptLimited(db, String(order.code), ip)) {
      return NextResponse.json(
        { error: "Terlalu banyak percobaan. Coba lagi setelah 15 menit." },
        { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": "900" } },
      );
    }
    if (!(await buyerOrderAccessMatches(contactRaw, order))) {
      if (request && await recordContactFailure(db, String(order.code), ip)) {
        return NextResponse.json(
          { error: "Terlalu banyak percobaan. Coba lagi setelah 15 menit." },
          { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": "900" } },
        );
      }
      return orderAccessDenied();
    }
  }
  const game = resolveGamesOrderGame(item);
  const gameSlug = game?.slug ?? "";
  const gameName = game?.name ?? "Game";
  const status = gamesBuyerStatus(order.status, item.status);
  const success = status === "success";
  const walletRefunded = await loadGamesWalletRefunded(db, String(order.code), order.status);
  const manualRefundRequired =
    walletRefunded >= Number(order.subtotal ?? 0) ? false : isGamesManualRefundRequired(order, item);
  const storedName = String(order.customer_name ?? "").trim();
  return NextResponse.json({
    buyer_access_session: await createBuyerAccessSession(order),
    order: {
      code: order.code,
      order_kind: "games",
      customer_name: storedName || deriveNameFromEmail(String(order.customer_email ?? "")),
      ...maskedContact(order),
      items: [{
        name: `${gameName || "Game"} · ${gamesVariantName(String(item.product_name ?? ""), { name: gameName, slug: gameSlug })}`.trim().slice(0, 200),
        price: Number(item.total),
        qty: Number(item.quantity) || 1,
      }],
      subtotal: order.subtotal,
      payment_method: order.payment_method,
      payment_account: order.payment_account ?? null,
      payment_status: order.payment_status ?? null,
      paid_at: order.paid_at != null ? String(order.paid_at) : null,
      status: order.status,
      games_status: status,
      manual_refund_required: manualRefundRequired,
      wallet_refunded_amount: walletRefunded,
      games_status_raw: item.status,
      game,
      customer_no: String(item.customer_no ?? ""),
      customer_nickname: item.customer_nickname != null ? String(item.customer_nickname) : null,
      quantity: Number(item.quantity) || 1,
      unit_price: Number(item.unit_price),
      total: Number(item.total),
      sn: success && item.sn != null ? String(item.sn) : null,
      supplier_message: null,
      created_at: order.created_at,
      expires_at: order.expires_at,
      locale: String(order.locale ?? "id"),
      qris: gamesQrisBlock(tx),
      payment: await gamesPaymentBlock(code, tx, db),
    },
  }, { headers: { "Cache-Control": "private, no-store" } });
}
