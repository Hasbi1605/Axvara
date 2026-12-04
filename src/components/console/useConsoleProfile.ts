"use client";
import { useCallback, useEffect, useState } from "react";
import { DUMMY_USER } from "@/lib/console/dummy";
import { accountAdapter, type AccountUser } from "@/lib/console/auth-adapter";
import type { BuyerNotifPrefs } from "@/lib/buyer-account/store";

export type ConsoleProfile = {
  name: string;
  wa: string;
  email?: string;
  referralCode?: string;
  hasGoogle?: boolean;
  hasPassword?: boolean;
  hasPin?: boolean;
  totpEnabled?: boolean;
  imageUrl?: string;
  notifPrefs?: BuyerNotifPrefs;
};

const KEY = "axvara-console-profile";

export function cacheConsoleSessionUser(user: AccountUser): void {
  try {
    const next: ConsoleProfile = {
      name: user.name,
      wa: user.whatsapp,
      email: user.email,
      referralCode: user.referralCode,
      hasGoogle: user.hasGoogle,
      hasPassword: user.hasPassword,
      hasPin: user.hasPin,
      totpEnabled: user.totpEnabled,
      imageUrl: user.imageUrl,
      notifPrefs: user.notifPrefs,
    };
    sessionStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event("console-profile"));
  } catch {
    /* storage unavailable */
  }
}

export function clearConsoleCachedProfile(): void {
  try {
    sessionStorage.removeItem(KEY);
    window.dispatchEvent(new Event("console-profile"));
  } catch {
    /* storage unavailable */
  }
}

export function useConsoleProfile() {
  const [profile, setProfile] = useState<ConsoleProfile>({
    name: DUMMY_USER.name,
    wa: DUMMY_USER.wa,
    email: DUMMY_USER.email,
    referralCode: DUMMY_USER.referralCode,
  });

  useEffect(() => {
    const refresh = () => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(KEY) || "null") as Partial<ConsoleProfile> | null;
        if (saved && typeof saved.name === "string" && typeof saved.wa === "string") {
          setProfile({
            name: saved.name,
            wa: saved.wa,
            email: typeof saved.email === "string" ? saved.email : DUMMY_USER.email,
            referralCode: typeof saved.referralCode === "string" ? saved.referralCode : DUMMY_USER.referralCode,
            hasGoogle: saved.hasGoogle,
            hasPassword: saved.hasPassword,
            hasPin: saved.hasPin,
            totpEnabled: saved.totpEnabled,
            imageUrl: typeof saved.imageUrl === "string" ? saved.imageUrl : undefined,
            notifPrefs: saved.notifPrefs,
          });
        }
      } catch {
        /* storage unavailable */
      }
    };
    refresh();
    window.addEventListener("console-profile", refresh);
    return () => window.removeEventListener("console-profile", refresh);
  }, []);

  const saveProfile = useCallback(async (value: { name: string; wa: string }) => {
    let existing: Partial<ConsoleProfile> = {};
    try {
      existing = JSON.parse(sessionStorage.getItem(KEY) || "null") || {};
    } catch {
      /* ignore */
    }
    const merged: ConsoleProfile = {
      ...existing,
      name: value.name,
      wa: value.wa,
    };
    try {
      sessionStorage.setItem(KEY, JSON.stringify(merged));
      window.dispatchEvent(new Event("console-profile"));
    } catch {
      /* storage unavailable */
    }
    const res = await accountAdapter.updateProfile({ name: value.name, whatsapp: value.wa });
    if (res.kind === "ok") {
      cacheConsoleSessionUser(res.user);
    } else if (res.kind === "error") {
      throw new Error(res.message || "profile_update_failed");
    }
  }, []);

  return { profile, saveProfile };
}
