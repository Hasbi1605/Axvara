// tests/telegram-review-copy-sections.test.ts — "Baca sebelum bayar" (bot):
// label garansi vs butir garansi dan Detail paket + Proses tanpa baris mirip.
import { describe, expect, it, vi } from "vitest";
import type { VariantSummary } from "@/lib/catalog";
import type { CopySection } from "@/lib/product-copy/format";

vi.mock("@/lib/telegram/api", () => ({
  sendMessage: vi.fn(),
  sendPhoto: vi.fn(),
  sendChatAction: vi.fn(async () => ({ ok: true })),
  showLoadingBar: vi.fn(async () => {}),
  withLoadingIndicator: vi.fn(),
  safeEditOrSend: vi.fn(),
}));

import { buildReviewCopySections } from "@/lib/telegram/handlers/catalog";

const variant = (over: Partial<VariantSummary> = {}) =>
  ({ warranty_type: "full", warranty_value: 1, warranty_unit: "month", warranty_label: null, ...over }) as unknown as VariantSummary;

function build(locale: "id" | "en", sections: CopySection[], v: VariantSummary, extra: { activation?: { title: string | null; steps: string[] }[]; notes?: string[] } = {}) {
  return buildReviewCopySections({
    locale,
    variant: v as never,
    merged: { sections, activation: extra.activation ?? [], notes: extra.notes ?? [], fromVariant: true },
    parsedDesc: { blocks: [], sections: [], terms: [], activation: [] },
  });
}
const linesOf = (out: ReturnType<typeof build>, kind: string) => out.find((s) => s.kind === kind)?.lines ?? [];

describe("Baca sebelum bayar — label garansi vs butir garansi", () => {
  it("EN: 'Full warranty 1 month' + 'Full warranty for 1 month' tampil sekali (butir menang)", () => {
    const out = build("en", [{ kind: "garansi", items: ["Full warranty for 1 month"] }], variant());
    expect(linesOf(out, "warranty_terms")).toEqual(["• Full warranty for 1 month"]);
  });

  it("ID: 'Garansi 1 Bulan' + 'Garansi 1 bulan setelah aktivasi.' → hanya butir yang lebih informatif", () => {
    const out = build("id", [{ kind: "garansi", items: ["Garansi 1 bulan setelah aktivasi."] }], variant({ warranty_type: "limited" }));
    expect(linesOf(out, "warranty_terms")).toEqual(["• Garansi 1 bulan setelah aktivasi."]);
  });

  it("butir yang isinya termuat di label dibuang, label dipertahankan", () => {
    const out = build("id", [{ kind: "garansi", items: ["Garansi"] }, { kind: "aturan", items: ["Dilarang ganti password"] }], variant({ warranty_type: "limited", warranty_value: 7, warranty_unit: "day" }));
    expect(linesOf(out, "warranty_terms")).toEqual(["• Garansi 7 Hari", "• Dilarang ganti password"]);
  });

  it("label berbeda angka dengan butir tidak ikut dibuang", () => {
    const out = build("id", [{ kind: "garansi", items: ["Garansi 3 bulan setelah aktivasi"] }], variant({ warranty_type: "limited" }));
    expect(linesOf(out, "warranty_terms")).toEqual(["• Garansi 1 Bulan", "• Garansi 3 bulan setelah aktivasi"]);
  });

  it("butir aturan tidak dibandingkan dengan label; tanpa butir garansi label tetap tampil", () => {
    const out = build("id", [{ kind: "aturan", items: ["Garansi 1 bulan"] }], variant({ warranty_type: "limited" }));
    expect(linesOf(out, "warranty_terms")).toEqual(["• Garansi 1 Bulan"]);
  });
});

describe("Baca sebelum bayar — Detail paket + Proses", () => {
  it("Canva: undangan di paket dan proses → satu baris, versi proses", () => {
    const paket = "Undangan tim Canva Pro berupa link yang dikirim setelah pembayaran terkonfirmasi (tampil di halaman Lacak Pesanan dan email)";
    const proses = "Link undangan dikirim otomatis setelah pembayaran terkonfirmasi; tampil di halaman Lacak Pesanan dan email.";
    const out = build("id", [
      { kind: "paket", items: ["Akun Canva Pro 1 bulan", paket] },
      { kind: "proses", items: [proses] },
    ], variant({ warranty_type: "none" }));
    expect(linesOf(out, "package")).toEqual(["• Akun Canva Pro 1 bulan", `• ${proses}`]);
  });

  it("baris dengan angka berbeda tetap dua-duanya; baris persis sama tetap satu", () => {
    const out = build("id", [
      { kind: "paket", items: ["Masa aktif 25-30 hari", "Masa aktif 25-30 hari!", "Login hanya di 1 perangkat", "Login hanya di 2 perangkat"] },
    ], variant({ warranty_type: "none" }));
    expect(linesOf(out, "package")).toEqual(["• Masa aktif 25-30 hari", "• Login hanya di 1 perangkat", "• Login hanya di 2 perangkat"]);
  });

  it("dalam satu bagian yang sama, baris yang lebih pendek (subset) dibuang", () => {
    const out = build("id", [
      { kind: "paket", items: ["Akun Netflix private dari admin durasi 30 hari", "Akun Netflix private dari admin durasi 30 hari dihitung 1 bulan"] },
    ], variant({ warranty_type: "none" }));
    expect(linesOf(out, "package")).toEqual(["• Akun Netflix private dari admin durasi 30 hari dihitung 1 bulan"]);
  });
});
