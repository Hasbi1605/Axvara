import { describe, expect, it } from "vitest";
import {
  formatAxisRp,
  formatRp,
  formatSignedRp,
  LEDGER_KIND_META,
  ORDER_STATUS_META,
  sharePercent,
  sumSpend,
} from "@/lib/console/dummy-format";
import {
  DUMMY_AFFILIATE_BALANCE,
  DUMMY_COMMISSION_EARNED,
  DUMMY_COMMISSION_PENDING,
  DUMMY_DAILY_SPEND,
  DUMMY_LEDGER,
  DUMMY_ORDERS,
  DUMMY_REFERRALS,
  DUMMY_SHOPPING_BALANCE,
} from "@/lib/console/dummy";

describe("console dummy format", () => {
  it("formats rupiah with id-ID thousand separators and no space", () => {
    expect(formatRp(184_500)).toBe("Rp184.500");
    expect(formatRp(0)).toBe("Rp0");
    expect(formatRp(1_250_000)).toBe("Rp1.250.000");
  });

  it("formats signed ledger amounts", () => {
    expect(formatSignedRp(150_000)).toBe("+Rp150.000");
    expect(formatSignedRp(-42_000)).toBe("-Rp42.000");
    expect(formatSignedRp(0)).toBe("Rp0");
  });

  it("formats chart axis compactly", () => {
    expect(formatAxisRp(98_500)).toBe("99 rb");
    expect(formatAxisRp(500)).toBe("500");
    expect(formatAxisRp(1_250_000)).toBe("1,3 jt");
  });

  it("sums spend per line and shares safely", () => {
    const totals = sumSpend(DUMMY_DAILY_SPEND);
    expect(totals.total).toBe(totals.market + totals.games + totals.pedia);
    expect(totals.total).toBeGreaterThan(0);
    expect(sharePercent(totals.market, totals.total)).toBeGreaterThan(0);
    expect(sharePercent(10, 0)).toBe(0);
    expect(sumSpend([]).total).toBe(0);
  });

  it("covers every selectable reporting window through the last demo day", () => {
    for (const [days, start] of [[7, "26 Nov"], [14, "19 Nov"], [30, "3 Nov"]] as const) {
      const window = DUMMY_DAILY_SPEND.slice(-days);
      expect(new Set(window.map(day => day.label)).size).toBe(days);
      expect(window[0].label).toBe(start);
      expect(window.at(-1)?.label).toBe("2 Des");
    }
  });

  it("has status, ledger, and action metadata for every dummy state", () => {
    for (const order of DUMMY_ORDERS) {
      expect(ORDER_STATUS_META[order.status].label.length).toBeGreaterThan(0);
      expect(ORDER_STATUS_META[order.status].english.length).toBeGreaterThan(0);
    }
    for (const entry of DUMMY_LEDGER) {
      expect(LEDGER_KIND_META[entry.kind].label.length).toBeGreaterThan(0);
    }
  });

  it("keeps two wallets separate and coherent", () => {
    // Dua kantong tidak boleh berbagi jangkar: Belanja dari top up, Affiliate dari komisi.
    expect(DUMMY_SHOPPING_BALANCE).toBe(184_500);
    expect(DUMMY_AFFILIATE_BALANCE).toBe(41_950);
    expect(DUMMY_SHOPPING_BALANCE).not.toBe(DUMMY_AFFILIATE_BALANCE);

    // Entri terbaru Saldo Belanja berakhir pada jangkar Belanja.
    const latestShopping = DUMMY_LEDGER.find((e) => e.wallet === "belanja");
    expect(latestShopping?.balanceAfter).toBe(DUMMY_SHOPPING_BALANCE);

    // Saldo Affiliate tersedia tepat sama dengan komisi referral berstatus cair,
    // sedangkan pending dan total earned adalah angka konteks yang berbeda.
    const cair = DUMMY_REFERRALS.filter((r) => r.state === "cair").reduce((sum, r) => sum + r.commission, 0);
    expect(cair).toBe(DUMMY_AFFILIATE_BALANCE);
    expect(DUMMY_COMMISSION_PENDING).toBeGreaterThan(0);
    expect(DUMMY_COMMISSION_EARNED).toBeGreaterThanOrEqual(DUMMY_AFFILIATE_BALANCE);

    for (const entry of DUMMY_LEDGER) {
      expect(["belanja", "affiliate"]).toContain(entry.wallet);
      expect(entry.balanceAfter).toBeGreaterThanOrEqual(0);
      // Komisi hanya boleh mengubah kantong Affiliate; top up/belanja/refund hanya Belanja.
      if (entry.kind === "komisi_masuk" || entry.kind === "komisi_pending") expect(entry.wallet).toBe("affiliate");
      if (["topup", "belanja", "refund"].includes(entry.kind)) expect(entry.wallet).toBe("belanja");
    }
  });
});
