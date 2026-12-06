"use client";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { accountAdapter, type AccountUser } from "@/lib/console/auth-adapter";
import type { BuyerNotifPrefs } from "@/lib/buyer-account/store";
import type { BuyerPayoutBank } from "@/lib/wallet/payout-banks";

export type ConsoleProfile = {
  id: string;
  name: string;
  wa: string;
  email: string;
  referralCode: string;
  hasGoogle: boolean;
  hasPassword: boolean;
  hasPin: boolean;
  totpEnabled: boolean;
  accountStatus?: "active" | "suspended";
  suspendedUntil?: string | null;
  statusReason?: string | null;
  imageUrl?: string;
  payoutBank?: BuyerPayoutBank | null;
  createdAt?: string;
  notifPrefs: BuyerNotifPrefs;
};

const KEY = "axvara-console-profile";
const LEGACY_KEYS = [
  "axvara-console-profile",
  "axvara.console.notif.prefs.v1",
  "axvara.console.claimed.orders.v1",
  "axvara-console-order-overrides",
];

function userToProfile(user: AccountUser): ConsoleProfile {
  return {
    id: user.id,
    name: user.name,
    wa: user.whatsapp,
    email: user.email,
    referralCode: user.referralCode,
    hasGoogle: user.hasGoogle,
    hasPassword: user.hasPassword,
    hasPin: user.hasPin,
    totpEnabled: user.totpEnabled,
    accountStatus: user.accountStatus ?? "active",
    suspendedUntil: user.suspendedUntil ?? null,
    statusReason: user.statusReason ?? null,
    imageUrl: user.imageUrl,
    payoutBank: user.payoutBank ?? null,
    createdAt: user.createdAt,
    notifPrefs: user.notifPrefs,
  };
}

function readCachedProfile(): ConsoleProfile | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || "null") as Partial<ConsoleProfile> | null;
    if (saved && typeof saved.name === "string" && typeof saved.email === "string") {
      return {
        id: typeof saved.id === "string" ? saved.id : "",
        name: saved.name,
        wa: typeof saved.wa === "string" ? saved.wa : "",
        email: saved.email,
        referralCode: typeof saved.referralCode === "string" ? saved.referralCode : "",
        hasGoogle: Boolean(saved.hasGoogle),
        hasPassword: Boolean(saved.hasPassword),
        hasPin: Boolean(saved.hasPin),
        totpEnabled: Boolean(saved.totpEnabled),
        accountStatus: saved.accountStatus === "suspended" ? "suspended" : "active",
        suspendedUntil: typeof saved.suspendedUntil === "string" ? saved.suspendedUntil : null,
        statusReason: typeof saved.statusReason === "string" ? saved.statusReason : null,
        imageUrl: typeof saved.imageUrl === "string" ? saved.imageUrl : undefined,
        payoutBank:
          saved.payoutBank && typeof saved.payoutBank === "object"
            ? (saved.payoutBank as BuyerPayoutBank)
            : null,
        createdAt: typeof saved.createdAt === "string" ? saved.createdAt : undefined,
        notifPrefs: saved.notifPrefs ?? { orders: true, topup: true, affiliate: true },
      };
    }
  } catch {
    /* storage unavailable */
  }
  return null;
}

export function cacheConsoleSessionUser(user: AccountUser): ConsoleProfile {
  const next = userToProfile(user);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new Event("console-profile"));
  } catch {
    /* storage unavailable */
  }
  return next;
}

export function clearConsoleCachedProfile(): void {
  try {
    for (const k of LEGACY_KEYS) {
      sessionStorage.removeItem(k);
      localStorage.removeItem(k);
    }
    window.dispatchEvent(new Event("console-profile"));
  } catch {
    /* storage unavailable */
  }
}

type ProfileContextValue = {
  profile: ConsoleProfile | null;
  loading: boolean;
  refreshProfile: () => Promise<void>;
  saveProfile: (value: { name: string; wa: string }) => Promise<void>;
  savePayoutBank: (value: { bankCode: string; accountNumber: string; accountName: string }) => Promise<void>;
};

const ProfileContext = createContext<ProfileContextValue | null>(null);

