"use client";

import type { ReactNode } from "react";
import type { ConsoleTheme, Locale } from "@/lib/i18n/locale";
import { ConsolePreferences } from "@/components/console/ConsolePreferences";
import { ToastProvider } from "@/components/ui/Toast";

export default function AuthLayoutClient({
  children,
  initialLocale,
  initialTheme = "light",
}: {
  children: ReactNode;
  initialLocale: Locale;
  initialTheme?: ConsoleTheme;
}) {
  return (
    <ConsolePreferences initialLocale={initialLocale} initialTheme={initialTheme} className="min-h-[100dvh]">
      <ToastProvider variant="console">
        {children}
      </ToastProvider>
    </ConsolePreferences>
  );
}
