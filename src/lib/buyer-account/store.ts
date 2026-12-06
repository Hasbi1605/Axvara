import { hashPasswordPbkdf2, verifyPassword } from "@/lib/auth";
import type { DatabaseAccess } from "@/lib/db-access";
import { isValidWaNumber, normalizeWa } from "@/lib/order-contact";
import { LOCKOUT_MS, MAX_PIN_FAILURES, sanitizeReferralCode } from "./config";

const REFERRAL_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export type BuyerAccountStatus = "active" | "suspended" | "deactivated" | "banned";
export type EffectiveBuyerAccountStatus = BuyerAccountStatus | "deleted";

export type BuyerNotifPrefs = {
  orders: boolean;
  topup: boolean;
  affiliate: boolean;
};

export type BuyerUserRecord = {
  id: string;
  email: string;
  name: string;
  whatsapp: string;
  referral_code: string;
  referred_by_code: string | null;
  pin_hash: string | null;
  pin_failed_attempts: number;
  pin_locked_until: string | null;
  notif_prefs_json: string;
  account_status: BuyerAccountStatus;
  suspended_until: string | null;
  status_reason: string | null;
  status_updated_at: string | null;
  admin_notes: string | null;
  session_epoch: number;
  payout_bank_code: string | null;
  payout_account_number: string | null;
  payout_account_name: string | null;
  payout_bank_locked_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type BuyerSessionPublic = {
  id: string;
  label: string;
  location: string;
  lastActive: string;
  current: boolean;
};

interface AccountBackend {
  findUserById(id: string): Promise<BuyerUserRecord | null>;
  resolveValidReferrerCode(candidateCode: string, newUserId: string): Promise<string | null>;
  insertUser(user: BuyerUserRecord): Promise<void>;
  updateUserIdentityEmail(userId: string, email: string, nowIso: string): Promise<void>;
  recordPinFailureAtomic(
    userId: string,
    nowIso: string,
    lockUntilIso: string,
    maxFailures: number,
  ): Promise<void>;
  resetPinFailures(userId: string, nowIso: string): Promise<void>;
  savePinHash(userId: string, pinHash: string | null, nowIso: string): Promise<void>;
  updateUserProfile(
    userId: string,
    params: { name: string; whatsapp: string; notifPrefsJson: string; nowIso: string },
  ): Promise<void>;
  savePayoutBankLocked(
    userId: string,
    params: { bankCode: string; accountNumber: string; accountName: string; nowIso: string },
  ): Promise<boolean>;
  anonymizeOrDeleteUser(userId: string, nowIso: string): Promise<void>;
}

function parseSqliteOrIsoMs(iso: string | null | undefined): number {
  if (!iso) return NaN;
  const text = String(iso).trim();
  if (!text) return NaN;
  const normalized = text.includes("T") ? text : `${text.replace(" ", "T")}Z`;
  return Date.parse(normalized);
}

/** Resolve effective account status, auto-expiring elapsed time-limited suspensions. */
export function resolveEffectiveBuyerStatus(
  user: Pick<BuyerUserRecord, "deleted_at" | "account_status" | "suspended_until">,
  nowMs = Date.now(),
): EffectiveBuyerAccountStatus {
  if (user.deleted_at) return "deleted";
  const raw = user.account_status ?? "active";
  if (raw === "suspended") {
    if (user.suspended_until) {
      const untilMs = parseSqliteOrIsoMs(user.suspended_until);
      if (Number.isFinite(untilMs) && untilMs <= nowMs) return "active";
    }
    return "suspended";
  }
  if (raw === "deactivated" || raw === "banned") return raw;
  return "active";
}

/** Canonical SQL predicate matching active (non-deleted, non-blocked, non-suspended) buyer_users rows. */
export function activeBuyerSqlCondition(alias = "b"): string {
  const p = alias ? `${alias}.` : "";
  return `${p}deleted_at IS NULL AND (COALESCE(${p}account_status,'active')='active' OR (${p}account_status='suspended' AND ${p}suspended_until IS NOT NULL AND julianday(${p}suspended_until)<=julianday('now')))`;
}

function asIso(ms: number): string {
  return new Date(ms).toISOString();
}

function isFutureIso(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t > nowMs;
}

function randomInt(maxExclusive: number): number {
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % maxExclusive;
  }
}

