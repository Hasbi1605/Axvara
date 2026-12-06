"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Eye,
  Lock,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { useBuyerAccountEnabled } from "@/components/shared/BuyerAccountContext";
import {
  buildBuyerPortalHref,
  isCrossSubdomainHost,
  useMemberNavSession,
} from "@/hooks/useMemberNavSession";
import { formatWibDateTime, type AccountOrderItem } from "@/lib/console/orders";
import type {
  MemberPediaLiveMonitorResult,
  MemberPediaLiveOrderRow,
  MemberPediaLiveStatusSummary,
  MemberPediaMonitorResponse,
  MemberPediaMonitorSort,
  MemberPediaServiceOption,
  MemberPediaServiceSpec,
  MemberPediaServiceUpdateItem,
} from "@/lib/buyer-account/routes/pedia-monitor";
import { refillLabel } from "@/lib/pedia/terms";
import type {
  MemberPediaTicketItem,
  PediaTicketCategory,
  PediaTicketStoredCategory,
} from "@/lib/pedia/tickets";

type PediaHubTab = "recommended" | "live" | "updates" | "tickets";

const VALID_TABS: readonly PediaHubTab[] = ["recommended", "live", "updates", "tickets"];

const FOCUS_RING =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00E5FF]";

function formatRpPedia(amount: number, locale: "id" | "en"): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `Rp${safe.toLocaleString(locale === "en" ? "en-US" : "id-ID")}`;
}

function updateTypeMeta(
  changeType: MemberPediaServiceUpdateItem["changeType"],
  t: (id: string, en: string) => string,
): { label: string; badgeClass: string } {
  switch (changeType) {
    case "service_added":
      return {
        label: t("Layanan baru", "New service"),
        badgeClass: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
      };
    case "price_down":
      return {
        label: t("Harga turun", "Price drop"),
        badgeClass: "border-sky-400/25 bg-sky-500/10 text-sky-200",
      };
    case "price_up":
      return {
        label: t("Harga naik", "Price increase"),
        badgeClass: "border-amber-400/25 bg-amber-500/10 text-amber-200",
      };
    case "service_disabled":
      return {
        label: t("Diganti / Dijeda", "Replaced / Paused"),
        badgeClass: "border-white/[0.12] bg-white/[0.04] text-white/70",
      };
    case "service_reenabled":
      return {
        label: t("Aktif kembali", "Re-enabled"),
        badgeClass: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
      };
  }
}

function liveStatusMeta(
  status: MemberPediaLiveStatusSummary,
  t: (id: string, en: string) => string,
): { label: string; badgeClass: string } {
  switch (status) {
    case "lancar":
      return {
        label: t("Lancar", "Smooth"),
        badgeClass: "border-emerald-400/30 bg-emerald-500/12 text-emerald-200",
      };
    case "padat":
      return {
        label: t("Antrean padat", "Busy queue"),
        badgeClass: "border-amber-400/30 bg-amber-500/12 text-amber-200",
      };
    case "melambat":
      return {
        label: t("Melambat", "Slowing down"),
        badgeClass: "border-rose-400/30 bg-rose-500/12 text-rose-200",
      };
    default:
      return {
        label: t("Belum ada data", "No live data"),
        badgeClass: "border-white/[0.12] bg-white/[0.05] text-white/70",
      };
  }
}

function liveOrderRowStatusMeta(
  status: MemberPediaLiveOrderRow["status"],
  t: (id: string, en: string) => string,
): { label: string; badgeClass: string } {
  switch (status) {
    case "completed":
      return {
        label: t("Selesai", "Completed"),
        badgeClass: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
      };
    case "in_progress":
      return {
        label: t("Berjalan", "In progress"),
        badgeClass: "border-sky-400/25 bg-sky-500/10 text-sky-200",
      };
    case "processing":
    case "pending":
      return {
        label: t("Diproses", "Processing"),
        badgeClass: "border-white/[0.14] bg-white/[0.05] text-white/75",
      };
    case "partial":
      return {
        label: t("Sebagian", "Partial"),
        badgeClass: "border-amber-400/25 bg-amber-500/10 text-amber-200",
      };
    case "canceled":
      return {
        label: t("Dibatalkan", "Canceled"),
        badgeClass: "border-rose-400/25 bg-rose-500/10 text-rose-200",
      };
    default:
      return {
        label: t("Antrean", "Queued"),
        badgeClass: "border-white/[0.12] bg-white/[0.04] text-white/65",
      };
  }
}

function ticketStatusLabel(
  status: MemberPediaTicketItem["status"],
  t: (id: string, en: string) => string,
): { label: string; badgeClass: string } {
  if (status === "dijawab") {
    return {
      label: t("Dijawab", "Answered"),
      badgeClass: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
    };
  }
  if (status === "ditutup") {
    return {
      label: t("Ditutup", "Closed"),
      badgeClass: "border-white/[0.12] bg-white/[0.04] text-white/65",
    };
  }
  return {
    label: t("Diproses", "Processing"),
    badgeClass: "border-sky-400/25 bg-sky-500/10 text-sky-200",
  };
}

function ticketCategoryLabel(
  category: PediaTicketStoredCategory,
  t: (id: string, en: string) => string,
): string {
  switch (category) {
    case "refill":
      return t("Refill", "Refill");
    case "cancel":
      return t("Pembatalan", "Cancel");
    case "speed_up":
      return t("Percepatan", "Speed up");
    default:
      return t("Lainnya", "Other");
  }
}

