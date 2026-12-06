import type { NextRequest } from "next/server";
import { z } from "zod";
import type { DatabaseAccess } from "@/lib/db-access";
import { OrderTransitionError, transitionPendingOrder } from "@/lib/db";
import { readJsonBody } from "@/lib/http-body";
import { deriveOrderAccessCode, isBuyerPinOrder } from "@/lib/order-access";
import { withoutPrivateBuyerData } from "@/lib/buyer-fields";
import {
  buyerRequestLocale,
  guardBuyerAccountApi,
  jsonNoStore,
  pickBuyerCopy,
  requireActiveClerkBuyerId,
  requireClerkBuyerId,
} from "@/lib/buyer-account/http";
import { normalizeLocale, type Locale } from "@/lib/i18n/locale";
import type { VariantCopy } from "@/lib/product-copy/format";
import { maskBuyerContact } from "@/lib/orders/detail-view";
import { EMPTY_STATUS_FLAGS, maybeRefreshStatusFlags, readStatusFlags } from "@/lib/orders/status-flags";
import { resolveCredentialTermsByItem } from "@/lib/orders/credential-terms";
import { readAutomaticProgress } from "@/lib/warung-rebahan/progress";
import { decryptAccountDetails, normalizeAccountDetailsForDisplay } from "@/lib/warung-rebahan/deliver";
import { readDeliveredSnapshots } from "@/lib/fulfillment/delivery/buyer-email";
import { expandDeliveryLines } from "@/lib/fulfillment/units";
import { GAMES_ORDER_LABEL_SQL } from "@/lib/games/order-display";
import { gamesVariantName } from "@/lib/games/display-name";
import { resolveGamesOrderGame } from "@/lib/games/lookup";
import { gamesBuyerStatus, isGamesManualRefundRequired } from "@/lib/games/status";
import { expireGamesCheckouts } from "@/lib/games/expire";
import { computeAccountOrderPediaMeta } from "@/lib/pedia/refill-policy";
import { readPediaServiceCopy } from "@/lib/pedia/service-copy";
import { whiteLabel } from "@/lib/pedia/terms";
import { executePediaOrderCancel } from "@/lib/pedia/cancel-action";
import {
  buildBinancePayPaymentView,
  buildNowpaymentsPaymentView,
  buildSekalipayGatewayPaymentView,
  cancelGuardForBinancePayRow,
  cancelGuardForNowpaymentsRow,
  claimSekalipayGatewayPoll,
} from "@/lib/payments/payment-view";
import { confirmGatewayFee } from "@/lib/payments/sekalipay-gateway";
import { verifyBinancePayByOrderId } from "@/lib/payments/binance-pay";
import type {
  AccountOrderCredential,
  AccountOrderDetail,
  AccountOrderGamesDetail,
  AccountOrderLineItem,
  AccountOrderPediaDetail,
  AccountOrderQris,
  RealOrderKind,
} from "@/lib/console/orders";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const ORDER_CODE_RE = /^AX[VGP]-\d{8}-[A-Z0-9]{8}$/;
const QRIS_PROVIDERS = new Set(["dana", "gopay", "klikqris"]);

async function isOrderOwnedByBuyer(
  db: DatabaseAccess,
  order: Record<string, unknown>,
  buyerId: string,
): Promise<boolean> {
  if (String(order.order_kind || "apps") === "wallet_topup") return false;
  if (String(order.buyer_user_id ?? "") === buyerId) return true;
  if (String(order.sales_channel ?? "") === "telegram" && order.telegram_user_id) {
    const link = await db
      .queryFirst(
        `SELECT 1 FROM wallet_accounts wa
           JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
          WHERE wa.buyer_id = ? AND wa.telegram_user_id = ?
          LIMIT 1`,
        buyerId,
        String(order.telegram_user_id),
      )
      .catch(() => null);
    if (link) return true;
  }
  return false;
}

function parseLineItems(raw: unknown): AccountOrderLineItem[] {
  try {
    const parsed = JSON.parse(String(raw || "[]"));
    if (!Array.isArray(parsed)) return [];
    const safe = withoutPrivateBuyerData(parsed) as Array<Record<string, unknown>>;
    return safe
      .filter((it) => it && typeof it === "object")
      .map((it) => ({
        name: String(it.name || "Produk AXVARA"),
        qty: Math.max(1, Number(it.qty || 1) || 1),
        price: Math.max(0, Number(it.price || 0) || 0),
      }));
  } catch {
    return [];
  }
}

