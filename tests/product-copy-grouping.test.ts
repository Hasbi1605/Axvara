// tests/product-copy-grouping.test.ts — Pengelompokan salinan produk dan
// penghapusan baris dobel (audit produksi 28 November 2026): garansi vs aturan,
// sub-blok "Terms:" di teks aktivasi, judul langkah, markdown, duplikat persis.
import { describe, expect, it } from "vitest";
import snapshot from "./fixtures/product-copy-snapshot.json";
import { cleanSupplierLines } from "@/lib/product-copy/text";
import { classifyTermLine, supplierVariantCopy, type VariantCopy } from "@/lib/product-copy/format";
import { finalizeVariantCopy } from "@/lib/product-copy/finalize";
import {
  classifyEnglishWarranty,
  contentTokens,
  isUsageDisclaimerLine,
  isWarrantyCoverageLine,
  nearDuplicateShorter,
  splitInlineTerms,
  tokensSubset,
} from "@/lib/product-copy/lines";
import { resolveVariantCopyDetailed } from "@/lib/product-copy/resolve";

const sectionItems = (copy: VariantCopy, kind: string) => copy.sections.find((s) => s.kind === kind)?.items ?? [];
const allSteps = (copy: VariantCopy) => copy.activation.flatMap((g) => g.steps);
const pairByKey = (key: string) => {
  const found = snapshot.pairs.find((p) => p.key === key);
  if (!found) throw new Error(`pair ${key} tidak ada di snapshot`);
  return found;
};

describe("markdown tebal dibuang dari baris pemasok", () => {
  it("'Garansi:** 2 Hari' dan '**Judul**' tampil bersih", () => {
    expect(cleanSupplierLines("Garansi:** 2 Hari").map((l) => l.text)).toEqual(["Garansi: 2 Hari"]);
    expect(cleanSupplierLines("**Cara login:**").map((l) => l.text)).toEqual(["Cara login:"]);
    expect(cleanSupplierLines("2 ** 3 sama dengan 8").map((l) => l.text)).toEqual(["2 3 sama dengan 8"]);
  });
});

describe("isWarrantyCoverageLine — cakupan murni saja", () => {
  it.each([
    "Legal dan bergaransi.",
    "Akun legal dan bergaransi",
    "Legal dan bergaransi penuh.",
    "Garansi penuh",
    "Garansi: 2 Hari",
    "Full warranty",
    "Full warranty 1 month",
    "Akun legal dan garansi penuh",
    "Legal account with full warranty",
  ])("%s → cakupan", (line) => {
    expect(isWarrantyCoverageLine(line)).toBe(true);
  });

  it.each([
    "Akun YouTube dari admin (akun GSuite), private, garansi 25 hari",
    "Garansi hangus bila ganti password",
    "Tanpa garansi bila dilanggar",
    "No warranty if the email is changed",
    "Warranty void if you share the account",
    "Tidak berlaku untuk banned, diretas (hack), atau limit",
    "Bila kode tidak bisa ditukar, hubungi admin untuk garansi",
    "Garansi hanya berlaku bila akun kembali ke versi gratis (backfree)",
    "Klaim garansi lewat admin",
    "Login hanya di 1 perangkat",
  ])("%s → bukan cakupan murni", (line) => {
    expect(isWarrantyCoverageLine(line)).toBe(false);
  });
});

describe("isUsageDisclaimerLine — disclaimer tanpa makna garansi", () => {
  it.each([
    "OneDrive hanya bonus: kendala OneDrive di luar tanggung jawab kami, simpan file penting secara offline",
    "OneDrive is only a bonus: OneDrive issues are outside our responsibility, keep important files offline",
    "Penjual tidak menanggung kegagalan aktivasi atau kegagalan metode pembayaran.",
    "Harap pahami resiko dan pastikan benar2 paham apa yg kamu beli.",
    "Only 1 device allowed",
    "Hanya 1 perangkat",
  ])("%s → disclaimer/aturan", (line) => {
    expect(isUsageDisclaimerLine(line)).toBe(true);
    expect(classifyTermLine(line)).toBe("aturan");
  });

  it.each([
    "Tidak berlaku untuk banned, diretas (hack), limit, disable, incorrect password, atau akun yang dicuri",
    "Bila kode tidak bisa ditukar, hubungi admin",
    "Kendala login dibantu admin",
    "Garansi tidak menanggung akun banned",
    "Tidak ada refund setelah aktivasi berhasil",
  ])("%s → tetap bukan disclaimer murni", (line) => {
    expect(isUsageDisclaimerLine(line)).toBe(false);
  });
});

