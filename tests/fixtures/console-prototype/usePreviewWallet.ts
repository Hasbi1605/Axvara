"use client";
import { useCallback, useEffect, useState } from "react";
import {
  creditTopupBalance,
  initialWallet,
  normalizeWalletState,
  transferBalance,
  withdrawAffiliateBalance,
  type WalletState,
} from "@/lib/console/wallet-state";

const KEY = "axvara-console-wallet";

function read(): WalletState {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(KEY) || "null");
    return normalizeWalletState(parsed);
  } catch {
    return initialWallet;
  }
}

export function useConsoleWallet() {
  const [wallet, setWallet] = useState<WalletState>(initialWallet);
  useEffect(() => {
    const refresh = () => setWallet(read());
    refresh();
    window.addEventListener("console-wallet", refresh);
    return () => window.removeEventListener("console-wallet", refresh);
  }, []);

  const persist = useCallback((next: WalletState) => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
    setWallet(next);
    window.dispatchEvent(new Event("console-wallet"));
    return next;
  }, []);

  const transfer = useCallback(
    (amount: number) => persist(transferBalance(read(), amount)),
    [persist],
  );

  const creditTopup = useCallback(
    (amount: number, methodLabel: string, code: string) =>
      persist(creditTopupBalance(read(), amount, methodLabel, code)),
    [persist],
  );

  const withdraw = useCallback(
    (input: { amount: number; bankLabel: string; accountNumber: string; accountName: string }) =>
      persist(withdrawAffiliateBalance(read(), input)),
    [persist],
  );

  return { wallet, transfer, creditTopup, withdraw };
}
