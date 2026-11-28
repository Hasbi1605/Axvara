// tests/link-bio.regression.test.ts — Halaman link-in-bio /link (pengganti Linktree).
//
// Kunci: 6 tombol (web, bot Telegram ?start=beli, grup WA, lacak, WA admin,
// Telegram bantuan), ikon brand resmi (tanpa emoji), tombol share (native +
// fallback salin), tanpa chrome global (navbar/footer/bottom-nav/reminder),
// masuk sitemap + skeleton navigasi.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { SITE } from "@/lib/site";

function read(p: string): string {
  return fs.readFileSync(path.join(process.cwd(), p), "utf-8");
}

describe("Halaman /link — tombol link-in-bio", () => {
  it("memuat 6 tujuan: web, bot Telegram, grup WA, lacak, WA admin, Telegram bantuan", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain('{ href: "/", label: "Katalog Web"');
    expect(src).not.toContain("/#katalog");
    expect(src).toContain("TG_BOT_HREF");
    expect(src).toContain("`https://t.me/${SITE.adminTelegram}?start=beli`");
    expect(src).toContain("settings.whatsappGroupUrl");
    expect(src).not.toContain("chat.whatsapp.com/");
    expect(read("src/lib/site.ts")).toContain("chat.whatsapp.com/DHgtU7q39TlCV6ToZ4JU39");
    expect(src).toContain('href: "/lacak-pesanan"');
    expect(src).toContain("adminWaLink(");
    expect(src).toContain("supportTelegramLink()");
  });

  it("badge trust dan tagline lama dihapus; baris ikon sosial menggantikannya", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    for (const gone of ["Order Tanpa Login", "Bergaransi", "Fast Respon", "Order Without Login", "Warranty Included", "Fast Response", "AI, streaming", "Satu gerbang, semua tools premium", "One gateway, all premium tools"]) {
      expect(src).not.toContain(gone);
    }
    expect(src).not.toContain("QRIS otomatis");
    expect(src).toContain("Tools premium, top up game & sosmed — satu tempat.");
    expect(src).toContain("Premium tools, game top ups & social growth — one place.");
    expect(src).toContain("© 2026 {settings.name}</p>");
    expect(src).not.toContain("third-party independen.</p>");
  });

  it("ikon sosial: Instagram, TikTok, YouTube, Threads dengan href SITE.social, label, rel dan target 44px", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(SITE.social.youtube).toBe("https://youtube.com/playlist?list=PLMV1r1jSRmIQ&si=X2cotYx53_MJxJaE");
    for (const [k, label] of [["instagram", "Instagram AXVARA"], ["tiktok", "TikTok AXVARA"], ["youtube", "YouTube AXVARA"], ["threads", "Threads AXVARA"]]) {
      expect(src).toContain(`href: SITE.social.${k}`);
      expect(src).toContain(`label: "${label}"`);
      expect((SITE.social as Record<string, string>)[k]).toMatch(/^https:\/\//);
    }
    expect(src.indexOf("Instagram AXVARA")).toBeLessThan(src.indexOf("TikTok AXVARA"));
    expect(src).toContain('rel="noreferrer"');
    expect(src).toContain("h-11 w-11");
  });

  it("semua 6 pill outline biru glossy tipis seragam (rollback: revert commit ini)", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain("border-[#00E5FF]/25");
    expect(src).toContain("bg-[#00E5FF]/[0.08]");
    expect(src).toContain("hover:border-[#00E5FF]/50");
    expect(src).toContain('hint: "Tools premium, top up game & sosmed"');
    expect(src).not.toContain("checkout QRIS");
  });

  it("label support: Support WhatsApp + Support Telegram (bukan WA Admin)", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain('label: "Support WhatsApp"');
    expect(src).toContain('label: "Support Telegram"');
    expect(src).not.toContain('label: "WA Admin"');
    expect(src).not.toContain('label: "Telegram Bantuan"');
  });

  it("anti geser kanan mobile: wrapper overflow-x-clip + glow overflow-hidden (tanpa main ganda)", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain("overflow-x-clip");
    expect(src).toContain("ax-meteors");
    expect(src).toContain("overflow-hidden");
    expect(src).not.toContain("<main");
  });

  it("meteor jatuh tipis: 3 garis GPU-only + mati saat reduced-motion", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src.match(/ax-meteor"/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    const css = read("src/app/globals.css");
    expect(css).toContain("@keyframes axMeteor");
    expect(css).toContain(".ax-meteor");
    expect(css).toContain(".ax-meteors { display: none; }");
  });

  it("tanpa emoji di label/hint tombol", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u);
  });

  it("ikon memakai aset solid-circle seragam 6 tombol (bukan emoji/glyph)", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain("/brand/telegram.svg");
    expect(src).toContain("/brand/whatsapp-circle.svg");
    expect(src).toContain("/brand/support-wa-question.png");
    expect(src).toContain("/brand/support-telegram-question.png");
    expect(src).toContain("/brand/website-circle.png");
    expect(src).toContain("/brand/track-circle.png");
  });

  it("aset ikon solid-circle website + lacak ada di public/brand", () => {
    expect(fs.existsSync(path.join(process.cwd(), "public/brand/website-circle.png"))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "public/brand/track-circle.png"))).toBe(true);
  });

  it("aset ikon bantuan question hijau/biru ada di public/brand", () => {
    expect(fs.existsSync(path.join(process.cwd(), "public/brand/support-wa-question.png"))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), "public/brand/support-telegram-question.png"))).toBe(true);
  });

  it("punya tombol share: native navigator.share + fallback salin tautan", () => {
    const src = read("src/app/(shop)/link/link-bio-client.tsx");
    expect(src).toContain("navigator");
    expect(src).toContain("share");
    expect(src).toContain("clipboard.writeText");
    expect(src).toContain("Bagikan halaman ini");
    expect(src).toContain("axvara.tech/link");
  });

  it("metadata: judul Link Bio + canonical /link", () => {
    const src = read("src/app/(shop)/link/page.tsx");
    expect(src).toContain("AXVARA • Link Bio");
    expect(src).toContain('canonical: "/link"');
  });
});

describe("Halaman /link — tanpa chrome global", () => {
  it("navbar, footer, bottom-nav, dan reminder disembunyikan di /link", () => {
    expect(read("src/components/storefront/Navbar.tsx")).toContain('pathname === "/link"');
    expect(read("src/components/storefront/Footer.tsx")).toContain('pathname === "/link"');
    expect(read("src/components/storefront/MobileBottomNav.tsx")).toContain('pathname === "/link"');
    expect(read("src/components/storefront/PendingOrderReminder.tsx")).toContain('"/link"');
  });

  it("/link masuk sitemap dan skeleton navigasi", () => {
    expect(read("src/app/sitemap.ts")).toContain("`${base}/link`");
    expect(read("src/components/storefront/Skeletons.tsx")).toContain('"/link"');
  });
});
