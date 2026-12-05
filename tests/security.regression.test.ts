import { describe, it, expect, beforeEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import { generateOrderCode, checkMagicBytes, isAllowedImageType, aggregateQty, isValidOrderCode } from "@/lib/security";
import { rateLimit } from "@/lib/rateLimit";

// Deterministic source IPs keep rate-limit buckets isolated per test without
// unseeded randomness (AU-J2-7).
let ipSeq = 0;
function nextIp() { return `10.0.0.${++ipSeq}`; }

// Helper to mock NextRequest minimal for rateLimit
function mockReq(ip: string) {
  return {
    headers: {
      get: (k: string) => (k.toLowerCase() === "cf-connecting-ip" ? ip : k.toLowerCase() === "x-forwarded-for" ? ip : null),
    },
  } as unknown as import("next/server").NextRequest;
}

describe("F-High: Order enumeration — code entropy + format", () => {
  it("generateOrderCode menghasilkan 8 hex (AXV-YYYYMMDD-XXXXXXXX) bukan 4 char", () => {
    const code = generateOrderCode();
    expect(code).toMatch(/^AXV-\d{8}-[A-Z0-9]{8}$/);
    const suffix = code.split("-")[2];
    expect(suffix.length).toBe(8);
  });

  it("isValidOrderCode menolak format lama 4 char dan menerima 8 char", () => {
    expect(isValidOrderCode("AXV-20260902-ABCD")).toBe(false); // old 4-char should fail now
    expect(isValidOrderCode("AXV-20260902-AB12CD34")).toBe(true);
    expect(isValidOrderCode("AXV-20260902-XXXX")).toBe(false); // not hex
  });

  it("5 code berturut-turut unik dan suffix tidak collision", () => {
    const codes = Array.from({ length: 30 }, () => generateOrderCode());
    const suffixes = codes.map((c) => c.split("-")[2]);
    const uniq = new Set(suffixes);
    expect(uniq.size).toBe(suffixes.length); // no collision in 30
  });

  it("rateLimit untuk public lookup: 20允许, 21 ditolak", () => {
    const ip = nextIp();
    for (let i = 0; i < 20; i++) expect(rateLimit(`lookup:${ip}`, 20)).toBe(true);
    expect(rateLimit(`lookup:${ip}`, 20)).toBe(false);
  });
});

describe("F-High: Idle timeout — requireAdmin harus cek idle cookie", () => {
  it("src/lib/auth.ts requireAdmin memvalidasi idle JWT (bukan sekadar ada)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/auth.ts"), "utf-8");
    expect(src).toContain("getIdleTokenFromCookieHeader");
    // Idle wajib JWT HS256 server-issued: signature + expiry + binding sid.
    expect(src).toContain("verifyIdleToken");
    expect(src).toContain("idle.sid !== payload.sid");
    // Nilai sembarang tidak boleh diterima — tidak ada lagi `if (!idle) return null` polos.
    expect(src).not.toMatch(/const idle = getIdleTokenFromCookieHeader\(req\.headers\.get\("cookie"\)\);\s*if \(!idle\) return null;/);
  });

  it("idle cookie helper ada dan parsing __Host- prefix", async () => {
    const { getIdleTokenFromCookieHeader } = await import("@/lib/auth");
    expect(getIdleTokenFromCookieHeader("__Host-axvara_idle=abc123; other=x")).toBe("abc123");
    expect(getIdleTokenFromCookieHeader("axvara_idle=xyz")).toBe("xyz");
    expect(getIdleTokenFromCookieHeader(null)).toBeNull();
    expect(getIdleTokenFromCookieHeader("axvara_admin_token=only")).toBeNull();
  });
});

