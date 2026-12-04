import { describe, expect, it } from "vitest";
import {
  creditTopupBalance,
  initialWallet,
  transferBalance,
  transferEntries,
  walletLedgerEntries,
  withdrawAffiliateBalance,
} from "@/lib/console/wallet-state";

describe("local balance mutations & ledger entries", () => {
  it("moves only available affiliate funds and records both balances", () => {
    const result = transferBalance(initialWallet, 25_000, 1_700_000_000_000);
    expect(result.affiliate).toBe(initialWallet.affiliate - 25_000);
    expect(result.shopping).toBe(initialWallet.shopping + 25_000);
    expect(result.transfers[0]).toMatchObject({
      amount: 25_000,
      affiliateAfter: result.affiliate,
      shoppingAfter: result.shopping,
    });
  });

  it.each([0, -1, 1.5, Number.NaN, initialWallet.affiliate + 1])("rejects invalid transfer amount %s", (amount) => {
    expect(() => transferBalance(initialWallet, amount)).toThrow();
  });

  it("creates matching debit and credit ledger entries without demo labels", () => {
    const state = transferBalance(initialWallet, 25_000, 1_700_000_000_000);
    const [debit, credit] = transferEntries(state.transfers);
    expect(debit).toMatchObject({
      wallet: "affiliate",
      kind: "transfer_keluar",
      amount: -25_000,
      balanceAfter: state.affiliate,
      note: "Instan · tanpa biaya admin",
    });
    expect(credit).toMatchObject({
      wallet: "belanja",
      kind: "transfer_masuk",
      amount: 25_000,
      balanceAfter: state.shopping,
      note: "Instan · tanpa biaya admin",
    });
  });

  it("credits confirmed top-ups idempotently and handles affiliate withdrawals", () => {
    const afterTopup = creditTopupBalance(initialWallet, 100_000, "QRIS Dinamis", "TOP-20261203-ABC123", 1_700_000_100_000);
    expect(afterTopup.shopping).toBe(initialWallet.shopping + 100_000);
    expect(creditTopupBalance(afterTopup, 100_000, "QRIS Dinamis", "TOP-20261203-ABC123").shopping).toBe(afterTopup.shopping);

    const funded = transferBalance({ ...afterTopup, affiliate: 120_000 }, 20_000, 1_700_000_200_000);
    expect(() =>
      withdrawAffiliateBalance(funded, {
        amount: 40_000,
        bankLabel: "DANA",
        accountNumber: "081234567890",
        accountName: "Terry",
      }),
    ).toThrow();

    const afterWd = withdrawAffiliateBalance(
      funded,
      {
        amount: 75_000,
        bankLabel: "DANA",
        accountNumber: "081234567890",
        accountName: "Terry Delvon",
      },
      1_700_000_300_000,
    );
    expect(afterWd.affiliate).toBe(25_000);
    const ledger = walletLedgerEntries(afterWd);
    expect(ledger[0]).toMatchObject({
      wallet: "affiliate",
      kind: "tarik",
      amount: -75_000,
    });
    expect(ledger.some((e) => e.kind === "topup" && e.refCode === "TOP-20261203-ABC123")).toBe(true);
  });
});
