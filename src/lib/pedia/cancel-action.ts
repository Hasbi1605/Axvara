import type { DatabaseAccess } from "@/lib/db-access";
import { OrderTransitionError, transitionPendingOrder } from "@/lib/db";
import type { Locale } from "@/lib/i18n/locale";
import { cancelGuardForBinancePayRow, cancelGuardForNowpaymentsRow } from "@/lib/payments/payment-view";
import { pick } from "@/lib/pedia/api-locale";
import { expirePediaCheckouts } from "@/lib/pedia/expire";
import { finishWithFollowup } from "@/lib/pedia/followup";
import { callPediaProxy, isPediaProvider } from "@/lib/pedia/proxy";

export async function isPediaOrderOwnedByBuyer(
  db: DatabaseAccess,
  order: { buyer_user_id?: unknown; sales_channel?: unknown; telegram_user_id?: unknown },
  buyerId: string,
): Promise<boolean> {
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

export type CancelInterpreterOutcome = "accepted" | "rejected" | "ambiguous";

export type PediaCancelActionResult =
  | {
      ok: true;
      mode: "pending" | "queued_refunded" | "supplier";
      status: "dibatalkan" | "canceled" | "cancel_submitted";
      refundedAmount: number;
      message: string;
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 500 | 502;
      reason: string;
      error: string;
    };

function classifyCancelScalar(value: unknown): CancelInterpreterOutcome {
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.error != null && String(obj.error).trim() !== "") return "rejected";
    if ("cancel" in obj) return classifyCancelScalar(obj.cancel);
    if ("status" in obj) return classifyCancelScalar(obj.status);
    if ("result" in obj) return classifyCancelScalar(obj.result);
    return "ambiguous";
  }
  if (value === true) return "accepted";
  if (value === false) return "rejected";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "ambiguous";
    return value > 0 ? "accepted" : value === 0 ? "rejected" : "ambiguous";
  }
  if (typeof value === "string") {
    const norm = value.trim().toLowerCase();
    if (!norm) return "ambiguous";
    if (["1", "true", "ok", "accepted", "success", "canceled", "cancelled", "submitted"].includes(norm)) {
      return "accepted";
    }
    if (["0", "false", "rejected", "error", "failed", "denied"].includes(norm)) {
      return "rejected";
    }
  }
  return "ambiguous";
}

export function interpretSupplierCancelResponse(
  data: unknown,
  supplierOrderId: string,
): CancelInterpreterOutcome {
  if (Array.isArray(data)) {
    if (data.length === 0) return "ambiguous";
    const target = String(supplierOrderId).trim();
    const matched =
      data.find((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const rec = entry as Record<string, unknown>;
        return rec.order != null && String(rec.order).trim() === target;
      }) ?? (data.length === 1 ? data[0] : undefined);
    if (matched === undefined) return "ambiguous";
    return classifyCancelScalar(matched);
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (rec.error != null && String(rec.error).trim() !== "") return "rejected";
    if ("cancel" in rec) return classifyCancelScalar(rec.cancel);
    if ("status" in rec) return classifyCancelScalar(rec.status);
    if ("result" in rec) return classifyCancelScalar(rec.result);
    return "ambiguous";
  }
  return classifyCancelScalar(data);
}

