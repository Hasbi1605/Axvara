import type { DatabaseAccess } from "@/lib/db-access";
import type { Locale } from "@/lib/i18n/locale";
import { pick } from "@/lib/pedia/api-locale";
import { executePediaOrderCancel, isPediaOrderOwnedByBuyer } from "@/lib/pedia/cancel-action";
import { notifyPediaNeedsCheck } from "@/lib/pedia/notify";
import { callPediaProxy } from "@/lib/pedia/proxy";
import { executePediaRefill } from "@/lib/pedia/refill-action";
import { whiteLabel } from "@/lib/pedia/terms";
import { escapeHtml } from "@/lib/telegram/messages/format";

export const PEDIA_TICKET_CATEGORIES = ["refill", "cancel", "speed_up", "other"] as const;
export type PediaTicketCategory = (typeof PEDIA_TICKET_CATEGORIES)[number];

export type PediaTicketPublicStatus = "diproses" | "dijawab" | "ditutup";

export type MemberPediaTicketItem = {
  ticketCode: string;
  orderCode: string | null;
  category: PediaTicketCategory;
  subject: string;
  message: string;
  status: PediaTicketPublicStatus;
  adminReply: string | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminPediaTicketRow = {
  ticket_code: string;
  buyer_user_id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  order_code: string | null;
  supplier_service_id: number | null;
  supplier_order_id: string | null;
  category: PediaTicketCategory;
  subject: string;
  message: string;
  status: string;
  forward_status: string;
  supplier_ticket_ref: string | null;
  admin_reply: string | null;
  replied_by: string | null;
  replied_at: string | null;
  created_at: string;
  updated_at: string;
};

const INDOSMM_TICKET_SUBCATEGORY: Record<PediaTicketCategory, number> = {
  refill: 2,
  cancel: 4,
  speed_up: 6,
  other: 8,
};

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function generateTicketCode(now = new Date()): string {
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, "");
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `TKT-${ymd}-${suffix}`;
}

function cleanSingleLine(raw: unknown, max: number): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function cleanMessage(raw: unknown, max: number): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, max);
}

function defaultSubjectFor(category: PediaTicketCategory, orderCode: string | null, locale: Locale): string {
  const suffix = orderCode ? ` ${orderCode}` : "";
  switch (category) {
    case "refill":
      return pick(locale, `Permintaan Refill${suffix}`, `Refill Request${suffix}`);
    case "cancel":
      return pick(locale, `Permintaan Pembatalan${suffix}`, `Cancellation Request${suffix}`);
    case "speed_up":
      return pick(locale, `Percepatan Pesanan${suffix}`, `Speed Up Order${suffix}`);
    default:
      return pick(locale, `Bantuan Layanan Pedia${suffix}`, `Pedia Support Request${suffix}`);
  }
}

export function toPublicTicketStatus(rawStatus: unknown): PediaTicketPublicStatus {
  const s = String(rawStatus ?? "");
  if (s === "answered") return "dijawab";
  if (s === "closed") return "ditutup";
  return "diproses";
}