export function PediaMemberHubClient({
  buyerAccountEnabled: propEnabled,
}: {
  buyerAccountEnabled?: boolean;
}) {
  const contextEnabled = useBuyerAccountEnabled();
  const buyerAccountEnabled = propEnabled ?? contextEnabled;
  const locale = useDisplayLocale();
  const en = locale === "en";
  const t = useCallback((id: string, enText: string) => (en ? enText : id), [en]);

  const session = useMemberNavSession(buyerAccountEnabled);
  const [mounted, setMounted] = useState(false);
  const [tab, setTab] = useState<PediaHubTab>("recommended");
  const [sort, setSort] = useState<MemberPediaMonitorSort>("best");
  const [platform, setPlatform] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<MemberPediaMonitorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [specBusyId, setSpecBusyId] = useState<number | null>(null);
  const [specsByTier, setSpecsByTier] = useState<Record<number, MemberPediaServiceSpec>>({});

  // Live order monitoring state
  const [liveSearch, setLiveSearch] = useState("");
  const [selectedLiveTierId, setSelectedLiveTierId] = useState<number | null>(null);
  const [liveData, setLiveData] = useState<MemberPediaLiveMonitorResult | null>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveFailed, setLiveFailed] = useState(false);
  const liveAbortRef = useRef<AbortController | null>(null);

  const [orders, setOrders] = useState<AccountOrderItem[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [orderActionBusy, setOrderActionBusy] = useState<string | null>(null);
  const [orderNotice, setOrderNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [tickets, setTickets] = useState<MemberPediaTicketItem[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketCat, setTicketCat] = useState<PediaTicketCategory>("refill");
  const [ticketOrderCode, setTicketOrderCode] = useState("");
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketNotice, setTicketNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setMounted(true);
    if (typeof window !== "undefined") {
      const requested = new URLSearchParams(window.location.search).get("tab");
      if (requested && (VALID_TABS as readonly string[]).includes(requested)) {
        setTab(requested as PediaHubTab);
      }
    }
  }, []);

  const isMember = session.status === "member";
  const crossHost = mounted && isCrossSubdomainHost();
  const returnTarget =
    crossHost && typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : "/pedia/monitoring";
  const loginHref = buildBuyerPortalHref(`/masuk?redirect_url=${encodeURIComponent(returnTarget)}`);

  const loadMonitor = useCallback(async () => {
    if (!isMember) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const qs = new URLSearchParams();
      if (platform) qs.set("platform", platform);
      if (query.trim()) qs.set("q", query.trim());
      if (sort !== "best") qs.set("sort", sort);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await fetch(`/api/account/pedia-monitor${suffix}`, {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error("monitor_failed");
      const json = (await res.json()) as MemberPediaMonitorResponse;
      if (!controller.signal.aborted) setData(json);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [isMember, platform, query, sort]);

  const loadLiveOrders = useCallback(
    async (tierId: number) => {
      if (!isMember || !tierId) return;
      liveAbortRef.current?.abort();
      const controller = new AbortController();
      liveAbortRef.current = controller;
      setLiveLoading(true);
      setLiveFailed(false);
      try {
        const res = await fetch(
          `/api/account/pedia-monitor?liveTierId=${encodeURIComponent(String(tierId))}`,
          {
            cache: "no-store",
            credentials: "same-origin",
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          live?: MemberPediaLiveMonitorResult;
        } | null;
        if (!res.ok || !json?.ok || !json.live) throw new Error("live_failed");
        if (!controller.signal.aborted) setLiveData(json.live);
      } catch {
        if (!controller.signal.aborted) {
          setLiveFailed(true);
          setLiveData(null);
        }
      } finally {
        if (!controller.signal.aborted) setLiveLoading(false);
      }
    },
    [isMember],
  );

  const loadOrdersAndTickets = useCallback(async () => {
    if (!isMember) return;
    setOrdersLoading(true);
    setTicketsLoading(true);
    try {
      const [oRes, tRes] = await Promise.all([
        fetch("/api/account/orders?kind=pedia&limit=20", { cache: "no-store", credentials: "same-origin" }),
        fetch("/api/account/pedia-tickets", { cache: "no-store", credentials: "same-origin" }),
      ]);
      const oJson = (await oRes.json().catch(() => null)) as { ok?: boolean; orders?: AccountOrderItem[] } | null;
      const tJson = (await tRes.json().catch(() => null)) as { ok?: boolean; tickets?: MemberPediaTicketItem[] } | null;
      if (oRes.ok && oJson?.ok && Array.isArray(oJson.orders)) setOrders(oJson.orders);
      if (tRes.ok && tJson?.ok && Array.isArray(tJson.tickets)) setTickets(tJson.tickets);
    } finally {
      setOrdersLoading(false);
      setTicketsLoading(false);
    }
  }, [isMember]);

  useEffect(() => {
    if (!isMember) return;
    const timer = window.setTimeout(() => void loadMonitor(), query ? 220 : 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [isMember, query, loadMonitor]);

  useEffect(() => {
    if (isMember && tab === "tickets") {
      void loadOrdersAndTickets();
    }
  }, [isMember, tab, loadOrdersAndTickets]);

  const allLiveOptions = useMemo<MemberPediaServiceOption[]>(() => {
    if (data?.serviceOptions && data.serviceOptions.length > 0) {
      return data.serviceOptions;
    }
    return (data?.recommended ?? []).map((item) => ({
      tierId: item.tierId,
      productSlug: item.productSlug,
      platform: item.platform,
      platformLabel: item.platformLabel,
      serviceName: item.serviceName,
      orders7d: item.orders7d,
    }));
  }, [data]);

  const filteredLiveOptions = useMemo(() => {
    const q = liveSearch.trim().toLowerCase();
    return allLiveOptions.filter((opt) => {
      if (platform && opt.platform !== platform) return false;
      if (!q) return true;
      return (
        opt.serviceName.toLowerCase().includes(q) ||
        opt.platformLabel.toLowerCase().includes(q)
      );
    });
  }, [allLiveOptions, platform, liveSearch]);

  useEffect(() => {
    if (!isMember || tab !== "live") return;
    if (filteredLiveOptions.length === 0) return;
    const currentValid =
      selectedLiveTierId != null &&
      filteredLiveOptions.some((opt) => opt.tierId === selectedLiveTierId);
    const targetId = currentValid ? selectedLiveTierId! : filteredLiveOptions[0].tierId;
    if (targetId !== selectedLiveTierId) {
      setSelectedLiveTierId(targetId);
      return;
    }
    void loadLiveOrders(targetId);
    return () => {
      liveAbortRef.current?.abort();
    };
  }, [isMember, tab, filteredLiveOptions, selectedLiveTierId, loadLiveOrders]);

  async function inspectServiceDetail(tierId: number) {
    if (specsByTier[tierId]) {
      setSpecsByTier((prev) => {
        const next = { ...prev };
        delete next[tierId];
        return next;
      });
      return;
    }
    setSpecBusyId(tierId);
    try {
      const res = await fetch(
        `/api/account/pedia-monitor?describeTierId=${encodeURIComponent(String(tierId))}`,
        {
          cache: "no-store",
          credentials: "same-origin",
        },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        spec?: MemberPediaServiceSpec;
      } | null;
      if (res.ok && json?.ok && json.spec) {
        setSpecsByTier((prev) => ({ ...prev, [tierId]: json.spec! }));
      }
    } finally {
      setSpecBusyId(null);
    }
  }

  async function runRefillAction(code: string) {
    setOrderActionBusy(`${code}:refill`);
    setOrderNotice(null);
    try {
      const res = await fetch("/api/account/orders/pedia-action", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, action: "refill", locale }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setOrderNotice({
          kind: "err",
          text: json?.error || t("Refill gagal diproses.", "Could not process refill."),
        });
        return;
      }
      setOrderNotice({
        kind: "ok",
        text:
          json.message ||
          t("Permintaan refill berhasil dijalankan otomatis.", "Refill request processed automatically."),
      });
      await loadOrdersAndTickets();
    } catch {
      setOrderNotice({
        kind: "err",
        text: t("Gangguan jaringan saat memproses refill.", "Network error processing refill."),
      });
    } finally {
      setOrderActionBusy(null);
    }
  }

  async function submitTicket(e: React.FormEvent) {
    e.preventDefault();
    if (ticketBusy) return;
    setTicketBusy(true);
    setTicketNotice(null);
    try {
      const res = await fetch("/api/account/pedia-tickets", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: ticketCat,
          orderCode: ticketOrderCode.trim() || null,
          subject: ticketSubject.trim() || null,
          message: ticketMessage.trim(),
          locale,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !json?.ok) {
        setTicketNotice({
          kind: "err",
          text: json?.error || t("Gagal mengirim tiket.", "Failed to submit ticket."),
        });
        return;
      }
      setTicketNotice({
        kind: "ok",
        text: json.message || t("Tiket diterima dan diproses.", "Ticket received and being processed."),
      });
      setTicketOrderCode("");
      setTicketSubject("");
      setTicketMessage("");
      await loadOrdersAndTickets();
    } catch {
      setTicketNotice({
        kind: "err",
        text: t("Gangguan jaringan saat mengirim tiket.", "Network error submitting ticket."),
      });
    } finally {
      setTicketBusy(false);
    }
  }

  if (session.status === "loading") {
    return (
      <section className="mx-auto max-w-[1280px] px-4 py-12 sm:px-6 lg:px-8" aria-busy="true">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-8 text-center">
          <p className="text-sm text-white/65">{t("Memverifikasi sesi member…", "Verifying member session…")}</p>
        </div>
      </section>
    );
  }

  if (!isMember) {
    const lockedItems = [
      {
        title: t("Layanan Terbaik", "Top Services"),
        desc: t(
          "Bandingkan layanan berdasarkan tingkat sukses 7 hari, volume pesanan, dan harga per 1.000.",
          "Compare services by 7-day completion rate, order volume, and price per 1,000.",
        ),
      },
      {
        title: t("Monitoring Order Live", "Live Order Monitoring"),
        desc: t(
          "Lihat progres transaksi terbaru per layanan secara anonim sebelum membuat pesanan.",
          "Check anonymized recent order progress per service before placing an order.",
        ),
      },
      {
        title: t("Update Layanan", "Service Updates"),
        desc: t(
          "Pantau layanan baru, penyesuaian tarif naik/turun, dan penggantian layanan otomatis.",
          "Track newly added services, price changes, and automatic catalog replacements.",
        ),
      },
      {
        title: t("Refill & Tiket Bantuan", "Refill & Support Tickets"),
        desc: t(
          "Jalankan refill otomatis 1-klik untuk layanan bergaransi atau kirim tiket kendala ke tim AXVARA.",
          "Trigger 1-click automatic refills for eligible orders or submit support tickets to AXVARA.",
        ),
      },
    ];

    return (
      <section className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6 lg:px-8" data-pedia-member-gate="locked">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-6 sm:p-8">
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div className="max-w-2xl space-y-2.5">
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-white/50">
                <Lock className="h-3.5 w-3.5 text-white/45" aria-hidden />
                {t("Khusus Member AXVARA", "AXVARA Members Only")}
              </p>
              <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {t(
                  "Login untuk melihat Layanan Terbaik & Monitoring Live",
                  "Sign in to access Top Services & Live Monitoring",
                )}
              </h1>
              <p className="text-sm leading-relaxed text-white/60">
                {t(
                  "Akses peringkat performa layanan, pantauan order live, riwayat update tarif, refill otomatis, serta tiket bantuan khusus member yang sudah login.",
                  "Access service performance rankings, live order progress, tariff update logs, automatic refills, and support tickets for signed-in members.",
                )}
              </p>
            </div>
            <a
              href={loginHref}
              className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-white px-6 text-sm font-semibold text-[#080C1E] transition hover:bg-white/90 ${FOCUS_RING}`}
            >
              {t("Masuk / Daftar Member", "Sign in / Create Account")}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </a>
          </div>

          <dl className="mt-8 grid gap-x-8 gap-y-5 border-t border-white/[0.08] pt-6 sm:grid-cols-2">
            {lockedItems.map((item) => (
              <div key={item.title} className="space-y-1">
                <dt className="text-sm font-semibold text-white">{item.title}</dt>
                <dd className="text-xs leading-relaxed text-white/55">{item.desc}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    );
  }

  const summary = data?.summary ?? {
    activeServices: 0,
    healthyServices: 0,
    newServices30d: 0,
    autoProtectedPaused: 0,
  };
  const items = data?.recommended ?? [];
  const updates: MemberPediaServiceUpdateItem[] = data?.serviceUpdates ?? [];
  const pausedList = data?.pausedServices ?? [];

  const tabOptions: { id: PediaHubTab; label: string }[] = [
    { id: "recommended", label: t("Layanan Terbaik", "Top Services") },
    { id: "live", label: t("Monitoring Live", "Live Monitoring") },
    { id: "updates", label: t("Update Layanan", "Service Updates") },
    { id: "tickets", label: t("Refill & Tiket", "Refill & Tickets") },
  ];

  const sortOptions: { id: MemberPediaMonitorSort; label: string }[] = [
    { id: "best", label: t("Terstabil", "Most stable") },
    { id: "popular", label: t("Paling Ramai", "Most popular") },
    { id: "cheap", label: t("Termurah", "Lowest price") },
  ];

  const liveStatusInfo = liveData ? liveStatusMeta(liveData.statusLabel, t) : null;

  return (
    <section
      className="mx-auto max-w-[1280px] space-y-5 px-4 py-8 sm:px-6 lg:px-8"
      data-pedia-member-gate="unlocked"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {t("Layanan & Monitoring", "Services & Monitoring")}
          </h1>
          <p className="mt-1 text-sm text-white/55">
            {data
              ? t(
                  `${summary.activeServices.toLocaleString("id-ID")} layanan aktif di ${data.platforms.length} platform · diperbarui otomatis.`,
                  `${summary.activeServices.toLocaleString("en-US")} active services across ${data.platforms.length} platforms · updated automatically.`,
                )
              : t(
                  "Peringkat performa 7 hari, pantauan order live, update katalog, serta refill dan tiket.",
                  "7-day performance rankings, live order progress, catalog updates, refills, and tickets.",
                )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (tab === "tickets") void loadOrdersAndTickets();
            else if (tab === "live" && selectedLiveTierId) void loadLiveOrders(selectedLiveTierId);
            else void loadMonitor();
          }}
          disabled={loading || liveLoading || ordersLoading || ticketsLoading}
          className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.04] px-4 text-xs font-medium text-white/85 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white disabled:opacity-50 ${FOCUS_RING}`}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading || liveLoading || ordersLoading ? "animate-spin" : ""}`}
            aria-hidden
          />
          {t("Segarkan", "Refresh")}
        </button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.025]">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] px-4 py-3.5 sm:px-6">
          <div role="tablist" aria-label={t("Menu member Pedia", "Pedia member tabs")} className="flex flex-wrap gap-1.5">
            {tabOptions.map((opt) => {
              const active = tab === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(opt.id)}
                  className={`min-h-9 cursor-pointer rounded-full px-3.5 text-xs font-semibold transition ${FOCUS_RING} ${
                    active
                      ? "bg-white text-[#080C1E]"
                      : "border border-white/[0.08] bg-white/[0.04] text-white/65 hover:border-white/15 hover:bg-white/[0.08] hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {tab !== "tickets" && (
            <div className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative">
                <select
                  aria-label={t("Filter platform", "Filter platform")}
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value)}
                  className={`h-9 appearance-none rounded-full border border-white/[0.12] bg-[#0B1024] pl-3.5 pr-9 text-xs text-white transition hover:border-white/20 ${FOCUS_RING}`}
                >
                  <option value="">{t("Semua platform", "All platforms")}</option>
                  {(data?.platforms ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} ({p.count})
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/55"
                  aria-hidden
                />
              </div>

              {tab === "recommended" && (
                <div className="relative w-full sm:w-52">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
                    aria-hidden
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("Cari layanan…", "Search services…")}
                    className={`h-9 w-full rounded-full border border-white/[0.12] bg-white/[0.05] pl-8 pr-3.5 text-xs text-white placeholder:text-white/40 ${FOCUS_RING}`}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {tab === "recommended" && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-white/[0.015] px-4 py-2.5 sm:px-6">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("Urutkan layanan", "Sort services")}>
                {sortOptions.map((opt) => {
                  const active = sort === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSort(opt.id)}
                      aria-pressed={active}
                      className={`min-h-8 cursor-pointer rounded-full px-3 text-xs font-medium transition ${FOCUS_RING} ${
                        active
                          ? "border border-white/20 bg-white/[0.12] text-white"
                          : "border border-transparent text-white/55 hover:bg-white/[0.05] hover:text-white/85"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-white/45">
                {t("Data performa berdasarkan transaksi 7 hari terakhir.", "Performance metrics from the last 7 days.")}
              </p>
            </div>

            {loading && !data ? (
              <div className="px-6 py-12 text-center text-sm text-white/55" role="status">
                {t("Memuat daftar layanan…", "Loading services…")}
              </div>
            ) : failed ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm text-white/75">
                  {t("Gagal memuat data monitoring.", "Could not load monitoring data.")}
                </p>
              </div>
            ) : items.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-white/55">
                {t("Tidak ada layanan yang cocok.", "No matching services.")}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.08]">
                {items.map((item) => {
                  const detailSpec = specsByTier[item.tierId];
                  const refillText = item.refillDays > 0 ? refillLabel(item.refillDays) : null;
                  return (
                    <article
                      key={item.tierId}
                      className="space-y-3 px-5 py-4 transition-colors hover:bg-white/[0.02] sm:px-6"
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-medium text-white/55">
                              {item.platformLabel} · {item.metric}
                            </span>
                            {refillText && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 font-medium text-white/80">
                                <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden />
                                {refillText}
                              </span>
                            )}
                          </div>
                          <h2 className="text-sm font-semibold text-white">{item.serviceName}</h2>
                          <p className="text-xs text-white/55 tabular-nums">
                            Min–Max: {item.minQty.toLocaleString("id-ID")}–{item.maxQty.toLocaleString("id-ID")}
                            {item.avgTime ? ` · ${t("Rata-rata", "Avg")} ${item.avgTime}` : ""}
                            {item.orders7d >= 5 && item.successRate != null
                              ? ` · ${t("Sukses", "Success")} ${Math.round(item.successRate)}% (${item.orders7d.toLocaleString("id-ID")} order/7h)`
                              : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                          <p className="text-sm font-semibold text-white tabular-nums">
                            {formatRpPedia(item.pricePer1k, locale)}{" "}
                            <span className="text-[11px] font-normal text-white/50">/ 1.000</span>
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={specBusyId === item.tierId}
                              onClick={() => void inspectServiceDetail(item.tierId)}
                              className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.04] px-3 text-xs font-medium text-white/80 transition hover:border-white/20 hover:bg-white/[0.09] hover:text-white disabled:opacity-50 ${FOCUS_RING}`}
                            >
                              <Eye className="h-3 w-3" aria-hidden />
                              {specBusyId === item.tierId
                                ? t("Memuat…", "Loading…")
                                : detailSpec
                                  ? t("Tutup detail", "Hide detail")
                                  : t("Detail", "Detail")}
                            </button>
                            <Link
                              prefetch={false}
                              href={item.orderUrl}
                              className={`inline-flex min-h-8 items-center gap-1 rounded-full bg-[#00E5FF] px-3.5 text-xs font-semibold text-[#080C1E] transition hover:bg-[#5CEDFF] ${FOCUS_RING}`}
                            >
                              {t("Pesan", "Order")}
                              <ArrowRight className="h-3 w-3" aria-hidden />
                            </Link>
                          </div>
                        </div>
                      </div>
                      {detailSpec && (
                        <div className="space-y-2 rounded-xl border border-white/[0.1] bg-[#0B1024] p-3.5 text-xs text-white/80">
                          {(detailSpec.startTime || detailSpec.speed || detailSpec.quality || detailSpec.refillText) && (
                            <div className="flex flex-wrap gap-x-4 gap-y-1.5 font-medium text-white">
                              {detailSpec.startTime && (
                                <span>
                                  <span className="font-normal text-white/50">Start:</span> {detailSpec.startTime}
                                </span>
                              )}
                              {detailSpec.speed && (
                                <span>
                                  <span className="font-normal text-white/50">Speed:</span> {detailSpec.speed}
                                </span>
                              )}
                              {detailSpec.quality && (
                                <span>
                                  <span className="font-normal text-white/50">Quality:</span> {detailSpec.quality}
                                </span>
                              )}
                              {detailSpec.refillText && (
                                <span>
                                  <span className="font-normal text-white/50">Refill:</span> {detailSpec.refillText}
                                </span>
                              )}
                            </div>
                          )}
                          {detailSpec.linkExample && (
                            <div className="rounded-md border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 text-[11px]">
                              <span className="text-white/50">{t("Format tautan: ", "Link format: ")}</span>
                              <span className="break-all font-mono text-white/85">{detailSpec.linkExample}</span>
                            </div>
                          )}
                          {detailSpec.notes && detailSpec.notes.length > 0 ? (
                            <ul className="space-y-1 text-[11.5px] leading-relaxed text-white/70">
                              {detailSpec.notes.map((note) => (
                                <li
                                  key={note}
                                  className="relative pl-3 before:absolute before:left-0 before:top-[0.62em] before:h-1 before:w-1 before:rounded-full before:bg-white/35"
                                >
                                  {note}
                                </li>
                              ))}
                            </ul>
                          ) : detailSpec.description ? (
                            <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-white/70">
                              {detailSpec.description}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "live" && (
          <div className="divide-y divide-white/[0.08]">
            <div className="space-y-3 bg-white/[0.015] p-5 sm:px-6">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,260px)]">
                <div className="space-y-1.5">
                  <label htmlFor="pedia-live-select" className="block text-xs font-medium text-white/70">
                    {t("Pilih layanan untuk dipantau", "Select a service to monitor")}
                  </label>
                  <div className="relative">
                    <select
                      id="pedia-live-select"
                      aria-label={t("Pilih layanan untuk dipantau", "Select a service to monitor")}
                      value={selectedLiveTierId ?? ""}
                      onChange={(e) => {
                        const nextId = Number(e.target.value);
                        if (Number.isSafeInteger(nextId) && nextId > 0) {
                          setSelectedLiveTierId(nextId);
                        }
                      }}
                      className={`h-10 w-full appearance-none rounded-xl border border-white/[0.12] bg-[#0B1024] pl-3.5 pr-9 text-xs text-white transition hover:border-white/20 ${FOCUS_RING}`}
                    >
                      {filteredLiveOptions.length === 0 ? (
                        <option value="">{t("Tidak ada layanan ditemukan", "No services found")}</option>
                      ) : (
                        filteredLiveOptions.map((opt) => (
                          <option key={opt.tierId} value={opt.tierId}>
                            {opt.platformLabel} — {opt.serviceName}
                          </option>
                        ))
                      )}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/55"
                      aria-hidden
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pedia-live-filter" className="block text-xs font-medium text-white/70">
                    {t("Saring daftar layanan", "Filter service list")}
                  </label>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
                      aria-hidden
                    />
                    <input
                      id="pedia-live-filter"
                      type="search"
                      value={liveSearch}
                      onChange={(e) => setLiveSearch(e.target.value)}
                      placeholder={t("Ketik nama layanan…", "Type service name…")}
                      className={`h-10 w-full rounded-xl border border-white/[0.12] bg-white/[0.04] pl-8 pr-3 text-xs text-white placeholder:text-white/35 ${FOCUS_RING}`}
                    />
                  </div>
                </div>
              </div>

              {filteredLiveOptions.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-white/45">{t("Paling aktif:", "Most active:")}</span>
                  {filteredLiveOptions.slice(0, 5).map((opt) => {
                    const active = opt.tierId === selectedLiveTierId;
                    return (
                      <button
                        key={opt.tierId}
                        type="button"
                        onClick={() => setSelectedLiveTierId(opt.tierId)}
                        className={`max-w-[230px] cursor-pointer truncate rounded-full px-2.5 py-1 text-[11px] font-medium transition ${FOCUS_RING} ${
                          active
                            ? "border border-white/25 bg-white/[0.12] text-white"
                            : "border border-white/[0.08] bg-white/[0.03] text-white/60 hover:border-white/15 hover:text-white"
                        }`}
                      >
                        {opt.platformLabel} · {opt.serviceName}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="p-5 sm:p-6">
              {liveLoading && !liveData ? (
                <div className="py-10 text-center text-sm text-white/55" role="status">
                  {t("Memuat status order live…", "Loading live order status…")}
                </div>
              ) : liveFailed ? (
                <div className="py-10 text-center text-sm text-white/70">
                  {t("Gagal memeriksa status live layanan ini.", "Could not check live status for this service.")}
                </div>
              ) : !liveData ? (
                <div className="py-10 text-center text-sm text-white/55">
                  {t("Pilih layanan di atas untuk melihat progres order terbaru.", "Choose a service above to inspect recent order progress.")}
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-medium text-white/55">{liveData.platformLabel}</span>
                        {liveStatusInfo && (
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${liveStatusInfo.badgeClass}`}
                          >
                            {liveStatusInfo.label}
                          </span>
                        )}
                        {liveData.refillDays > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-white/80">
                            <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden />
                            {refillLabel(liveData.refillDays)}
                          </span>
                        )}
                      </div>
                      <h2 className="text-base font-semibold text-white">{liveData.serviceName}</h2>
                      <p className="text-xs text-white/50">
                        {liveData.pricePer1k != null
                          ? `${formatRpPedia(liveData.pricePer1k, locale)} / 1.000`
                          : ""}
                        {liveData.checkedAt
                          ? `${liveData.pricePer1k != null ? " · " : ""}${t("Dicek", "Checked")} ${
                              formatWibDateTime(liveData.checkedAt, locale) ?? liveData.checkedAt
                            }`
                          : ""}
                      </p>
                    </div>
                    <Link
                      prefetch={false}
                      href={liveData.orderUrl}
                      className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#00E5FF] px-4 text-xs font-semibold text-[#080C1E] transition hover:bg-[#5CEDFF] ${FOCUS_RING}`}
                    >
                      {t("Pesan layanan ini", "Order this service")}
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                  </div>

                  {liveData.available && liveData.sampleSize > 0 ? (
                    <>
                      <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div>
                            <p className="text-xs text-white/55">
                              {t("Tingkat kelancaran transaksi terbaru", "Recent order health")}
                            </p>
                            <p className="mt-0.5 font-display text-2xl font-semibold text-white tabular-nums">
                              {liveData.percentages.healthy}%
                              <span className="ml-2 font-sans text-xs font-normal text-white/55">
                                {t(
                                  `dari ${liveData.sampleSize} transaksi terakhir`,
                                  `from the last ${liveData.sampleSize} orders`,
                                )}
                              </span>
                            </p>
                          </div>
                          {liveData.fallbackStats.avgTime && (
                            <p className="text-xs text-white/60 tabular-nums">
                              {t("Rata-rata selesai:", "Avg finish:")}{" "}
                              <span className="font-medium text-white">{liveData.fallbackStats.avgTime}</span>
                            </p>
                          )}
                        </div>

                        <div
                          className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.07]"
                          role="img"
                          aria-label={t("Distribusi status transaksi terbaru", "Recent order status distribution")}
                        >
                          {liveData.percentages.completed > 0 && (
                            <div
                              className="h-full bg-emerald-400/80"
                              style={{ width: `${liveData.percentages.completed}%` }}
                            />
                          )}
                          {liveData.percentages.inProgress > 0 && (
                            <div
                              className="h-full bg-sky-400/80"
                              style={{ width: `${liveData.percentages.inProgress}%` }}
                            />
                          )}
                          {liveData.percentages.processing > 0 && (
                            <div
                              className="h-full bg-white/35"
                              style={{ width: `${liveData.percentages.processing}%` }}
                            />
                          )}
                          {liveData.percentages.partial > 0 && (
                            <div
                              className="h-full bg-amber-400/80"
                              style={{ width: `${liveData.percentages.partial}%` }}
                            />
                          )}
                          {liveData.percentages.canceled > 0 && (
                            <div
                              className="h-full bg-rose-400/80"
                              style={{ width: `${liveData.percentages.canceled}%` }}
                            />
                          )}
                        </div>

                        <dl className="grid grid-cols-2 gap-3 pt-1 text-xs sm:grid-cols-5">
                          <div>
                            <dt className="text-white/50">{t("Selesai", "Completed")}</dt>
                            <dd className="mt-0.5 font-semibold text-emerald-200 tabular-nums">
                              {liveData.counts.completed} ({liveData.percentages.completed}%)
                            </dd>
                          </div>
                          <div>
                            <dt className="text-white/50">{t("Berjalan", "In progress")}</dt>
                            <dd className="mt-0.5 font-semibold text-sky-200 tabular-nums">
                              {liveData.counts.inProgress} ({liveData.percentages.inProgress}%)
                            </dd>
                          </div>
                          <div>
                            <dt className="text-white/50">{t("Diproses", "Processing")}</dt>
                            <dd className="mt-0.5 font-semibold text-white/85 tabular-nums">
                              {liveData.counts.processing} ({liveData.percentages.processing}%)
                            </dd>
                          </div>
                          <div>
                            <dt className="text-white/50">{t("Sebagian", "Partial")}</dt>
                            <dd className="mt-0.5 font-semibold text-amber-200 tabular-nums">
                              {liveData.counts.partial} ({liveData.percentages.partial}%)
                            </dd>
                          </div>
                          <div>
                            <dt className="text-white/50">{t("Dibatalkan", "Canceled")}</dt>
                            <dd className="mt-0.5 font-semibold text-rose-200 tabular-nums">
                              {liveData.counts.canceled} ({liveData.percentages.canceled}%)
                            </dd>
                          </div>
                        </dl>
                      </div>

                      {liveData.recentOrders.length > 0 && (
                        <div className="space-y-2">
                          <div className="overflow-x-auto rounded-xl border border-white/[0.08]">
                            <table className="w-full min-w-[520px] text-left text-xs">
                              <thead className="border-b border-white/[0.08] bg-white/[0.025] text-[11px] font-medium text-white/55">
                                <tr>
                                  <th className="px-3.5 py-2.5">{t("Waktu", "Time")}</th>
                                  <th className="px-3.5 py-2.5">{t("Jumlah", "Quantity")}</th>
                                  <th className="px-3.5 py-2.5">{t("Sisa", "Remains")}</th>
                                  <th className="px-3.5 py-2.5">{t("Progres", "Progress")}</th>
                                  <th className="px-3.5 py-2.5 text-right">{t("Status", "Status")}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/[0.06] tabular-nums">
                                {liveData.recentOrders.map((row, idx) => {
                                  const st = liveOrderRowStatusMeta(row.status, t);
                                  return (
                                    <tr key={`${row.createdAt}-${row.quantity}-${idx}`} className="hover:bg-white/[0.02]">
                                      <td className="px-3.5 py-2.5 text-white/65">
                                        {row.createdAt
                                          ? formatWibDateTime(row.createdAt, locale) ?? row.createdAt
                                          : "—"}
                                      </td>
                                      <td className="px-3.5 py-2.5 font-medium text-white">
                                        {row.quantity.toLocaleString("id-ID")}
                                      </td>
                                      <td className="px-3.5 py-2.5 text-white/70">
                                        {row.remains.toLocaleString("id-ID")}
                                      </td>
                                      <td className="px-3.5 py-2.5">
                                        <div className="flex items-center gap-2">
                                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-white/[0.08]">
                                            <div
                                              className="h-full rounded-full bg-[#00E5FF]/80"
                                              style={{ width: `${row.progressPct}%` }}
                                            />
                                          </div>
                                          <span className="text-[11px] text-white/65">{row.progressPct}%</span>
                                        </div>
                                      </td>
                                      <td className="px-3.5 py-2.5 text-right">
                                        <span
                                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.badgeClass}`}
                                        >
                                          {st.label}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                          <p className="text-[11px] text-white/45">
                            {t(
                              "Aktivitas transaksi ditampilkan secara anonim tanpa data akun atau tautan pembeli.",
                              "Order activity is anonymized with no customer account or target link exposed.",
                            )}
                          </p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-xs text-white/65">
                      <p className="font-medium text-white/85">
                        {t(
                          "Belum ada transaksi live terbaru untuk layanan ini.",
                          "No recent live order feed available for this service yet.",
                        )}
                      </p>
                      <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-white/[0.08] pt-3 sm:grid-cols-4">
                        <div>
                          <dt className="text-[11px] text-white/50">{t("Order 7 hari", "7d orders")}</dt>
                          <dd className="mt-0.5 font-semibold text-white tabular-nums">
                            {liveData.fallbackStats.orders7d.toLocaleString("id-ID")}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-white/50">{t("Sukses 7 hari", "7d success")}</dt>
                          <dd className="mt-0.5 font-semibold text-white tabular-nums">
                            {liveData.fallbackStats.successRate != null
                              ? `${Math.round(liveData.fallbackStats.successRate)}%`
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-white/50">{t("Batal 7 hari", "7d cancel")}</dt>
                          <dd className="mt-0.5 font-semibold text-white tabular-nums">
                            {liveData.fallbackStats.cancelRate != null
                              ? `${Math.round(liveData.fallbackStats.cancelRate)}%`
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[11px] text-white/50">{t("Rata-rata selesai", "Avg finish")}</dt>
                          <dd className="mt-0.5 font-semibold text-white tabular-nums">
                            {liveData.fallbackStats.avgTime ?? "—"}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}
                </div>
              )}
            </div>

            {pausedList.length > 0 && (
              <details className="bg-white/[0.015] px-5 py-3.5 sm:px-6">
                <summary className="cursor-pointer list-none text-xs font-medium text-white/65 transition hover:text-white [&::-webkit-details-marker]:hidden">
                  {t(
                    `Lihat layanan yang diganti / dijeda otomatis (${pausedList.length})`,
                    `View automatically paused / replaced services (${pausedList.length})`,
                  )}
                </summary>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {pausedList.map((ps) => (
                    <div
                      key={ps.tierId}
                      className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 text-xs"
                    >
                      <p className="font-medium text-white">{ps.serviceName}</p>
                      <p className="mt-0.5 text-[11px] text-white/55">
                        {ps.platformLabel} · {ps.reasonLabel}
                      </p>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {tab === "updates" && (
          <div className="divide-y divide-white/[0.08]">
            {updates.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-white/55">
                {t("Belum ada log update layanan terbaru.", "No recent service updates yet.")}
              </div>
            ) : (
              updates.map((upd, idx) => {
                const meta = updateTypeMeta(upd.changeType, t);
                return (
                  <div
                    key={`${upd.id}-${idx}`}
                    className="flex flex-col justify-between gap-2 px-5 py-4 transition-colors hover:bg-white/[0.02] sm:flex-row sm:items-center sm:px-6"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-medium ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="font-medium text-white/60">{upd.platformLabel}</span>
                        {upd.createdAt && (
                          <span className="text-white/40">
                            {formatWibDateTime(upd.createdAt, locale) ?? upd.createdAt}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-white">{upd.serviceName}</p>
                      {upd.detailNote && <p className="text-xs text-white/55">{upd.detailNote}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-xs">
                      {upd.oldPricePer1k != null && upd.newPricePer1k != null ? (
                        <div className="flex items-center gap-1.5 tabular-nums">
                          <span className="text-white/40 line-through">
                            {formatRpPedia(upd.oldPricePer1k, locale)}
                          </span>
                          <span className="inline-flex items-center gap-0.5 font-semibold text-white">
                            {upd.changeType === "price_down" ? (
                              <ArrowDownRight className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <ArrowUpRight className="h-3.5 w-3.5 text-amber-300" />
                            )}
                            {formatRpPedia(upd.newPricePer1k, locale)}
                          </span>
                        </div>
                      ) : upd.newPricePer1k != null ? (
                        <span className="font-semibold text-white tabular-nums">
                          {formatRpPedia(upd.newPricePer1k, locale)} / 1.000
                        </span>
                      ) : null}
                      {upd.changeType !== "service_disabled" && (
                        <Link
                          prefetch={false}
                          href={upd.orderUrl}
                          className={`inline-flex min-h-8 items-center rounded-full border border-white/[0.12] px-3 text-xs font-medium text-white/85 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white ${FOCUS_RING}`}
                        >
                          {t("Pesan", "Order")}
                        </Link>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === "tickets" && (
          <div className="divide-y divide-white/[0.08]">
            <div className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <RotateCcw className="h-4 w-4 text-white/70" aria-hidden />
                {t("Refill Cepat Pesanan Pedia", "Quick Pedia Order Refill")}
              </h2>
              {orderNotice && (
                <p
                  role={orderNotice.kind === "err" ? "alert" : "status"}
                  className={`mt-3 rounded-xl px-3.5 py-2 text-xs ${
                    orderNotice.kind === "err"
                      ? "border border-rose-400/25 bg-rose-500/10 text-rose-200"
                      : "border border-emerald-400/25 bg-emerald-500/10 text-emerald-200"
                  }`}
                >
                  {orderNotice.text}
                </p>
              )}
              {ordersLoading ? (
                <p className="py-4 text-xs text-white/55">
                  {t("Memuat pesanan Pedia Anda…", "Loading your Pedia orders…")}
                </p>
              ) : orders.length === 0 ? (
                <p className="py-4 text-xs text-white/55">
                  {t("Belum ada pesanan Pedia di akun Anda.", "No Pedia orders on your account yet.")}
                </p>
              ) : (
                <div className="mt-3 divide-y divide-white/[0.08] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.02]">
                  {orders.slice(0, 8).map((ord) => (
                    <div
                      key={ord.code}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-white">{ord.code}</p>
                        <p className="truncate text-white/60">{ord.title}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {ord.pedia?.refillEligible && (
                          <button
                            type="button"
                            disabled={orderActionBusy === `${ord.code}:refill`}
                            onClick={() => void runRefillAction(ord.code)}
                            className={`inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-3 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50 ${FOCUS_RING}`}
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden />
                            {t("Refill Otomatis", "Auto Refill")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setTicketOrderCode(ord.code)}
                          className={`inline-flex min-h-8 cursor-pointer items-center rounded-full border border-white/[0.12] px-3 text-xs font-medium text-white/80 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white ${FOCUS_RING}`}
                        >
                          {t("Buat Tiket", "Open Ticket")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <form onSubmit={(e) => void submitTicket(e)} className="space-y-4 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <MessageSquarePlus className="h-4 w-4 text-white/70" aria-hidden />
                  {t("Tiket Bantuan", "Support Ticket")}
                </h2>
                <p className="mt-1 text-xs text-white/55">
                  {t(
                    "Refill pada layanan bergaransi otomatis diproses langsung oleh sistem. Untuk Percepatan (disarankan bila pesanan belum berjalan lebih dari 24 jam) atau kendala lainnya, tiket ditangani tim AXVARA.",
                    "Eligible refill requests are triggered automatically. Speed-up requests (recommended after 24 hours with no start) and other issues are handled by the AXVARA team.",
                  )}
                </p>
              </div>
              {ticketNotice && (
                <p
                  role={ticketNotice.kind === "err" ? "alert" : "status"}
                  className={`rounded-xl px-3.5 py-2 text-xs ${
                    ticketNotice.kind === "err"
                      ? "border border-rose-400/25 bg-rose-500/10 text-rose-200"
                      : "border border-emerald-400/25 bg-emerald-500/10 text-emerald-200"
                  }`}
                >
                  {ticketNotice.text}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="space-y-1.5 text-xs text-white/75">
                  <span>{t("Kategori", "Category")}</span>
                  <div className="relative">
                    <select
                      value={ticketCat}
                      onChange={(e) => setTicketCat(e.target.value as PediaTicketCategory)}
                      className={`h-10 w-full appearance-none rounded-xl border border-white/[0.12] bg-[#0B1024] pl-3.5 pr-9 text-xs text-white transition hover:border-white/20 ${FOCUS_RING}`}
                    >
                      <option value="refill">{t("Refill / Isi Ulang", "Refill")}</option>
                      <option value="speed_up">{t("Percepatan Proses", "Speed Up")}</option>
                      <option value="other">{t("Pertanyaan Lainnya", "Other")}</option>
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/55"
                      aria-hidden
                    />
                  </div>
                </label>
                <label className="space-y-1.5 text-xs text-white/75">
                  <span>{t("Kode Pesanan", "Order Code")}</span>
                  <input
                    type="text"
                    value={ticketOrderCode}
                    onChange={(e) => setTicketOrderCode(e.target.value.toUpperCase())}
                    required={ticketCat !== "other"}
                    placeholder="AXP-20261206-XXXXXXXX"
                    className={`h-10 w-full rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 text-xs text-white placeholder:text-white/35 ${FOCUS_RING}`}
                  />
                </label>
                <label className="space-y-1.5 text-xs text-white/75">
                  <span>{t("Subjek (opsional)", "Subject (optional)")}</span>
                  <input
                    type="text"
                    value={ticketSubject}
                    onChange={(e) => setTicketSubject(e.target.value)}
                    placeholder={t("Ringkasan kendala", "Brief summary")}
                    className={`h-10 w-full rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 text-xs text-white placeholder:text-white/35 ${FOCUS_RING}`}
                  />
                </label>
              </div>
              <label className="block space-y-1.5 text-xs text-white/75">
                <span>{t("Pesan Kendala *", "Message *")}</span>
                <textarea
                  value={ticketMessage}
                  onChange={(e) => setTicketMessage(e.target.value)}
                  required
                  minLength={8}
                  maxLength={1500}
                  rows={3}
                  placeholder={t(
                    "Jelaskan kendala pesanan Anda (minimal 8 karakter)…",
                    "Describe your issue (min 8 chars)…",
                  )}
                  className={`w-full rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 py-2 text-xs text-white placeholder:text-white/35 ${FOCUS_RING}`}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[11px] text-white/45">
                  {t(
                    "Maksimal 5 tiket aktif bersamaan per akun.",
                    "Up to 5 concurrent active tickets per account.",
                  )}
                </p>
                <button
                  type="submit"
                  disabled={ticketBusy}
                  className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-[#00E5FF] px-5 text-xs font-semibold text-[#080C1E] transition hover:bg-[#5CEDFF] disabled:opacity-50 ${FOCUS_RING}`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                  {ticketBusy ? t("Mengirim…", "Submitting…") : t("Kirim Tiket", "Submit Ticket")}
                </button>
              </div>
            </form>

            {tickets.length > 0 && (
              <div className="space-y-3 p-5 sm:p-6">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white/55">
                  {t("Riwayat Tiket Anda", "Your Tickets")}
                </h3>
                {tickets.map((tk) => {
                  const st = ticketStatusLabel(tk.status, t);
                  return (
                    <div
                      key={tk.ticketCode}
                      className="space-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-white">{tk.ticketCode}</span>
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.badgeClass}`}
                          >
                            {st.label}
                          </span>
                          <span className="text-[11px] text-white/55">
                            {ticketCategoryLabel(tk.category, t)}
                          </span>
                        </div>
                        {tk.orderCode && <span className="font-mono text-white/65">{tk.orderCode}</span>}
                      </div>
                      <p className="font-semibold text-white">{tk.subject}</p>
                      <p className="whitespace-pre-wrap text-white/65">{tk.message}</p>
                      {tk.adminReply && (
                        <div className="rounded-xl border border-white/[0.1] bg-[#0B1024] p-3 text-white/85">
                          <p className="text-[11px] font-semibold text-white/75">
                            {t("Respon AXVARA", "AXVARA Response")}
                          </p>
                          <p className="mt-0.5 whitespace-pre-wrap text-white/75">{tk.adminReply}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
