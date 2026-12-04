"use client";

import { createContext, useContext } from "react";

const BuyerAccountContext = createContext(false);

export function BuyerAccountProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  return <BuyerAccountContext.Provider value={enabled}>{children}</BuyerAccountContext.Provider>;
}

export function useBuyerAccountEnabled(): boolean {
  return useContext(BuyerAccountContext);
}