function mapMemberTicket(row: Record<string, unknown>): MemberPediaTicketItem {
  const cat = String(row.category ?? "other");
  const category = (PEDIA_TICKET_CATEGORIES as readonly string[]).includes(cat)
    ? (cat as PediaTicketCategory)
    : "other";
  const replyRaw = row.admin_reply == null ? "" : String(row.admin_reply);
  return {
    ticketCode: String(row.ticket_code),
    orderCode: row.order_code ? String(row.order_code) : null,
    category,
    subject: whiteLabel(String(row.subject ?? "")),
    message: whiteLabel(String(row.message ?? "")),
    status: toPublicTicketStatus(row.status),
    adminReply: replyRaw ? whiteLabel(replyRaw) : null,
    repliedAt: row.replied_at ? String(row.replied_at) : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

export async function listMemberPediaTickets(
  db: DatabaseAccess,
  buyerUserId: string,
  limit = 30,
): Promise<MemberPediaTicketItem[]> {
  if (!db.d1) return [];
  const safeLimit = Math.min(Math.max(1, Math.floor(Number(limit) || 30)), 50);
  const rows = await db
    .queryAll(
      `SELECT ticket_code, order_code, category, subject, message, status,
              admin_reply, replied_at, created_at, updated_at
         FROM pedia_tickets
        WHERE buyer_user_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      buyerUserId,
      safeLimit,
    )
    .catch(() => []);
  return rows.map(mapMemberTicket);
}

export type CreateMemberPediaTicketResult =
  | {
      ok: true;
      ticket: MemberPediaTicketItem;
      message: string;
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 429 | 500;
      reason: string;
      error: string;
    };

export async function createMemberPediaTicket(
  db: DatabaseAccess,
  input: {
    buyerUserId: string;
    orderCode?: string | null;
    category: PediaTicketCategory;
    subject?: string | null;
    message: string;
    locale?: Locale;
  },
): Promise<CreateMemberPediaTicketResult> {
  const locale: Locale = input.locale === "en" ? "en" : "id";
  const category = (PEDIA_TICKET_CATEGORIES as readonly string[]).includes(input.category)
    ? input.category
    : null;
  if (!category) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_category",
      error: pick(locale, "Kategori tiket tidak valid.", "Invalid ticket category."),
    };
  }

  const rawCode = input.orderCode ? cleanSingleLine(input.orderCode, 40).toUpperCase() : "";
  const orderCode = rawCode || null;
  if (category !== "other" && !orderCode) {
    return {
      ok: false,
      status: 400,
      reason: "order_code_required",
      error: pick(
        locale,
        "Kode pesanan Pedia (AXP-...) wajib diisi untuk kategori ini.",
        "Pedia order code (AXP-...) is required for this category.",
      ),
    };
  }
  if (orderCode && !/^AXP-\d{8}-[A-Z0-9]{8}$/.test(orderCode)) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_order_code",
      error: pick(
        locale,
        "Format kode pesanan Pedia tidak valid (contoh: AXP-20261206-XXXXXXXX).",
        "Invalid Pedia order code format (e.g. AXP-20261206-XXXXXXXX).",
      ),
    };
  }

  const message = cleanMessage(input.message, 1500);
  if (message.length < 8) {
    return {
      ok: false,
      status: 400,
      reason: "message_too_short",
      error: pick(
        locale,
        "Pesan kendala minimal 8 karakter agar tim dapat membantu dengan tepat.",
        "Ticket message must be at least 8 characters.",
      ),
    };
  }

  const rawSubject = cleanSingleLine(input.subject, 140);
  if (rawSubject && rawSubject.length < 4) {
    return {
      ok: false,
      status: 400,
      reason: "subject_too_short",
      error: pick(
        locale,
        "Subjek tiket minimal 4 karakter.",
        "Ticket subject must be at least 4 characters.",
      ),
    };
  }
  const subject = rawSubject || defaultSubjectFor(category, orderCode, locale);

  let orderRow: Record<string, unknown> | null = null;
  if (orderCode) {
    orderRow = await db
      .queryFirst(
        `SELECT o.code, o.buyer_user_id, o.sales_channel, o.telegram_user_id,
                i.supplier, i.supplier_order_id, i.status AS item_status
           FROM orders o
           LEFT JOIN pedia_order_items i ON i.order_code = o.code
          WHERE o.code = ? AND COALESCE(o.order_kind, 'apps') = 'pedia'
          LIMIT 1`,
        orderCode,
      )
      .catch(() => null);
    if (!orderRow || !(await isPediaOrderOwnedByBuyer(db, orderRow, input.buyerUserId))) {
      return {
        ok: false,
        status: 404,
        reason: "order_not_found",
        error: pick(
          locale,
          "Pesanan Pedia tidak ditemukan di akun Anda. Tautkan pesanan tamu dahulu jika perlu.",
          "Pedia order not found on your account. Link the guest order first if needed.",
        ),
      };
    }
  }

  const openCountRow = await db
    .queryFirst(
      `SELECT COUNT(*) AS n
         FROM pedia_tickets
        WHERE buyer_user_id = ? AND status IN ('open','forwarded','waiting_admin')`,
      input.buyerUserId,
    )
    .catch(() => null);
  if (Number(openCountRow?.n ?? 0) >= 5) {
    return {
      ok: false,
      status: 429,
      reason: "too_many_open_tickets",
      error: pick(
        locale,
        "Anda sudah memiliki 5 tiket aktif yang sedang diproses. Tunggu balasan sebelum membuat tiket baru.",
        "You already have 5 active tickets in progress. Please wait for a reply before opening another.",
      ),
    };
  }

  if (orderCode) {
    const dupe = await db
      .queryFirst(
        `SELECT ticket_code
           FROM pedia_tickets
          WHERE buyer_user_id = ? AND order_code = ? AND category = ?
            AND status IN ('open','forwarded','waiting_admin')
          LIMIT 1`,
        input.buyerUserId,
        orderCode,
        category,
      )
      .catch(() => null);
    if (dupe?.ticket_code) {
      return {
        ok: false,
        status: 409,
        reason: "duplicate_open_ticket",
        error: pick(
          locale,
          `Sudah ada tiket aktif (${String(dupe.ticket_code)}) untuk pesanan dan kategori ini.`,
          `There is already an active ticket (${String(dupe.ticket_code)}) for this order and category.`,
        ),
      };
    }
  }

  const ticketCode = generateTicketCode();
  const inserted = await db
    .execRun(
      `INSERT INTO pedia_tickets
         (ticket_code, buyer_user_id, order_code, category, subject, message, status, forward_status)
       VALUES (?, ?, ?, ?, ?, ?, 'open', 'pending')`,
      ticketCode,
      input.buyerUserId,
      orderCode,
      category,
      subject,
      message,
    )
    .catch(() => null);
  if (Number((inserted as { changes?: number })?.changes ?? 0) !== 1) {
    return {
      ok: false,
      status: 500,
      reason: "ticket_save_failed",
      error: pick(locale, "Gagal menyimpan tiket bantuan.", "Failed to save support ticket."),
    };
  }

  let finalStatus: "forwarded" | "waiting_admin" | "answered" = "waiting_admin";
  let forwardStatus: "forwarded" | "fallback_admin" | "not_applicable" = "not_applicable";
  let supplierTicketRef: string | null = null;
  let autoReplyText: string | null = null;

  // Attempt instant API automation when a ticket asks for refill or cancellation on an eligible order.
  if (orderCode && category === "refill") {
    const refillRes = await executePediaRefill(db, orderCode, locale).catch(() => null);
    if (refillRes?.ok) {
      finalStatus = "answered";
      forwardStatus = "forwarded";
      supplierTicketRef = `auto_${refillRes.mode}_refill`;
      autoReplyText = refillRes.message;
    }
  } else if (orderCode && category === "cancel") {
    const cancelRes = await executePediaOrderCancel(db, orderCode, locale, { actor: "member" }).catch(() => null);
    if (cancelRes?.ok) {
      finalStatus = "answered";
      forwardStatus = "forwarded";
      supplierTicketRef = `auto_${cancelRes.mode}_cancel`;
      autoReplyText = cancelRes.message;
    }
  }

  const supplierOrderId = orderRow?.supplier_order_id ? String(orderRow.supplier_order_id).trim() : "";
  if (!autoReplyText && orderRow?.supplier === "indosmm" && supplierOrderId) {
    try {
      const proxyRes = await callPediaProxy<{ accepted?: boolean; ok?: boolean; ticket_id?: string | number }>(
        "indosmm",
        "ticket_create",
        {
          order_id: supplierOrderId,
          parent_id: 1,
          subcategory_id: INDOSMM_TICKET_SUBCATEGORY[category],
          category,
          subject,
          message,
        },
        15_000,
        ticketCode,
      );
      if (proxyRes.ok && proxyRes.data?.accepted !== false && proxyRes.data?.ok !== false) {
        finalStatus = "forwarded";
        forwardStatus = "forwarded";
        supplierTicketRef =
          proxyRes.data?.ticket_id != null && String(proxyRes.data.ticket_id).trim()
            ? String(proxyRes.data.ticket_id).trim().slice(0, 80)
            : "forwarded";
      } else {
        forwardStatus = "fallback_admin";
      }
    } catch {
      forwardStatus = "fallback_admin";
    }
  }

  await db
    .execRun(
      `UPDATE pedia_tickets
          SET status = ?, forward_status = ?, supplier_ticket_ref = ?,
              admin_reply = COALESCE(?, admin_reply),
              replied_by = CASE WHEN ? IS NOT NULL THEN 'AXVARA Auto' ELSE replied_by END,
              replied_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE replied_at END,
              updated_at = datetime('now')
        WHERE ticket_code = ?`,
      finalStatus,
      forwardStatus,
      supplierTicketRef,
      autoReplyText,
      autoReplyText,
      autoReplyText,
      ticketCode,
    )
    .catch(() => undefined);

  if (finalStatus === "waiting_admin") {
    const adminHint =
      forwardStatus === "fallback_admin"
        ? `Tiket ${ticketCode} (${category}) antrean fallback admin untuk ${orderCode ?? "-"} (Order ID IndoSMM ${supplierOrderId || "-"}).`
        : `Tiket bantuan baru ${ticketCode} (${category}): ${subject}`;
    await notifyPediaNeedsCheck(db, orderCode ?? ticketCode, adminHint).catch(() => undefined);
  }

  const saved = await db
    .queryFirst(
      `SELECT ticket_code, order_code, category, subject, message, status,
              admin_reply, replied_at, created_at, updated_at
         FROM pedia_tickets
        WHERE ticket_code = ?`,
      ticketCode,
    )
    .catch(() => null);

  return {
    ok: true,
    ticket: saved
      ? mapMemberTicket(saved)
      : {
          ticketCode,
          orderCode,
          category,
          subject: whiteLabel(subject),
          message: whiteLabel(message),
          status: finalStatus === "answered" ? "dijawab" : "diproses",
          adminReply: autoReplyText,
          repliedAt: autoReplyText ? new Date().toISOString() : null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
    message:
      autoReplyText ??
      pick(
        locale,
        `Tiket ${ticketCode} diterima dan sedang diproses.`,
        `Ticket ${ticketCode} received and is being processed.`,
      ),
  };
}

export async function listAdminOpenPediaTickets(
  db: DatabaseAccess,
  limit = 50,
): Promise<AdminPediaTicketRow[]> {
  if (!db.d1) return [];
  const safeLimit = Math.min(Math.max(1, Math.floor(Number(limit) || 50)), 100);
  const rows = await db
    .queryAll(
      `SELECT t.*, bu.name AS buyer_name, bu.email AS buyer_email,
              pi.supplier_service_id, pi.supplier_order_id
         FROM pedia_tickets t
         LEFT JOIN buyer_users bu ON bu.id = t.buyer_user_id
         LEFT JOIN pedia_order_items pi ON pi.order_code = t.order_code
        WHERE t.status IN ('open','forwarded','waiting_admin')
        ORDER BY CASE t.status WHEN 'waiting_admin' THEN 0 WHEN 'open' THEN 1 ELSE 2 END,
                 t.created_at DESC, t.id DESC
        LIMIT ?`,
      safeLimit,
    )
    .catch(() => []);
  return rows.map((r) => ({
    ticket_code: String(r.ticket_code),
    buyer_user_id: String(r.buyer_user_id),
    buyer_name: r.buyer_name ? String(r.buyer_name) : null,
    buyer_email:
      r.buyer_email && !String(r.buyer_email).endsWith(".invalid") ? String(r.buyer_email) : null,
    order_code: r.order_code ? String(r.order_code) : null,
    supplier_service_id:
      r.supplier_service_id != null ? Number(r.supplier_service_id) : null,
    supplier_order_id: r.supplier_order_id ? String(r.supplier_order_id) : null,
    category: (PEDIA_TICKET_CATEGORIES as readonly string[]).includes(String(r.category))
      ? (String(r.category) as PediaTicketCategory)
      : "other",
    subject: String(r.subject ?? ""),
    message: String(r.message ?? ""),
    status: String(r.status ?? "open"),
    forward_status: String(r.forward_status ?? "pending"),
    supplier_ticket_ref: r.supplier_ticket_ref ? String(r.supplier_ticket_ref) : null,
    admin_reply: r.admin_reply ? String(r.admin_reply) : null,
    replied_by: r.replied_by ? String(r.replied_by) : null,
    replied_at: r.replied_at ? String(r.replied_at) : null,
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
  }));
}

async function notifyBuyerTicketReply(
  db: DatabaseAccess,
  buyerUserId: string,
  ticketCode: string,
  orderCode: string | null,
  replyText: string,
): Promise<void> {
  if (process.env.TELEGRAM_BOT_ENABLED !== "true" || !process.env.TELEGRAM_BOT_TOKEN) return;
  const link = await db
    .queryFirst(
      `SELECT wa.telegram_user_id
         FROM wallet_accounts wa
         JOIN buyer_users bu ON bu.id = wa.buyer_id AND bu.deleted_at IS NULL
        WHERE wa.buyer_id = ? AND wa.telegram_user_id IS NOT NULL
        LIMIT 1`,
      buyerUserId,
    )
    .catch(() => null);
  const tgId = link?.telegram_user_id ? String(link.telegram_user_id) : "";
  if (!/^[1-9]\d*$/.test(tgId)) return;
  const { sendMessage } = await import("@/lib/telegram/api");
  const lines = [
    `🎫 <b>Balasan Tiket Bantuan ${escapeHtml(ticketCode)}</b>`,
    ...(orderCode ? [`Pesanan: <code>${escapeHtml(orderCode)}</code>`] : []),
    ``,
    escapeHtml(whiteLabel(replyText).slice(0, 800)),
  ];
  await sendMessage({ chat_id: tgId, text: lines.join("\n"), parse_mode: "HTML" }).catch(
    () => undefined,
  );
}

export async function replyPediaTicket(
  db: DatabaseAccess,
  input: {
    ticketCode: string;
    adminEmail: string;
    reply: string;
    close?: boolean;
  },
): Promise<{ ok: true; status: "answered" | "closed" } | { ok: false; status: 400 | 404; error: string }> {
  const cleanReply = cleanMessage(input.reply, 1500);
  if (cleanReply.length < 2) {
    return { ok: false, status: 400, error: "reply_too_short" };
  }
  const existing = await db
    .queryFirst(
      `SELECT buyer_user_id, order_code FROM pedia_tickets WHERE ticket_code = ?`,
      input.ticketCode,
    )
    .catch(() => null);
  if (!existing) return { ok: false, status: 404, error: "not_found" };

  const nextStatus = input.close ? "closed" : "answered";
  const changed = await db.execRun(
    `UPDATE pedia_tickets
        SET admin_reply = ?, replied_by = ?, replied_at = datetime('now'),
            status = ?, updated_at = datetime('now')
      WHERE ticket_code = ?`,
    cleanReply,
    input.adminEmail,
    nextStatus,
    input.ticketCode,
  );
  if (Number((changed as { changes?: number })?.changes ?? 0) !== 1) {
    return { ok: false, status: 404, error: "not_found" };
  }

  await notifyBuyerTicketReply(
    db,
    String(existing.buyer_user_id),
    input.ticketCode,
    existing.order_code ? String(existing.order_code) : null,
    cleanReply,
  ).catch(() => undefined);

  return { ok: true, status: nextStatus };
}

export async function closePediaTicket(
  db: DatabaseAccess,
  input: { ticketCode: string; adminEmail: string; note?: string },
): Promise<{ ok: true } | { ok: false; status: 404; error: string }> {
  const cleanNote = input.note ? cleanMessage(input.note, 1500) : null;
  const changed = await db.execRun(
    `UPDATE pedia_tickets
        SET status = 'closed',
            admin_reply = COALESCE(admin_reply, ?),
            replied_by = COALESCE(replied_by, ?),
            replied_at = COALESCE(replied_at, datetime('now')),
            updated_at = datetime('now')
      WHERE ticket_code = ?`,
    cleanNote,
    input.adminEmail,
    input.ticketCode,
  );
  if (Number((changed as { changes?: number })?.changes ?? 0) !== 1) {
    return { ok: false, status: 404, error: "not_found" };
  }
  return { ok: true };
}

export async function retryForwardPediaTicket(
  db: DatabaseAccess,
  ticketCode: string,
): Promise<
  | { ok: true; supplierTicketRef: string }
  | { ok: false; status: 404 | 409 | 502; error: string }
> {
  const row = await db
    .queryFirst(
      `SELECT t.ticket_code, t.order_code, t.category, t.subject, t.message,
              t.status, t.forward_status, pi.supplier, pi.supplier_order_id
         FROM pedia_tickets t
         LEFT JOIN pedia_order_items pi ON pi.order_code = t.order_code
        WHERE t.ticket_code = ?`,
      ticketCode,
    )
    .catch(() => null);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (row.status === "answered" || row.status === "closed") {
    return { ok: false, status: 409, error: "ticket_already_resolved" };
  }
  const sid = row.supplier_order_id ? String(row.supplier_order_id).trim() : "";
  if (row.supplier !== "indosmm" || !sid) {
    return { ok: false, status: 409, error: "supplier_order_missing" };
  }
  if (row.forward_status === "forwarded") {
    return { ok: false, status: 409, error: "already_forwarded" };
  }
  const cat = (PEDIA_TICKET_CATEGORIES as readonly string[]).includes(String(row.category))
    ? (String(row.category) as PediaTicketCategory)
    : "other";
  const res = await callPediaProxy<{ accepted?: boolean; ok?: boolean; ticket_id?: string | number }>(
    "indosmm",
    "ticket_create",
    {
      order_id: sid,
      parent_id: 1,
      subcategory_id: INDOSMM_TICKET_SUBCATEGORY[cat],
      category: cat,
      subject: String(row.subject ?? ""),
      message: String(row.message ?? ""),
    },
    15_000,
    `${ticketCode}:retry`,
  );
  if (!res.ok || res.data?.accepted === false || res.data?.ok === false) {
    return { ok: false, status: 502, error: "proxy_failed" };
  }
  const ref =
    res.data?.ticket_id != null && String(res.data.ticket_id).trim()
      ? String(res.data.ticket_id).trim().slice(0, 80)
      : "forwarded";
  await db.execRun(
    `UPDATE pedia_tickets
        SET status = 'forwarded', forward_status = 'forwarded', supplier_ticket_ref = ?, updated_at = datetime('now')
      WHERE ticket_code = ?`,
    ref,
    ticketCode,
  );
  return { ok: true, supplierTicketRef: ref };
}