describe("classifyTermLine — garansi berbahasa Inggris", () => {
  it("Full warranty → garansi; No warranty if… → aturan; ID tidak berubah", () => {
    expect(classifyTermLine("Full warranty")).toBe("garansi");
    expect(classifyTermLine("Full warranty 1 month")).toBe("garansi");
    expect(classifyEnglishWarranty("No warranty if the email is changed")).toBe("aturan");
    expect(classifyTermLine("No warranty if the email is changed")).toBe("aturan");
    expect(classifyTermLine("Warranty void if rules are broken")).toBe("aturan");
    expect(classifyTermLine("Garansi hanya backfree")).toBe("garansi");
    expect(classifyTermLine("Dilarang ganti password (ketahuan = nogar)")).toBe("aturan");
    expect(classifyTermLine("Legal dan bergaransi.")).toBe("garansi");
  });
});

describe("splitInlineTerms", () => {
  it("memisahkan isi setelah judul dan sisa kalimat sebelumnya", () => {
    expect(splitInlineTerms("Reinstall the app / clear data Terms: 1. Watch on your own profile! 2. Full warranty 3. Use on 1 device!")).toEqual({
      before: "Reinstall the app / clear data",
      items: ["Watch on your own profile!", "Full warranty", "Use on 1 device!"],
    });
    expect(splitInlineTerms("Syarat: 1. Dilarang ganti password 2. Garansi 7 hari")?.items).toEqual(["Dilarang ganti password", "Garansi 7 hari"]);
    expect(splitInlineTerms("Ketentuan: jangan dibagikan")).toEqual({ before: "", items: ["jangan dibagikan"] });
    expect(splitInlineTerms("S&K: 1. a 2. b")?.items).toEqual(["a", "b"]);
    expect(splitInlineTerms("Rules: 1. no sharing")?.items).toEqual(["no sharing"]);
  });

  it("bukan judul bila tanpa isi atau tanpa titik dua", () => {
    expect(splitInlineTerms("Terms:")).toBeNull();
    expect(splitInlineTerms("Read the terms carefully")).toBeNull();
    expect(splitInlineTerms("Buka aplikasi lalu login")).toBeNull();
  });
});

describe("supplierVariantCopy — teks aktivasi", () => {
  const netflixDelivery = [
    "How to log in:",
    "1. Open the Netflix app",
    "2. Enter the email and password",
    "8. Reinstall the app / clear data Terms: 1. Watch on your own profile! 2. Full warranty 3. Use on 1 device! 4. Do not tamper with the account!",
  ].join("\n");

  it("item setelah 'Terms:' keluar dari aktivasi: aturan, atau garansi bila cakupan", () => {
    const copy = supplierVariantCopy("Netflix 1 Profile 2 User", netflixDelivery)!;
    expect(copy.activation).toEqual([
      { title: "How to log in", steps: ["Open the Netflix app", "Enter the email and password", "Reinstall the app / clear data"] },
    ]);
    expect(allSteps(copy).join(" ")).not.toMatch(/terms|watch on your own|full warranty|do not tamper/i);
    expect(sectionItems(copy, "aturan")).toEqual([
      "Watch on your own profile!",
      "Use on 1 device!",
      "Do not tamper with the account!",
    ]);
    expect(sectionItems(copy, "garansi")).toEqual(["Full warranty"]);
  });

  it("judul berakhiran ':' (ID/EN, panjang sedang) menjadi judul kelompok, bukan langkah bernomor", () => {
    const delivery = [
      "1. Jika login di HP:",
      "2. Buka aplikasi",
      "3. Masukkan email dan password",
      "If logging in on a browser (Chrome, Safari or Edge):",
      "1. Open the website",
      "2. Sign in",
    ].join("\n");
    const copy = supplierVariantCopy("Akun dari admin", delivery)!;
    expect(copy.activation).toEqual([
      { title: "Jika login di HP", steps: ["Buka aplikasi", "Masukkan email dan password"] },
      { title: "If logging in on a browser (Chrome, Safari or Edge)", steps: ["Open the website", "Sign in"] },
    ]);
    expect(allSteps(copy).some((step) => step.endsWith(":"))).toBe(false);
  });

  it("'Garansi penuh' dan 'Garansi:** 2 Hari' di aktivasi pindah ke garansi", () => {
    const delivery = ["1. Buka aplikasi", "2. Login dengan akun dari admin", "3. Garansi penuh", "4. **Garansi:** 2 Hari"].join("\n");
    const copy = supplierVariantCopy("Akun dari admin", delivery)!;
    expect(allSteps(copy)).toEqual(["Buka aplikasi", "Login dengan akun dari admin"]);
    expect(sectionItems(copy, "garansi")).toEqual(["Garansi penuh", "Garansi: 2 Hari"]);
  });

  it("langkah yang menyebut garansi sebagai jalur klaim tetap langkah", () => {
    const copy = supplierVariantCopy("Akun dari admin", "1. Login dengan akun dari admin\n2. Jika error, klaim garansi lewat admin")!;
    expect(allSteps(copy)).toEqual(["Login dengan akun dari admin", "Jika error, klaim garansi lewat admin"]);
  });
});

