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
  MessageSquarePlus,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { Badge, Segmented, type BadgeTone } from "@/components/console/ui";
import { useConsoleProfile } from "@/components/console/useConsoleProfile";
import { formatRp, formatWibDateTime } from "@/lib/console/orders";
import type {
  MemberPediaMonitorItem,
  MemberPediaMonitorResponse,
  MemberPediaServiceSpec,
  MemberPediaServiceUpdateItem,
} from "@/lib/buyer-account/routes/pedia-monitor";
import type { MemberPediaTicketItem, PediaTicketCategory } from "@/lib/pedia/tickets";

type HubTab = "recommended" | "live" | "updates" | "tickets";

function healthBadgeMeta(
  health: MemberPediaMonitorItem["health"],
  t: (id: string, en: string) => string,
): { label: string; tone: BadgeTone } {
  switch (health) {
    case "sehat":
      return { label: t("Sangat sehat", "Healthy"), tone: "success" };
    case "cukup":
      return { label: t("Stabil", "Stable"), tone: "cyan" };
    case "berisiko":
      return { label: t("Dipantau", "Monitored"), tone: "warning" };
    default:
      return { label: t("Standar", "Standard"), tone: "neutral" };
  }
}

function updateBadgeMeta(
  changeType: MemberPediaServiceUpdateItem["changeType"],
  t: (id: string, en: string) => string,
): { label: string; tone: BadgeTone } {
  switch (changeType) {
    case "service_added":
      return { label: t("Layanan baru", "New service"), tone: "success" };
    case "price_down":
      return { label: t("Harga turun", "Price drop"), tone: "cyan" };
    case "price_up":
      return { label: t("Harga naik", "Price increase"), tone: "warning" };
    case "service_disabled":
      return { label: t("Dijeda / nonaktif", "Paused / disabled"), tone: "warning" };
    case "service_reenabled":
      return { label: t("Aktif kembali", "Re-enabled"), tone: "success" };
  }
}

function ticketStatusMeta(
  status: MemberPediaTicketItem["status"],
  t: (id: string, en: string) => string,
): { label: string; tone: BadgeTone } {
  if (status === "dijawab") return { label: t("Dijawab", "Answered"), tone: "success" };
  if (status === "ditutup") return { label: t("Ditutup", "Closed"), tone: "neutral" };
  return { label: t("Diproses", "Processing"), tone: "cyan" };
}

