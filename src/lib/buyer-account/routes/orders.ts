import type { NextRequest } from "next/server";
import { guardBuyerAccountApi, jsonNoStore, requireClerkBuyerId } from "@/lib/buyer-account/http";
import { GAMES_ORDER_LABEL_SQL } from "@/lib/games/order-display";
import { deriveOrderAccessCode, isBuyerPinOrder } from "@/lib/order-access";
import { computeAccountOrderPediaMeta, type AccountOrderPediaMeta } from "@/lib/pedia/refill-policy";

export const runtime = "edge";
export const dynamic = "force-dynamic";

export type { AccountOrderPediaMeta };

export type AccountOrderItem = {
  code: string;
  orderKind: "apps" | "games" | "pedia";
  title: string;
  itemCount: number;
  subtotal: number;
  paymentMethod: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  salesChannel: string;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string | null;
  trackingUrl: string;
  accessPin?: string | null;
  refundedAmount?: number;
  pedia?: AccountOrderPediaMeta;
};

function parseOrderTitle(row: Record<string, unknown>): { title: string; itemCount: number } {
  const kind = String(row.order_kind || "apps");
  if (kind === "games" && row.games_label) {
    return { title: String(row.games_label), itemCount: 1 };
  }
  if (kind === "pedia" && row.pedia_label) {
    return { title: String(row.pedia_label), itemCount: 1 };
  }
  try {
    const parsed = JSON.parse(String(row.items || "[]")) as Array<{ name?: string; qty?: number }>;
    if (Array.isArray(parsed) && parsed.length > 0) {
      const first = String(parsed[0]?.name || "Pesanan AXVARA");
      const totalQty = parsed.reduce((sum, it) => sum + Math.max(1, Number(it.qty || 1)), 0);
      return {
        title: parsed.length > 1 ? `${first} (+${parsed.length - 1})` : first,
        itemCount: totalQty,
      };
    }
  } catch { /* fallback below */ }
  return { title: "Pesanan AXVARA", itemCount: 1 };
}

