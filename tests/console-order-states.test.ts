import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DUMMY_LEDGER, DUMMY_ORDERS } from "@/lib/console/dummy";
import { englishFixture, ORDER_STATUS_META, paymentLabel } from "@/lib/console/dummy-format";

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectFiles(full));
    else if (/\.(ts|tsx)$/.test(full)) out.push(full);
  }
  return out;
}

it("only calls a refund complete when the shopping wallet records the credit", () => {
  const refunded = DUMMY_ORDERS.filter((order) => String(order.status) === "dikembalikan");
  const credits = DUMMY_LEDGER.filter((entry) => entry.kind === "refund");
  expect(refunded.map((order) => [order.code, order.amount])).toEqual(credits.map((entry) => [entry.refCode, entry.amount]));
  expect(ORDER_STATUS_META.gagal.label).toBe("Gagal");
});

it("makes every supported order outcome available in order history and resolves payment labels cleanly", () => {
  const states = new Set(DUMMY_ORDERS.map((order) => order.status));
  for (const state of [
    "menunggu_bayar",
    "pembayaran_diperiksa",
    "diproses",
    "terkirim",
    "sebagian",
    "perlu_bantuan",
    "gagal",
    "dibatalkan",
    "kedaluwarsa",
    "refund_diproses",
    "dikembalikan",
  ] as const) {
    expect([...states]).toContain(state);
    const [id, en] = paymentLabel(ORDER_STATUS_META[state].payment);
    expect(id.length).toBeGreaterThan(0);
    expect(en.length).toBeGreaterThan(0);
  }
  expect(englishFixture("Instan · tanpa biaya admin")).toBe("Instant · no admin fee");
  expect(englishFixture("1 Des")).toBe("1 Dec");
});

it("contains no placeholder or demo-only copy in console or auth UI components", () => {
  const uiFiles = [
    ...collectFiles("src/app/(console)"),
    ...collectFiles("src/app/(auth)"),
    ...collectFiles("src/components/console"),
  ];
  const forbidden = /(belum tersedia|demo lokal|sesi browser|tidak terhubung ke akun|simulasi)/i;
  for (const file of uiFiles) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, idx) => {
      if (line.trim().startsWith("//") || line.trim().startsWith("*")) return;
      expect(line, `${file}:${idx + 1}`).not.toMatch(forbidden);
    });
  }
});
