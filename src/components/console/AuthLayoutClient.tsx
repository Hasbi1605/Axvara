"use client";

import type { ReactNode } from "react";
import type { Locale } from "@/lib/i18n/locale";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";
import { ToastProvider } from "@/components/ui/Toast";

export default function AuthLayoutClient({ children, initialLocale }: { children: ReactNode; initialLocale: Locale }) {
  return (
    <ConsolePreferences initialLocale={initialLocale} className="min-h-[100dvh]">
      <ToastProvider variant="console">
        {children}
      </ToastProvider>
    </ConsolePreferences>
  );
}