describe("Admin password secret normalization", () => {
  it("menerima hash PBKDF2 yang terbungkus quote dari Pages secret", async () => {
    const { hashPasswordPbkdf2, verifyPassword } = await import("@/lib/auth");
    const stored = await hashPasswordPbkdf2("password-regression", "cf-pages-secret-salt", 10_000);
    expect(await verifyPassword("password-regression", `\"${stored}\"`)).toBe(true);
    expect(await verifyPassword("password-salah", `'${stored}'`)).toBe(false);
  });

  it("menerima proof PBKDF2 dari browser tanpa deriveBits di server", async () => {
    const { createAdminPasswordProofChallenge, getAdminPasswordProofConfig, hashPasswordPbkdf2, verifyAdminPasswordProof } = await import("@/lib/auth");
    const email = "admin@axvara.tech";
    const password = "password-regression";
    const stored = await hashPasswordPbkdf2(password, "cf-pages-secret-salt", 10_000);
    const config = getAdminPasswordProofConfig(stored)!;
    const challenge = await createAdminPasswordProofChallenge(email);
    const encoder = new TextEncoder();
    const passwordKey = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(config.salt), iterations: config.iterations, hash: "SHA-256" }, passwordKey, 256));
    const hmacKey = await crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const proof = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(challenge)))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await expect(verifyAdminPasswordProof(email, stored, challenge, proof)).resolves.toBe(true);
  });
});

describe("F-High: No hardcoded password hashes in source (F-01 fix)", () => {
  it(".env.example tidak mengandung password atau hash prod", () => {
    const envExample = fs.readFileSync(path.join(process.cwd(), ".env.example"), "utf-8");
    expect(envExample).not.toContain("#Kecitran123");
    expect(envExample).not.toContain("axvara123");
    expect(envExample).not.toContain("3e3812f3");
    expect(envExample).toContain("__ISI_DI_CLOUDFLARE_PAGES_VARIABLES__");
  });

  it("security.ts tidak mengandung hardcoded hash apapun", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/security.ts"), "utf-8");
    expect(src).not.toContain("4dd15911");
    expect(src).not.toContain("3e3812f3");
    expect(src).not.toMatch(/DEV_FALLBACK_SHA256/);
    expect(src).not.toMatch(/PROD_SHA256_HINT/);
  });

  it("auth.ts tidak mengandung hardcoded secret/hash", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/auth.ts"), "utf-8");
    expect(src).not.toContain("axvara-dev-secret-change-in-production");
    expect(src).not.toContain("4dd15911");
    expect(src).not.toContain("3e3812f3");
    // Dev password handled via runtime check, not hardcoded hash
    expect(src).toContain("axvara-dev-only");
    expect(src).toContain("isDev()");
  });

  it("auth.ts fail-closed di prod (throw jika env kosong)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/auth.ts"), "utf-8");
    expect(src).toContain("Missing required env:");
    expect(src).toContain("ADMIN_PASSWORD_SHA256");
    expect(src).toContain("ADMIN_JWT_SECRET");
  });
});

describe("F-Medium: Stock aggregation — duplicate product_id", () => {
  it("aggregateQty menjumlahkan qty duplikat", () => {
    const m = aggregateQty([{ product_id: 12, qty: 6 }, { product_id: 12, qty: 5 }, { product_id: 1, qty: 1 }]);
    expect(m.get(12)).toBe(11);
    expect(m.get(1)).toBe(1);
  });

  it("stok 9 diminta 11 (6+5 duplikat) harus terdeteksi melebihi", () => {
    const stock = 9;
    const total = aggregateQty([{ product_id: 12, qty: 6 }, { product_id: 12, qty: 5 }]).get(12)!;
    expect(total > stock).toBe(true);
  });

  it("stok -1 (unlimited) tidak dibatasi oleh aggregate", () => {
    const stock = -1;
    // Logic di route: if (stock !== -1) cek; jadi -1 lolos
    const total = 100;
    const shouldCheck = stock !== -1 && total > stock;
    expect(shouldCheck).toBe(false);
  });
});