export function generateReferralCode(seedName: string): string {
  const alpha = seedName.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  const prefix = alpha.length >= 2 ? alpha : "AXV";
  let suffix = "";
  const need = Math.max(4, 8 - prefix.length);
  for (let i = 0; i < need; i++) {
    suffix += REFERRAL_ALPHABET[randomInt(REFERRAL_ALPHABET.length)];
  }
  return `${prefix}${suffix}`;
}

export function isWeakPin(pin: string): boolean {
  return (
    !/^\d{6}$/.test(pin) ||
    /^(\d)\1{5}$/.test(pin) ||
    pin === "123456" ||
    pin === "654321" ||
    pin === "012345" ||
    pin === "543210"
  );
}

function defaultNameFromEmail(email: string): string {
  const local = email.split("@")[0]?.replace(/[._+-]+/g, " ").trim() || "Pengguna AXVARA";
  return local
    .split(/\s+/)
    .slice(0, 3)
    .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ""))
    .join(" ")
    .slice(0, 80);
}

function mapUserRow(row: Record<string, unknown> | null): BuyerUserRecord | null {
  if (!row) return null;
  const rawStatus = String(row.account_status ?? "active");
  const accountStatus: BuyerAccountStatus =
    rawStatus === "suspended" || rawStatus === "deactivated" || rawStatus === "banned"
      ? rawStatus
      : "active";
  const rawEpoch = Number(row.session_epoch ?? 1);
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    whatsapp: String(row.whatsapp ?? ""),
    referral_code: String(row.referral_code),
    referred_by_code: row.referred_by_code == null ? null : String(row.referred_by_code),
    pin_hash: row.pin_hash == null ? null : String(row.pin_hash),
    pin_failed_attempts: Number(row.pin_failed_attempts ?? 0),
    pin_locked_until: row.pin_locked_until == null ? null : String(row.pin_locked_until),
    notif_prefs_json: String(row.notif_prefs_json ?? '{"orders":true,"topup":true,"affiliate":true}'),
    account_status: accountStatus,
    suspended_until: row.suspended_until == null ? null : String(row.suspended_until),
    status_reason: row.status_reason == null ? null : String(row.status_reason),
    status_updated_at: row.status_updated_at == null ? null : String(row.status_updated_at),
    admin_notes: row.admin_notes == null ? null : String(row.admin_notes),
    session_epoch: Number.isSafeInteger(rawEpoch) && rawEpoch >= 1 ? rawEpoch : 1,
    payout_bank_code: row.payout_bank_code == null ? null : String(row.payout_bank_code),
    payout_account_number: row.payout_account_number == null ? null : String(row.payout_account_number),
    payout_account_name: row.payout_account_name == null ? null : String(row.payout_account_name),
    payout_bank_locked_at: row.payout_bank_locked_at == null ? null : String(row.payout_bank_locked_at),
    deleted_at: row.deleted_at == null ? null : String(row.deleted_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function createD1Backend(db: DatabaseAccess): AccountBackend {
  const d1 = db.d1;
  if (!d1) throw new Error("buyer_store_unavailable");
  return {
    async findUserById(id) {
      return mapUserRow(await db.queryFirst("SELECT * FROM buyer_users WHERE id=?", id));
    },
    async resolveValidReferrerCode(candidateCode, newUserId) {
      const referrer = await db.queryFirst(
        `SELECT bu.id, bu.referral_code, wa.telegram_user_id AS ref_tg_id
         FROM buyer_users bu
         LEFT JOIN wallet_accounts wa ON wa.buyer_id = bu.id
         WHERE bu.referral_code = ? AND ${activeBuyerSqlCondition("bu")}`,
        candidateCode,
      );
      if (!referrer) return null;
      if (String(referrer.id) === newUserId) return null;
      if (referrer.ref_tg_id) {
        const sameTg = await db.queryFirst(
          "SELECT 1 FROM wallet_accounts WHERE buyer_id = ? AND telegram_user_id = ?",
          newUserId,
          String(referrer.ref_tg_id),
        );
        if (sameTg) return null;
      }
      return String(referrer.referral_code);
    },
    async insertUser(user) {
      await db.execRun(
        `INSERT INTO buyer_users
         (id,email,name,whatsapp,referral_code,referred_by_code,pin_hash,
          pin_failed_attempts,pin_locked_until,notif_prefs_json,
          account_status,suspended_until,status_reason,status_updated_at,admin_notes,session_epoch,
          deleted_at,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        user.id,
        user.email,
        user.name,
        user.whatsapp,
        user.referral_code,
        user.referred_by_code,
        user.pin_hash,
        user.pin_failed_attempts,
        user.pin_locked_until,
        user.notif_prefs_json,
        user.account_status,
        user.suspended_until,
        user.status_reason,
        user.status_updated_at,
        user.admin_notes,
        user.session_epoch,
        user.deleted_at,
        user.created_at,
        user.updated_at,
      );
    },
    async updateUserIdentityEmail(userId, email, nowIso) {
      await db.execRun(
        `UPDATE buyer_users SET email=?, updated_at=? WHERE id=?`,
        email,
        nowIso,
        userId,
      );
    },
    async recordPinFailureAtomic(userId, nowIso, lockUntilIso, maxFailures) {
      await db.execRun(
        `UPDATE buyer_users
         SET pin_failed_attempts = CASE
               WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ? THEN 1
               ELSE pin_failed_attempts + 1
             END,
             pin_locked_until = CASE
               WHEN (CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ? THEN 1 ELSE pin_failed_attempts + 1 END) >= ?
               THEN ?
               ELSE NULL
             END,
             updated_at = ?
         WHERE id = ?`,
        nowIso,
        nowIso,
        maxFailures,
        lockUntilIso,
        nowIso,
        userId,
      );
    },
    async resetPinFailures(userId, nowIso) {
      await db.execRun(
        `UPDATE buyer_users
         SET pin_failed_attempts=0, pin_locked_until=NULL, updated_at=?
         WHERE id=?
           AND (pin_failed_attempts>0 OR pin_locked_until IS NOT NULL)
           AND (pin_locked_until IS NULL OR pin_locked_until<=?)`,
        nowIso,
        userId,
        nowIso,
      );
    },
    async savePinHash(userId, pinHash, nowIso) {
      await db.execRun(
        `UPDATE buyer_users SET pin_hash=?, pin_failed_attempts=0, pin_locked_until=NULL, updated_at=? WHERE id=?`,
        pinHash,
        nowIso,
        userId,
      );
    },
    async updateUserProfile(userId, { name, whatsapp, notifPrefsJson, nowIso }) {
      await db.execRun(
        `UPDATE buyer_users SET name=?, whatsapp=?, notif_prefs_json=?, updated_at=? WHERE id=?`,
        name,
        whatsapp,
        notifPrefsJson,
        nowIso,
        userId,
      );
    },
    async savePayoutBankLocked(userId, { bankCode, accountNumber, accountName, nowIso }) {
      const res = await db.execRun(
        `UPDATE buyer_users
            SET payout_bank_code=?, payout_account_number=?, payout_account_name=?,
                payout_bank_locked_at=?, updated_at=?
          WHERE id=? AND payout_bank_locked_at IS NULL`,
        bankCode,
        accountNumber,
        accountName,
        nowIso,
        nowIso,
        userId,
      );
      return Number(res.changes) === 1;
    },
    async anonymizeOrDeleteUser(userId, nowIso) {
      const hasWallet = await db.queryFirst("SELECT id FROM wallet_accounts WHERE buyer_id=? LIMIT 1", userId);
      if (hasWallet) {
        await d1.batch([
          d1.prepare("UPDATE wallet_accounts SET telegram_user_id=NULL WHERE buyer_id=?").bind(userId),
          d1.prepare("DELETE FROM wallet_link_challenges WHERE buyer_id=?").bind(userId),
          d1
            .prepare(
              `UPDATE buyer_users
               SET email=?, name='Akun Dihapus', whatsapp='', pin_hash=NULL,
                   pin_failed_attempts=0, pin_locked_until=NULL,
                   payout_bank_code=NULL, payout_account_number=NULL,
                   payout_account_name=NULL, payout_bank_locked_at=NULL,
                   deleted_at=?, updated_at=?
               WHERE id=?`,
            )
            .bind(`deleted+${userId}@deleted.axvara.invalid`, nowIso, nowIso, userId),
        ]);
      } else {
        await d1.batch([
          d1.prepare("DELETE FROM wallet_link_challenges WHERE buyer_id=?").bind(userId),
          d1.prepare("DELETE FROM buyer_users WHERE id=?").bind(userId),
        ]);
      }
    },
  };
}

type DevMemoryState = {
  users: Map<string, BuyerUserRecord>;
};

const DEV_STATE_SYMBOL = Symbol.for("axvara.dev.buyer.clerk.store");

function getDevState(): DevMemoryState {
  const host = globalThis as unknown as Record<symbol, DevMemoryState | undefined>;
  if (!host[DEV_STATE_SYMBOL]) {
    host[DEV_STATE_SYMBOL] = { users: new Map() };
  }
  return host[DEV_STATE_SYMBOL]!;
}

export function clearDevBuyerStoreForTest(): void {
  const host = globalThis as unknown as Record<symbol, DevMemoryState | undefined>;
  delete host[DEV_STATE_SYMBOL];
}

function createDevMemoryBackend(): AccountBackend {
  return {
    async findUserById(id) {
      const u = getDevState().users.get(id);
      return u ? { ...u } : null;
    },
    async resolveValidReferrerCode(candidateCode, newUserId) {
      for (const existing of getDevState().users.values()) {
        if (
          existing.referral_code === candidateCode &&
          resolveEffectiveBuyerStatus(existing) === "active" &&
          existing.id !== newUserId
        ) {
          return existing.referral_code;
        }
      }
      return null;
    },
    async insertUser(user) {
      const state = getDevState();
      for (const existing of state.users.values()) {
        if (existing.id === user.id) throw new Error("UNIQUE constraint failed: buyer_users.id");
        if (existing.referral_code === user.referral_code) throw new Error("UNIQUE constraint failed: buyer_users.referral_code");
      }
      state.users.set(user.id, { ...user });
    },
    async updateUserIdentityEmail(userId, email, nowIso) {
      const u = getDevState().users.get(userId);
      if (!u) return;
      u.email = email;
      u.updated_at = nowIso;
    },
    async recordPinFailureAtomic(userId, nowIso, lockUntilIso, maxFailures) {
      const u = getDevState().users.get(userId);
      if (!u) return;
      const expired = Boolean(u.pin_locked_until && u.pin_locked_until <= nowIso);
      const next = expired ? 1 : u.pin_failed_attempts + 1;
      u.pin_failed_attempts = next;
      u.pin_locked_until = next >= maxFailures ? lockUntilIso : null;
      u.updated_at = nowIso;
    },
    async resetPinFailures(userId, nowIso) {
      const u = getDevState().users.get(userId);
      if (!u) return;
      if (u.pin_locked_until && u.pin_locked_until > nowIso) return;
      u.pin_failed_attempts = 0;
      u.pin_locked_until = null;
      u.updated_at = nowIso;
    },
    async savePinHash(userId, pinHash, nowIso) {
      const u = getDevState().users.get(userId);
      if (!u) return;
      u.pin_hash = pinHash;
      u.pin_failed_attempts = 0;
      u.pin_locked_until = null;
      u.updated_at = nowIso;
    },
    async updateUserProfile(userId, { name, whatsapp, notifPrefsJson, nowIso }) {
      const u = getDevState().users.get(userId);
      if (!u) return;
      u.name = name;
      u.whatsapp = whatsapp;
      u.notif_prefs_json = notifPrefsJson;
      u.updated_at = nowIso;
    },
    async savePayoutBankLocked(userId, { bankCode, accountNumber, accountName, nowIso }) {
      const u = getDevState().users.get(userId);
      if (!u || u.payout_bank_locked_at) return false;
      u.payout_bank_code = bankCode;
      u.payout_account_number = accountNumber;
      u.payout_account_name = accountName;
      u.payout_bank_locked_at = nowIso;
      u.updated_at = nowIso;
      return true;
    },
    async anonymizeOrDeleteUser(userId) {
      getDevState().users.delete(userId);
    },
  };
}

export class BuyerProfileStore {
  constructor(private readonly backend: AccountBackend) {}

  async findById(userId: string): Promise<BuyerUserRecord | null> {
    return this.backend.findUserById(userId);
  }

  async ensureUserFromClerk(params: {
    clerkUserId: string;
    email: string;
    name?: string | null;
    referredByCode?: string | null;
    nowMs?: number;
  }): Promise<BuyerUserRecord> {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = asIso(nowMs);
    const email = params.email.trim().toLowerCase();
    const existing = await this.backend.findUserById(params.clerkUserId);
    if (existing) {
      const targetEmail = email || `${existing.id}@users.axvara.invalid`;
      if (!existing.deleted_at && existing.email !== targetEmail) {
        await this.backend.updateUserIdentityEmail(existing.id, targetEmail, nowIso);
        return (await this.backend.findUserById(existing.id)) ?? existing;
      }
      return existing;
    }

    const displayName = (params.name?.trim() || defaultNameFromEmail(email)).slice(0, 80);
    const cleanRef = sanitizeReferralCode(params.referredByCode);
    const validatedRef = cleanRef
      ? await this.backend.resolveValidReferrerCode(cleanRef, params.clerkUserId)
      : null;

    for (let attempt = 0; attempt < 5; attempt++) {
      const referralCode = generateReferralCode(displayName);
      if (validatedRef && referralCode === validatedRef) continue;
      const user: BuyerUserRecord = {
        id: params.clerkUserId,
        email: email || `${params.clerkUserId}@users.axvara.invalid`,
        name: displayName,
        whatsapp: "",
        referral_code: referralCode,
        referred_by_code: validatedRef,
        pin_hash: null,
        pin_failed_attempts: 0,
        pin_locked_until: null,
        notif_prefs_json: JSON.stringify({ orders: true, topup: true, affiliate: true }),
        account_status: "active",
        suspended_until: null,
        status_reason: null,
        status_updated_at: null,
        admin_notes: null,
        session_epoch: 1,
        payout_bank_code: null,
        payout_account_number: null,
        payout_account_name: null,
        payout_bank_locked_at: null,
        deleted_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      try {
        await this.backend.insertUser(user);
        return user;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("referral_code") && attempt < 4) continue;
        if (msg.includes("buyer_users.id")) {
          const raced = await this.backend.findUserById(params.clerkUserId);
          if (raced && raced.id === params.clerkUserId) return raced;
        }
        throw err;
      }
    }
    throw new Error("failed_to_provision_buyer_profile");
  }

  async updateProfile(params: {
    user: BuyerUserRecord;
    name?: string;
    whatsapp?: string;
    notifPrefs?: Partial<BuyerNotifPrefs>;
    nowMs?: number;
  }): Promise<BuyerUserRecord> {
    const nowMs = params.nowMs ?? Date.now();
    const currentPrefs = parseNotifPrefs(params.user.notif_prefs_json);
    const nextPrefs: BuyerNotifPrefs = {
      orders: params.notifPrefs?.orders ?? currentPrefs.orders,
      topup: params.notifPrefs?.topup ?? currentPrefs.topup,
      affiliate: params.notifPrefs?.affiliate ?? currentPrefs.affiliate,
    };
    const nextName = params.name !== undefined ? params.name.trim().slice(0, 80) : params.user.name;
    const nextWa =
      params.whatsapp !== undefined
        ? params.whatsapp.trim() === ""
          ? ""
          : isValidWaNumber(params.whatsapp)
            ? normalizeWa(params.whatsapp)
            : params.whatsapp.trim().slice(0, 24)
        : params.user.whatsapp;
    await this.backend.updateUserProfile(params.user.id, {
      name: nextName,
      whatsapp: nextWa,
      notifPrefsJson: JSON.stringify(nextPrefs),
      nowIso: asIso(nowMs),
    });
    return (await this.backend.findUserById(params.user.id)) ?? params.user;
  }

  async savePayoutBank(params: {
    user: BuyerUserRecord;
    bankCode: string;
    accountNumber: string;
    accountName: string;
    nowMs?: number;
  }): Promise<{ ok: true; user: BuyerUserRecord } | { ok: false; reason: "already_locked" }> {
    const nowIso = asIso(params.nowMs ?? Date.now());
    const saved = await this.backend.savePayoutBankLocked(params.user.id, {
      bankCode: params.bankCode,
      accountNumber: params.accountNumber,
      accountName: params.accountName,
      nowIso,
    });
    if (!saved) {
      return { ok: false, reason: "already_locked" };
    }
    const updated = (await this.backend.findUserById(params.user.id)) ?? {
      ...params.user,
      payout_bank_code: params.bankCode,
      payout_account_number: params.accountNumber,
      payout_account_name: params.accountName,
      payout_bank_locked_at: nowIso,
      updated_at: nowIso,
    };
    return { ok: true, user: updated };
  }

  async verifyPin(params: {
    user: BuyerUserRecord;
    pin: string | undefined;
    nowMs?: number;
  }): Promise<{ ok: true } | { ok: false; reason: "pin_required" | "invalid_pin" | "locked" }> {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = asIso(nowMs);
    if (!params.user.pin_hash) return { ok: true };
    if (isFutureIso(params.user.pin_locked_until, nowMs)) {
      return { ok: false, reason: "locked" };
    }
    if (!params.pin || !/^\d{6}$/.test(params.pin)) {
      return { ok: false, reason: "pin_required" };
    }
    const match = await verifyPassword(params.pin, params.user.pin_hash);
    if (!match) {
      await this.backend.recordPinFailureAtomic(
        params.user.id,
        nowIso,
        asIso(nowMs + LOCKOUT_MS),
        MAX_PIN_FAILURES,
      );
      const refreshed = await this.backend.findUserById(params.user.id);
      if (refreshed && isFutureIso(refreshed.pin_locked_until, nowMs)) {
        return { ok: false, reason: "locked" };
      }
      return { ok: false, reason: "invalid_pin" };
    }
    await this.backend.resetPinFailures(params.user.id, nowIso);
    return { ok: true };
  }

  async updatePin(params: {
    user: BuyerUserRecord;
    currentPin?: string;
    newPin: string;
    nowMs?: number;
  }): Promise<
    | { ok: true }
    | { ok: false; reason: "weak_pin" | "current_pin_required" | "invalid_current_pin" | "locked" }
  > {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = asIso(nowMs);
    if (isWeakPin(params.newPin)) return { ok: false, reason: "weak_pin" };
    if (params.user.pin_hash) {
      if (isFutureIso(params.user.pin_locked_until, nowMs)) {
        return { ok: false, reason: "locked" };
      }
      if (!params.currentPin || !/^\d{6}$/.test(params.currentPin)) {
        return { ok: false, reason: "current_pin_required" };
      }
      const match = await verifyPassword(params.currentPin, params.user.pin_hash);
      if (!match) {
        await this.backend.recordPinFailureAtomic(
          params.user.id,
          nowIso,
          asIso(nowMs + LOCKOUT_MS),
          MAX_PIN_FAILURES,
        );
        const refreshed = await this.backend.findUserById(params.user.id);
        return {
          ok: false,
          reason: refreshed && isFutureIso(refreshed.pin_locked_until, nowMs)
            ? "locked"
            : "invalid_current_pin",
        };
      }
    }
    const nextHash = await hashPasswordPbkdf2(params.newPin, crypto.randomUUID(), 100_000);
    await this.backend.savePinHash(params.user.id, nextHash, nowIso);
    return { ok: true };
  }

  async resetPin(params: {
    userId: string;
    newPin: string | null;
    nowMs?: number;
  }): Promise<{ ok: true } | { ok: false; reason: "weak_pin" }> {
    const nowIso = asIso(params.nowMs ?? Date.now());
    if (params.newPin === null) {
      await this.backend.savePinHash(params.userId, null, nowIso);
      return { ok: true };
    }
    if (isWeakPin(params.newPin)) return { ok: false, reason: "weak_pin" };
    const nextHash = await hashPasswordPbkdf2(params.newPin, crypto.randomUUID(), 100_000);
    await this.backend.savePinHash(params.userId, nextHash, nowIso);
    return { ok: true };
  }

  async deleteAccount(userId: string, nowMs = Date.now()): Promise<void> {
    await this.backend.anonymizeOrDeleteUser(userId, asIso(nowMs));
  }
}

export function parseNotifPrefs(raw: string | null | undefined): BuyerNotifPrefs {
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<BuyerNotifPrefs>;
    return {
      orders: parsed.orders !== false,
      topup: parsed.topup !== false,
      affiliate: parsed.affiliate !== false,
    };
  } catch {
    return { orders: true, topup: true, affiliate: true };
  }
}

export function getBuyerProfileStore(db: DatabaseAccess): BuyerProfileStore {
  if (db.d1) {
    return new BuyerProfileStore(createD1Backend(db));
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("buyer_store_unavailable");
  }
  return new BuyerProfileStore(createDevMemoryBackend());
}