function canCancelPendingOrder(
  order: Record<string, unknown>,
  tx: Record<string, unknown> | null,
): boolean {
  if (String(order.status ?? "") !== "pending") return false;
  if (!tx) return true;
  const provider = String(tx.provider ?? "");
  if (provider === "nowpayments") {
    return !cancelGuardForNowpaymentsRow({
      provider: tx.provider,
      provider_status_text: tx.provider_status_text,
      actually_paid_text: tx.actually_paid_text,
      pay_amount_text: tx.pay_amount_text,
      last_error: tx.last_error,
    }).cancelBlocked;
  }
  if (provider === "binance_pay") {
    return !cancelGuardForBinancePayRow({
      provider: tx.provider,
      provider_payment_id: tx.provider_payment_id,
      last_error: tx.last_error,
      paid_at: tx.paid_at,
    }).cancelBlocked;
  }
  if (provider === "sekalipay_gateway") {
    if (
      tx.last_error ||
      tx.paid_at ||
      ["paid", "completed"].includes(String(tx.provider_status_text ?? "").toLowerCase())
    ) {
      return false;
    }
  }
  return true;
}

async function readOwnerCredentials(
  code: string,
  db: DatabaseAccess,
  locale: Locale,
): Promise<AccountOrderCredential[]> {
  const rows = await db
    .queryAll(
      `SELECT l.wr_account_details, l.wr_account_iv, l.completed_at
       FROM wr_order_links l JOIN orders o ON o.code=l.order_code
       WHERE l.order_code=? AND l.status='completed'
         AND l.wr_account_details IS NOT NULL
         AND o.status='lunas' AND o.payment_status='paid'`,
      code,
    )
    .catch(() => []);

  const out: Array<AccountOrderCredential & { itemIndex?: number }> = [];
  for (const row of rows) {
    try {
      const stored = await decryptAccountDetails(String(row.wr_account_details), String(row.wr_account_iv));
      out.push({
        details: normalizeAccountDetailsForDisplay(stored),
        completedAt: row.completed_at ? String(row.completed_at) : null,
      });
    } catch {
      /* skip corrupt row */
    }
  }
  for (const snapshot of await readDeliveredSnapshots(code, db).catch(() => [])) {
    out.push({
      label: snapshot.label,
      details: snapshot.details,
      completedAt: snapshot.completed_at,
      itemIndex: snapshot.itemIndex,
    });
  }
  if (!out.length) return [];

  const byIndex = await resolveCredentialTermsByItem(code, db, locale).catch(() => new Map<number, VariantCopy>());
  return out.map((entry, position) => ({
    ...(entry.label ? { label: entry.label } : {}),
    details: entry.details,
    completedAt: entry.completedAt,
    terms: byIndex.get(entry.itemIndex ?? position) ?? null,
  }));
}

