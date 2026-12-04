"use client";
import { createContext, useContext, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import { X } from "lucide-react";
import { toast as sonner } from "sonner";
import { Toaster } from "@/components/admin/ui/sonner";

type Toast = { id: number; msg: string; kind: "error" | "success" | "info" };
type Ctx = {
  push: (msg: string, kind?: Toast["kind"]) => void;
  error: (msg: string) => void;
  success: (msg: string) => void;
  info: (msg: string) => void;
};

// Context ini HANYA berisi aksi, dan identitasnya stabil seumur provider.
// Sebelumnya nilai context dibuat ulang (`{ toasts, push, ... }`) setiap kali
// satu toast muncul atau hilang. Loader admin (produk, overview, Warung
// Rebahan) memakai `toast` sebagai dependency useCallback/useEffect, sehingga
// satu error fetch membentuk rantai: toast → identitas context baru → effect
// fetch ulang → error → toast lagi. Daftar toast dirender di dalam provider,
// jadi consumer tidak perlu membacanya.
const ToastCtx = createContext<Ctx | null>(null);
let nid = 1;

export function ToastProvider({
  children,
  admin = false,
  variant = "storefront",
}: {
  children: ReactNode;
  admin?: boolean;
  variant?: "storefront" | "console";
}) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const actions = useMemo<Ctx>(() => {
    const push = (msg: string, kind: Toast["kind"] = "info") => {
      if (admin) { sonner[kind](kind === "error" ? <span role="alert">{msg}</span> : msg); return; }
      const id = nid++;
      setToasts((t) => [...t, { id, msg, kind }]);
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        setToasts((t) => t.filter((x) => x.id !== id));
      }, 3800);
      timers.current.add(timer);
    };
    return { push, error: (m: string) => push(m, "error"), success: (m: string) => push(m, "success"), info: (m: string) => push(m, "info") };
  }, [admin]);
  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  const isConsole = !admin && variant === "console";
  return (
    <ToastCtx.Provider value={actions}>
      {children}
      {admin ? (
        <Toaster />
      ) : (
        <div
          className={`fixed left-1/2 z-[80] -translate-x-1/2 flex-col items-center gap-2 pointer-events-none px-4 w-full max-w-[420px] flex ${
            isConsole ? "bottom-20 lg:bottom-5" : "bottom-4"
          }`}
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              role={isConsole || admin ? (t.kind === "error" ? "alert" : "status") : undefined}
              aria-live={isConsole ? (t.kind === "error" ? "assertive" : "polite") : undefined}
              className={
                isConsole
                  ? `cx-toast cx-toast-${t.kind} pointer-events-auto flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px] font-medium shadow-lg`
                  : `pointer-events-auto w-full border px-4 py-3 text-sm font-medium rounded-2xl shadow-xl backdrop-blur-xl animate-[fadeInUp_0.28s_var(--ease-apple)] ${
                      t.kind === "error"
                        ? "bg-red-500/95 border-red-400 text-white"
                        : t.kind === "success"
                        ? "bg-emerald-500/95 border-emerald-400 text-white"
                        : "ax-glass-strong text-white border-white/15"
                    }`
              }
            >
              <span className="min-w-0 flex-1">{t.msg}</span>
              {isConsole && (
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  aria-label="Tutup notifikasi"
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-md opacity-70 transition hover:opacity-100"
                >
                  <X size={14} aria-hidden />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </ToastCtx.Provider>
  );
}

export function useToast(): Ctx {
  const v = useContext(ToastCtx);
  if (!v) throw new Error("useToast outside provider");
  return v;
}

const NOOP_TOAST: Ctx = {
  push: () => {},
  error: () => {},
  success: () => {},
  info: () => {},
};

export function useOptionalToast(): Ctx {
  return useContext(ToastCtx) ?? NOOP_TOAST;
}