export function ConsoleProfileProvider({
  children,
  onUnauthenticated,
}: {
  children: ReactNode;
  onUnauthenticated?: () => void;
}) {
  const [profile, setProfile] = useState<ConsoleProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const syncFromStorage = useCallback(() => {
    setProfile(readCachedProfile());
  }, []);

  const refreshProfile = useCallback(async () => {
    const res = await accountAdapter.loadSession();
    if (res.kind === "unauthenticated") {
      clearConsoleCachedProfile();
      setProfile(null);
      setLoading(false);
      onUnauthenticated?.();
      return;
    }
    if (res.kind === "authenticated") {
      setProfile(cacheConsoleSessionUser(res.user));
    }
    setLoading(false);
  }, [onUnauthenticated]);

  useEffect(() => {
    const cached = readCachedProfile();
    if (cached) setProfile(cached);
    void refreshProfile();
    window.addEventListener("console-profile", syncFromStorage);
    return () => window.removeEventListener("console-profile", syncFromStorage);
  }, [refreshProfile, syncFromStorage]);

  const saveProfile = useCallback(async (value: { name: string; wa: string }) => {
    const res = await accountAdapter.updateProfile({ name: value.name, whatsapp: value.wa });
    if (res.kind === "ok") {
      setProfile(cacheConsoleSessionUser(res.user));
    } else if (res.kind === "error") {
      throw new Error(res.message || "profile_update_failed");
    } else {
      throw new Error("profile_service_unavailable");
    }
  }, []);

  const savePayoutBank = useCallback(
    async (value: { bankCode: string; accountNumber: string; accountName: string }) => {
      const res = await accountAdapter.updateProfile({ payoutBank: value });
      if (res.kind === "ok") {
        setProfile(cacheConsoleSessionUser(res.user));
      } else if (res.kind === "error") {
        throw new Error(res.message || "payout_bank_update_failed");
      } else {
        throw new Error("profile_service_unavailable");
      }
    },
    [],
  );

  const value = useMemo(
    () => ({ profile, loading, refreshProfile, saveProfile, savePayoutBank }),
    [profile, loading, refreshProfile, saveProfile, savePayoutBank],
  );
  return createElement(ProfileContext.Provider, { value }, children);
}

export function useConsoleProfile(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  const [standaloneProfile, setStandaloneProfile] = useState<ConsoleProfile | null>(null);
  const [standaloneLoading, setStandaloneLoading] = useState(true);

  useEffect(() => {
    if (ctx) return;
    let active = true;
    const cached = readCachedProfile();
    if (cached) setStandaloneProfile(cached);
    void accountAdapter.loadSession().then((res) => {
      if (!active) return;
      if (res.kind === "authenticated") {
        setStandaloneProfile(cacheConsoleSessionUser(res.user));
      } else if (res.kind === "unauthenticated") {
        setStandaloneProfile(null);
      }
      setStandaloneLoading(false);
    });
    const onChange = () => {
      if (active) setStandaloneProfile(readCachedProfile());
    };
    window.addEventListener("console-profile", onChange);
    return () => {
      active = false;
      window.removeEventListener("console-profile", onChange);
    };
  }, [ctx]);

  const standaloneRefresh = useCallback(async () => {
    const res = await accountAdapter.loadSession();
    if (res.kind === "authenticated") {
      setStandaloneProfile(cacheConsoleSessionUser(res.user));
    }
    setStandaloneLoading(false);
  }, []);

  const standaloneSave = useCallback(async (value: { name: string; wa: string }) => {
    const res = await accountAdapter.updateProfile({ name: value.name, whatsapp: value.wa });
    if (res.kind === "ok") {
      setStandaloneProfile(cacheConsoleSessionUser(res.user));
    } else if (res.kind === "error") {
      throw new Error(res.message || "profile_update_failed");
    } else {
      throw new Error("profile_service_unavailable");
    }
  }, []);

  const standaloneSavePayoutBank = useCallback(
    async (value: { bankCode: string; accountNumber: string; accountName: string }) => {
      const res = await accountAdapter.updateProfile({ payoutBank: value });
      if (res.kind === "ok") {
        setStandaloneProfile(cacheConsoleSessionUser(res.user));
      } else if (res.kind === "error") {
        throw new Error(res.message || "payout_bank_update_failed");
      } else {
        throw new Error("profile_service_unavailable");
      }
    },
    [],
  );

  if (ctx) return ctx;
  return {
    profile: standaloneProfile,
    loading: standaloneLoading,
    refreshProfile: standaloneRefresh,
    saveProfile: standaloneSave,
    savePayoutBank: standaloneSavePayoutBank,
  };
}