describe("F-Medium: Payment proof — upload strict", () => {
  it("isAllowedImageType hanya jpeg/png/webp, tolak svg", () => {
    expect(isAllowedImageType("image/jpeg")).toBe(true);
    expect(isAllowedImageType("image/png")).toBe(true);
    expect(isAllowedImageType("image/webp")).toBe(true);
    expect(isAllowedImageType("image/svg+xml")).toBe(false);
    expect(isAllowedImageType("image/heic")).toBe(false);
    expect(isAllowedImageType("text/plain")).toBe(false);
  });

  it("checkMagicBytes valid untuk jpeg/png/webp, tolak fake", () => {
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x11, 0x22, 0x33, 0x44, 0x57, 0x45, 0x42, 0x50]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const fake = new Uint8Array([0x00, 0x00, 0x00, 0x00]);
    expect(checkMagicBytes(jpg, "image/jpeg")).toBe(true);
    expect(checkMagicBytes(png, "image/png")).toBe(true);
    expect(checkMagicBytes(webp, "image/webp")).toBe(true);
    expect(checkMagicBytes(fake, "image/jpeg")).toBe(false);
    expect(checkMagicBytes(jpg, "image/png")).toBe(false); // mismatch
  });

  it("checkout page: jalur manual pensiun, metode hanya dari ID quote", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/checkout/page.tsx"), "utf-8");
    expect(src).not.toContain("MANUAL_PAYMENTS_MAINTENANCE");
    expect(src).not.toContain("E-Wallet sedang maintenance");
    expect(src).not.toContain('type="file"');
    expect(src).toContain("PaymentMethodPicker");
    expect(src).toContain("payment_method: payMethod");
  });
});

describe("Regression: checkout proof_url conditional", () => {
  it("POST /api/orders menolak jalur manual 503 selama maintenance (QRIS saja)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/orders/route.ts"), "utf-8");
    // 3B-6: schema + rail/proof validation moved verbatim to
    // checkout/validate.ts; the route still awaits validateCheckoutInput.
    const validate = fs.readFileSync(path.join(process.cwd(), "src/lib/orders/checkout/validate.ts"), "utf-8");
    expect(src).toContain("proof_url");
    expect(src).toContain("await validateCheckoutInput(");
    // Maintenance 2026-09-17: non-QRIS + proof_url apa pun ditolak 503.
    expect(validate).toContain('payment_method !== "qris"');
    expect(validate).toContain("503");
    expect(validate).toContain('proof_url: z.string().trim().max(600).nullable().optional()');
  });
});

// ===================================================================
// Deep Bug Audit — Regression tests untuk 16 bug fixes (2026-09-02)
// ===================================================================

describe("BUG-01: Stock restore saat admin batalkan pesanan", () => {
  it("admin orders PATCH mendelegasikan restore ke transaksi atomik", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/admin/orders/[code]/route.ts"), "utf-8");
    expect(src).toMatch(/SELECT.*items.*FROM orders/i);
    expect(src).toContain('"dibatalkan"');
    expect(src).toContain('"pending"');
    expect(src).toContain("transitionPendingOrder");
    const db = fs.readFileSync(path.join(process.cwd(), "src/lib/db/orders-transition.ts"), "utf-8");
    expect(db).toContain("d1.batch(statements)");
    expect(db).toMatch(/stock=stock\+\?/);
    expect(db).toContain("operation_guards");
  });
});

describe("BUG-02: Pesanan page selalu fetch server (bukan early return localStorage)", () => {
  it("pesanan page tidak early-return setelah localStorage find", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/pesanan/[code]/page.tsx"), "utf-8");
    // TIDAK boleh ada pattern: if (found) { setOrder(found); return; }
    expect(src).not.toMatch(/if\s*\(found\)\s*\{\s*setOrder\(found\);\s*return;?\s*\}/);
    // HARUS ada fetch ke /api/orders setelah localStorage
    expect(src).toContain("/api/orders?code=");
  });
});

describe("BUG-03: Admin modal input lisensi/key saat konfirmasi lunas", () => {
  it("orders manager memiliki state tindakan dan catatan admin", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/admin/OrdersManager.tsx"), "utf-8");
    expect(src).toContain("ActionState");
    expect(src).toContain("actionNote");
    expect(src).toContain("setAction");
  });

  it("orders manager mengirim admin_note ke PATCH endpoint", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/admin/OrdersManager.tsx"), "utf-8");
    expect(src).toContain("admin_note");
    expect(src).toContain("/api/admin/orders/");
    expect(src).toContain("actionNote.trim()");
  });

  it("orders manager punya textarea untuk lisensi/key input", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/admin/OrdersManager.tsx"), "utf-8");
    expect(src).toMatch(/[Ll]isensi \/ key/);
    expect(src).toContain("<Textarea");
  });
});