async function reconcilePendingPayment(
  code: string,
  order: Record<string, unknown>,
  tx: Record<string, unknown> | null,
  db: DatabaseAccess,
  wake: boolean,
): Promise<void> {
  if (String(order.status ?? "") !== "pending" || !tx) return;
  const provider = String(tx.provider ?? "");
  const txStatus = String(tx.status ?? "");

  if (wake && provider === "gopay" && txStatus === "pending") {
    const claimed = db.d1
      ? await db
          .execRun(
            `UPDATE payment_transactions SET last_checked_at=datetime('now')
              WHERE order_code=? AND provider='gopay' AND status='pending'
                AND (last_checked_at IS NULL OR julianday(last_checked_at)<=julianday('now','-10 seconds'))`,
            code,
          )
          .catch(() => ({ changes: 0 }))
      : { changes: 1 };
    if (Number(claimed.changes) === 1) {
      const { scheduleGopayWake } = await import("@/lib/payments/gopay-wake");
      await scheduleGopayWake("web_check").catch(() => false);
    }
    return;
  }

  if (provider === "klikqris" && ["pending", "initializing"].includes(txStatus)) {
    try {
      const { claimKlikQrisPollReconcile, createKlikQrisInvoice, reconcileKlikQrisPayment } = await import(
        "@/lib/payments/klikqris"
      );
      let claimed = false;
      if (txStatus === "pending") {
        claimed = await claimKlikQrisPollReconcile(code);
      } else if (wake && db.d1) {
        const res = await db
          .execRun(
            `UPDATE payment_transactions SET last_checked_at=datetime('now')
              WHERE order_code=? AND provider='klikqris' AND status='initializing'
                AND (last_checked_at IS NULL OR julianday(last_checked_at)<=julianday('now','-10 seconds'))`,
            code,
          )
          .catch(() => ({ changes: 0 }));
        claimed = Number(res.changes) === 1;
      }
      if (claimed) {
        if (txStatus === "initializing") await createKlikQrisInvoice(code, Number(tx.requested_amount));
        else await reconcileKlikQrisPayment(code);
      }
    } catch {
      /* keep saved view */
    }
    return;
  }

  if (provider === "nowpayments" && ["pending", "initializing"].includes(txStatus)) {
    try {
      const { claimNowpaymentsPollReconcile, reconcileNowpaymentsPayment } = await import("@/lib/payments/nowpayments");
      if (await claimNowpaymentsPollReconcile(code)) {
        await reconcileNowpaymentsPayment(code).catch(() => null);
      }
    } catch {
      /* keep saved view */
    }
    return;
  }

  if (provider === "binance_pay" && txStatus === "pending") {
    try {
      const { claimBinancePayPollReconcile, reconcileBinancePayOrder } = await import("@/lib/payments/binance-pay");
      if (await claimBinancePayPollReconcile(code)) {
        await reconcileBinancePayOrder(code).catch(() => null);
      }
    } catch {
      /* keep saved view */
    }
    return;
  }

  if (provider === "sekalipay_gateway" && ["pending", "initializing"].includes(txStatus)) {
    try {
      if (await claimSekalipayGatewayPoll(code, false, db)) {
        const { reconcileSekalipayGatewayPayment } = await import("@/lib/payments/sekalipay-gateway");
        await reconcileSekalipayGatewayPayment(code, db).catch(() => null);
      }
    } catch {
      /* keep saved view */
    }
  }
}