function trackingUrlFor(kind: string, code: string): string {
  const enc = encodeURIComponent(code);
  if (kind === "games") return `/games/lacak?code=${enc}`;
  if (kind === "pedia") return `/pedia/pesanan/${enc}`;
  return `/lacak-pesanan?code=${enc}`;
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  if (!auth.db.d1) {
    return jsonNoStore({
      ok: true,
      orders: [] as AccountOrderItem[],
      summary: { totalOrders: 0, activeOrders: 0, paidOrders: 0, totalSpend: 0, dailySpend: [] },
    });
  }

  const sp = req.nextUrl.searchParams;
  const kindFilter = sp.get("kind")?.trim().toLowerCase() || "";
  const statusFilter = sp.get("status")?.trim().toLowerCase() || "";
  const q = sp.get("q")?.trim().toLowerCase().slice(0, 80) || "";
  const limit = Math.min(Math.max(1, Number(sp.get("limit") || 25) || 25), 100);
  const offset = Math.max(0, Number(sp.get("offset") || 0) || 0);

  const walletLink = await auth.db.queryFirst(
    `SELECT wa.telegram_user_id
     FROM wallet_accounts wa
     JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
     WHERE wa.buyer_id = ? AND wa.telegram_user_id IS NOT NULL`,
    auth.userId,
  );
  const linkedTgId = walletLink?.telegram_user_id ? String(walletLink.telegram_user_id) : null;

  const ownerWhere = linkedTgId
    ? `(o.buyer_user_id=? OR (o.sales_channel='telegram' AND o.telegram_user_id=?))`
    : `o.buyer_user_id=?`;
  const ownerParams: unknown[] = linkedTgId ? [auth.userId, linkedTgId] : [auth.userId];

  const conditions = [ownerWhere, `COALESCE(o.order_kind,'apps')!='wallet_topup'`];
  const params: unknown[] = [...ownerParams];

  if (["apps", "games", "pedia"].includes(kindFilter)) {
    conditions.push("COALESCE(o.order_kind,'apps')=?");
    params.push(kindFilter);
  }
  if (statusFilter === "pending") {
    conditions.push("o.status='pending'");
  } else if (statusFilter === "paid") {
    conditions.push("o.status='lunas'");
  } else if (statusFilter === "failed") {
    conditions.push("o.status IN ('kadaluarsa','dibatalkan')");
  }
  if (q) {
    conditions.push(`INSTR(LOWER(o.code || ' ' || COALESCE(o.items,'') || ' ' || COALESCE(gm.name,'') || ' ' || COALESCE(pp.name,'')), ?) > 0`);
    params.push(q);
  }

  const whereSql = conditions.join(" AND ");
  const [rows, aggRow, dailyRows] = await Promise.all([
    auth.db.queryAll(
      `SELECT o.code, o.order_kind, o.items, o.subtotal, o.payment_method, o.status,
              o.payment_status, o.fulfillment_status, o.sales_channel, o.created_at, o.paid_at, o.expires_at,
              o.buyer_access_version, o.buyer_access_format,
              CASE WHEN o.order_kind='games' AND gi.order_code IS NOT NULL THEN (${GAMES_ORDER_LABEL_SQL}) ELSE NULL END AS games_label,
              CASE WHEN o.order_kind='pedia' AND pi.order_code IS NOT NULL THEN COALESCE(pp.name,'Pesanan Pedia') ELSE NULL END AS pedia_label,
              pi.status AS pedia_item_status,
              pi.quantity AS pedia_qty,
              pi.remains AS pedia_remains,
              pi.supplier_order_id AS pedia_sid,
              pi.refill_status AS pedia_refill_status,
              pi.refill_last_at AS pedia_refill_last_at,
              pi.completed_at AS pedia_completed_at,
              pi.created_at AS pedia_created_at,
              pi.snapshot_json AS pedia_snapshot_json,
              pi.cancel_status AS pedia_cancel_status,
              pt.refill_days AS pedia_refill_days,
              COALESCE(ps.api_refill, 0) AS pedia_api_refill,
              COALESCE(ps.api_cancel, 0) AS pedia_api_cancel,
              COALESCE((SELECT SUM(wl.amount) FROM wallet_ledger wl WHERE wl.reason='refund' AND wl.reference=o.code AND wl.amount>0), 0) AS wallet_refunded
       FROM orders o
       LEFT JOIN games_order_items gi ON gi.order_code=o.code AND o.order_kind='games'
       LEFT JOIN games_products gp ON gp.id=gi.product_id
       LEFT JOIN games_meta gm ON gm.slug=gp.game_slug
       LEFT JOIN pedia_order_items pi ON pi.order_code=o.code AND o.order_kind='pedia'
       LEFT JOIN pedia_products pp ON pp.id=pi.product_id
       LEFT JOIN pedia_tiers pt ON pt.id=pi.tier_id
       LEFT JOIN pedia_supplier_services ps ON ps.supplier=pi.supplier AND ps.service_id=pi.supplier_service_id
       WHERE ${whereSql}
       ORDER BY o.created_at DESC, o.code DESC
       LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    auth.db.queryFirst(
      `SELECT COUNT(*) AS total_orders,
              SUM(CASE WHEN o.status='pending' THEN 1 ELSE 0 END) AS active_orders,
              SUM(CASE WHEN o.status='lunas' THEN 1 ELSE 0 END) AS paid_orders,
              COALESCE(SUM(CASE WHEN o.status='lunas' THEN o.subtotal ELSE 0 END), 0) AS total_spend
       FROM orders o
       WHERE ${ownerWhere} AND COALESCE(o.order_kind,'apps')!='wallet_topup'`,
      ...ownerParams,
    ),
    auth.db.queryAll(
      `SELECT date(datetime(COALESCE(o.paid_at, o.created_at), '+7 hours')) AS day,
              COALESCE(SUM(o.subtotal), 0) AS amount,
              COUNT(*) AS count
       FROM orders o
       WHERE ${ownerWhere}
         AND COALESCE(o.order_kind,'apps')!='wallet_topup'
         AND o.status='lunas'
         AND julianday(COALESCE(o.paid_at, o.created_at)) >= julianday('now', '-30 days')
       GROUP BY day
       ORDER BY day ASC`,
      ...ownerParams,
    ),
  ]);

  const orders: AccountOrderItem[] = await Promise.all(
    rows.map(async (row) => {
      const kind = (["games", "pedia"].includes(String(row.order_kind)) ? String(row.order_kind) : "apps") as "apps" | "games" | "pedia";
      const { title, itemCount } = parseOrderTitle(row);
      const code = String(row.code);
      const status = String(row.status ?? "pending");
      const paymentStatus = String(row.payment_status ?? "unpaid");
      const refundedAmount = Math.max(0, Number(row.wallet_refunded ?? 0));
      const pedia = kind === "pedia" ? computeAccountOrderPediaMeta(row) : undefined;
      let accessPin: string | null = null;
      if (
        kind === "apps" &&
        status === "lunas" &&
        paymentStatus === "paid" &&
        isBuyerPinOrder(row) &&
        Number(row.buyer_access_version ?? 0) >= 1
      ) {
        try {
          accessPin = (await deriveOrderAccessCode(row)) || null;
        } catch {
          accessPin = null;
        }
      }
      return {
        code,
        orderKind: kind,
        title,
        itemCount,
        subtotal: Number(row.subtotal ?? 0),
        paymentMethod: String(row.payment_method ?? ""),
        status,
        paymentStatus,
        fulfillmentStatus: String(row.fulfillment_status ?? "not_required"),
        salesChannel: String(row.sales_channel ?? "web"),
        createdAt: String(row.created_at ?? ""),
        paidAt: row.paid_at == null ? null : String(row.paid_at),
        expiresAt: row.expires_at == null ? null : String(row.expires_at),
        trackingUrl: trackingUrlFor(kind, code),
        accessPin,
        ...(refundedAmount > 0 ? { refundedAmount } : {}),
        ...(pedia ? { pedia } : {}),
      };
    }),
  );

  return jsonNoStore({
    ok: true,
    orders,
    summary: {
      totalOrders: Number(aggRow?.total_orders ?? 0),
      activeOrders: Number(aggRow?.active_orders ?? 0),
      paidOrders: Number(aggRow?.paid_orders ?? 0),
      totalSpend: Number(aggRow?.total_spend ?? 0),
      dailySpend: dailyRows.map((d) => ({
        day: String(d.day ?? ""),
        amount: Number(d.amount ?? 0),
        count: Number(d.count ?? 0),
      })),
    },
  });
}
