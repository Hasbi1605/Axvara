"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  Lock,
  MessageSquarePlus,
  PauseCircle,
  RefreshCw,
  RotateCcw,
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
  MemberPediaMonitorResponse,
  MemberPediaServiceSpec,
  MemberPediaServiceUpdateItem,
} from "@/lib/buyer-account/routes/pedia-monitor";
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
): { label: string; dotClass: string } {
  switch (changeType) {
    case "service_added":
      return { label: t("Layanan baru", "New service"), dotClass: "bg-emerald-400" };
    case "price_down":
      return { label: t("Harga turun", "Price drop"), dotClass: "bg-[#00E5FF]" };
    case "price_up":
      return { label: t("Harga naik", "Price increase"), dotClass: "bg-amber-400" };
    case "service_disabled":
      return { label: t("Dijeda", "Paused"), dotClass: "bg-amber-400" };
    case "service_reenabled":
      return { label: t("Aktif kembali", "Re-enabled"), dotClass: "bg-emerald-400" };
  }
}

function ticketStatusLabel(
  status: MemberPediaTicketItem["status"],
  t: (id: string, en: string) => string,
): { label: string; dotClass: string } {
  if (status === "dijawab") return { label: t("Dijawab", "Answered"), dotClass: "bg-emerald-400" };
  if (status === "ditutup") return { label: t("Ditutup", "Closed"), dotClass: "bg-white/40" };
  return { label: t("Diproses", "Processing"), dotClass: "bg-[#00E5FF]" };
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
  const [platform, setPlatform] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<MemberPediaMonitorResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [specBusyId, setSpecBusyId] = useState<number | null>(null);
  const [specsByTier, setSpecsByTier] = useState<Record<number, MemberPediaServiceSpec>>({});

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
  }, [isMember, platform, query]);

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

  async function inspectLiveSpec(tierId: number) {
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
      const res = await fetch(`/api/account/pedia-monitor?describeTierId=${encodeURIComponent(String(tierId))}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; spec?: MemberPediaServiceSpec } | null;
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
      const json = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setOrderNotice({
          kind: "err",
          text: json?.error || t("Refill gagal diproses.", "Could not process refill."),
        });
        return;
      }
      setOrderNotice({
        kind: "ok",
        text: json.message || t("Permintaan refill berhasil dijalankan otomatis.", "Refill request processed automatically."),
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
      const json = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setTicketNotice({ kind: "err", text: json?.error || t("Gagal mengirim tiket.", "Failed to submit ticket.") });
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
      setTicketNotice({ kind: "err", text: t("Gangguan jaringan saat mengirim tiket.", "Network error submitting ticket.") });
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
        title: t("Rekomendasi Layanan by AI", "AI Service Recommendations"),
        desc: t(
          "Peringkat layanan stabil berdasarkan tingkat sukses 7 hari dan waktu selesai nyata.",
          "Stable service rankings filtered by 7-day completion rate and real turnaround speed.",
        ),
      },
      {
        title: t("Monitoring Layanan Live", "Live Service Monitoring"),
        desc: t(
          "Pantau antrean aktif, cek spesifikasi teknis live, dan lihat layanan yang dijeda otomatis.",
          "Track active queues, inspect live technical specs, and view auto-paused tiers.",
        ),
      },
      {
        title: t("Update Layanan Otomatis", "Automatic Service Updates"),
        desc: t(
          "Riwayat layanan baru, penyesuaian tarif naik/turun, serta pemulihan katalog.",
          "Real-time log of newly added services, tariff changes, and recovered tiers.",
        ),
      },
      {
        title: t("Refill & Tiket Bantuan", "Refill & Support Tickets"),
        desc: t(
          "Ajukan refill otomatis 1-klik dan kirim tiket kendala pesanan langsung dari akun.",
          "Trigger 1-click automatic refills and submit order support tickets from your account.",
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
                  "Login untuk melihat Rekomendasi Layanan by AI & Monitoring Layanan Live",
                  "Sign in to unlock AI Service Picks & Live Service Monitoring",
                )}
              </h1>
              <p className="text-sm leading-relaxed text-white/60">
                {t(
                  "Akses pemeringkatan layanan, status katalog live, riwayat update tarif, refill otomatis, serta tiket bantuan khusus member yang sudah login.",
                  "Access service rankings, live catalog telemetry, price update history, automatic refills, and support tickets for signed-in members.",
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
  const telemetry = data?.liveTelemetry ?? {
    completed24h: 0,
    activeQueue: 0,
    avgCompletionMinutes7d: null,
    successRate7d: null,
  };
  const items = tab === "recommended" ? data?.recommended ?? [] : data?.recentServices ?? [];
  const updates: MemberPediaServiceUpdateItem[] = data?.serviceUpdates ?? [];
  const pausedList = data?.pausedServices ?? [];

  const tabOptions: { id: PediaHubTab; label: string }[] = [
    { id: "recommended", label: t("Rekomendasi AI", "AI Picks") },
    { id: "live", label: t("Monitoring Live", "Live Monitoring") },
    { id: "updates", label: t("Update Layanan", "Service Updates") },
    { id: "tickets", label: t("Refill & Tiket", "Refill & Tickets") },
  ];

  return (
    <section className="mx-auto max-w-[1280px] space-y-5 px-4 py-8 sm:px-6 lg:px-8" data-pedia-member-gate="unlocked">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {t("AI & Monitoring", "AI & Monitoring")}
          </h1>
          <p className="mt-1 text-sm text-white/55">
            {t(
              "Rekomendasi layanan, pemantauan katalog live, update harga, serta refill dan tiket bantuan.",
              "Service rankings, live catalog telemetry, price updates, automatic refills, and support tickets.",
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (tab === "tickets") void loadOrdersAndTickets();
            else void loadMonitor();
          }}
          disabled={loading || ordersLoading || ticketsLoading}
          className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.04] px-4 text-xs font-medium text-white/85 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white disabled:opacity-50 ${FOCUS_RING}`}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading || ordersLoading ? "animate-spin" : ""}`} aria-hidden />
          {t("Segarkan", "Refresh")}
        </button>
      </div>

      <dl
        aria-label={t("Ringkasan status katalog Pedia", "Pedia catalog status summary")}
        className="grid grid-cols-2 overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.025] lg:grid-cols-4"
      >
        <div className="border-b border-r border-white/[0.08] px-4 py-3.5 sm:px-5 lg:border-b-0">
          <dt className="text-xs text-white/55">{t("Layanan aktif", "Active services")}</dt>
          <dd className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {summary.activeServices.toLocaleString("id-ID")}
          </dd>
        </div>
        <div className="border-b border-white/[0.08] px-4 py-3.5 sm:px-5 lg:border-b-0 lg:border-r">
          <dt className="flex items-center gap-1.5 text-xs text-white/55">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
            {t("Sehat terverifikasi", "Verified healthy")}
          </dt>
          <dd className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {summary.healthyServices.toLocaleString("id-ID")}
          </dd>
        </div>
        <div className="border-r border-white/[0.08] px-4 py-3.5 sm:px-5">
          <dt className="text-xs text-white/55">{t("Selesai 24 jam", "Completed 24h")}</dt>
          <dd className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {telemetry.completed24h.toLocaleString("id-ID")}
          </dd>
        </div>
        <div className="px-4 py-3.5 sm:px-5">
          <dt className="flex items-center gap-1.5 text-xs text-white/55">
            <span
              className={`h-1.5 w-1.5 rounded-full ${summary.autoProtectedPaused > 0 ? "bg-amber-400" : "bg-white/30"}`}
              aria-hidden
            />
            {t("Proteksi auto-jeda", "Quality-guard paused")}
          </dt>
          <dd className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">
            {summary.autoProtectedPaused.toLocaleString("id-ID")}
          </dd>
        </div>
      </dl>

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
              <select
                aria-label={t("Filter platform", "Filter platform")}
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className={`h-9 rounded-full border border-white/[0.12] bg-[#0B1024] px-3 text-xs text-white ${FOCUS_RING}`}
              >
                <option value="">{t("Semua platform", "All platforms")}</option>
                {(data?.platforms ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.count})
                  </option>
                ))}
              </select>
              {tab !== "updates" && (
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("Cari layanan…", "Search services…")}
                  className={`h-9 w-full rounded-full border border-white/[0.12] bg-white/[0.05] px-3.5 text-xs text-white placeholder:text-white/40 sm:w-52 ${FOCUS_RING}`}
                />
              )}
            </div>
          )}
        </div>

        {(tab === "recommended" || tab === "live") && (
          <div>
            {tab === "live" && (
              <dl className="grid grid-cols-2 gap-3 border-b border-white/[0.08] bg-white/[0.02] px-5 py-3.5 sm:grid-cols-4 sm:px-6">
                <div>
                  <dt className="text-[11px] text-white/50">{t("Antrean berjalan", "Active queue")}</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-white tabular-nums">{telemetry.activeQueue}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-white/50">{t("Rata-rata selesai (7h)", "Avg finish (7d)")}</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-white tabular-nums">
                    {telemetry.avgCompletionMinutes7d != null
                      ? `${telemetry.avgCompletionMinutes7d} ${t("menit", "mins")}`
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-white/50">{t("Sukses 7 hari", "7d success rate")}</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-white tabular-nums">
                    {telemetry.successRate7d != null ? `${telemetry.successRate7d}%` : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-white/50">{t("Baru 30 hari", "New in 30d")}</dt>
                  <dd className="mt-0.5 text-sm font-semibold text-white tabular-nums">{summary.newServices30d}</dd>
                </div>
              </dl>
            )}

            {loading && !data ? (
              <div className="px-6 py-12 text-center text-sm text-white/55" role="status">
                {t("Memuat pemantauan layanan…", "Loading service metrics…")}
              </div>
            ) : failed ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm text-white/75">{t("Gagal memuat data monitoring.", "Could not load monitoring data.")}</p>
              </div>
            ) : items.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-white/55">
                {t("Tidak ada layanan yang cocok.", "No matching services.")}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.08]">
                {items.map((item) => {
                  const liveSpec = specsByTier[item.tierId];
                  return (
                    <article key={`${tab}-${item.tierId}`} className="space-y-3 px-5 py-4 transition-colors hover:bg-white/[0.02] sm:px-6">
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="font-medium text-white/55">
                              {item.platformLabel} · {item.metric}
                            </span>
                            {item.isRecommended && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 font-medium text-white/85">
                                <span className="h-1.5 w-1.5 rounded-full bg-[#FFB800]" aria-hidden />
                                {t("Pilihan AI", "AI Pick")}
                              </span>
                            )}
                            {item.refillDays > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 font-medium text-white/80">
                                <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden />
                                Refill {item.refillDays}d
                              </span>
                            )}
                          </div>
                          <h2 className="text-sm font-semibold text-white">{item.serviceName}</h2>
                          <p className="text-xs text-white/55 tabular-nums">
                            Min–Max: {item.minQty.toLocaleString("id-ID")}–{item.maxQty.toLocaleString("id-ID")}
                            {item.avgTime ? ` · Avg ${item.avgTime}` : ""}
                            {item.successRate != null ? ` · ${t("Sukses", "Success")} ${Math.round(item.successRate)}%` : ""}
                            {item.aiScore != null ? ` · AI ${item.aiScore}/100` : ""}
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
                              onClick={() => void inspectLiveSpec(item.tierId)}
                              className={`inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full border border-white/[0.12] bg-white/[0.04] px-3 text-xs font-medium text-white/80 transition hover:border-white/20 hover:bg-white/[0.09] hover:text-white disabled:opacity-50 ${FOCUS_RING}`}
                            >
                              <Eye className="h-3 w-3" aria-hidden />
                              {specBusyId === item.tierId
                                ? t("Memuat…", "Loading…")
                                : liveSpec
                                  ? t("Tutup spek", "Hide spec")
                                  : t("Cek Spek Live", "Live Spec")}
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
                      {liveSpec && (
                        <div className="rounded-xl border border-white/[0.1] bg-[#0B1024] p-3.5 text-xs text-white/80">
                          <div className="flex flex-wrap gap-3 font-medium text-white">
                            {liveSpec.startTime && <span>Start: {liveSpec.startTime}</span>}
                            {liveSpec.speed && <span>Speed: {liveSpec.speed}</span>}
                            {liveSpec.quality && <span>Quality: {liveSpec.quality}</span>}
                            {liveSpec.refillText && <span>Refill: {liveSpec.refillText}</span>}
                          </div>
                          {liveSpec.description && (
                            <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-white/60">
                              {liveSpec.description}
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}

            {tab === "live" && pausedList.length > 0 && (
              <div className="border-t border-white/[0.08] bg-white/[0.02] p-5 sm:px-6">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-white/80">
                  <PauseCircle className="h-4 w-4 text-amber-400" aria-hidden />
                  {t("Dijeda Otomatis Sementara oleh Proteksi Kualitas", "Temporarily Auto-Paused by Quality Guard")} ({pausedList.length})
                </p>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {pausedList.map((ps) => (
                    <div key={ps.tierId} className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3.5 py-2.5 text-xs">
                      <p className="font-medium text-white">{ps.serviceName}</p>
                      <p className="mt-0.5 text-[11px] text-white/55">
                        {ps.platformLabel} · {ps.reasonLabel}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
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
                  <div key={`${upd.id}-${idx}`} className="flex flex-col justify-between gap-2 px-5 py-4 transition-colors hover:bg-white/[0.02] sm:flex-row sm:items-center sm:px-6">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-0.5 font-medium text-white/85">
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} aria-hidden />
                          {meta.label}
                        </span>
                        <span className="font-medium text-white/60">{upd.platformLabel}</span>
                        {upd.createdAt && (
                          <span className="text-white/40">{formatWibDateTime(upd.createdAt, locale) ?? upd.createdAt}</span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-white">{upd.serviceName}</p>
                      {upd.detailNote && <p className="text-xs text-white/55">{upd.detailNote}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-xs">
                      {upd.oldPricePer1k != null && upd.newPricePer1k != null ? (
                        <div className="flex items-center gap-1.5 tabular-nums">
                          <span className="text-white/40 line-through">{formatRpPedia(upd.oldPricePer1k, locale)}</span>
                          <span className="inline-flex items-center gap-0.5 font-semibold text-white">
                            {upd.changeType === "price_down" ? <ArrowDownRight className="h-3.5 w-3.5 text-emerald-400" /> : <ArrowUpRight className="h-3.5 w-3.5 text-amber-300" />}
                            {formatRpPedia(upd.newPricePer1k, locale)}
                          </span>
                        </div>
                      ) : upd.newPricePer1k != null ? (
                        <span className="font-semibold text-white tabular-nums">{formatRpPedia(upd.newPricePer1k, locale)} / 1.000</span>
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
                <p className="py-4 text-xs text-white/55">{t("Memuat pesanan Pedia Anda…", "Loading your Pedia orders…")}</p>
              ) : orders.length === 0 ? (
                <p className="py-4 text-xs text-white/55">
                  {t("Belum ada pesanan Pedia di akun Anda.", "No Pedia orders on your account yet.")}
                </p>
              ) : (
                <div className="mt-3 divide-y divide-white/[0.08] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.02]">
                  {orders.slice(0, 8).map((ord) => (
                    <div key={ord.code} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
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
                    "Permintaan Refill dicoba otomatis terlebih dahulu sebelum diteruskan ke antrean bantuan.",
                    "Refill requests attempt automatic execution first before queuing support follow-up.",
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
                  <select
                    value={ticketCat}
                    onChange={(e) => setTicketCat(e.target.value as PediaTicketCategory)}
                    className={`h-10 w-full rounded-xl border border-white/[0.12] bg-[#0B1024] px-3 text-xs text-white ${FOCUS_RING}`}
                  >
                    <option value="refill">{t("Refill / Isi Ulang", "Refill")}</option>
                    <option value="speed_up">{t("Percepatan Proses", "Speed Up")}</option>
                    <option value="other">{t("Pertanyaan Lainnya", "Other")}</option>
                  </select>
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
                  placeholder={t("Jelaskan kendala pesanan Anda (minimal 8 karakter)…", "Describe your issue (min 8 chars)…")}
                  className={`w-full rounded-xl border border-white/[0.12] bg-white/[0.04] px-3 py-2 text-xs text-white placeholder:text-white/35 ${FOCUS_RING}`}
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[11px] text-white/45">
                  {t("Maksimal 5 tiket aktif bersamaan per akun.", "Up to 5 concurrent active tickets per account.")}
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
                    <div key={tk.ticketCode} className="space-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-white">{tk.ticketCode}</span>
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-white/80">
                            <span className={`h-1.5 w-1.5 rounded-full ${st.dotClass}`} aria-hidden />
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