async function buildAccountOrderDetail(
  code: string,
  buyerId: string,
  db: DatabaseAccess,
  wake: boolean,
): Promise<AccountOrderDetail | null> {
  let order = await db
    .queryFirst(`SELECT * FROM orders WHERE code=?`, code)
    .catch(() => null);
  if (!order) return null;
  if (!(await isOrderOwnedByBuyer(db, order, buyerId))) return null;

  let tx = await db
    .queryFirst(
      `SELECT provider, requested_amount, payable_amount, unique_code, qris_url, expires_at,
              status, last_error, provider_payment_id, provider_status_text, actually_paid_text,
              pay_amount_text, paid_at
         FROM payment_transactions WHERE order_code=? ORDER BY id DESC LIMIT 1`,
      code,
    )
    .catch(() => null);

  if (String(order.status ?? "") === "pending" && tx) {
    await reconcilePendingPayment(code, order, tx, db, wake);
    const refreshedOrder = await db.queryFirst(`SELECT * FROM orders WHERE code=?`, code).catch(() => null);
    if (refreshedOrder) order = refreshedOrder;
    const refreshedTx = await db
      .queryFirst(
        `SELECT provider, requested_amount, payable_amount, unique_code, qris_url, expires_at,
                status, last_error, provider_payment_id, provider_status_text, actually_paid_text,
                pay_amount_text, paid_at
           FROM payment_transactions WHERE order_code=? ORDER BY id DESC LIMIT 1`,
        code,
      )
      .catch(() => null);
    if (refreshedTx) tx = refreshedTx;
  }

  const orderKind: RealOrderKind = ["games", "pedia"].includes(String(order.order_kind))
    ? (String(order.order_kind) as RealOrderKind)
    : "apps";
  const orderLocale = normalizeLocale(order.locale);
  const { waMasked, emailMasked } = maskBuyerContact(order);

  const refundRow = await db
    .queryFirst(
      `SELECT COALESCE(SUM(amount), 0) AS amt FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0`,
      code,
    )
    .catch(() => null);
  const refundedAmount = Math.max(0, Number(refundRow?.amt ?? 0));

  const provider = tx?.provider ? String(tx.provider) : null;
  let qris: AccountOrderQris | null = null;
  if (tx && QRIS_PROVIDERS.has(provider ?? "") && tx.qris_url) {
    qris = {
      payableAmount: tx.payable_amount != null ? Number(tx.payable_amount) : null,
      uniqueCode: tx.unique_code != null ? Number(tx.unique_code) : null,
      imageUrl: String(tx.qris_url),
      expiresAt: tx.expires_at != null ? String(tx.expires_at) : null,
      status: tx.status != null ? String(tx.status) : null,
    };
  }

  let payment: Record<string, unknown> | null = null;
  if (provider === "sekalipay_gateway") {
    payment = (await buildSekalipayGatewayPaymentView(code, db).catch(() => null)) as Record<string, unknown> | null;
  } else if (provider === "nowpayments") {
    payment = (await buildNowpaymentsPaymentView(code, db).catch(() => null)) as Record<string, unknown> | null;
  } else if (provider === "binance_pay") {
    payment = (await buildBinancePayPaymentView(code, db).catch(() => null)) as Record<string, unknown> | null;
  }

  let items = parseLineItems(order.items);
  let title = items.length > 1 ? `${items[0].name} (+${items.length - 1})` : items[0]?.name || "Pesanan AXVARA";
  let itemCount = items.reduce((sum, it) => sum + it.qty, 0) || 1;
  let fulfillmentStatus = String(order.fulfillment_status ?? "not_required");

  let delivery: AccountOrderDetail["delivery"];
  let credentials: AccountOrderCredential[] | undefined;
  let games: AccountOrderGamesDetail | undefined;
  let pedia: AccountOrderPediaDetail | undefined;

  if (orderKind === "apps") {
    let flags = { ...EMPTY_STATUS_FLAGS };
    if (String(order.status) === "lunas") {
      flags = await readStatusFlags(code, order, { queryFirst: (q, ...p) => db.queryFirst(q, ...p) });
      try {
        const { maybeRefreshSupplierOrder } = await import("@/lib/orders/supplier-refresh");
        await maybeRefreshStatusFlags(code, order, flags, {
          createAccess: () => db,
          maybeRefresh: (orderCode, refreshDb) => maybeRefreshSupplierOrder(orderCode, refreshDb),
        });
      } catch {
        /* best-effort refresh */
      }
      if (flags.fulfillmentStatus != null) {
        fulfillmentStatus = String(flags.fulfillmentStatus);
      }

      let uniqueUnitsProgress: { ready: number; total: number } | undefined;
      const units = expandDeliveryLines(order.items).filter((line) => line.unique_units === true);
      if (units.length > 1) {
        const progress = await db
          .queryFirst(
            `SELECT COUNT(*) AS n FROM fulfillment_items
              WHERE order_code=? AND fulfillment_mode='unique' AND status='delivered' AND delivered_ciphertext IS NOT NULL`,
            code,
          )
          .catch(() => null);
        uniqueUnitsProgress = { ready: Math.min(units.length, Number(progress?.n || 0)), total: units.length };
      }

      const automaticProgress = flags.hasAutomaticProgress
        ? await readAutomaticProgress(code, { queryAll: (q, ...p) => db.queryAll(q, ...p) }).catch(() => [])
        : [];

      delivery = {
        credentialsReady: flags.credentialsReady,
        queuedDelivery: flags.queuedDelivery,
        instantDelivery: flags.instantDelivery,
        supplierOwned: flags.supplierOwned,
        supplierRunning: flags.supplierRunning,
        ...(uniqueUnitsProgress ? { uniqueUnitsProgress } : {}),
        automaticProgress,
      };

      if (String(order.payment_status) === "paid") {
        credentials = await readOwnerCredentials(code, db, orderLocale);
        if (credentials.length > 0 && !delivery.credentialsReady) {
          delivery.credentialsReady = true;
        }
      }
    }
  } else if (orderKind === "games") {
    const item = await db
      .queryFirst(
        `SELECT gi.*, gp.product_name, gp.game_brand, gp.game_slug, gp.sk_product_name,
                gm.display_name AS game_display_name, gm.publisher AS game_publisher,
                (${GAMES_ORDER_LABEL_SQL}) AS games_label
           FROM games_order_items gi
           LEFT JOIN games_products gp ON gp.id=gi.product_id
           LEFT JOIN games_meta gm ON gm.slug=gp.game_slug
          WHERE gi.order_code=?`,
        code,
      )
      .catch(() => null);
    if (item) {
      const game = resolveGamesOrderGame(item);
      const gameName = game?.name ?? "Game";
      const gameSlug = game?.slug ?? "";
      const productName = gamesVariantName(String(item.product_name ?? ""), {
        name: gameName,
        slug: gameSlug,
      }).slice(0, 200);
      const gamesStatus = gamesBuyerStatus(order.status, item.status);
      const success = gamesStatus === "success";
      const manualRefundRequired =
        refundedAmount >= Number(order.subtotal ?? 0) ? false : isGamesManualRefundRequired(order, item);

      if (item.games_label) title = String(item.games_label);
      else title = `${gameName} · ${productName}`.trim();
      itemCount = Number(item.quantity) || 1;
      items = [{ name: title, qty: itemCount, price: Number(item.unit_price ?? order.subtotal ?? 0) }];

      games = {
        gameName,
        gameSlug,
        publisher: game?.publisher ?? "",
        productName,
        quantity: itemCount,
        unitPrice: Number(item.unit_price ?? order.subtotal ?? 0),
        total: Number(item.total ?? order.subtotal ?? 0),
        customerNo: String(item.customer_no ?? ""),
        customerNickname: item.customer_nickname != null ? String(item.customer_nickname) : null,
        gamesStatus,
        sn: success && item.sn != null ? String(item.sn) : null,
        manualRefundRequired,
        walletRefundedAmount: refundedAmount,
      };
    }
  } else if (orderKind === "pedia") {
    const item = await db
      .queryFirst(
        `SELECT i.*, p.name AS product_name, p.platform AS product_platform,
                t.tier AS tier_name, t.refill_days AS pedia_refill_days,
                t.eta_start, t.eta_finish,
                COALESCE(s.api_refill, 0) AS pedia_api_refill,
                COALESCE(s.api_cancel, 0) AS pedia_api_cancel
           FROM pedia_order_items i
           LEFT JOIN pedia_products p ON p.id=i.product_id
           LEFT JOIN pedia_tiers t ON t.id=i.tier_id
           LEFT JOIN pedia_supplier_services s ON s.supplier=i.supplier AND s.service_id=i.supplier_service_id
          WHERE i.order_code=?`,
        code,
      )
      .catch(() => null);
    if (item) {
      let snap: Record<string, unknown> = {};
      try {
        snap = JSON.parse(String(item.snapshot_json ?? "{}")) ?? {};
      } catch {
        /* legacy */
      }
      const meta = computeAccountOrderPediaMeta({
        status: order.status,
        payment_status: order.payment_status,
        pedia_item_status: item.status,
        pedia_qty: item.quantity,
        pedia_remains: item.remains,
        pedia_sid: item.supplier_order_id,
        pedia_refill_status: item.refill_status,
        pedia_refill_last_at: item.refill_last_at,
        pedia_completed_at: item.completed_at,
        pedia_created_at: item.created_at,
        pedia_snapshot_json: item.snapshot_json,
        pedia_cancel_status: item.cancel_status,
        pedia_refill_days: item.pedia_refill_days,
        pedia_api_refill: item.pedia_api_refill,
        pedia_api_cancel: item.pedia_api_cancel,
      });

      const qty = Number(item.quantity) || 0;
      const rawRemains = item.remains != null ? Number(item.remains) : NaN;
      const rawStart = item.start_count != null ? Number(item.start_count) : NaN;
      const remains = Number.isSafeInteger(rawRemains) && rawRemains >= 0 && rawRemains <= qty ? rawRemains : null;
      const startCount = Number.isSafeInteger(rawStart) && rawStart >= 0 ? rawStart : null;
      const done = String(item.status) === "completed" ? qty : remains != null ? qty - remains : null;
      const percent = qty > 0 && done !== null ? Math.min(100, Math.max(0, Math.round((done / qty) * 100))) : null;
      const serviceCopy = readPediaServiceCopy(snap);
      const productName = String(item.product_name ?? "Pesanan Pedia");
      const rawServiceName = serviceCopy?.service_name || String(snap.service_name ?? productName);
      const serviceName = whiteLabel(rawServiceName) || productName;

      title = productName;
      itemCount = 1;
      items = [{ name: `${productName} (${qty.toLocaleString("id-ID")} unit)`, qty: 1, price: Number(order.subtotal ?? 0) }];

      const baseMeta = meta ?? {
        itemStatus: String(item.status ?? "awaiting_payment"),
        quantity: qty,
        remains,
        refillEligible: false,
        refillDays: Math.max(0, Number(item.pedia_refill_days ?? 0) || 0),
        refillStatus: item.refill_status != null ? String(item.refill_status) : null,
        cancelEligible: false,
        cancelMode: null,
        cancelStatus: item.cancel_status != null ? String(item.cancel_status) : null,
      };

      pedia = {
        ...baseMeta,
        productName,
        platform: String(item.product_platform ?? ""),
        serviceName,
        target: String(item.target_normalized ?? item.target_raw ?? ""),
        startCount,
        done,
        percent,
        completedAt: item.completed_at != null ? String(item.completed_at) : null,
        etaStart: item.eta_start != null ? String(item.eta_start) : null,
        etaFinish: item.eta_finish != null ? String(item.eta_finish) : null,
        walletRefundedAmount: refundedAmount,
      };
    }
  }

  let accessPin: string | null = null;
  if (
    orderKind === "apps" &&
    String(order.status ?? "") === "lunas" &&
    String(order.payment_status ?? "") === "paid" &&
    isBuyerPinOrder(order) &&
    Number(order.buyer_access_version ?? 0) >= 1
  ) {
    try {
      accessPin = (await deriveOrderAccessCode(order)) || null;
    } catch {
      accessPin = null;
    }
  }

  return {
    code: String(order.code),
    orderKind,
    title,
    itemCount,
    subtotal: Number(order.subtotal ?? 0),
    paymentMethod: String(order.payment_method ?? ""),
    paymentProvider: provider,
    status: String(order.status ?? "pending"),
    paymentStatus: String(order.payment_status ?? "unpaid"),
    fulfillmentStatus,
    salesChannel: String(order.sales_channel ?? "web"),
    locale: orderLocale,
    createdAt: String(order.created_at ?? ""),
    paidAt: order.paid_at != null ? String(order.paid_at) : null,
    expiresAt:
      provider === "klikqris" && tx?.expires_at
        ? String(tx.expires_at)
        : order.expires_at != null
          ? String(order.expires_at)
          : null,
    customerWaMasked: waMasked,
    customerEmailMasked: emailMasked ? String(emailMasked) : null,
    accessPin,
    refundedAmount,
    canCancelPending: canCancelPendingOrder(order, tx),
    items,
    qris,
    payment,
    ...(delivery ? { delivery } : {}),
    ...(credentials !== undefined ? { credentials } : {}),
    ...(games ? { games } : {}),
    ...(pedia ? { pedia } : {}),
  };
}

