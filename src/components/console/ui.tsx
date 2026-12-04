"use client";
import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useConsolePreferences } from "./ConsolePreferences";
import { X } from "lucide-react";
import { CxIcon } from "./CxIcon";
import { ORDER_STATUS_META } from "@/lib/console/dummy-format";
import type { OrderStatus } from "@/lib/console/dummy";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function Panel({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy?: string }) {
  return (
    <section aria-labelledby={labelledBy} className={cx("cx-panel min-w-0 p-5 sm:p-6", className)}>
      {children}
    </section>
  );
}

export function PanelHeader({ id, title, desc, action }: { id?: string; title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={id} className="text-base font-semibold tracking-tight text-stone-900">{title}</h2>
        {desc ? <p className="mt-1 text-[13px] leading-relaxed text-stone-600">{desc}</p> : null}
      </div>
      {action}
    </div>
  );
}

export type BadgeTone = "success" | "progress" | "warning" | "danger" | "neutral" | "gold" | "cyan";

export function Badge({ tone = "neutral", dot = true, children, className }: { tone?: BadgeTone; dot?: boolean; children: ReactNode; className?: string }) {
  return (
    <span data-tone={tone} className={cx("cx-badge", className)}>
      {dot ? <span aria-hidden className="cx-badge-dot" /> : null}
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: OrderStatus }) {
  const { t } = useConsolePreferences();
  const meta = ORDER_STATUS_META[status];
  return (
    <Badge tone={meta.tone} dot>
      {t(meta.label, meta.english)}
    </Badge>
  );
}

export function LineBadge({ line }: { line: "market" | "games" | "pedia" }) {
  const meta = {
    market: { label: "Market" },
    games: { label: "Games" },
    pedia: { label: "Pedia" },
  }[line];
  return (
    <span className="inline-flex shrink-0 items-center rounded-md border border-stone-200 bg-stone-50 px-1.5 py-[2px] text-[10px] font-medium uppercase tracking-[0.06em] text-stone-600">
      {meta.label}
    </span>
  );
}

export function PrimaryLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] cx-primary px-4 text-[13px] font-semibold text-white transition hover:bg-stone-700 active:translate-y-px", className)}>
      {children}
    </Link>
  );
}

export function GhostLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-4 text-[13px] font-medium text-stone-700 transition hover:border-stone-400 hover:bg-stone-100 active:translate-y-px", className)}>
      {children}
    </Link>
  );
}

export function useConsoleDialog(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const trigger = document.activeElement;
    const overflow = document.body.style.overflow;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    document.body.style.overflow = "hidden";
    return () => {
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
      document.body.style.overflow = overflow;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

export function Sheet({ open, onClose, title, desc, children, footer }: { open: boolean; onClose: () => void; title: string; desc?: string; children: ReactNode; footer?: ReactNode }) {
  const { t } = useConsolePreferences();
  const ref = useConsoleDialog(open);
  if (!open) return null;
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} className="cx-dialog">
      <div className="absolute inset-0 flex items-end justify-center sm:items-center sm:p-6">
        <div aria-hidden onClick={onClose} className="absolute inset-0" />
        <div className="cx-sheet relative max-h-[88dvh] w-full max-w-[540px] overflow-y-auto rounded-t-xl border border-stone-200 bg-white p-5 shadow-2xl sm:rounded-xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h3 className="text-base font-semibold tracking-tight text-stone-900">{title}</h3>
              {desc ? <p className="mt-1 text-[13px] leading-relaxed text-stone-600">{desc}</p> : null}
            </div>
            <button type="button" onClick={onClose} aria-label={t("Tutup dialog", "Close dialog")} className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] border border-stone-200 bg-stone-50 text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 active:translate-y-px">
              <CxIcon icon={X} />
            </button>
          </div>
          {children}
          {footer ? <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{footer}</div> : null}
        </div>
      </div>
    </dialog>
  );
}

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="mt-1.5 text-xs font-medium leading-relaxed text-rose-700">
      {children}
    </p>
  );
}

export function Segmented<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <div role="group" aria-label={label} className="cx-scroll-thin inline-flex max-w-full flex-nowrap gap-1 overflow-x-auto rounded-[10px] border border-stone-200 bg-stone-50 p-1">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button key={opt.value} type="button" aria-pressed={active} onClick={() => onChange(opt.value)} className={cx("min-h-8 shrink-0 whitespace-nowrap rounded-[7px] px-3.5 text-[13px] font-medium transition active:translate-y-px", active ? "bg-white text-stone-900 shadow-sm ring-1 ring-stone-200" : "text-stone-600 hover:bg-stone-100 hover:text-stone-900")}>
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