describe("finalizeVariantCopy — bagian yang benar + duplikat persis", () => {
  const base = (over: Partial<VariantCopy>): VariantCopy => ({ source: "admin", sections: [], activation: [], notes: [], ...over });

  it("cakupan garansi murni di paket/proses pindah ke garansi; baris campuran tetap", () => {
    const out = finalizeVariantCopy(base({
      sections: [
        { kind: "paket", items: ["Akun Netflix private dari admin", "Legal dan bergaransi.", "Akun YouTube dari admin (akun GSuite), private, garansi 25 hari"] },
        { kind: "proses", items: ["Akun legal dan bergaransi penuh"] },
        { kind: "garansi", items: ["Garansi hanya berlaku bila akun kembali ke versi gratis"] },
      ],
    }))!;
    expect(sectionItems(out, "paket")).toEqual(["Akun Netflix private dari admin", "Akun YouTube dari admin (akun GSuite), private, garansi 25 hari"]);
    expect(sectionItems(out, "proses")).toEqual([]);
    expect(sectionItems(out, "garansi")).toEqual([
      "Legal dan bergaransi.",
      "Akun legal dan bergaransi penuh",
      "Garansi hanya berlaku bila akun kembali ke versi gratis",
    ]);
  });

  it("disclaimer murni di garansi pindah ke aturan; pengecualian/klaim tetap garansi", () => {
    const out = finalizeVariantCopy(base({
      sections: [
        { kind: "aturan", items: ["Maksimal dipakai di 5 perangkat"] },
        {
          kind: "garansi",
          items: [
            "OneDrive hanya bonus: kendala OneDrive di luar tanggung jawab kami, simpan file penting secara offline",
            "Penjual tidak menanggung kegagalan aktivasi atau kegagalan metode pembayaran.",
            "Harap pahami resiko dan pastikan benar2 paham apa yg kamu beli.",
            "Only 1 device allowed",
            "Tidak berlaku untuk banned, diretas (hack), atau limit",
            "Bila kode tidak bisa ditukar, hubungi admin",
            "Kendala login dibantu admin",
          ],
        },
      ],
    }))!;
    expect(sectionItems(out, "aturan")).toEqual([
      "Maksimal dipakai di 5 perangkat",
      "OneDrive hanya bonus: kendala OneDrive di luar tanggung jawab kami, simpan file penting secara offline",
      "Penjual tidak menanggung kegagalan aktivasi atau kegagalan metode pembayaran.",
      "Harap pahami resiko dan pastikan benar2 paham apa yg kamu beli.",
      "Only 1 device allowed",
    ]);
    expect(sectionItems(out, "garansi")).toEqual([
      "Tidak berlaku untuk banned, diretas (hack), atau limit",
      "Bila kode tidak bisa ditukar, hubungi admin",
      "Kendala login dibantu admin",
    ]);
  });

  it("void condition tetap di aturan", () => {
    const out = finalizeVariantCopy(base({
      sections: [{ kind: "aturan", items: ["Garansi hangus bila ganti password", "Tanpa garansi bila dilanggar", "No warranty if the email is changed"] }],
    }))!;
    expect(sectionItems(out, "aturan")).toHaveLength(3);
    expect(sectionItems(out, "garansi")).toEqual([]);
  });

  it("duplikat persis: pertahankan yang pertama (paket, proses, aturan, garansi, aktivasi, catatan)", () => {
    const out = finalizeVariantCopy(base({
      sections: [
        { kind: "aturan", items: ["Wajib update aplikasi CapCut ke versi terbaru sebelum login."] },
        { kind: "garansi", items: ["Garansi penuh", "Dilarang berbagi akun"] },
      ],
      activation: [
        { title: null, steps: ["1. Wajib update aplikasi CapCut ke versi terbaru sebelum login", "Login memakai akun dari admin", "Garansi penuh!"] },
        { title: "Browser", steps: ["Login memakai akun dari admin", "Buka capcut.com"] },
      ],
      notes: ["Dilarang berbagi akun", "Simpan bukti pembayaran", "login memakai akun dari admin"],
    }))!;
    expect(sectionItems(out, "aturan")).toEqual(["Wajib update aplikasi CapCut ke versi terbaru sebelum login."]);
    expect(sectionItems(out, "garansi")).toEqual(["Garansi penuh", "Dilarang berbagi akun"]);
    // Langkah yang sama di dua kelompok aktivasi tetap sah; hanya yang sudah ada di S&K disaring.
    expect(out.activation).toEqual([
      { title: null, steps: ["Login memakai akun dari admin"] },
      { title: "Browser", steps: ["Login memakai akun dari admin", "Buka capcut.com"] },
    ]);
    expect(out.notes).toEqual(["Simpan bukti pembayaran"]);
  });

  it("baris mirip (bukan persis) tidak dibuang", () => {
    const out = finalizeVariantCopy(base({
      sections: [{ kind: "aturan", items: ["Login hanya di 1 perangkat", "Login hanya di 2 perangkat"] }],
    }))!;
    expect(sectionItems(out, "aturan")).toHaveLength(2);
  });

  it("null tetap null", () => {
    expect(finalizeVariantCopy(null)).toBeNull();
  });
});

