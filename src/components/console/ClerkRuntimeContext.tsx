"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";

export type BuyerAuthContextValue = {
  clerkEnabled: boolean;
  signOut: (redirectUrl?: string) => Promise<void>;
};

const clearBridgeSession = () =>
  fetch("/api/account/logout", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
  }).catch(() => {});

const defaultContext: BuyerAuthContextValue = {
  clerkEnabled: false,
  signOut: async () => {
    await clearBridgeSession();
  },
};

const BuyerAuthContext = createContext<BuyerAuthContextValue>(defaultContext);

export function ClerkRuntimeBridge({ children }: { children: ReactNode }) {
  const clerk = useClerk();
  const value: BuyerAuthContextValue = {
    clerkEnabled: true,
    signOut: async (redirectUrl = "/masuk") => {
      await clearBridgeSession();
      await clerk.signOut({ redirectUrl });
    },
  };
  return <BuyerAuthContext.Provider value={value}>{children}</BuyerAuthContext.Provider>;
}

export function useBuyerAuth(): BuyerAuthContextValue {
  return useContext(BuyerAuthContext);
}