export async function GET(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:session");
  if (blocked) return blocked;

  const auth = await requireClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const locale = buyerRequestLocale(req);
  const code = String(req.nextUrl.searchParams.get("code") || "")
    .trim()
    .toUpperCase();
  if (!ORDER_CODE_RE.test(code)) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Kode pesanan tidak valid.", "Invalid order code.") },
      400,
    );
  }
  if (!auth.db.d1) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Pesanan tidak ditemukan.", "Order not found.") },
      404,
    );
  }

  const wake = req.nextUrl.searchParams.get("wake") === "1";
  const detail = await buildAccountOrderDetail(code, auth.userId, auth.db, wake);
  if (!detail) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Pesanan tidak ditemukan.", "Order not found.") },
      404,
    );
  }
  return jsonNoStore({ ok: true, order: detail });
}

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("cancel_pending"),
    code: z.string().trim().min(1).max(32),
  }),
  z.object({
    action: z.literal("confirm_gateway_fee"),
    code: z.string().trim().min(1).max(32),
    expectedFinalTotal: z.number().int().safe().positive(),
  }),
  z.object({
    action: z.literal("verify_binance_pay"),
    code: z.string().trim().min(1).max(32),
    binanceOrderId: z.string().trim().min(8).max(64),
  }),
]);

