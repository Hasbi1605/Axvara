"use client";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { WalletView } from "@/lib/wallet/link";

const FOCUS_COOLDOWN_MS = 30_000;

type WalletContextValue = {
  wallet: WalletView | null;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  setWallet: (next: WalletView) => void;
};

const WalletContext = createContext<WalletContextValue | null>(null);

function useWalletFetcher(enabled: boolean): WalletContextValue {
  const [wallet, setWalletState] = useState<WalletView | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const lastFetchedRef = useRef(0);

  const refresh = useCallback(() => {
    lastFetchedRef.current = 0;
    setVersion((n) => n + 1);
  }, []);

  const setWallet = useCallback((next: WalletView) => {
    lastFetchedRef.current = Date.now();
    setWalletState(next);
    setFailed(false);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const controller = new AbortController();
    // Stale-while-revalidate: keep previous wallet visible during refresh so UI never flashes blank.
    setFailed(false);
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch("/api/account/wallet", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!res.ok) throw Error();
        const value: WalletView = await res.json();
        if (
          !Number.isSafeInteger(value.shopping) ||
          !Number.isSafeInteger(value.affiliate) ||
          !Array.isArray(value.history)
        ) {
          throw Error();
        }
        if (active) {
          lastFetchedRef.current = Date.now();
          setWalletState(value);
          setFailed(false);
          setLoading(false);
        }
      } catch {
        if (active && !controller.signal.aborted) {
          setFailed(true);
          setLoading(false);
        }
      }
    })();

    const onFocus = () => {
      if (Date.now() - lastFetchedRef.current >= FOCUS_COOLDOWN_MS) {
        setVersion((n) => n + 1);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, version]);

  return useMemo(
    () => ({ wallet, loading, failed, refresh, setWallet }),
    [wallet, loading, failed, refresh, setWallet],
  );
}

export function ConsoleWalletProvider({ children }: { children: ReactNode }) {
  const value = useWalletFetcher(true);
  return createElement(WalletContext.Provider, { value }, children);
}

// No client persistence or optimistic balance mutation. Unknown/unavailable is never Rp0.
export function useConsoleWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  const standalone = useWalletFetcher(!ctx);
  return ctx ?? standalone;
}
