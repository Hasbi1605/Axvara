// POST /api/admin/pedia/orders/[code] — Aksi antrean needs_check (PD-42):
// {action:"mark_submitted", supplier_order_id} — tandai sudah dibuat.
// {action:"resubmit"} — kirim ulang (konfirmasi ganda di UI; server batasi
//   percobaan: submit_attempts < 6, status needs_check → queued).
// {action:"cancel_manual"} — batalkan sebelum submit + tindak lanjut manual.
// {action:"mark_handled",note,confirm:true} — catat penyelesaian di luar website.
// {action:"check_balance"} — cek saldo supplier live (read-only).
// {action:"refill_resolve",refill_outcome,confirm:true} — tutup refill manual/ambigu (2026-11-01).
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { createDatabaseAccess } from "@/lib/db-access";
import { callPediaProxy, isPediaProvider } from "@/lib/pedia/proxy";
import { canResubmit, isBalanceRetry } from "../../_shared";
import { closePediaTicket, replyPediaTicket, retryForwardPediaTicket } from "@/lib/pedia/tickets";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum([
    "mark_submitted",
    "resubmit",
    "cancel_manual",
    "cancel_credit",
    "mark_handled",
    "check_balance",
    "refill_resolve",
    "supplier_cancel",
    "cancel_resolve",
    "ticket_reply",
    "ticket_close",
    "ticket_retry_forward",
  ]),
  refill_outcome: z.enum(["completed", "rejected"]).optional(),
  cancel_outcome: z.enum(["completed", "rejected"]).optional(),
  note: z.string().trim().min(10).max(1000).optional(),
  reply: z.string().trim().min(2).max(1500).optional(),
  close: z.boolean().optional(),
  supplier_order_id: z.string().trim().max(60).optional(),
  confirm: z.literal(true).optional(),
  checked_supplier: z.literal(true).optional(),
  accept_charge: z.literal(true).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { code } = await params;
  const body = await readJsonBody(request, 8_000);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "invalid_action" }, { status: 400 });
  if (parsed.data.action === "cancel_credit") return NextResponse.json({ error: "credits_retired", message: "Penerbitan kredit dihentikan. Gunakan tindak lanjut manual." }, { status: 410 });
  const db = createDatabaseAccess();
  try {
  const { action } = parsed.data;
  if (action === "ticket_reply") {
    const res = await replyPediaTicket(db, {
      ticketCode: code,
      adminEmail: admin.email,
      reply: parsed.data.reply ?? "",
      close: parsed.data.close === true,
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
    return NextResponse.json({ ok: true, status: res.status });
  }
  if (action === "ticket_close") {
    const res = await closePediaTicket(db, {
      ticketCode: code,
      adminEmail: admin.email,
      note: parsed.data.reply,
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
    return NextResponse.json({ ok: true });
  }
  if (action === "ticket_retry_forward") {
    const res = await retryForwardPediaTicket(db, code);
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
    return NextResponse.json({ ok: true, supplier_ticket_ref: res.supplierTicketRef });
  }

  const item = await db.queryFirst(`SELECT * FROM pedia_order_items WHERE order_code=?`, code);
  if (!item) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (!isPediaProvider(item.supplier)) return NextResponse.json({ error: "invalid_provider" }, { status: 400 });

  if (action === "check_balance") {
    const res = await callPediaProxy<{ balance?: unknown; currency?: unknown }>(item.supplier, "balance", {}, 15_000);
    if (!res.ok) return NextResponse.json({ error: "proxy_failed" }, { status: 502 });
    if ((item.supplier === "indosmm" && res.data.currency !== "IDR") || (res.data.currency != null && res.data.currency !== "IDR") || res.data.balance == null || !Number.isFinite(Number(res.data.balance)) || Number(res.data.balance) < 0) return NextResponse.json({ error: "unsupported_currency" }, { status: 502 });
    return NextResponse.json({ ok: true, supplier: item.supplier, balance: res.data });
  }

  if (action === "mark_handled") {
    if (!parsed.data.note || parsed.data.confirm !== true) return NextResponse.json({ error: "note_and_confirm_required" }, { status: 400 });
    const changed = await db.execRun(`UPDATE pedia_followups SET state='handled',note=?,handled_by=?,handled_at=datetime('now')
      WHERE order_code=? AND state='open'`, parsed.data.note, admin.email, code);
    return NextResponse.json({ ok: changed.changes === 1 }, { status: changed.changes === 1 ? 200 : 409 });
  }

  if (action === "refill_resolve") {
    // Refill manual (tanpa tombol API) atau ambigu: admin sudah memeriksa di
    // panel IndoSMM/CS lalu menutupnya. Status submitted tetap dipantau cron.
    if (!parsed.data.refill_outcome || parsed.data.confirm !== true) return NextResponse.json({ error: "outcome_and_confirm_required" }, { status: 400 });
    const changed = await db.execRun(`UPDATE pedia_order_items SET refill_status=?, updated_at=datetime('now')
      WHERE order_code=? AND refill_status IN ('manual_requested','needs_check','requested')`, parsed.data.refill_outcome, code);
    return NextResponse.json({ ok: changed.changes === 1 }, { status: changed.changes === 1 ? 200 : 409 });
  }

  if (action === "supplier_cancel") {
    if (parsed.data.confirm !== true) return NextResponse.json({ error: "confirm_required" }, { status: 400 });
    const { executePediaOrderCancel } = await import("@/lib/pedia/cancel-action");
    const res = await executePediaOrderCancel(db, code, "id", { actor: "admin" });
    if (!res.ok) {
      return NextResponse.json({ error: res.reason, message: res.error }, { status: res.status });
    }
    return NextResponse.json({
      ok: true,
      mode: res.mode,
      status: res.status,
      refundedAmount: res.refundedAmount,
      message: res.message,
    });
  }

  if (action === "cancel_resolve") {
    if (!parsed.data.cancel_outcome || parsed.data.confirm !== true) return NextResponse.json({ error: "outcome_and_confirm_required" }, { status: 400 });
    if (!["needs_check", "requested", "submitted"].includes(String(item.cancel_status ?? ""))) {
      return NextResponse.json({ ok: false }, { status: 409 });
    }
    if (parsed.data.cancel_outcome === "rejected") {
      const changed = await db.execRun(
        `UPDATE pedia_order_items SET cancel_status='rejected', updated_at=datetime('now')
          WHERE order_code=? AND cancel_status IN ('needs_check','requested','submitted')`,
        code,
      );
      return NextResponse.json({ ok: changed.changes === 1 }, { status: changed.changes === 1 ? 200 : 409 });
    }
    const { finishWithFollowup } = await import("@/lib/pedia/followup");
    const won = await finishWithFollowup(db, code, "canceled", "admin_resolved_supplier_cancel");
    return NextResponse.json({ ok: won }, { status: won ? 200 : 409 });
  }

  const balanceCase = isBalanceRetry(item);
  if (String(item.status) !== "needs_check" && !(balanceCase && String(item.status) === "queued")) {
    return NextResponse.json({ error: "not_needs_check" }, { status: 409 });
  }

  if (action === "mark_submitted") {
    if (parsed.data.confirm !== true) return NextResponse.json({ error: "confirm_required" }, { status: 400 });
    const sid = parsed.data.supplier_order_id?.trim();
    if (!sid) return NextResponse.json({ error: "supplier_order_id_required" }, { status: 400 });
    if (!/^[1-9][0-9]*$/.test(sid)) return NextResponse.json({ error: "invalid_supplier_order_id" }, { status: 400 });
    if (item.supplier_order_id && String(item.supplier_order_id) !== sid) return NextResponse.json({ error: "supplier_order_conflict" }, { status: 409 });
    const existing = await db.queryFirst(`SELECT order_code FROM pedia_order_items WHERE supplier=? AND supplier_order_id=? AND order_code<>?`, item.supplier, sid, code);
    if (existing) return NextResponse.json({ error: "supplier_order_conflict" }, { status: 409 });
    const status = await callPediaProxy<{ status?: unknown }>(item.supplier, "status", { order: sid }, 15_000);
    if (!status.ok || typeof status.data.status !== "string" || !status.data.status) return NextResponse.json({ error: "proxy_failed" }, { status: 502 });
    const changed = await db.execRun(
      `UPDATE pedia_order_items SET status='submitted', supplier_order_id=?,
          snapshot_json=json_set(CASE WHEN json_valid(snapshot_json) THEN snapshot_json ELSE '{}' END,
            '$.supplier',supplier,'$.supplier_service_id',supplier_service_id,'$.supplier_order_id',?),
          lease_until=NULL, last_error=NULL, updated_at=datetime('now')
       WHERE order_code=? AND status='needs_check' AND supplier=?
         AND NOT EXISTS (SELECT 1 FROM pedia_order_items other WHERE other.supplier=? AND other.supplier_order_id=? AND other.order_code<>?)`,
      sid, sid, code, item.supplier, item.supplier, sid, code,
    );
    if (!changed.changes) return NextResponse.json({ error: "not_needs_check" }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  if (action === "resubmit") {
    // Kasus saldo IndoSMM habis: supplier pasti belum membuat order, cukup satu
    // konfirmasi. Selain itu tetap konfirmasi ganda (UI meminta 2x).
    if (parsed.data.confirm !== true || (!balanceCase && (parsed.data.checked_supplier !== true || parsed.data.accept_charge !== true))) {
      return NextResponse.json({ error: "confirm_required" }, { status: 400 });
    }
    const refunded = await db.queryFirst(
      "SELECT 1 FROM wallet_ledger WHERE reason='refund' AND reference=? AND amount>0 LIMIT 1",
      code,
    ).catch(() => null);
    if (refunded) {
      return NextResponse.json(
        { error: "already_refunded", message: "Pesanan sudah direfund ke Saldo AXVARA; pengiriman ulang dinonaktifkan." },
        { status: 409 },
      );
    }
    if (!canResubmit(item)) return NextResponse.json({ error: "reconcile_required" }, { status: 409 });
    const order = await db.queryFirst(`SELECT status FROM orders WHERE code=?`, code);
    if (order?.status !== "lunas") return NextResponse.json({ error: "payment_required" }, { status: 409 });
    if (Number(item.submit_attempts) >= 6) {
      return NextResponse.json({ error: "max_attempts" }, { status: 409 });
    }
    // CAS atas nilai yang dibaca; percobaan saldo yang ditolak tidak dihitung.
    const changed = await db.execRun(
      `UPDATE pedia_order_items SET status='queued', lease_until=NULL, last_error=NULL,
          submit_attempts=${balanceCase && String(item.status) === "needs_check" ? "MAX(submit_attempts-1,0)" : "submit_attempts"}, updated_at=datetime('now')
        WHERE order_code=? AND status=? AND submit_attempts=? AND COALESCE(last_error,'')=?
          AND supplier_order_id IS NULL`,
      code, String(item.status), Number(item.submit_attempts), String(item.last_error ?? ""),
    );
    if (!changed.changes) return NextResponse.json({ error: "not_needs_check" }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  // Only a conclusively never-submitted order may be canceled locally.
  if (parsed.data.confirm !== true) return NextResponse.json({ error: "confirm_required" }, { status: 400 });
  if (!canResubmit(item)) return NextResponse.json({ error: "reconcile_required" }, { status: 409 });
  const order = await db.queryFirst(`SELECT status,payment_status FROM orders WHERE code=?`, code);
  if (order?.status !== "lunas" || order.payment_status !== "paid") return NextResponse.json({ error: "payment_required" }, { status: 409 });
  const { finishWithFollowup } = await import("@/lib/pedia/followup");
  const changed = await finishWithFollowup(db, code, "canceled", "admin_canceled_before_submit", true,
    balanceCase ? { status: String(item.status), lastError: String(item.last_error ?? "") } : undefined);
  return NextResponse.json({ ok: changed }, { status: changed ? 200 : 409 });
  } catch { return NextResponse.json({ error: "save_failed" }, { status: 500 }); }
}
