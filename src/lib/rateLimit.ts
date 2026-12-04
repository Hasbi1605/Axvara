import type { NextRequest } from "next/server";
import { constantTimeEqual } from "@/lib/security";

/** Server-authenticated probe only; reuse this guard to exclude funnel events. */
export function isSyntheticRequest(req: Pick<Request, "headers">): boolean {
  const secret = process.env.CRON_SECRET;
  return req.headers.get("x-axvara-synthetic") === "1" && !!secret
    && constantTimeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`);
}

// Sentralisasi rate-limit (issue #14).
//
// Fakta platform yang diverifikasi 7 Sep 2026 (docs Cloudflare D1 Limits +
// WAF rate limiting rules):
// - D1 Free: 50 query per invocation Worker, 100 bound parameter per query,
//   LIKE/GLOB max 50 byte. Batch tidak menambah batas — tiap statement dalam
//   batch tetap dihitung terhadap batas yang sama.
// - WAF Free: 1 rate limiting rule, counting IP, periode 10 dtk / 1 mnt.
//   Artinya klaim lama "WAF tidak tersedia" salah — tersedia 1 rule, sehingga
//   in-memory di sini hanyalah lapis kedua (defense in depth), bukan satu-
//   satunya proteksi. Aturan WAF aktual didokumentasikan di
//   docs/ARCHITECTURE.md §9.
// - Edge isolate: tiap isolate punya Map sendiri. Counter ini best-effort dan
//   TIDAK boleh diklaim sebagai proteksi DDoS global — ia hanya menahan burst
//   per isolate + memberi respons 429 yang konsisten.
//
// Batas default per scope disatukan di sini agar tidak tersebar magic number
// di tiap route. Semua route checkout/quote/upload memakai helper ini.
const buckets = new Map<string, { c: number; t: number }>();

export const RATE_LIMITS = {
  "checkout:quote": 20,
  "checkout:orders": 10,
  // Display-only IDR->USD conversion for catalog/PDP/cart (no DB/provider).
  // Longgar (debounce qty + chunk listing); bukan otoritas harga.
  "display:prices": 120,
  "orders:lookup": 20,
  "orders:refund": 20,
  "admin:refund": 30,
  // Reissue mengubah state dan tidak butuh login (pembeli hanya memegang kode
  // order), jadi batasnya ketat. Perlindungan utamanya tetap syarat "invoice
  // lama HARUS sudah kedaluwarsa" di reissueGopayQrisInvoice, yang membuat
  // pihak lain tidak bisa membatalkan QR yang sedang aktif.
  "qris:reissue": 5,
  // Webhook Warung Rebahan: provider me-retry event; scope khusus agar tidak
  // berbagi bucket dengan lookup pembeli. Batas longgar-menengah: cukup
  // menahan burst per isolate, verifikasi HMAC tetap garis depan.
  // WAJIB terdaftar: insiden CI #131 — scope dipakai route tanpa definisi
  // ini → max undefined → request pertama per isolate lolos, sisanya 429
  // selamanya (self-DoS). Dikunci tests/rate-limit-scopes.test.ts.
  "webhook:warung": 60,
  // Webhook Sekalipay: pola sama dengan WR (provider retry; scope khusus agar
  // tidak berbagi bucket dengan lookup pembeli; verifikasi SHA256 garis depan).
  "webhook:sekalipay": 60,
  "upload:admin": 20,
  "products:write": 20,
  // Reorder: aksi admin yang sah bisa bertubi-tubi saat merapikan katalog
  // (insiden 2026-09-29: 20× ↑↓ memicu 429 lalu admin mengira kuota cron
  // habis). Scope sendiri + batas longgar agar tidak berbagi bucket dengan
  // simpan produk/upload; proteksi DDoS global tetap di WAF (lapis pertama).
  "products:reorder": 120,
  "categories:reorder": 120,
  "auth:login": 5,
  "newsletter:subscribe": 5,
  // PEDIA (2026-10-07, PEDIA-PRD §9.7): scope publik Pedia.
  "pedia:status": 30,
  "pedia:wake": 6,
  "pedia:quote": 30,
  "pedia:prices": 60,
  "pedia:orders": 10,
  "pedia:credit_check": 10,
  "pedia:refill": 10,
  "pedia:cancel": 10,
  // AXVARA Games (docs/GAMES.md §12): scope publik pembeli.
  "games:quote": 30,
  "games:orders": 10,
  "games:status": 30,
  "games:lookup": 20,
  "games:wake": 6,
  "games:nickname_poll": 10,
  "games:nickname_poll_device": 5,
  // Akun pembeli Console (src/app/api/account/*):
  "account:session": 60,
  "account:security_write": 15,
  "account:profile_write": 20,
} as const;

export type RateLimitScope = keyof typeof RATE_LIMITS;

export function rateLimit(key: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const e = buckets.get(key);
  if (!e || now - e.t > windowMs) {
    buckets.set(key, { c: 1, t: now });
    return true;
  }
  e.c++;
  return e.c <= max;
}

/** Test-only: kosongkan bucket agar test deterministik. */
export function clearRateLimitBucketsForTest(): void {
  buckets.clear();
}

export function clientIp(req: Pick<Request, "headers">): string {
  // F-05 fix: prefer cf-connecting-ip (cannot be spoofed behind CF), ignore x-forwarded-for if CF header present
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.split(",")[0]?.trim() || cfIp;
  // Fallback for dev/non-CF environments. x-forwarded-for TIDAK dipakai di
  // sini (issue #14): nilainya dikontrol client dan dapat di-spoof untuk
  // menghindari limit per-IP. Hanya x-real-ip (di-set proxy tepercaya) yang
  // diterima sebagai fallback; selain itu kembalikan sentinel agar seluruh
  // client tanpa IP berbagi satu bucket ketat, bukan lolos tanpa limit.
  return req.headers.get("x-real-ip")?.trim() || "0.0.0.0";
}

export function rateLimitKey(req: NextRequest, scope: string): string {
  return `${scope}:${clientIp(req)}`;
}

/**
 * Cek limit untuk satu scope terpusat. Mengembalikan true bila request boleh
 * lanjut, false bila sudah melampaui batas (caller membalas 429 + Retry-After).
 */
export function checkRateLimit(req: NextRequest, scope: RateLimitScope): boolean {
  const max = RATE_LIMITS[scope];
  if (typeof max !== "number") {
    // Fail-open yang berisik: scope tak dikenal tidak boleh me-429-kan
    // seluruh traffic (insiden CI #131 — route webhook memakai scope
    // "webhook:warung" yang belum terdaftar → max undefined → request
    // pertama per isolate lolos, sisanya 429 = self-DoS).
    // Test tests/rate-limit-scopes.test.ts mengunci daftar scope.
    console.error(`[rateLimit] scope tidak terdaftar: ${String(scope)} — fail open`);
    return true;
  }
  return rateLimit(rateLimitKey(req, scope), max);
}
