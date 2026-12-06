"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  Eye,
  Lock,
  MessageSquarePlus,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useDisplayLocale } from "@/hooks/useDisplayPrices";
import { useBuyerAccountEnabled } from "@/components/shared/BuyerAccountContext";
import {
  buildBuyerPortalHref,
  isCrossSubdomainHost,
  useMemberNavSession,
} from "@/hooks/useMemberNavSession";
import type {
  MemberPediaMonitorItem,
  MemberPediaMonitorResponse,
  MemberPediaServiceSpec,
  MemberPediaServiceUpdateItem,
} from "@/lib/buyer-account/routes/pedia-monitor";
import type { MemberPediaTicketItem, PediaTicketCategory } from "@/lib/pedia/tickets";
import type { AccountOrderItem } from "@/lib/console/orders";

type PediaHubTab = "recommended" | "live" | "updates" | "tickets";

function formatRpPedia(amount: number, locale: "id" | "en"): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `Rp${safe.toLocaleString(locale === "en" ? "en-US" : "id-ID")}`;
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

  async function runOrderAction(code: string, action: "refill" | "cancel") {
    setOrderActionBusy(`${code}:${action}`);
    setOrderNotice(null);
    try {
      const res = await fetch("/api/account/orders/pedia-action", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, action, locale }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setOrderNotice({
          kind: "err",
          text: json?.error || t("Aksi gagal diproses.", "Could not process action."),
        });
        return;
      }
      setOrderNotice({
        kind: "ok",
        text: json.message || t("Permintaan berhasil dijalankan otomatis.", "Action processed automatically."),
      });
      await loadOrdersAndTickets();
    } catch {
      setOrderNotice({
        kind: "err",
        text: t("Gangguan jaringan saat memproses pesanan.", "Network error processing order action."),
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
        <div className="ax-glass rounded-3xl border border-white/10 p-8 text-center">
          <p className="text-sm text-white/75">{t("Memverifikasi sesi member…", "Verifying member session…")}</p>
        </div>
      </section>
    );
  }

  if (!isMember) {
    const lockedCards = [
      {
        title: t("Rekomendasi Layanan by AI", "AI Service Recommendations"),
        desc: t(
          "Peringkat layanan paling stabil dengan rasio sukses tinggi & estimasi kecepatan nyata.",
          "Top ranked services filtered by real success rate, stability score, and completion speed.",
        ),
        icon: Sparkles,
      },
      {
        title: t("Monitoring Layanan Live", "Live Service Monitoring"),
        desc: t(
          "Pantau performa layanan real-time, cek spesifikasi teknis live, dan proteksi otomatis saat gangguan.",
          "Track real-time completion telemetry, inspect live specs, and see quality-guard pauses.",
        ),
        icon: Activity,
      },
      {
        title: t("Update Layanan Otomatis", "Automatic Service Updates"),
        desc: t(
          "Notifikasi layanan baru, penurunan/penyesuaian tarif, serta pemulihan layanan langsung di web.",
          "Live log of newly added services, price updates, and recovered tiers right inside Pedia.",
        ),
        icon: BellRing,
      },
      {
        title: t("Refill, Cancel & Tiket Otomatis", "Auto Refill, Cancel & Support"),
        desc: t(
          "Ajukan refill & pembatalan 1-klik dengan auto-refund saldo serta tiket bantuan terintegrasi.",
          "One-click refill & cancellation with instant balance refunds plus integrated support tickets.",
        ),
        icon: RotateCcw,
      },
    ];

    return (
      <section className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6 lg:px-8" data-pedia-member-gate="locked">
        <div className="relative overflow-hidden rounded-3xl border border-[#00E5FF]/25 bg-gradient-to-br from-[#0D132B] via-[#090F24] to-[#080C1E] p-6 shadow-[0_24px_80px_rgba(0,0,0,0.45)] sm:p-10">
          <div className="max-w-2xl space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#00E5FF]/35 bg-[#00E5FF]/10 px-3 py-1 text-xs font-semibold text-[#7DF3FF]">
              <Lock className="h-3.5 w-3.5" aria-hidden />
              {t("Khusus Member AXVARA", "AXVARA Members Only")}
            </span>
            <h1 className="font-display text-2xl font-bold tracking-tight text-white sm:text-4xl">
              {t(
                "Login untuk melihat Rekomendasi Layanan by AI & Monitoring Layanan Live",
                "Sign in to unlock AI Service Picks & Live Service Monitoring",
              )}
            </h1>
            <p className="text-sm leading-relaxed text-white/70 sm:text-base">
              {t(
                "Fitur Rekomendasi Layanan by AI, Monitoring Layanan Live, Update Layanan harian, Refill & Cancel otomatis 1-klik, serta Tiket Bantuan Otomatis hanya dapat diakses oleh member yang sudah login.",
                "Access to AI Service Picks, Live Monitoring, daily Service Updates, 1-click Auto Refill & Cancel, and Automated Support Tickets is exclusively unlocked for signed-in members.",
              )}
            </p>
            <div className="pt-2">
              <a
                href={loginHref}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#00E5FF] px-6 text-sm font-semibold text-[#080C1E] transition hover:bg-[#5CEDFF]"
              >
                {t("Masuk / Daftar Member", "Sign in / Create Account")}
                <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
            </div>
          </div>

          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {lockedCards.map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.title}
                  className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md"
                >
                  <div className="flex items-center justify-between">
                    <Icon className="h-5 w-5 text-[#00E5FF]" aria-hidden />
                    <Lock className="h-3.5 w-3.5 text-white/40" aria-hidden />
                  </div>
                  <h2 className="mt-3 text-sm font-semibold text-white">{card.title}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-white/60">{card.desc}</p>
                </div>
              );
            })}
          </div>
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
    { id: "tickets", label: t("Refill, Cancel & Tiket", "Auto Actions & Tickets") },
  ];

  return (
    <section className="mx-auto max-w-[1280px] space-y-6 px-4 py-8 sm:px-6 lg:px-8" data-pedia-member-gate="unlocked">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#00E5FF]/30 bg-[#00E5FF]/10 px-3 py-1 text-xs font-semibold text-[#7DF3FF]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {t("Pusat Layanan Member AXVARA Pedia", "AXVARA Pedia Member Hub")}
          </span>
          <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {t("Monitoring Live, AI Picks & Aksi Otomatis", "Live Monitoring, AI Picks & Automation")}
          </h1>
        </div>
        <button
          type="button"
          onClick={() => {
            if (tab === "tickets") void loadOrdersAndTickets();
            else void loadMonitor();
          }}
          disabled={loading || ordersLoading || ticketsLoading}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-4 text-xs font-semibold text-white transition hover:bg-white/[0.12] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading || ordersLoading ? "animate-spin" : ""}`} aria-hidden />
          {t("Segarkan", "Refresh")}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="ax-glass rounded-2xl border border-white/10 p-4">
          <p className="text-xs text-white/60">{t("Layanan aktif", "Active services")}</p>
          <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
            {summary.activeServices.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="ax-glass rounded-2xl border border-white/10 p-4">
          <p className="text-xs text-white/60">{t("Sehat terverifikasi", "Verified healthy")}</p>
          <p className="mt-1 font-display text-2xl font-bold text-emerald-400 tabular-nums">
            {summary.healthyServices.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="ax-glass rounded-2xl border border-white/10 p-4">
          <p className="text-xs text-white/60">{t("Selesai 24 jam", "Completed 24h")}</p>
          <p className="mt-1 font-display text-2xl font-bold text-[#00E5FF] tabular-nums">
            {telemetry.completed24h.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="ax-glass rounded-2xl border border-white/10 p-4">
          <p className="text-xs text-white/60">{t("Proteksi auto-jeda", "Quality-guard paused")}</p>
          <p className="mt-1 font-display text-2xl font-bold text-amber-300 tabular-nums">
            {summary.autoProtectedPaused.toLocaleString("id-ID")}
          </p>
        </div>
      </div>

      <div className="ax-glass overflow-hidden rounded-3xl border border-white/10">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-3.5 sm:px-6">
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
                  className={`min-h-9 rounded-full px-3.5 text-xs font-semibold transition ${
                    active
                      ? "bg-[#00E5FF] text-[#080C1E]"
                      : "bg-white/[0.06] text-white/75 hover:bg-white/[0.12] hover:text-white"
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
                className="h-9 rounded-full border border-white/15 bg-[#0C122A] px-3 text-xs text-white"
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
                  className="h-9 w-full rounded-full border border-white/15 bg-white/[0.06] px-3.5 text-xs text-white placeholder:text-white/40 sm:w-52"
                />
              )}
            </div>
          )}
        </div>

        {(tab === "recommended" || tab === "live") && (
          <div>
            {tab === "live" && (
              <div className="grid grid-cols-2 gap-3 border-b border-white/10 bg-white/[0.02] px-5 py-4 sm:grid-cols-4 sm:px-6">
                <div>
                  <p className="text-[11px] text-white/55">{t("Antrean berjalan", "Active queue")}</p>
                  <p className="mt-0.5 text-sm font-bold text-[#00E5FF]">{telemetry.activeQueue}</p>
                </div>
                <div>
                  <p className="text-[11px] text-white/55">{t("Rata-rata selesai (7h)", "Avg finish (7d)")}</p>
                  <p className="mt-0.5 text-sm font-bold text-white">
                    {telemetry.avgCompletionMinutes7d != null
                      ? `${telemetry.avgCompletionMinutes7d} ${t("menit", "mins")}`
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-white/55">{t("Sukses 7 hari", "7d success rate")}</p>
                  <p className="mt-0.5 text-sm font-bold text-emerald-400">
                    {telemetry.successRate7d != null ? `${telemetry.successRate7d}%` : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-white/55">{t("Baru 30 hari", "New in 30d")}</p>
                  <p className="mt-0.5 text-sm font-bold text-white">{summary.newServices30d}</p>
                </div>
              </div>
            )}

            {loading && !data ? (
              <div className="px-6 py-12 text-center text-sm text-white/60" role="status">
                {t("Memuat pemantauan layanan…", "Loading service metrics…")}
              </div>
            ) : failed ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm text-white/80">{t("Gagal memuat data monitoring.", "Could not load monitoring data.")}</p>
              </div>
            ) : items.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-white/60">
                {t("Tidak ada layanan yang cocok.", "No matching services.")}
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {items.map((item) => {
                  const liveSpec = specsByTier[item.tierId];
                  return (
                    <article key={`${tab}-${item.tierId}`} className="space-y-3 px-5 py-4 sm:px-6">
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="rounded-full bg-[#00E5FF]/15 px-2.5 py-0.5 font-semibold text-[#7DF3FF]">
                              {item.platformLabel} · {item.metric}
                            </span>
                            {item.isRecommended && (
                              <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 font-semibold text-amber-300">
                                {t("Pilihan AI", "AI Pick")}
                              </span>
                            )}
                            {item.refillDays > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2.5 py-0.5 font-medium text-emerald-300">
                                <ShieldCheck className="h-3 w-3" aria-hidden />
                                Refill {item.refillDays}d
                              </span>
                            )}
                          </div>
                          <h2 className="text-sm font-semibold text-white">{item.serviceName}</h2>
                          <p className="text-xs text-white/60">
                            Min–Max: {item.minQty.toLocaleString("id-ID")}–{item.maxQty.toLocaleString("id-ID")}
                            {item.avgTime ? ` · Avg ${item.avgTime}` : ""}
                            {item.successRate != null ? ` · ${t("Sukses", "Success")} ${Math.round(item.successRate)}%` : ""}
                            {item.aiScore != null ? ` · AI ${item.aiScore}/100` : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                          <p className="text-sm font-bold text-white tabular-nums">
                            {formatRpPedia(item.pricePer1k, locale)}{" "}
                            <span className="text-[11px] font-normal text-white/55">/ 1.000</span>
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={specBusyId === item.tierId}
                              onClick={() => void inspectLiveSpec(item.tierId)}
                              className="inline-flex min-h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-3 text-xs font-medium text-white/85 hover:bg-white/[0.12] disabled:opacity-50"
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
                              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-[#00E5FF] px-3.5 text-xs font-semibold text-[#080C1E] hover:bg-[#5CEDFF]"
                            >
                              {t("Pesan", "Order")}
                              <ArrowRight className="h-3 w-3" aria-hidden />
                            </Link>
                          </div>
                        </div>
                      </div>
                      {liveSpec && (
                        <div className="rounded-2xl border border-[#00E5FF]/20 bg-[#0B112B] p-3.5 text-xs text-white/80">
                          <div className="flex flex-wrap gap-3 font-semibold text-white">
                            {liveSpec.startTime && <span>Start: {liveSpec.startTime}</span>}
                            {liveSpec.speed && <span>Speed: {liveSpec.speed}</span>}
                            {liveSpec.quality && <span>Quality: {liveSpec.quality}</span>}
                            {liveSpec.refillText && <span>Refill: {liveSpec.refillText}</span>}
                          </div>
                          {liveSpec.description && (
                            <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-white/65">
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
              <div className="border-t border-white/10 bg-amber-500/[0.06] p-5 sm:px-6">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <PauseCircle className="h-4 w-4" aria-hidden />
                  {t("Dijeda Otomatis Sementara oleh Proteksi Kualitas", "Temporarily Auto-Paused by Quality Guard")} ({pausedList.length})
                </p>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {pausedList.map((ps) => (
                    <div key={ps.tierId} className="rounded-xl border border-amber-400/20 bg-white/[0.03] px-3 py-2 text-xs">
                      <p className="font-semibold text-white">{ps.serviceName}</p>
                      <p className="mt-0.5 text-[11px] text-amber-200/80">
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
          <div className="divide-y divide-white/10">
            {updates.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-white/60">
                {t("Belum ada log update layanan terbaru.", "No recent service updates yet.")}
              </div>
            ) : (
              updates.map((upd, idx) => (
                <div key={`${upd.id}-${idx}`} className="flex flex-col justify-between gap-2 px-5 py-4 sm:flex-row sm:items-center sm:px-6">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-semibold text-white">
                        {upd.changeType}
                      </span>
                      <span className="font-semibold text-[#7DF3FF]">{upd.platformLabel}</span>
                    </div>
                    <p className="text-sm font-semibold text-white">{upd.serviceName}</p>
                    {upd.detailNote && <p className="text-xs text-white/60">{upd.detailNote}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-xs">
                    {upd.oldPricePer1k != null && upd.newPricePer1k != null ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-white/45 line-through">{formatRpPedia(upd.oldPricePer1k, locale)}</span>
                        <span className="inline-flex items-center gap-0.5 font-bold text-white">
                          {upd.changeType === "price_down" ? <ArrowDownRight className="h-3.5 w-3.5 text-emerald-400" /> : <ArrowUpRight className="h-3.5 w-3.5 text-amber-300" />}
                          {formatRpPedia(upd.newPricePer1k, locale)}
                        </span>
                      </div>
                    ) : upd.newPricePer1k != null ? (
                      <span className="font-bold text-white">{formatRpPedia(upd.newPricePer1k, locale)} / 1.000</span>
                    ) : null}
                    {upd.changeType !== "service_disabled" && (
                      <Link
                        prefetch={false}
                        href={upd.orderUrl}
                        className="inline-flex min-h-8 items-center rounded-full border border-white/15 px-3 text-xs font-medium text-white hover:bg-white/10"
                      >
                        {t("Pesan", "Order")}
                      </Link>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === "tickets" && (
          <div className="divide-y divide-white/10">
            <div className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <RotateCcw className="h-4 w-4 text-[#00E5FF]" aria-hidden />
                {t("Aksi Cepat Pesanan Pedia Anda (Refill & Cancel Otomatis)", "Quick Order Actions (Auto Refill & Cancel)")}
              </h2>
              {orderNotice && (
                <p
                  role={orderNotice.kind === "err" ? "alert" : "status"}
                  className={`mt-3 rounded-xl px-3.5 py-2 text-xs ${
                    orderNotice.kind === "err"
                      ? "border border-rose-400/30 bg-rose-500/15 text-rose-200"
                      : "border border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                  }`}
                >
                  {orderNotice.text}
                </p>
              )}
              {ordersLoading ? (
                <p className="py-4 text-xs text-white/60">{t("Memuat pesanan Pedia Anda…", "Loading your Pedia orders…")}</p>
              ) : orders.length === 0 ? (
                <p className="py-4 text-xs text-white/60">
                  {t("Belum ada pesanan Pedia di akun Anda.", "No Pedia orders on your account yet.")}
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {orders.slice(0, 8).map((ord) => (
                    <div key={ord.code} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-white">{ord.code}</p>
                        <p className="truncate text-white/70">{ord.title}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {ord.pedia?.refillEligible && (
                          <button
                            type="button"
                            disabled={orderActionBusy === `${ord.code}:refill`}
                            onClick={() => void runOrderAction(ord.code, "refill")}
                            className="inline-flex min-h-8 items-center gap-1 rounded-full bg-emerald-500/20 px-3 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden />
                            {t("Refill Otomatis", "Auto Refill")}
                          </button>
                        )}
                        {ord.pedia?.cancelEligible && (
                          <button
                            type="button"
                            disabled={orderActionBusy === `${ord.code}:cancel`}
                            onClick={() => void runOrderAction(ord.code, "cancel")}
                            className="inline-flex min-h-8 items-center gap-1 rounded-full bg-rose-500/20 px-3 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
                          >
                            <XCircle className="h-3 w-3" aria-hidden />
                            {t("Cancel Otomatis", "Auto Cancel")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setTicketOrderCode(ord.code)}
                          className="inline-flex min-h-8 items-center rounded-full border border-white/15 px-3 text-xs text-white/80 hover:bg-white/10"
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
                  <MessageSquarePlus className="h-4 w-4 text-[#00E5FF]" aria-hidden />
                  {t("Tiket Bantuan Otomatis", "Automated Support Ticket")}
                </h2>
                <p className="mt-1 text-xs text-white/60">
                  {t(
                    "Permintaan Refill atau Cancel akan dicoba otomatis terlebih dahulu sebelum diteruskan ke antrean bantuan.",
                    "Refill & Cancel requests attempt instant automatic execution before queuing support follow-up.",
                  )}
                </p>
              </div>
              {ticketNotice && (
                <p
                  role={ticketNotice.kind === "err" ? "alert" : "status"}
                  className={`rounded-xl px-3.5 py-2 text-xs ${
                    ticketNotice.kind === "err"
                      ? "border border-rose-400/30 bg-rose-500/15 text-rose-200"
                      : "border border-emerald-400/30 bg-emerald-500/15 text-emerald-200"
                  }`}
                >
                  {ticketNotice.text}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs text-white/80">
                  <span>{t("Kategori", "Category")}</span>
                  <select
                    value={ticketCat}
                    onChange={(e) => setTicketCat(e.target.value as PediaTicketCategory)}
                    className="h-10 w-full rounded-xl border border-white/15 bg-[#0C122A] px-3 text-xs text-white"
                  >
                    <option value="refill">{t("Refill / Isi Ulang", "Refill")}</option>
                    <option value="cancel">{t("Pembatalan Pesanan", "Cancel Order")}</option>
                    <option value="speed_up">{t("Percepatan Proses", "Speed Up")}</option>
                    <option value="other">{t("Pertanyaan Lainnya", "Other")}</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs text-white/80">
                  <span>{t("Kode Pesanan", "Order Code")}</span>
                  <input
                    type="text"
                    value={ticketOrderCode}
                    onChange={(e) => setTicketOrderCode(e.target.value.toUpperCase())}
                    required={ticketCat !== "other"}
                    placeholder="AXP-20261206-XXXXXXXX"
                    className="h-10 w-full rounded-xl border border-white/15 bg-white/[0.06] px-3 text-xs text-white placeholder:text-white/40"
                  />
                </label>
                <label className="space-y-1 text-xs text-white/80">
                  <span>{t("Subjek (opsional)", "Subject (optional)")}</span>
                  <input
                    type="text"
                    value={ticketSubject}
                    onChange={(e) => setTicketSubject(e.target.value)}
                    placeholder={t("Ringkasan kendala", "Brief summary")}
                    className="h-10 w-full rounded-xl border border-white/15 bg-white/[0.06] px-3 text-xs text-white placeholder:text-white/40"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-xs text-white/80">
                <span>{t("Pesan Kendala *", "Message *")}</span>
                <textarea
                  value={ticketMessage}
                  onChange={(e) => setTicketMessage(e.target.value)}
                  required
                  minLength={8}
                  maxLength={1500}
                  rows={3}
                  placeholder={t("Jelaskan kendala pesanan Anda (minimal 8 karakter)…", "Describe your issue (min 8 chars)…")}
                  className="w-full rounded-xl border border-white/15 bg-white/[0.06] px-3 py-2 text-xs text-white placeholder:text-white/40"
                />
              </label>
              <button
                type="submit"
                disabled={ticketBusy}
                className="inline-flex min-h-10 items-center gap-2 rounded-full bg-[#00E5FF] px-5 text-xs font-semibold text-[#080C1E] hover:bg-[#5CEDFF] disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                {ticketBusy ? t("Mengirim…", "Submitting…") : t("Kirim Tiket Bantuan", "Submit Ticket")}
              </button>
            </form>

            {tickets.length > 0 && (
              <div className="space-y-3 p-5 sm:p-6">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white/60">
                  {t("Riwayat Tiket Anda", "Your Tickets")}
                </h3>
                {tickets.map((tk) => (
                  <div key={tk.ticketCode} className="space-y-1.5 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-white">
                        {tk.ticketCode} · {tk.status}
                      </span>
                      {tk.orderCode && <span className="font-mono text-[#7DF3FF]">{tk.orderCode}</span>}
                    </div>
                    <p className="font-semibold text-white">{tk.subject}</p>
                    <p className="text-white/70">{tk.message}</p>
                    {tk.adminReply && (
                      <div className="rounded-xl border border-[#00E5FF]/25 bg-[#00E5FF]/10 p-3 text-white/90">
                        <p className="text-[11px] font-semibold text-[#7DF3FF]">
                          {t("Respon AXVARA", "AXVARA Response")}
                        </p>
                        <p className="mt-0.5 whitespace-pre-wrap">{tk.adminReply}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
