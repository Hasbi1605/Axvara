"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";

export default function ConsoleAccountError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useConsolePreferences();

  useEffect(() => {
    // Keep digest logged cleanly in client console for debugging without exposing stack details in UI.
    if (error?.digest) {
      console.error("ConsoleAccountError:", error.digest);
    }
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[360px] max-w-md flex-col items-center justify-center rounded-2xl border border-stone-200 bg-white p-8 text-center shadow-sm">
      <div className="grid h-12 w-12 place-items-center rounded-full bg-amber-50 text-amber-700">
        <AlertTriangle size={22} aria-hidden />
      </div>
      <h1 className="mt-4 text-lg font-semibold text-stone-900">
        {t("Halaman akun sedang mengalami kendala", "Account page hit a temporary issue")}
      </h1>
      <p className="mt-1.5 text-xs leading-relaxed text-stone-600">
        {t(
          "Terjadi gangguan saat memuat dashboard akun Anda. Silakan muat ulang atau kembali ke Market.",
          "Something went wrong while loading your account dashboard. Please retry or return to Market.",
        )}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-stone-900 px-4 text-xs font-semibold text-white transition hover:bg-stone-800"
        >
          <RotateCcw size={14} aria-hidden />
          {t("Coba Lagi", "Try again")}
        </button>
        <Link
          href="/"
          className="inline-flex h-9 items-center rounded-lg border border-stone-200 bg-white px-4 text-xs font-medium text-stone-700 transition hover:bg-stone-50"
        >
          {t("Kembali ke Market", "Back to Market")}
        </Link>
      </div>
    </div>
  );
}