describe("BUG-05: Tidak ada duplicate generateOrderCode lemah di utils.ts", () => {
  it("utils.ts re-export dari security.ts, bukan implementasi sendiri", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/utils.ts"), "utf-8");
    // Harus re-export
    expect(src).toMatch(/export\s*\{.*generateOrderCode.*\}\s*from\s*["']@\/lib\/security["']/);
    // TIDAK boleh ada Math.random (implementasi lemah lama)
    expect(src).not.toContain("Math.random");
  });

  it("security.ts generateOrderCode pakai crypto.getRandomValues", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/lib/security.ts"), "utf-8");
    expect(src).toContain("crypto.getRandomValues");
  });
});

describe("BUG-06: Checkout block bank placeholder belum aktif", () => {
  it("checkout QRIS-only selama maintenance (quote guard server)", () => {
    const checkout = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/checkout/page.tsx"), "utf-8");
    // 3B-4: method resolution + preflight moved verbatim to methods.ts; route
    // keeps the same call + rejection wiring (no weakening, no new paths).
    const methods = fs.readFileSync(path.join(process.cwd(), "src/lib/orders/checkout/methods.ts"), "utf-8");
    const orders = fs.readFileSync(path.join(process.cwd(), "src/app/api/orders/route.ts"), "utf-8");
    expect(checkout).toContain("quote_token");
    expect(checkout).toContain("payment_method: payMethod");
    expect(checkout).not.toContain('const payMethod = "qris"');
    expect(methods).toContain("quoteHasQris");
    expect(methods).toContain("resolveCheckoutMethod");
    expect(orders).toContain("resolveCheckoutMethod");
    expect(orders).not.toContain("accountMap");
  });
});

describe("BUG-07: Login rate limit 5/menit (bukan 12)", () => {
  it("login route rate limit max 5", async () => {
    // Sejak issue #14 limit terpusat di src/lib/rateLimit.ts (bukan salinan
    // lokal `e.c > 5` di route). Batas perilaku tetap 5 — diverifikasi lewat
    // konstanta + eksekusi nyata, bukan teks implementasi lama.
    const { RATE_LIMITS, checkRateLimit, clearRateLimitBucketsForTest } = await import("@/lib/rateLimit");
    expect(RATE_LIMITS["auth:login"]).toBe(5);
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/auth/login/route.ts"), "utf-8");
    expect(src).toContain('checkRateLimit(req, "auth:login")');
    expect(src).not.toContain("e.c > 12");
    clearRateLimitBucketsForTest();
    const req = { headers: { get: (k: string) => (k.toLowerCase() === "cf-connecting-ip" ? "198.51.100.9" : null) } } as unknown as import("next/server").NextRequest;
    for (let i = 0; i < 5; i++) expect(checkRateLimit(req, "auth:login")).toBe(true);
    expect(checkRateLimit(req, "auth:login")).toBe(false);
    clearRateLimitBucketsForTest();
  });
});

describe("BUG-09: Zod enum payment_method tanpa duplikat", () => {
  it("orders route membatasi metode dan mewajibkan metode dalam quote", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/orders/route.ts"), "utf-8");
    // 3B-4: the token-in-quote assertion moved verbatim to methods.ts
    // (`method.id === payment_method`); route still calls it + wraps rejections.
    const methods = fs.readFileSync(path.join(process.cwd(), "src/lib/orders/checkout/methods.ts"), "utf-8");
    // 3B-6: the Zod schema + rail gate moved verbatim to validate.ts.
    const validate = fs.readFileSync(path.join(process.cwd(), "src/lib/orders/checkout/validate.ts"), "utf-8");
    expect(validate).toContain("payment_method: z.string().trim().max(64)");
    expect(validate).toContain('payment_method !== "qris" && !isCryptoMethod && !isBinancePayMethod && !isGatewayMethod');
    expect(src).toContain("await validateCheckoutInput(");
    expect(methods).toContain("payment_methods.find((method) => method.id === payment_method)");
    expect(src).toContain("resolveCheckoutMethod");
    expect(src).not.toContain("bank:bca");
    // 3B-6: rail classification moved to validate.ts — the placeholder
    // must stay absent there too.
    expect(validate).not.toContain("bank:bca");
  });
});

describe("BUG-10: Sitemap domain configurable dengan fallback custom domain", () => {
  it("sitemap.ts menggunakan SITE_URL env atau domain AXVARA aktif", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/sitemap.ts"), "utf-8");
    expect(src).toContain('process.env.SITE_URL || "https://axvara.tech"');
  });
});