describe("resolveVariantCopyDetailed menerapkan finalisasi ke semua sumber", () => {
  it("kurasi: 'Akun legal dan bergaransi' (CapCut) ada di garansi, ID dan EN", () => {
    const pair = pairByKey("22guuit2j3f");
    for (const locale of ["id", "en"] as const) {
      const { copy, auto } = resolveVariantCopyDetailed(pair.terms, pair.deliveryTerms, null, locale);
      for (const c of [copy!, auto!]) {
        expect(c.source).toBe("axvara");
        expect(sectionItems(c, "paket").join(" ")).not.toMatch(/bergaransi|with warranty/i);
        expect(sectionItems(c, "garansi")[0]).toBe(locale === "id" ? "Akun legal dan bergaransi" : "Legal account with warranty");
      }
    }
  });

  it("kurasi: disclaimer OneDrive (Office 365) ada di aturan, bukan garansi", () => {
    for (const key of ["1q6ymq7voq1", "1h1cv30d09z", "afyqev2tjv"]) {
      const pair = pairByKey(key);
      const id = resolveVariantCopyDetailed(pair.terms, pair.deliveryTerms, null, "id").copy!;
      const en = resolveVariantCopyDetailed(pair.terms, pair.deliveryTerms, null, "en").copy!;
      expect(sectionItems(id, "aturan").some((item) => item.startsWith("OneDrive hanya bonus"))).toBe(true);
      expect(sectionItems(en, "aturan").some((item) => item.startsWith("OneDrive is only a bonus"))).toBe(true);
      expect(sectionItems(id, "garansi")).toEqual([]);
      expect(sectionItems(en, "garansi")).toEqual([]);
    }
  });

  it("kurasi Netflix 1 Profile 1 User: 'Akun legal dan garansi penuh' di garansi, tidak ganda", () => {
    const pair = pairByKey("gzz7rpib4v");
    const copy = resolveVariantCopyDetailed(pair.terms, pair.deliveryTerms, null, "id").copy!;
    expect(sectionItems(copy, "paket")).toEqual(["Akun Netflix private dari admin, durasi 28-30 hari dihitung 1 bulan", "Boleh mengubah nama profil dan PIN-nya"]);
    expect(sectionItems(copy, "garansi")).toEqual(["Akun legal dan garansi penuh", "Garansi penuh sampai masa aktif habis"]);
  });

  it("admin: baris persis sama di aturan dan aktivasi tampil sekali", () => {
    const line = "Wajib update aplikasi CapCut ke versi terbaru sebelum login.";
    const { copy } = resolveVariantCopyDetailed(null, null, {
      terms: `Aturan pakai:\n- ${line}`,
      activation: `1. ${line}\n2. Login memakai akun dari admin`,
      fingerprint: "",
    });
    expect(sectionItems(copy!, "aturan")).toEqual([line]);
    expect(allSteps(copy!)).toEqual(["Login memakai akun dari admin"]);
  });

  it("pemasok: dobel 'Garansi penuh' di S&K dan aktivasi menjadi satu", () => {
    const { copy, auto } = resolveVariantCopyDetailed("Akun Netflix dari admin\nGaransi penuh", "1. Login dengan akun dari admin\n2. Garansi penuh", null, "id");
    expect(copy!.source).toBe("pemasok");
    expect(sectionItems(copy!, "garansi")).toEqual(["Garansi penuh"]);
    expect(allSteps(copy!)).toEqual(["Login dengan akun dari admin"]);
    expect(auto).toEqual(copy);
  });
});