function ticketCategoryLabel(
  category: PediaTicketCategory,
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

export default function ConsolePediaHubView() {
  const { t, locale } = useConsolePreferences();
  const { profile } = useConsoleProfile();
  const isSuspended = profile?.accountStatus === "suspended";

  const [tab, setTab] = useState<HubTab>("recommended");
  const [platform, setPlatform] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<MemberPediaMonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [specBusyId, setSpecBusyId] = useState<number | null>(null);
  const [specsByTier, setSpecsByTier] = useState<Record<number, MemberPediaServiceSpec>>({});
  const [specError, setSpecError] = useState<string | null>(null);

  const [tickets, setTickets] = useState<MemberPediaTicketItem[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketCat, setTicketCat] = useState<PediaTicketCategory>("refill");
  const [ticketOrderCode, setTicketOrderCode] = useState("");
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketNotice, setTicketNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadMonitor = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const qs = new URLSearchParams();
      if (platform) qs.set("platform", platform);
      const q = query.trim();
      if (q) qs.set("q", q);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await fetch(`/api/account/pedia-monitor${suffix}`, {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error("monitor_load_failed");
      const json = (await res.json()) as MemberPediaMonitorResponse;
      if (controller.signal.aborted) return;
      setData(json);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [platform, query]);

  const loadTickets = useCallback(async () => {
    setTicketsLoading(true);
    try {
      const res = await fetch("/api/account/pedia-tickets", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; tickets?: MemberPediaTicketItem[] } | null;
      if (res.ok && json?.ok && Array.isArray(json.tickets)) {
        setTickets(json.tickets);
      }
    } finally {
      setTicketsLoading(false);
    }
  }, []);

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
    setSpecError(null);
    try {
      const res = await fetch(`/api/account/pedia-monitor?describeTierId=${encodeURIComponent(String(tierId))}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; spec?: MemberPediaServiceSpec } | null;
      if (!res.ok || !json?.ok || !json.spec) {
        setSpecError(t("Detail live belum tersedia untuk layanan ini.", "Live service spec is unavailable right now."));
        return;
      }
      setSpecsByTier((prev) => ({ ...prev, [tierId]: json.spec! }));
    } catch {
      setSpecError(t("Gagal mengambil spesifikasi live layanan.", "Could not load live service spec."));
    } finally {
      setSpecBusyId(null);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void loadMonitor(), query ? 240 : 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, loadMonitor]);

  useEffect(() => {
    if (tab === "tickets") void loadTickets();
  }, [tab, loadTickets]);

  async function handleTicketSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (ticketBusy || isSuspended) return;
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
        text: json.message || t("Tiket bantuan diterima dan sedang diproses.", "Support ticket submitted and is being processed."),
      });
      setTicketOrderCode("");
      setTicketSubject("");
      setTicketMessage("");
      await loadTickets();
    } catch {
      setTicketNotice({ kind: "err", text: t("Gangguan jaringan saat mengirim tiket.", "Network error submitting ticket.") });
    } finally {
      setTicketBusy(false);
    }
  }

  const items = tab === "recommended" ? data?.recommended ?? [] : data?.recentServices ?? [];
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
  const updates = data?.serviceUpdates ?? [];
  const pausedList = data?.pausedServices ?? [];

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
            {t("Pedia Hub & Rekomendasi AI", "Pedia Hub & AI Picks")}
          </h1>
          <p className="mt-1 text-[13px] text-stone-600">
            {t(
              "Rekomendasi layanan by AI, monitoring live, pembaruan katalog otomatis, dan tiket bantuan khusus member login.",
              "AI-ranked service picks, live monitoring, automatic service updates, and automated member support tickets.",
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/pedia/monitoring"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border border-stone-200 bg-white px-3.5 text-[13px] font-medium text-stone-800 transition hover:bg-stone-50"
          >
            {t("Buka di AXVARA Pedia", "Open in AXVARA Pedia")}
            <ArrowRight size={13} aria-hidden />
          </a>
          <button
            type="button"
            onClick={() => {
              if (tab === "tickets") void loadTickets();
              else void loadMonitor();
            }}
            disabled={loading || ticketsLoading}
            className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-medium text-stone-800 transition hover:bg-stone-100 disabled:opacity-60"
          >
            <RefreshCw size={14} className={loading || ticketsLoading ? "animate-spin" : ""} aria-hidden />
            {t("Segarkan data", "Refresh")}
          </button>
        </div>
      </div>

      <section aria-label={t("Ringkasan status Pedia", "Pedia status summary")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <p className="text-xs font-medium text-stone-500">{t("Layanan aktif", "Active services")}</p>
          <p className="mt-1 font-display text-2xl font-semibold text-stone-900 tabular-nums">
            {loading && !data ? "—" : summary.activeServices.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <p className="text-xs font-medium text-stone-500">{t("Sehat terverifikasi", "Verified healthy")}</p>
          <p className="mt-1 font-display text-2xl font-semibold text-emerald-700 tabular-nums">
            {loading && !data ? "—" : summary.healthyServices.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <p className="text-xs font-medium text-stone-500">{t("Baru 30 hari", "New in 30d")}</p>
          <p className="mt-1 font-display text-2xl font-semibold text-teal-800 tabular-nums">
            {loading && !data ? "—" : summary.newServices30d.toLocaleString("id-ID")}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <p className="text-xs font-medium text-stone-500">{t("Proteksi auto-jeda", "Auto-paused guard")}</p>
          <p className="mt-1 font-display text-2xl font-semibold text-stone-700 tabular-nums">
            {loading && !data ? "—" : summary.autoProtectedPaused.toLocaleString("id-ID")}
          </p>
        </div>
      </section>

      <section aria-label={t("Panel Pedia Hub Member", "Member Pedia Hub panel")} className="overflow-hidden rounded-xl border border-stone-200 bg-white">
        <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-5 py-3.5 sm:px-6">
          <Segmented
            label={t("Mode tampilan", "View mode")}
            value={tab}
            onChange={setTab}
            options={[
              { value: "recommended", label: t("Rekomendasi AI", "AI Picks") },
              { value: "live", label: t("Monitoring Live", "Live Monitoring") },
              { value: "updates", label: t("Update Layanan", "Service Updates") },
              { value: "tickets", label: t("Tiket Bantuan", "Support Tickets") },
            ]}
          />
          {tab !== "tickets" && (
            <>
              <select
                aria-label={t("Filter platform", "Filter platform")}
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className="min-h-10 rounded-[10px] border border-stone-200 bg-stone-50 pl-3 pr-7 text-[13px] text-stone-900"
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
                  placeholder={t("Cari followers, views, likes…", "Search followers, views, likes…")}
                  className="ml-auto h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500 sm:w-64"
                />
              )}
            </>
          )}
        </div>

        {(tab === "recommended" || tab === "live") && (
          <>
            {tab === "live" && (
              <div className="grid grid-cols-2 gap-3 border-b border-stone-200 bg-stone-50/70 px-5 py-4 sm:grid-cols-4 sm:px-6">
                <div>
                  <p className="text-[11px] font-medium text-stone-500">{t("Selesai 24 jam", "Completed 24h")}</p>
                  <p className="mt-0.5 text-base font-semibold text-stone-900 tabular-nums">
                    {telemetry.completed24h.toLocaleString("id-ID")}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-stone-500">{t("Sedang diproses", "Active queue")}</p>
                  <p className="mt-0.5 text-base font-semibold text-teal-800 tabular-nums">
                    {telemetry.activeQueue.toLocaleString("id-ID")}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-stone-500">{t("Rata-rata selesai (7h)", "Avg finish (7d)")}</p>
                  <p className="mt-0.5 text-base font-semibold text-stone-900 tabular-nums">
                    {telemetry.avgCompletionMinutes7d != null
                      ? `${telemetry.avgCompletionMinutes7d} ${t("menit", "mins")}`
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-stone-500">{t("Tingkat sukses (7h)", "Success rate (7d)")}</p>
                  <p className="mt-0.5 text-base font-semibold text-emerald-700 tabular-nums">
                    {telemetry.successRate7d != null ? `${telemetry.successRate7d}%` : "—"}
                  </p>
                </div>
              </div>
            )}

            {specError && (
              <p role="alert" className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 sm:mx-6">
                {specError}
              </p>
            )}

            {loading && !data ? (
              <div className="px-5 py-12 text-center text-sm text-stone-500" role="status">
                {t("Memuat pemantauan layanan…", "Loading live service metrics…")}
              </div>
            ) : failed ? (
              <div className="px-5 py-12 text-center">
                <p className="text-sm font-medium text-stone-900">{t("Gagal memuat data Pedia Hub.", "Could not load Pedia Hub.")}</p>
                <button
                  type="button"
                  onClick={() => void loadMonitor()}
                  className="mt-3 inline-flex min-h-9 cursor-pointer items-center rounded-md border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-100"
                >
                  {t("Coba lagi", "Try again")}
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <p className="text-sm font-medium text-stone-900">{t("Tidak ada layanan yang cocok.", "No matching services.")}</p>
                <p className="mt-1 text-xs text-stone-500">{t("Ubah filter platform atau kata kunci pencarian.", "Try changing the platform filter or search keyword.")}</p>
              </div>
            ) : (
              <div className="divide-y divide-stone-200">
                {items.map((item) => {
                  const badge = healthBadgeMeta(item.health, t);
                  const liveSpec = specsByTier[item.tierId];
                  return (
                    <article
                      key={`${tab}-${item.tierId}`}
                      className="space-y-3 px-5 py-4 transition hover:bg-stone-50 sm:px-6"
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={badge.tone} dot>
                              {badge.label}
                            </Badge>
                            <span className="text-xs font-semibold text-teal-800">
                              {item.platformLabel} · {item.metric}
                            </span>
                            {item.isRecommended && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                <Sparkles size={10} aria-hidden />
                                {t("Pilihan AI", "AI Pick")}
                              </span>
                            )}
                            {item.refillDays > 0 && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                                <ShieldCheck size={10} aria-hidden />
                                Refill {item.refillDays}d
                              </span>
                            )}
                          </div>
                          <h3 className="text-sm font-semibold text-stone-900">{item.serviceName}</h3>
                          <p className="text-xs text-stone-500">
                            {t("Min–Maks", "Min–Max")}: {item.minQty.toLocaleString("id-ID")}–{item.maxQty.toLocaleString("id-ID")}
                            {item.avgTime ? ` · Avg ${item.avgTime}` : ""}
                            {item.successRate != null ? ` · ${t("Sukses", "Success")} ${Math.round(item.successRate)}%` : ""}
                            {item.aiScore != null ? ` · AI ${item.aiScore}/100` : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:flex-col sm:items-end sm:gap-1.5">
                          <p className="cx-num text-sm font-bold text-stone-900">
                            {formatRp(item.pricePer1k, locale)} <span className="text-[11px] font-normal text-stone-500">/ 1.000</span>
                          </p>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={specBusyId === item.tierId}
                              onClick={() => void inspectLiveSpec(item.tierId)}
                              className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700 transition hover:bg-stone-100 disabled:opacity-50"
                            >
                              <Eye size={13} aria-hidden />
                              {specBusyId === item.tierId
                                ? t("Memuat…", "Loading…")
                                : liveSpec
                                  ? t("Tutup spek", "Hide spec")
                                  : t("Cek Spek Live", "Live Spec")}
                            </button>
                            <Link
                              href={item.orderUrl}
                              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                            >
                              {t("Pesan", "Order")}
                              <ArrowRight size={13} aria-hidden />
                            </Link>
                          </div>
                        </div>
                      </div>
                      {liveSpec && (
                        <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700">
                          <div className="flex flex-wrap gap-3 font-medium text-stone-900">
                            {liveSpec.startTime && <span>Start: {liveSpec.startTime}</span>}
                            {liveSpec.speed && <span>Speed: {liveSpec.speed}</span>}
                            {liveSpec.quality && <span>Quality: {liveSpec.quality}</span>}
                            {liveSpec.refillText && <span>Refill: {liveSpec.refillText}</span>}
                          </div>
                          {liveSpec.description && (
                            <p className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed text-stone-600">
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
              <div className="border-t border-stone-200 bg-amber-50/40 p-5 sm:p-6">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-900">
                  <PauseCircle size={14} aria-hidden />
                  {t("Layanan Dijeda Proteksi Kualitas Otomatis", "Services Auto-Paused by Quality Guard")} ({pausedList.length})
                </h3>
                <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {pausedList.map((ps) => (
                    <li key={ps.tierId} className="rounded-lg border border-amber-200/80 bg-white px-3 py-2 text-xs">
                      <p className="font-semibold text-stone-900">{ps.serviceName}</p>
                      <p className="mt-0.5 text-[11px] text-amber-800">
                        {ps.platformLabel} · {ps.reasonLabel}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {tab === "updates" && (
          <div className="divide-y divide-stone-200">
            {loading && !data ? (
              <div className="px-5 py-12 text-center text-sm text-stone-500" role="status">
                {t("Memuat pembaruan layanan…", "Loading service updates…")}
              </div>
            ) : updates.length === 0 ? (
              <div className="px-5 py-12 text-center text-xs text-stone-500">
                {t("Belum ada log perubahan layanan terbaru.", "No recent service changes recorded yet.")}
              </div>
            ) : (
              updates.map((upd, idx) => {
                const badge = updateBadgeMeta(upd.changeType, t);
                return (
                  <div key={`${upd.id}-${idx}`} className="flex flex-col justify-between gap-2 px-5 py-4 sm:flex-row sm:items-center sm:px-6">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={badge.tone} dot>
                          {badge.label}
                        </Badge>
                        <span className="text-xs font-semibold text-teal-800">{upd.platformLabel}</span>
                        {upd.createdAt && (
                          <span className="text-[11px] text-stone-500">
                            {formatWibDateTime(upd.createdAt) ?? upd.createdAt}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-stone-900">{upd.serviceName}</p>
                      {upd.detailNote && <p className="text-xs text-stone-600">{upd.detailNote}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {upd.oldPricePer1k != null && upd.newPricePer1k != null ? (
                        <div className="text-right text-xs">
                          <span className="text-stone-400 line-through">{formatRp(upd.oldPricePer1k, locale)}</span>{" "}
                          <span className="inline-flex items-center gap-0.5 font-bold text-stone-900">
                            {upd.changeType === "price_down" ? <ArrowDownRight size={12} /> : <ArrowUpRight size={12} />}
                            {formatRp(upd.newPricePer1k, locale)}
                          </span>
                        </div>
                      ) : upd.newPricePer1k != null ? (
                        <span className="text-xs font-bold text-stone-900">{formatRp(upd.newPricePer1k, locale)} / 1.000</span>
                      ) : null}
                      {upd.changeType !== "service_disabled" && (
                        <Link
                          href={upd.orderUrl}
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-stone-200 px-3 text-xs font-medium text-stone-800 hover:bg-stone-100"
                        >
                          {t("Buka", "Open")}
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
          <div className="divide-y divide-stone-200">
            <form onSubmit={(e) => void handleTicketSubmit(e)} className="space-y-4 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
                  <MessageSquarePlus size={16} aria-hidden />
                  {t("Ajukan Tiket Bantuan Pedia Otomatis", "Submit Automated Pedia Support Ticket")}
                </h2>
                <p className="mt-1 text-xs text-stone-600">
                  {t(
                    "Permintaan Refill atau Cancel diproses otomatis terlebih dahulu; kendala lainnya langsung diteruskan ke sistem layanan & tim AXVARA.",
                    "Refill and Cancel requests execute automatically when eligible; other issues route seamlessly to support.",
                  )}
                </p>
              </div>

              {isSuspended && (
                <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {t("Akun ditangguhkan sementara: pembuatan tiket baru dinonaktifkan.", "Account suspended: opening new tickets is disabled.")}
                </p>
              )}

              {ticketNotice && (
                <p
                  role={ticketNotice.kind === "err" ? "alert" : "status"}
                  className={
                    ticketNotice.kind === "err"
                      ? "rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                      : "rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
                  }
                >
                  {ticketNotice.text}
                </p>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs font-medium text-stone-700">
                  <span>{t("Kategori", "Category")}</span>
                  <select
                    value={ticketCat}
                    onChange={(e) => setTicketCat(e.target.value as PediaTicketCategory)}
                    disabled={ticketBusy || isSuspended}
                    className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900"
                  >
                    <option value="refill">{t("Refill / Isi Ulang", "Refill")}</option>
                    <option value="cancel">{t("Pembatalan Pesanan", "Cancel Order")}</option>
                    <option value="speed_up">{t("Percepatan Proses", "Speed Up")}</option>
                    <option value="other">{t("Pertanyaan Lainnya", "Other")}</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs font-medium text-stone-700">
                  <span>
                    {t("Kode Pesanan Pedia", "Pedia Order Code")}
                    {ticketCat !== "other" ? " *" : t(" (opsional)", " (optional)")}
                  </span>
                  <input
                    type="text"
                    value={ticketOrderCode}
                    onChange={(e) => setTicketOrderCode(e.target.value.toUpperCase())}
                    required={ticketCat !== "other"}
                    disabled={ticketBusy || isSuspended}
                    placeholder="AXP-20261206-XXXXXXXX"
                    className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-400"
                  />
                </label>

                <label className="space-y-1 text-xs font-medium text-stone-700">
                  <span>{t("Subjek (opsional)", "Subject (optional)")}</span>
                  <input
                    type="text"
                    value={ticketSubject}
                    onChange={(e) => setTicketSubject(e.target.value)}
                    maxLength={140}
                    disabled={ticketBusy || isSuspended}
                    placeholder={t("Ringkasan singkat kendala", "Short summary")}
                    className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-400"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs font-medium text-stone-700">
                <span>{t("Pesan Kendala *", "Message *")}</span>
                <textarea
                  value={ticketMessage}
                  onChange={(e) => setTicketMessage(e.target.value)}
                  required
                  minLength={8}
                  maxLength={1500}
                  rows={3}
                  disabled={ticketBusy || isSuspended}
                  placeholder={t(
                    "Jelaskan kendala pesanan Anda secara singkat (minimal 8 karakter)…",
                    "Describe your order issue clearly (minimum 8 characters)…",
                  )}
                  className="w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 py-2 text-[13px] text-stone-900 placeholder:text-stone-400"
                />
              </label>

              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-stone-500">
                  {t("Maksimal 5 tiket aktif bersamaan per akun.", "Up to 5 concurrent active tickets per account.")}
                </p>
                <button
                  type="submit"
                  disabled={ticketBusy || isSuspended}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] bg-stone-900 px-4 text-[13px] font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CheckCircle2 size={14} aria-hidden />
                  {ticketBusy ? t("Mengirim…", "Submitting…") : t("Kirim Tiket", "Submit Ticket")}
                </button>
              </div>
            </form>

            <div className="p-5 sm:p-6">
              <h3 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-stone-900">
                <Activity size={15} aria-hidden />
                {t("Riwayat Tiket Anda", "Your Support Tickets")}
              </h3>
              {ticketsLoading && tickets.length === 0 ? (
                <p className="py-6 text-center text-xs text-stone-500" role="status">
                  {t("Memuat daftar tiket…", "Loading tickets…")}
                </p>
              ) : tickets.length === 0 ? (
                <p className="py-6 text-center text-xs text-stone-500">
                  {t("Belum ada tiket bantuan yang dibuat.", "No support tickets yet.")}
                </p>
              ) : (
                <div className="space-y-3">
                  {tickets.map((tk) => {
                    const badge = ticketStatusMeta(tk.status, t);
                    return (
                      <div key={tk.ticketCode} className="space-y-2 rounded-xl border border-stone-200 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-stone-900">{tk.ticketCode}</span>
                            <Badge tone={badge.tone} dot>
                              {badge.label}
                            </Badge>
                            <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                              {ticketCategoryLabel(tk.category, t)}
                            </span>
                            {tk.orderCode && (
                              <span className="font-mono text-[11px] text-teal-800">{tk.orderCode}</span>
                            )}
                          </div>
                          <span className="text-[11px] text-stone-500">
                            {formatWibDateTime(tk.createdAt) ?? tk.createdAt}
                          </span>
                        </div>
                        <p className="font-semibold text-stone-900">{tk.subject}</p>
                        <p className="whitespace-pre-wrap text-stone-600">{tk.message}</p>
                        {tk.adminReply && (
                          <div className="rounded-lg border border-teal-200 bg-teal-50/60 p-3 text-stone-800">
                            <p className="flex items-center gap-1 text-[11px] font-semibold text-teal-900">
                              <BellRing size={12} aria-hidden />
                              {t("Respon Sistem / Tim AXVARA", "AXVARA System / Team Response")}
                              {tk.repliedAt ? ` · ${formatWibDateTime(tk.repliedAt) ?? tk.repliedAt}` : ""}
                            </p>
                            <p className="mt-1 whitespace-pre-wrap">{tk.adminReply}</p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
