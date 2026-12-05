"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Moon, Sun } from "lucide-react";
import {
  LOCALE_COOKIE,
  consoleThemeCookie,
  consoleThemeFromCookieHeader,
  localeFromCookieHeader,
  preferenceCookie,
  type ConsoleTheme,
  type Locale,
} from "@/lib/i18n/locale";

type Theme = ConsoleTheme;
type Preferences = {
  locale: Locale;
  theme: Theme;
  setLocale: (locale: Locale) => void;
  setTheme: (theme: Theme) => void;
  t: (id: string, en: string) => string;
};
const Context = createContext<Preferences | null>(null);
const themeKey = "axvara.console.theme";

const FLAG_OPTIONS: ReadonlyArray<{ value: Locale; label: string; flag: string }> = [
  { value: "id", label: "Bahasa Indonesia", flag: "/flags/id.svg" },
  { value: "en", label: "English (UK)", flag: "/flags/gb.svg" },
];

export function ConsolePreferences({
  children,
  className = "",
  initialLocale = "id",
  initialTheme = "dark",
}: {
  children: ReactNode;
  className?: string;
  initialLocale?: Locale;
  initialTheme?: Theme;
}) {
  const [locale, updateLocale] = useState<Locale>(initialLocale);
  const [theme, updateTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    updateLocale(localeFromCookieHeader(document.cookie));
    const fromCookie = consoleThemeFromCookieHeader(document.cookie);
    if (fromCookie) {
      updateTheme(fromCookie);
    } else {
      try {
        const stored = localStorage.getItem(themeKey);
        if (stored === "dark" || stored === "light") {
          updateTheme(stored);
          document.cookie = consoleThemeCookie(stored, location.protocol === "https:");
        }
      } catch { /* Default theme when storage is unavailable. */ }
    }
  }, []);
  const setTheme = useCallback((value: Theme) => {
    updateTheme(value);
    document.cookie = consoleThemeCookie(value, location.protocol === "https:");
    try { localStorage.setItem(themeKey, value); } catch { /* Still applied for this visit. */ }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("axvara-preferences-changed"));
    }
  }, []);
  const setLocale = useCallback((value: Locale) => {
    updateLocale(value);
    document.cookie = preferenceCookie(LOCALE_COOKIE, value, location.protocol === "https:");
    if (typeof document !== "undefined") {
      document.documentElement.lang = value;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("axvara-preferences-changed"));
    }
  }, []);
  const t = useCallback((id: string, en: string) => locale === "en" ? en : id, [locale]);
  const prefs = useMemo(() => ({ locale, theme, setLocale, setTheme, t }), [locale, theme, setLocale, setTheme, t]);
  return <Context.Provider value={prefs}><div lang={locale} data-theme={theme} className={`console-root ${className}`}>{children}</div></Context.Provider>;
}

export function useConsolePreferences() {
  const context = useContext(Context);
  if (!context) throw new Error("useConsolePreferences requires ConsolePreferences");
  return context;
}

export function PreferenceControls() {
  const { locale, theme, setLocale, setTheme, t } = useConsolePreferences();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const Icon = theme === "dark" ? Sun : Moon;
  const themeLabel = theme === "dark" ? t("Aktifkan mode terang", "Switch to light mode") : t("Aktifkan mode gelap", "Switch to dark mode");
  const current = FLAG_OPTIONS.find((opt) => opt.value === locale) ?? FLAG_OPTIONS[0];

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" className="cx-tool" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} title={themeLabel} aria-label={themeLabel}>
        <Icon aria-hidden size={17} strokeWidth={1.6} />
      </button>
      <div ref={rootRef} className="relative shrink-0">
        <button
          ref={buttonRef}
          type="button"
          className="cx-tool cx-flag-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={locale === "en" ? "Language: English (UK)" : "Bahasa: Bahasa Indonesia"}
          title={t("Ganti bahasa", "Switch language")}
          onClick={() => setOpen((prev) => !prev)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={current.flag} alt="" aria-hidden width={22} height={22} data-flag={locale} className="cx-flag-img" draggable={false} />
        </button>
        {open && (
          <div id={menuId} role="menu" aria-label={t("Pilih bahasa", "Choose language")} className="cx-lang-menu">
            {FLAG_OPTIONS.map((opt) => {
              const active = opt.value === locale;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-active={active}
                  lang={opt.value}
                  onClick={() => {
                    setLocale(opt.value);
                    setOpen(false);
                    buttonRef.current?.focus();
                  }}
                  className="cx-lang-option"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={opt.flag} alt="" aria-hidden width={18} height={18} className="cx-flag-option-img" draggable={false} />
                  <span>{opt.label}</span>
                  {active ? <Check aria-hidden size={14} className="ml-auto shrink-0" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