export async function executePediaOrderCancel(
  db: DatabaseAccess,
  orderCode: string,
  locale: Locale = "id",
  opts?: { actor?: "member" | "admin" },
): Promise<PediaCancelActionResult> {
  const clean = String(orderCode || "").trim().toUpperCase();
  if (!/^AXP-\d{8}-[A-Z0-9]{8}$/.test(clean)) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_code",
      error: pick(locale, "Kode pesanan tidak valid.", "Invalid order code."),
    };
  }

  const order = await db
    .queryFirst(
      `SELECT o.*, pt.provider AS payment_provider, pt.last_error AS payment_last_error,
              pt.provider_payment_id, pt.provider_status_text, pt.actually_paid_text,
              pt.pay_amount_text, pt.paid_at AS transaction_paid_at
         FROM orders o
         LEFT JOIN payment_transactions pt ON pt.order_code=o.code
        WHERE o.code=? AND COALESCE(o.order_kind,'apps')='pedia'`,
      clean,
    )
    .catch(() => null);
  if (!order) {
    return {
      ok: false,
      status: 404,
      reason: "not_found",
      error: pick(locale, "Pesanan tidak ditemukan.", "Order not found."),
    };
  }

  if (String(order.status) === "pending") {
    if (order.payment_provider === "nowpayments") {
      const blocked = cancelGuardForNowpaymentsRow({
        provider: order.payment_provider,
        last_error: order.payment_last_error,
        provider_status_text: order.provider_status_text,
        actually_paid_text: order.actually_paid_text,
        pay_amount_text: order.pay_amount_text,
      });
      if (blocked.cancelBlocked) {
        return {
          ok: false,
          status: 409,
          reason: "payment_in_progress",
          error: pick(
            locale,
            blocked.reason ||
              "Pembayaran crypto sedang diproses atau diperiksa manual. Hubungi admin bila dana belum terkirim.",
            "Payment is already detected or awaiting verification and cannot be canceled manually.",
          ),
        };
      }
    }
    if (order.payment_provider === "binance_pay") {
      const blocked = cancelGuardForBinancePayRow({
        provider: order.payment_provider,
        provider_payment_id: order.provider_payment_id,
        last_error: order.payment_last_error,
        paid_at: order.transaction_paid_at,
      });
      if (blocked.cancelBlocked) {
        return {
          ok: false,
          status: 409,
          reason: "payment_in_progress",
          error: pick(
            locale,
            blocked.reason || "Pembayaran Binance Pay sedang diproses atau diperiksa manual.",
            "Payment is already detected or awaiting verification and cannot be canceled manually.",
          ),
        };
      }
    }
    if (
      order.payment_provider === "sekalipay_gateway" &&
      (order.payment_last_error ||
        order.transaction_paid_at ||
        ["paid", "completed"].includes(String(order.provider_status_text ?? "")))
    ) {
      return {
        ok: false,
        status: 409,
        reason: "payment_in_progress",
        error: pick(
          locale,
          "Pembayaran sedang diverifikasi dan tidak dapat dibatalkan.",
          "Payment is being verified and cannot be canceled.",
        ),
      };
    }

    let items: unknown;
    try {
      items = JSON.parse(String(order.items || "[]"));
    } catch {
      return {
        ok: false,
        status: 500,
        reason: "corrupted_snapshot",
        error: pick(
          locale,
          "Snapshot item pesanan rusak; status tidak diubah.",
          "The order item snapshot is corrupted; status was not changed.",
        ),
      };
    }
    if (!Array.isArray(items)) {
      return {
        ok: false,
        status: 500,
        reason: "corrupted_snapshot",
        error: pick(
          locale,
          "Snapshot item pesanan rusak; status tidak diubah.",
          "The order item snapshot is corrupted; status was not changed.",
        ),
      };
    }

    try {
      await transitionPendingOrder(
        clean,
        "dibatalkan",
        opts?.actor === "admin" ? "admin_cancel" : "buyer_cancel",
        [],
      );
      await expirePediaCheckouts(db, clean).catch(() => {});
    } catch (error) {
      if (error instanceof OrderTransitionError) {
        return {
          ok: false,
          status: 409,
          reason: "status_changed",
          error: pick(
            locale,
            "Pesanan tidak dapat dibatalkan — statusnya sudah berubah (mungkin baru saja dibayar).",
            "The order cannot be canceled — its status already changed.",
          ),
        };
      }
      return {
        ok: false,
        status: 500,
        reason: "transition_failed",
        error: pick(locale, "Pembatalan gagal. Coba lagi.", "Cancellation failed. Try again."),
      };
    }

    return {
      ok: true,
      mode: "pending",
      status: "dibatalkan",
      refundedAmount: 0,
      message: pick(
        locale,
        "Pesanan yang belum dibayar berhasil dibatalkan.",
        "Unpaid order canceled successfully.",
      ),
    };
  }

  if (String(order.status) !== "lunas" || String(order.payment_status) !== "paid") {
    return {
      ok: false,
      status: 409,
      reason: "not_cancelable",
      error: pick(
        locale,
        `Pesanan berstatus ${String(order.status)} dan tidak dapat dibatalkan.`,
        `Order is ${String(order.status)} and cannot be canceled.`,
      ),
    };
  }

  const item = await db
    .queryFirst(
      `SELECT i.*, COALESCE(s.api_cancel, 0) AS api_cancel
         FROM pedia_order_items i
         LEFT JOIN pedia_supplier_services s ON s.supplier=i.supplier AND s.service_id=i.supplier_service_id
        WHERE i.order_code=?`,
      clean,
    )
    .catch(() => null);
  if (!item) {
    return {
      ok: false,
      status: 404,
      reason: "not_found",
      error: pick(locale, "Detail pesanan Pedia tidak ditemukan.", "Pedia order item not found."),
    };
  }

  const itemStatus = String(item.status ?? "");
  const supplierOrderId = item.supplier_order_id ? String(item.supplier_order_id) : "";

  if (itemStatus === "queued" && !supplierOrderId) {
    const reason = opts?.actor === "admin" ? "admin_canceled_before_submit" : "member_canceled_before_submit";
    const won = await finishWithFollowup(db, clean, "canceled", reason, false, undefined, {
      queuedBeforeSubmit: true,
    });
    if (!won) {
      return {
        ok: false,
        status: 409,
        reason: "status_changed",
        error: pick(
          locale,
          "Pesanan baru saja mulai dikirim; muat ulang halaman untuk memeriksa status terbaru.",
          "Order dispatch just started; refresh to check current status.",
        ),
      };
    }
    const refundedRow = await db
      .queryFirst(
        `SELECT COALESCE(SUM(amount), 0) AS total
           FROM wallet_ledger
          WHERE reason='refund' AND reference=? AND amount>0`,
        clean,
      )
      .catch(() => null);
    const refundedAmount = Math.max(0, Number(refundedRow?.total ?? 0));
    return {
      ok: true,
      mode: "queued_refunded",
      status: "canceled",
      refundedAmount,
      message:
        refundedAmount > 0
          ? pick(
              locale,
              `Pesanan dibatalkan sebelum diproses dan refund Rp${refundedAmount.toLocaleString("id-ID")} telah masuk ke Saldo Belanja.`,
              `Order canceled before processing and IDR ${refundedAmount.toLocaleString("en-GB")} refunded to your Shopping Balance.`,
            )
          : pick(
              locale,
              "Pesanan berhasil dibatalkan sebelum diproses.",
              "Order canceled before processing.",
            ),
    };
  }

  if ((itemStatus === "submitted" || itemStatus === "in_progress") && supplierOrderId) {
    if (!isPediaProvider(item.supplier) || Number(item.api_cancel) !== 1) {
      return {
        ok: false,
        status: 409,
        reason: "cancel_not_supported",
        error: pick(
          locale,
          "Layanan ini tidak mendukung pembatalan otomatis setelah mulai diproses.",
          "This service does not support automatic cancellation once processing begins.",
        ),
      };
    }

    const cancelStatus = item.cancel_status ? String(item.cancel_status) : null;
    if (cancelStatus === "requested" || cancelStatus === "submitted") {
      return {
        ok: false,
        status: 409,
        reason: "cancel_in_progress",
        error: pick(
          locale,
          "Permintaan pembatalan untuk pesanan ini sudah diajukan dan sedang menunggu konfirmasi.",
          "Cancellation for this order has already been requested and is awaiting confirmation.",
        ),
      };
    }
    if (cancelStatus === "rejected" && opts?.actor !== "admin") {
      return {
        ok: false,
        status: 409,
        reason: "cancel_rejected",
        error: pick(
          locale,
          "Pembatalan sebelumnya ditolak karena pesanan sudah mulai berjalan.",
          "Previous cancellation was rejected because the order is already running.",
        ),
      };
    }

    const allowRejectedClause = opts?.actor === "admin" ? " OR cancel_status='rejected'" : "";
    const claimed = await db
      .execRun(
        `UPDATE pedia_order_items
            SET cancel_status='requested', cancel_last_at=datetime('now'), updated_at=datetime('now')
          WHERE order_code=?
            AND status IN ('submitted','in_progress')
            AND supplier_order_id IS NOT NULL
            AND (cancel_status IS NULL OR cancel_status='needs_check'${allowRejectedClause})`,
        clean,
      )
      .catch(() => null);
    if (Number((claimed as { changes?: number } | null)?.changes ?? 0) !== 1) {
      return {
        ok: false,
        status: 409,
        reason: "cancel_in_progress",
        error: pick(
          locale,
          "Pembatalan tidak bisa diproses karena status pesanan sedang berubah.",
          "Cancellation could not proceed because order state just changed.",
        ),
      };
    }

    try {
      const idemp =
        opts?.actor === "admin" ? `${clean}:cancel:admin:${Date.now()}` : `${clean}:cancel`;
      const res = await callPediaProxy(
        item.supplier,
        "cancel",
        { orders: supplierOrderId },
        20_000,
        idemp,
      );
      const outcome: CancelInterpreterOutcome = res.ok
        ? interpretSupplierCancelResponse(res.data, supplierOrderId)
        : res.kind === "api_error"
          ? "rejected"
          : "ambiguous";

      if (outcome === "accepted") {
        await db
          .execRun(
            `UPDATE pedia_order_items
                SET cancel_status='submitted', lease_until=NULL, updated_at=datetime('now')
              WHERE order_code=?`,
            clean,
          )
          .catch(() => null);
        return {
          ok: true,
          mode: "supplier",
          status: "cancel_submitted",
          refundedAmount: 0,
          message: pick(
            locale,
            "Permintaan pembatalan telah diteruskan. Jika pembatalan berhasil dikonfirmasi, dana otomatis kembali ke Saldo Belanja.",
            "Cancellation request forwarded. Once confirmed, funds will automatically return to your Shopping Balance.",
          ),
        };
      }

      if (outcome === "rejected") {
        await db
          .execRun(
            `UPDATE pedia_order_items
                SET cancel_status='rejected', updated_at=datetime('now')
              WHERE order_code=?`,
            clean,
          )
          .catch(() => null);
        return {
          ok: false,
          status: 409,
          reason: "cancel_rejected",
          error: pick(
            locale,
            "Pesanan sudah mulai diproses oleh sistem layanan dan tidak dapat dibatalkan.",
            "The order is already being processed by the service system and cannot be canceled.",
          ),
        };
      }
    } catch {
      /* falls through to needs_check */
    }

    await db
      .execRun(
        `UPDATE pedia_order_items
            SET cancel_status='needs_check', updated_at=datetime('now')
          WHERE order_code=?`,
        clean,
      )
      .catch(() => null);
    try {
      const { notifyPediaNeedsCheck } = await import("@/lib/pedia/notify");
      await notifyPediaNeedsCheck(
        db,
        clean,
        `Pembatalan API Pedia perlu dicek admin. Periksa Order ID ${supplierOrderId} di IndoSMM lalu selesaikan di Admin → Pedia → Perlu tindakan.`,
      ).catch(() => null);
    } catch {
      /* best-effort admin alert */
    }
    return {
      ok: false,
      status: 502,
      reason: "cancel_needs_check",
      error: pick(
        locale,
        "Konfirmasi pembatalan belum pasti dan sedang diperiksa oleh admin.",
        "Cancellation confirmation is pending and is being checked by admin.",
      ),
    };
  }

  return {
    ok: false,
    status: 409,
    reason: "not_cancelable",
    error: pick(
      locale,
      "Pesanan pada tahap ini tidak dapat dibatalkan.",
      "Orders in this stage cannot be canceled.",
    ),
  };
}
