// src/lib/order-contact.ts — Verifikasi kepemilikan pesanan lewat No. WA ATAU
// email checkout (2026-09-25, permintaan owner). Dipakai lacak pesanan dan
// pengambilan detail akun; kedua route tetap memberi pesan gagal yang generik.
import { constantTimeEqual } from "@/lib/security";

export type BuyerContact = { kind: "email"; value: string } | { kind: "wa"; value: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Nomor WA kanonis lintas kanal (semua negara E.164 + lokal Indonesia):
// - Lokal Indonesia: 08… (10–15 digit) → dinormalisasi ke 628…
// - Prefiks internasional (+ atau 00): +<kode negara 1–9><7–14 digit> (8–15 digit, mis. +60 Malaysia, +65 SG, +673 BN, +1 US)
// - Kode negara langsung tanpa "+": <1–9><9–14 digit> (10–15 digit, mis. 60123456789, 628123456789, 6591234567)
// Menolak typo Indonesia 620…, angka 0 selain 08/00, angka pendek tanpa "+" (<10 digit), serta ID grup WA (>15 digit).
const WA_LOCAL_ID_RE = /^08\d{8,13}$/;
const WA_INTL_PREFIXED_RE = /^(?:\+|00)([1-9]\d{7,14})$/;
const WA_INTL_BARE_RE = /^[1-9]\d{9,14}$/;

function compactWaInput(raw: unknown): string {
  return String(raw ?? "").trim().replace(/[\s().-]+/g, "");
}

/** Validator nomor WA kanonis lintas kanal (semua negara E.164 + lokal ID 08…). */
export function isValidWaNumber(raw: unknown): boolean {
  const compact = compactWaInput(raw);
  if (!compact) return false;
  if (WA_LOCAL_ID_RE.test(compact)) return true;
  const prefixed = WA_INTL_PREFIXED_RE.exec(compact);
  if (prefixed) {
    return !prefixed[1].startsWith("620");
  }
  if (WA_INTL_BARE_RE.test(compact)) {
    return !compact.startsWith("620");
  }
  return false;
}

/** Input berisi "@" dianggap email, selain itu No. WA. `null` = format tidak valid. */
export function parseBuyerContact(raw: unknown): BuyerContact | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (text.includes("@")) {
    const email = text.toLowerCase();
    return email.length <= 254 && EMAIL_RE.test(email) ? { kind: "email", value: email } : null;
  }
  return isValidWaNumber(text) ? { kind: "wa", value: normalizeWa(text) } : null;
}

/** Normalisasi nomor WA ke digit E.164 tanpa "+" (08… → 628…, +60…/0060… → 60…). */
export function normalizeWa(raw: unknown): string {
  const compact = compactWaInput(raw);
  if (/^00[1-9]\d{7,14}$/.test(compact)) return compact.slice(2);
  const digits = compact.replace(/\D/g, "");
  return WA_LOCAL_ID_RE.test(digits) ? `62${digits.slice(1)}` : digits;
}

/** Email: cocok penuh, tanpa beda huruf besar/kecil. Order tanpa email tidak pernah cocok. */
export function emailMatches(providedLower: string, storedEmail: unknown): boolean {
  const stored = String(storedEmail ?? "").trim().toLowerCase();
  return Boolean(stored) && constantTimeEqual(providedLower, stored);
}

/** Full checkout contact only; short phone suffixes are never proof. */
export function buyerContactMatches(raw: unknown, order: { customer_wa?: unknown; customer_email?: unknown }): boolean {
  const contact = parseBuyerContact(raw);
  if (!contact) return false;
  return contact.kind === "email"
    ? emailMatches(contact.value, order.customer_email)
    : Boolean(normalizeWa(order.customer_wa)) && constantTimeEqual(contact.value, normalizeWa(order.customer_wa));
}
