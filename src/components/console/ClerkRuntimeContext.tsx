"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useClerk } from "@clerk/nextjs";

export type BuyerAuthContextValue = {
  clerkEnabled: boolean;
  signOut: (redirectUrl?: string) => Promise<void>;
};

const defaultContext: BuyerAuthContextValue = {
  clerkEnabled: false,
  signOut: async () => {},
};

const BuyerAuthContext = createContext<BuyerAuthContextValue>(defaultContext);

export function ClerkRuntimeBridge({ children }: { children: ReactNode }) {
  const clerk = useClerk();
  const value: BuyerAuthContextValue = {
    clerkEnabled: true,
    signOut: async (redirectUrl = "/masuk") => {
      await clerk.signOut({ redirectUrl });
    },
  };
  return <BuyerAuthContext.Provider value={value}>{children}</BuyerAuthContext.Provider>;
}

export function useBuyerAuth(): BuyerAuthContextValue {
  return useContext(BuyerAuthContext);
}