function binanceVerifyMessage(
  status: string,
  locale: Locale,
  extra?: { received?: string; minimum?: string },
): string {
  const en = locale === "en";
  switch (status) {
    case "paid":
    case "already_paid":
      return en
        ? "Payment verified! Your order is now being processed."
        : "Pembayaran terverifikasi! Pesanan Anda sedang diproses.";
    case "invalid_order_id":
      return en
        ? "Invalid Binance Order ID format. Copy it from your Binance Pay receipt."
        : "Format Order ID Binance tidak valid. Salin Order ID dari struk transfer Binance Pay.";
    case "already_used":
      return en
        ? "This Binance Order ID has already been used for another order."
        : "Order ID Binance ini sudah pernah dipakai untuk pesanan lain.";
    case "underpaid":
      return en
        ? `Transfer amount (${extra?.received ?? "?"} USDT) is below the minimum (${extra?.minimum ?? "?"} USDT).`
        : `Nominal transfer (${extra?.received ?? "?"} USDT) lebih kecil dari minimum (${extra?.minimum ?? "?"} USDT).`;
    case "not_found":
      return en
        ? "Order ID not found in recent incoming USDT transfers yet. Wait a moment and try again."
        : "Order ID belum ditemukan pada transfer USDT masuk. Tunggu sebentar lalu coba lagi.";
    case "expired":
      return en
        ? "This order has expired. Do not resend funds; please create a new order."
        : "Pesanan sudah kedaluwarsa. Jangan kirim ulang dana; silakan buat pesanan baru.";
    case "manual_review":
      return en
        ? "Payment is under manual review. Please contact support with your Order ID."
        : "Pembayaran sedang diperiksa manual. Hubungi admin dengan Order ID Anda.";
    case "rate_limited":
      return en
        ? "Please wait a few seconds before checking again."
        : "Tunggu beberapa detik sebelum mengecek ulang.";
    default:
      return en ? "Could not verify payment right now." : "Belum dapat memverifikasi pembayaran saat ini.";
  }
}