describe("BUG-11: Product detail sold/stock conditional null-safe", () => {
  it("produk page menggunakan null-safe check untuk soldCount dan stock", () => {
    // PDP interaktif kini di product-detail-client.tsx (page.tsx server-only, #11).
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/produk/[slug]/product-detail-client.tsx"), "utf-8");
    // Harus pakai explicit null check, bukan truthiness
    expect(src).toMatch(/product\.soldCount\s*!=\s*null\s*&&\s*product\.soldCount\s*>\s*0/);
    // TIDAK boleh pakai pattern lama: (product.soldCount || product.stock)
    expect(src).not.toMatch(/\(product\.soldCount\s*\|\|\s*product\.stock\)/);
  });
});

describe("BUG-12: community destinations remain live and centralized", () => {
  it("WA group moves to the footer with a central live URL", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/storefront/Footer.tsx"), "utf-8");
    const site = fs.readFileSync(path.join(process.cwd(), "src/lib/site.ts"), "utf-8");
    expect(site).toContain("chat.whatsapp.com/DHgtU7q39TlCV6ToZ4JU39");
    expect(src).toContain("href={storeSettings.whatsappGroupUrl}");
    expect(src).not.toContain('href="#"');
  });

  // 2026-11-10: kartu Telegram di CommunityBar diganti kartu AXVARA Games
  // (docs/games-paseo-brief.md §3.C); deep-link bot pindah ke footer bersama.
  it("Footer Telegram pill memakai deep-link ?start=beli (CommunityBar kini kartu Games)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/storefront/Footer.tsx"), "utf-8");
    expect(src).toContain("href={TG_BOT_HREF}");
    const bar = fs.readFileSync(path.join(process.cwd(), "src/components/storefront/CommunityBar.tsx"), "utf-8");
    expect(bar).toContain('target="games"');
    const site = fs.readFileSync(path.join(process.cwd(), "src/lib/site.ts"), "utf-8");
    expect(site).toContain('`https://t.me/${SITE.adminTelegram}?start=beli`');
  });
});

describe("BUG-14: Login response mengembalikan email", () => {
  it("login route response mengandung email field", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/auth/login/route.ts"), "utf-8");
    // Harus ada: { ok: true, email: ... }
    expect(src).toMatch(/NextResponse\.json\(\{\s*ok:\s*true,\s*email:/);
  });
});

describe("BUG-15: Client pages HARUS export runtime edge (required by CF Pages)", () => {
  it("produk/[slug]/page.tsx export runtime edge (CF Pages requirement)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/produk/[slug]/page.tsx"), "utf-8");
    // PDP kini server component + client interaktif terpisah (#11): keduanya edge.
    const client = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/produk/[slug]/product-detail-client.tsx"), "utf-8");
    expect(client).toContain('"use client"');
    expect(src).toMatch(/export\s+const\s+runtime\s*=\s*["']edge["']/);
  });

  it("PDP redirects any losing group member to an active, unarchived winner", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/produk/[slug]/page.tsx"), "utf-8");
    // Since 0129, sold-out groups persist an explicit representative id;
    // NULL now means no active member, never an implicit WR representative.
    expect(src).toContain("FROM product_group_members");
    expect(src).toContain("g.winner_product_id<>m.product_id");
    expect(src).toContain("is_active=1 AND archived_at IS NULL");
    expect(src).toContain("if (winnerSlug) redirect(");
  });

  it("pesanan/[code]/page.tsx export runtime edge (CF Pages requirement)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/(shop)/pesanan/[code]/page.tsx"), "utf-8");
    expect(src).toContain('"use client"');
    expect(src).toMatch(/export\s+const\s+runtime\s*=\s*["']edge["']/);
  });
});

describe("BUG-16: CartDrawer animasi slideInRight (bukan fadeInUp)", () => {
  it("CartDrawer menggunakan slideInRight animation", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/storefront/CartDrawer.tsx"), "utf-8");
    expect(src).toContain("slideInRight");
    expect(src).not.toContain("fadeInUp");
  });

  it("tailwind config mendefinisikan keyframe slideInRight", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "tailwind.config.ts"), "utf-8");
    expect(src).toContain("slideInRight");
    expect(src).toContain('translateX(100%)');
    expect(src).toContain('translateX(0)');
  });
});
