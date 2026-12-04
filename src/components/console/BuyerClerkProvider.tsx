import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { getClerkPublishableKey } from "@/lib/buyer-account/config";
import { ClerkRuntimeBridge } from "./ClerkRuntimeContext";

export default function BuyerClerkProvider({ children }: { children: ReactNode }) {
  const publishableKey = getClerkPublishableKey();
  if (!publishableKey) {
    return <>{children}</>;
  }
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      signInUrl="/masuk"
      signUpUrl="/daftar"
      signInFallbackRedirectUrl="/akun"
      signUpFallbackRedirectUrl="/akun"
    >
      <ClerkRuntimeBridge>{children}</ClerkRuntimeBridge>
    </ClerkProvider>
  );
}