describe("kemiripan baris", () => {
  it("tokensSubset mengabaikan stopword, menjaga angka dan negasi", () => {
    const t = (s: string) => contentTokens(s);
    expect(tokensSubset(t("Full warranty 1 month"), t("Full warranty for 1 month"))).toBe(true);
    expect(tokensSubset(t("Garansi 1 Bulan"), t("Garansi 1 bulan setelah aktivasi."))).toBe(true);
    expect(tokensSubset(t("Garansi 1 Bulan"), t("Garansi 3 bulan setelah aktivasi"))).toBe(false);
    expect(tokensSubset(t("Garansi 7 hari"), t("Tanpa garansi 7 hari"))).toBe(false);
  });

  it("nearDuplicateShorter: Canva paket vs proses cocok; angka berbeda tidak", () => {
    const paket = "Undangan tim Canva Pro berupa link yang dikirim setelah pembayaran terkonfirmasi (tampil di halaman Lacak Pesanan dan email)";
    const proses = "Link undangan dikirim otomatis setelah pembayaran terkonfirmasi; tampil di halaman Lacak Pesanan dan email.";
    expect(nearDuplicateShorter(contentTokens(paket), contentTokens(proses))).toBe(1);
    expect(nearDuplicateShorter(contentTokens("Login hanya di 1 perangkat"), contentTokens("Login hanya di 2 perangkat"))).toBeNull();
    expect(nearDuplicateShorter(contentTokens("Akun premium"), contentTokens("Akun premium bulanan"))).toBeNull();
  });
});

describe("kelompok aktivasi berjudul ketentuan (suntingan admin)", () => {
  it("memindah langkah 'Ketentuan:' / 'Terms:' ke Aturan atau Garansi dan membuang duplikat", async () => {
    const { finalizeVariantCopy } = await import("@/lib/product-copy/finalize");
    for (const title of ["Ketentuan", "Terms:", "Syarat & Ketentuan"]) {
      const out = finalizeVariantCopy({
        source: "admin",
        sections: [{ kind: "garansi", items: ["Garansi penuh"] }],
        activation: [
          { title: "Cara login", steps: ["Buka aplikasi"] },
          { title, steps: ["Nonton sesuai profile masing-masing!", "Garansi penuh", "Gunakan di 1 perangkat!"] },
        ],
        notes: [],
      })!;
      expect(out.activation).toEqual([{ title: "Cara login", steps: ["Buka aplikasi"] }]);
      expect(out.sections.find(s => s.kind === "aturan")?.items).toEqual(["Nonton sesuai profile masing-masing!", "Gunakan di 1 perangkat!"]);
      expect(out.sections.find(s => s.kind === "garansi")?.items).toEqual(["Garansi penuh"]);
    }
  });
});