export async function POST(req: NextRequest) {
  const blocked = guardBuyerAccountApi(req, "account:profile_write");
  if (blocked) return blocked;

  const auth = await requireActiveClerkBuyerId(req);
  if (!auth.ok) return auth.response;

  const locale = buyerRequestLocale(req);
  const body = await readJsonBody(req, 8_000);
  if (!body.ok) return body.response;

  const parsed = actionSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Permintaan tidak valid.", "Invalid request.") },
      400,
    );
  }
  const code = parsed.data.code.toUpperCase();
  if (!ORDER_CODE_RE.test(code)) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Kode pesanan tidak valid.", "Invalid order code.") },
      400,
    );
  }
  if (!auth.db.d1) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Pesanan tidak ditemukan.", "Order not found.") },
      404,
    );
  }

  const order = await auth.db.queryFirst(`SELECT * FROM orders WHERE code=?`, code).catch(() => null);
  if (!order || !(await isOrderOwnedByBuyer(auth.db, order, auth.userId))) {
    return jsonNoStore(
      { error: pickBuyerCopy(locale, "Pesanan tidak ditemukan.", "Order not found.") },
      404,
    );
  }

  if (parsed.data.action === "cancel_pending") {
    const tx = await auth.db
      .queryFirst(
        `SELECT provider, status, last_error, provider_payment_id, provider_status_text,
                actually_paid_text, pay_amount_text, paid_at
           FROM payment_transactions WHERE order_code=? ORDER BY id DESC LIMIT 1`,
        code,
      )
      .catch(() => null);

    if (String(order.status ?? "") !== "pending") {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            `Pesanan sudah ${String(order.status)}, tidak bisa dibatalkan.`,
            `Order is already ${String(order.status)} and cannot be cancelled.`,
          ),
        },
        409,
      );
    }
    if (!canCancelPendingOrder(order, tx)) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Pembayaran sedang diperiksa atau terkonfirmasi; pembatalan tidak tersedia.",
            "Payment is being verified or confirmed; cancellation is unavailable.",
          ),
        },
        409,
      );
    }

    const kind = String(order.order_kind || "apps");
    if (kind === "pedia") {
      const res = await executePediaOrderCancel(auth.db, code, locale, { actor: "member" });
      if (!res.ok) {
        return jsonNoStore({ error: res.error }, res.status);
      }
      const updated = await buildAccountOrderDetail(code, auth.userId, auth.db, false);
      return jsonNoStore({ ok: true, message: res.message, order: updated });
    }

    if (kind === "games") {
      try {
        await transitionPendingOrder(code, "dibatalkan", "buyer_cancel", [], auth.db.d1);
        await expireGamesCheckouts(auth.db, code).catch(() => 0);
      } catch (error) {
        if (error instanceof OrderTransitionError) {
          return jsonNoStore(
            {
              error: pickBuyerCopy(
                locale,
                "Pesanan tidak dapat dibatalkan karena statusnya sudah berubah.",
                "Order cannot be cancelled because its status already changed.",
              ),
            },
            409,
          );
        }
        return jsonNoStore(
          { error: pickBuyerCopy(locale, "Pembatalan gagal. Coba lagi.", "Cancellation failed. Try again.") },
          500,
        );
      }
      const updated = await buildAccountOrderDetail(code, auth.userId, auth.db, false);
      return jsonNoStore({
        ok: true,
        message: pickBuyerCopy(locale, "Pesanan berhasil dibatalkan.", "Order cancelled."),
        order: updated,
      });
    }

    // Market (`apps`)
    let restockItems: { product_id: number; variant_id?: number; qty: number }[];
    try {
      restockItems = JSON.parse(String(order.items || "[]"));
    } catch {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Snapshot item pesanan rusak; status tidak diubah.",
            "Corrupt order items snapshot; status unchanged.",
          ),
        },
        500,
      );
    }
    try {
      await transitionPendingOrder(code, "dibatalkan", "buyer_cancel", restockItems, auth.db.d1);
    } catch (error) {
      if (error instanceof OrderTransitionError) {
        return jsonNoStore(
          {
            error: pickBuyerCopy(
              locale,
              "Pesanan tidak dapat dibatalkan — statusnya sudah berubah (mungkin baru saja dibayar).",
              "Order cannot be cancelled — its status already changed.",
            ),
          },
          409,
        );
      }
      return jsonNoStore(
        { error: pickBuyerCopy(locale, "Pembatalan gagal. Coba lagi.", "Cancellation failed. Try again.") },
        500,
      );
    }
    const updated = await buildAccountOrderDetail(code, auth.userId, auth.db, false);
    return jsonNoStore({
      ok: true,
      message: pickBuyerCopy(locale, "Pesanan berhasil dibatalkan.", "Order cancelled."),
      order: updated,
    });
  }

  if (parsed.data.action === "confirm_gateway_fee") {
    const approved = await confirmGatewayFee(code, parsed.data.expectedFinalTotal);
    if (!approved) {
      return jsonNoStore(
        {
          error: pickBuyerCopy(
            locale,
            "Persetujuan biaya tidak tersedia atau nominal berubah. Muat ulang detail.",
            "Fee confirmation is unavailable or total changed. Refresh order details.",
          ),
        },
        409,
      );
    }
    const updated = await buildAccountOrderDetail(code, auth.userId, auth.db, false);
    return jsonNoStore({
      ok: true,
      message: pickBuyerCopy(locale, "Total akhir disetujui. Silakan lanjutkan pembayaran.", "Final total confirmed. Proceed with payment."),
      order: updated,
    });
  }

  // verify_binance_pay
  const result = await verifyBinancePayByOrderId(code, parsed.data.binanceOrderId);
  const message = binanceVerifyMessage(result.status, locale, {
    received: "received" in result ? result.received : undefined,
    minimum: "minimum" in result ? result.minimum : undefined,
  });
  const ok = result.status === "paid" || result.status === "already_paid";
  const updated = await buildAccountOrderDetail(code, auth.userId, auth.db, false);
  return jsonNoStore(
    { ok, status: result.status, message, order: updated },
    ok ? 200 : result.status === "rate_limited" ? 429 : 400,
  );
}
