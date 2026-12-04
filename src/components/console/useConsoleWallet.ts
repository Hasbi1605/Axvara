"use client";
import { useCallback, useEffect, useState } from "react";
import type { WalletView } from "@/lib/wallet/link";

// No persistence and no client mutation. Unknown/unavailable is not Rp0.
export function useConsoleWallet() {
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [failed,setFailed] = useState(false);
  const [version,setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(n=>n+1),[]);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setWallet(null); setFailed(false);
    void (async () => {
      try {
        const res = await fetch("/api/account/wallet", { cache:"no-store",credentials:"same-origin",signal:controller.signal });
        if (!res.ok) throw Error();
        const value: WalletView = await res.json();
        if (!Number.isSafeInteger(value.shopping) || !Number.isSafeInteger(value.affiliate) || !Array.isArray(value.history)) throw Error();
        if (active) setWallet(value);
      } catch { if (active) setFailed(true); }
    })();
    window.addEventListener("focus",refresh);
    return () => { active=false; controller.abort(); window.removeEventListener("focus",refresh); };
  },[version,refresh]);
  return { wallet, failed, refresh };
}
