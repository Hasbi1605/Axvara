import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { createDatabaseAccess } from "@/lib/db-access";
import { readJsonBody } from "@/lib/http-body";
import { creditWallet, debitWallet } from "@/lib/wallet";
import { unlinkBuyerTelegram } from "@/lib/wallet/link";
import { recordSecurityEvent, securitySubject } from "@/lib/security-events";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function jsonAdmin(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reset_pin"),
    buyerId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  }),
  z.object({
    action: z.literal("unlink_telegram"),
    buyerId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  }),
  z.object({
    action: z.literal("adjust_wallet"),
    buyerId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    walletKind: z.enum(["shopping", "affiliate"]),
    direction: z.enum(["credit", "debit"]),
    amount: z.coerce.number().int().min(1).max(100_000_000),
    reason: z.enum(["admin_adjustment", "refund", "affiliate_commission"]).default("admin_adjustment"),
    reference: z.string().regex(/^[a-zA-Z0-9:_./-]{1,120}$/).optional(),
    idempotencyKey: z.string().regex(/^[a-zA-Z0-9:_./-]{8,160}$/),
  }),
]);

export async function GET(req: NextRequest) {
  if (!(await requireAdmin(req))) return jsonAdmin({ error: "Unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.d1) return jsonAdmin({ error: "database_unavailable" }, 503);

  const url = new URL(req.url);
  const buyerId = url.searchParams.get("buyerId")?.trim() || null;

  if (buyerId) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(buyerId)) {
      return jsonAdmin({ error: "buyerId tidak valid" }, 400);
    }
    const member = await db.queryFirst(
      `SELECT bu.id, bu.email, bu.name, bu.whatsapp, bu.referral_code, bu.referred_by_code,
              bu.pin_hash IS NOT NULL AS has_pin, bu.pin_failed_attempts, bu.pin_locked_until,
              bu.deleted_at, bu.created_at, bu.updated_at,
              wa.id AS wallet_account_id, wa.telegram_user_id,
              COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1), 0) AS shopping_balance,
              COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='affiliate' ORDER BY id DESC LIMIT 1), 0) AS affiliate_balance,
              (SELECT COUNT(*) FROM orders o WHERE o.buyer_user_id=bu.id AND COALESCE(o.order_kind,'apps')!='wallet_topup') AS order_count,
              (SELECT COUNT(*) FROM buyer_users r WHERE r.referred_by_code=bu.referral_code AND r.deleted_at IS NULL) AS referred_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id
        WHERE bu.id=?`,
      buyerId,
    );
    if (!member) return jsonAdmin({ error: "Member tidak ditemukan" }, 404);

    const ledger = member.wallet_account_id
      ? await db.queryAll(
          `SELECT id, wallet_kind, amount, balance_after, reason, reference, idempotency_key, created_at
             FROM wallet_ledger
            WHERE wallet_account_id=?
            ORDER BY id DESC
            LIMIT 50`,
          member.wallet_account_id,
        )
      : [];

    return jsonAdmin({
      member: {
        id: String(member.id),
        email: String(member.email),
        name: String(member.name),
        whatsapp: member.whatsapp ? String(member.whatsapp) : null,
        referralCode: String(member.referral_code),
        referredByCode: member.referred_by_code ? String(member.referred_by_code) : null,
        hasPin: Boolean(Number(member.has_pin)),
        pinFailedAttempts: Number(member.pin_failed_attempts ?? 0),
        pinLockedUntil: member.pin_locked_until ? String(member.pin_locked_until) : null,
        deletedAt: member.deleted_at ? String(member.deleted_at) : null,
        createdAt: String(member.created_at),
        telegramUserId: member.telegram_user_id ? String(member.telegram_user_id) : null,
        shoppingBalance: Number(member.shopping_balance ?? 0),
        affiliateBalance: Number(member.affiliate_balance ?? 0),
        orderCount: Number(member.order_count ?? 0),
        referredCount: Number(member.referred_count ?? 0),
      },
      ledger: ledger.map((row) => ({
        id: Number(row.id),
        walletKind: String(row.wallet_kind),
        amount: Number(row.amount),
        balanceAfter: Number(row.balance_after),
        reason: String(row.reason),
        reference: row.reference ? String(row.reference) : null,
        idempotencyKey: String(row.idempotency_key),
        createdAt: String(row.created_at),
      })),
    });
  }

  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "30", 10);
  const offsetRaw = Number.parseInt(url.searchParams.get("offset") ?? "0", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 30;
  const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? Math.min(offsetRaw, 10_000) : 0;

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    const like = `%${q.toLowerCase()}%`;
    where.push("(lower(bu.email) LIKE ? OR lower(bu.name) LIKE ? OR lower(bu.referral_code) LIKE ? OR lower(bu.id) LIKE ? OR COALESCE(wa.telegram_user_id,'') LIKE ?)");
    params.push(like, like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [rows, totals] = await Promise.all([
    db.queryAll(
      `SELECT bu.id, bu.email, bu.name, bu.whatsapp, bu.referral_code,
              bu.pin_hash IS NOT NULL AS has_pin, bu.pin_locked_until, bu.deleted_at, bu.created_at,
              wa.telegram_user_id,
              COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='shopping' ORDER BY id DESC LIMIT 1), 0) AS shopping_balance,
              COALESCE((SELECT balance_after FROM wallet_ledger WHERE wallet_account_id=wa.id AND wallet_kind='affiliate' ORDER BY id DESC LIMIT 1), 0) AS affiliate_balance,
              (SELECT COUNT(*) FROM orders o WHERE o.buyer_user_id=bu.id AND COALESCE(o.order_kind,'apps')!='wallet_topup') AS order_count,
              (SELECT COUNT(*) FROM buyer_users r WHERE r.referred_by_code=bu.referral_code AND r.deleted_at IS NULL) AS referred_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id
         ${whereSql}
        ORDER BY bu.created_at DESC
        LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    db.queryFirst(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN bu.deleted_at IS NULL THEN 1 ELSE 0 END) AS active_count
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id=bu.id
         ${whereSql}`,
      ...params,
    ),
  ]);

  return jsonAdmin({
    members: rows.map((row) => ({
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      whatsapp: row.whatsapp ? String(row.whatsapp) : null,
      referralCode: String(row.referral_code),
      hasPin: Boolean(Number(row.has_pin)),
      pinLockedUntil: row.pin_locked_until ? String(row.pin_locked_until) : null,
      deletedAt: row.deleted_at ? String(row.deleted_at) : null,
      createdAt: String(row.created_at),
      telegramUserId: row.telegram_user_id ? String(row.telegram_user_id) : null,
      shoppingBalance: Number(row.shopping_balance ?? 0),
      affiliateBalance: Number(row.affiliate_balance ?? 0),
      orderCount: Number(row.order_count ?? 0),
      referredCount: Number(row.referred_count ?? 0),
    })),
    total: Number(totals?.total ?? 0),
    activeCount: Number(totals?.active_count ?? 0),
    limit,
    offset,
  });
}

export async function POST(req: NextRequest) {
  if (!(await requireAdmin(req))) return jsonAdmin({ error: "Unauthorized" }, 401);
  const db = createDatabaseAccess();
  if (!db.d1) return jsonAdmin({ error: "database_unavailable" }, 503);

  const body = await readJsonBody(req, 4_000);
  if (!body.ok) return body.response;
  const parsed = postSchema.safeParse(body.data);
  if (!parsed.success) {
    return jsonAdmin({ error: parsed.error.issues[0]?.message ?? "Payload tidak valid" }, 400);
  }

  const data = parsed.data;
  const target = await db.queryFirst("SELECT id, deleted_at FROM buyer_users WHERE id=?", data.buyerId);
  if (!target) return jsonAdmin({ error: "Member tidak ditemukan" }, 404);

  if (data.action === "reset_pin") {
    await db.execRun(
      `UPDATE buyer_users
          SET pin_hash=NULL, pin_failed_attempts=0, pin_locked_until=NULL, updated_at=datetime('now')
        WHERE id=?`,
      data.buyerId,
    );
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-reset-pin", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "reset_pin", buyerId: data.buyerId });
  }

  if (data.action === "unlink_telegram") {
    const result = await unlinkBuyerTelegram(db, data.buyerId);
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-unlink-tg", data.buyerId),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "unlink_telegram", unlinked: result, buyerId: data.buyerId });
  }

  if (target.deleted_at) {
    return jsonAdmin({ error: "Akun member sudah dihapus; mutasi saldo tidak diizinkan." }, 409);
  }

  try {
    const fn = data.direction === "credit" ? creditWallet : debitWallet;
    const outcome = await fn(db, {
      identity: { kind: "buyer", id: data.buyerId },
      wallet: data.walletKind,
      amount: data.amount,
      reason: data.reason,
      reference: data.reference ?? "ADMIN",
      idempotencyKey: `wallet:admin:${data.idempotencyKey}`,
    });
    await recordSecurityEvent(
      "admin_authorized",
      await securitySubject("admin-member-wallet-adjust", `${data.buyerId}:${data.direction}:${data.walletKind}`),
      "/api/admin/members",
      "POST",
      db,
    );
    return jsonAdmin({ ok: true, action: "adjust_wallet", outcome, buyerId: data.buyerId });
  } catch (error) {
    const msg = String(error);
    if (msg.includes("wallet_insufficient_funds")) {
      return jsonAdmin({ error: "Saldo member tidak mencukupi untuk debit ini." }, 409);
    }
    if (msg.includes("wallet_idempotency_conflict")) {
      return jsonAdmin({ error: "Idempotency key sudah dipakai dengan parameter berbeda." }, 409);
    }
    return jsonAdmin({ error: "Gagal memutasi saldo member." }, 503);
  }
}
