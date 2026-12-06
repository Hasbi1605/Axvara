"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, KeyRound, MessageSquarePlus, RefreshCw, ShieldCheck, Sparkles, Terminal, Trash2 } from "lucide-react";
import { useConsolePreferences } from "@/components/console/ConsolePreferences";
import { Badge, Segmented, type BadgeTone } from "@/components/console/ui";
import { useConsoleProfile } from "@/components/console/useConsoleProfile";
import { formatRp, formatWibDateTime } from "@/lib/console/orders";
import type { MemberPediaMonitorItem, MemberPediaMonitorResponse } from "@/lib/buyer-account/routes/pedia-monitor";
import type { BuyerMcpTokenItem } from "@/lib/pedia/member-mcp";
import type { MemberPediaTicketItem, PediaTicketCategory } from "@/lib/pedia/tickets";

type HubTab = "recommended" | "recent" | "tickets" | "mcp";

const MCP_TOOLS_SUMMARY = [
  { name: "pedia_service_monitor", descId: "Pantau katalog & metrik kesehatan 7 hari + harga real-time.", descEn: "Monitor catalog, 7-day health metrics & live prices." },
  { name: "pedia_ai_recommendations", descId: "Ambil daftar layanan terbaik berdasarkan skor AI & rilis terbaru.", descEn: "Fetch AI-ranked services and newly released items." },
  { name: "pedia_list_my_orders", descId: "Lihat pesanan Pedia aktif, progres, serta status refill/cancel.", descEn: "List owned Pedia orders, progress & refill/cancel status." },
  { name: "pedia_refill_order", descId: "Ajukan refill 1-klik untuk pesanan bergaransi.", descEn: "Trigger 1-click refill for eligible guaranteed orders." },
  { name: "pedia_cancel_order", descId: "Batalkan pesanan antrean/dukungan cancel & auto-refund saldo.", descEn: "Cancel eligible orders and auto-refund to Shopping Balance." },
  { name: "pedia_create_ticket", descId: "Kirim tiket bantuan refill, pembatalan, percepatan, atau lainnya.", descEn: "Create support tickets for refill, cancel, speed up or general help." },
  { name: "pedia_list_tickets", descId: "Pantau status dan balasan admin untuk seluruh tiket Anda.", descEn: "View status and replies for your support tickets." },
  { name: "member_wallet_summary", descId: "Cek Saldo Belanja, Saldo Affiliate, dan riwayat mutasi.", descEn: "Read Shopping/Affiliate balances and ledger history." },
] as const;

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

  const [tickets, setTickets] = useState<MemberPediaTicketItem[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketCat, setTicketCat] = useState<PediaTicketCategory>("refill");
  const [ticketOrderCode, setTicketOrderCode] = useState("");
  const [ticketSubject, setTicketSubject] = useState("");
  const [ticketMessage, setTicketMessage] = useState("");
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketNotice, setTicketNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [mcpTokens, setMcpTokens] = useState<BuyerMcpTokenItem[]>([]);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpNotice, setMcpNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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

  const loadMcpTokens = useCallback(async () => {
    setMcpLoading(true);
    try {
      const res = await fetch("/api/account/mcp-tokens", {
        cache: "no-store",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; tokens?: BuyerMcpTokenItem[] } | null;
      if (res.ok && json?.ok && Array.isArray(json.tokens)) {
        setMcpTokens(json.tokens);
      }
    } finally {
      setMcpLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadMonitor(), query ? 240 : 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, loadMonitor]);

  useEffect(() => {
    if (tab === "tickets") void loadTickets();
    if (tab === "mcp") void loadMcpTokens();
  }, [tab, loadTickets, loadMcpTokens]);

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

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    if (mcpBusy || isSuspended) return;
    setMcpBusy(true);
    setMcpNotice(null);
    setCreatedRawToken(null);
    try {
      const res = await fetch("/api/account/mcp-tokens", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "create", name: mcpName.trim() }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; rawToken?: string; message?: string; error?: string } | null;
      if (!res.ok || !json?.ok || !json.rawToken) {
        setMcpNotice({ kind: "err", text: json?.error || t("Gagal membuat token MCP.", "Failed to create MCP token.") });
        return;
      }
      setCreatedRawToken(json.rawToken);
      setMcpName("");
      setMcpNotice({
        kind: "ok",
        text: json.message || t("Token MCP dibuat. Salin sekarang sebelum menutup halaman.", "MCP token created. Copy it now before leaving this page."),
      });
      await loadMcpTokens();
    } catch {
      setMcpNotice({ kind: "err", text: t("Gagal terhubung ke server.", "Failed to connect to server.") });
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleRevokeToken(tokenId: number) {
    if (mcpBusy || isSuspended) return;
    setMcpBusy(true);
    setMcpNotice(null);
    try {
      const res = await fetch(`/api/account/mcp-tokens?id=${encodeURIComponent(String(tokenId))}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setMcpNotice({ kind: "err", text: json?.error || t("Gagal mencabut token.", "Failed to revoke token.") });
        return;
      }
      setMcpNotice({ kind: "ok", text: t("Token MCP dicabut.", "MCP token revoked.") });
      await loadMcpTokens();
    } finally {
      setMcpBusy(false);
    }
  }

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
    } catch {
      /* ignore clipboard denial */
    }
  }

  const items = tab === "recommended" ? data?.recommended ?? [] : data?.recentServices ?? [];
  const summary = data?.summary ?? {
    activeServices: 0,
    healthyServices: 0,
    newServices30d: 0,
    autoProtectedPaused: 0,
  };
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        "axvara-pedia": {
          url: "https://axvara.tech/mcp",
          headers: {
            Authorization: `Bearer ${createdRawToken ?? "YOUR_AXV_MCP_TOKEN"}`,
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-stone-900 sm:text-[30px]">
            {t("Pedia Hub & Rekomendasi AI", "Pedia Hub & AI Picks")}
          </h1>
          <p className="mt-1 text-[13px] text-stone-600">
            {t(
              "Monitoring performa layanan 7 hari real-time, tiket bantuan otomatis, dan Custom MCP khusus member aktif.",
              "Real-time 7-day service health telemetry, automated support tickets, and member-only Custom MCP.",
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (tab === "tickets") void loadTickets();
            else if (tab === "mcp") void loadMcpTokens();
            else void loadMonitor();
          }}
          disabled={loading || ticketsLoading || mcpLoading}
          className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] border border-stone-200 bg-stone-50 px-3.5 text-[13px] font-medium text-stone-800 transition hover:bg-stone-100 disabled:opacity-60"
        >
          <RefreshCw size={14} className={loading || ticketsLoading || mcpLoading ? "animate-spin" : ""} aria-hidden />
          {t("Segarkan data", "Refresh")}
        </button>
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
              { value: "recommended", label: t("Rekomendasi Terbaik", "Top Recommended") },
              { value: "recent", label: t("Layanan Terbaru", "Newest Services") },
              { value: "tickets", label: t("Tiket Bantuan", "Support Tickets") },
              { value: "mcp", label: t("Custom MCP", "Custom MCP") },
            ]}
          />
          {(tab === "recommended" || tab === "recent") && (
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
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Cari followers, views, likes…", "Search followers, views, likes…")}
                className="ml-auto h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-500 sm:w-64"
              />
            </>
          )}
        </div>

        {(tab === "recommended" || tab === "recent") && (
          <>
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
                  return (
                    <article
                      key={`${tab}-${item.tierId}`}
                      className="flex flex-col justify-between gap-3 px-5 py-4 transition hover:bg-stone-50 sm:flex-row sm:items-center sm:px-6"
                    >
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
                      <div className="flex shrink-0 items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-1.5">
                        <div className="text-left sm:text-right">
                          <p className="cx-num text-sm font-bold text-stone-900">
                            {formatRp(item.pricePer1k, locale)} <span className="text-[11px] font-normal text-stone-500">/ 1.000</span>
                          </p>
                        </div>
                        <Link
                          href={item.orderUrl}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 text-xs font-semibold text-white transition hover:bg-stone-800"
                        >
                          {t("Pesan", "Order")}
                          <ArrowRight size={13} aria-hidden />
                        </Link>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "tickets" && (
          <div className="divide-y divide-stone-200">
            <form onSubmit={(e) => void handleTicketSubmit(e)} className="space-y-4 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
                  <MessageSquarePlus size={16} aria-hidden />
                  {t("Ajukan Tiket Bantuan Pedia", "Submit Pedia Support Ticket")}
                </h2>
                <p className="mt-1 text-xs text-stone-600">
                  {t(
                    "Kendala refill, pembatalan, atau percepatan pesanan Pedia diproses otomatis dan diteruskan ke tim kami.",
                    "Refill, cancellation, or speed-up issues for your Pedia orders are routed automatically to our team.",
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
                  {ticketBusy ? t("Mengirim…", "Submitting…") : t("Kirim Tiket", "Submit Ticket")}
                </button>
              </div>
            </form>

            <div className="p-5 sm:p-6">
              <h3 className="mb-3 text-sm font-semibold text-stone-900">{t("Riwayat Tiket Anda", "Your Support Tickets")}</h3>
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
                            <p className="text-[11px] font-semibold text-teal-900">
                              {t("Balasan Tim AXVARA", "AXVARA Support Reply")}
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

        {tab === "mcp" && (
          <div className="divide-y divide-stone-200">
            <div className="space-y-4 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
                  <Terminal size={16} aria-hidden />
                  {t("AXVARA Custom MCP (Khusus Member Login)", "AXVARA Custom MCP (Members Only)")}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-stone-600">
                  {t(
                    "Hubungkan asisten AI (Claude, Cursor, atau client MCP) ke akun AXVARA Anda untuk memantau kesehatan layanan, rekomendasi AI, cek/refill/cancel pesanan, tiket bantuan, dan ringkasan saldo. Akses ditolak untuk tamu non-login.",
                    "Connect your AI assistant (Claude, Cursor, or any MCP client) to monitor services, check AI picks, refill/cancel orders, open tickets, and view balances. Signed-in active members only.",
                  )}
                </p>
              </div>

              {isSuspended && (
                <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  {t("Akun ditangguhkan sementara: token MCP tidak dapat dibuat atau digunakan.", "Account suspended: MCP tokens cannot be created or used.")}
                </p>
              )}

              {mcpNotice && (
                <p
                  role={mcpNotice.kind === "err" ? "alert" : "status"}
                  className={
                    mcpNotice.kind === "err"
                      ? "rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                      : "rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
                  }
                >
                  {mcpNotice.text}
                </p>
              )}

              {createdRawToken && (
                <div className="space-y-3 rounded-xl border border-teal-300 bg-teal-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-teal-950">
                      {t("Token Baru Anda (Salin sekarang, tidak ditampilkan ulang)", "Your New Token (Copy now, shown once)")}
                    </p>
                    <button
                      type="button"
                      onClick={() => void copyText("raw-token", createdRawToken)}
                      className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-teal-900 px-3 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      {copiedKey === "raw-token" ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                      {copiedKey === "raw-token" ? t("Tersalin", "Copied") : t("Salin Token", "Copy Token")}
                    </button>
                  </div>
                  <code className="block break-all rounded-lg border border-teal-200 bg-white px-3 py-2 font-mono text-xs text-stone-900">
                    {createdRawToken}
                  </code>
                </div>
              )}

              <form onSubmit={(e) => void handleCreateToken(e)} className="flex flex-wrap items-end gap-2">
                <label className="min-w-[220px] flex-1 space-y-1 text-xs font-medium text-stone-700">
                  <span>{t("Nama Token Koneksi (maks 5 aktif)", "Connection Token Name (max 5 active)")}</span>
                  <input
                    type="text"
                    value={mcpName}
                    onChange={(e) => setMcpName(e.target.value)}
                    required
                    minLength={2}
                    maxLength={60}
                    disabled={mcpBusy || isSuspended}
                    placeholder={t("Contoh: Claude Desktop Laptop", "e.g. Claude Desktop Laptop")}
                    className="h-10 w-full rounded-[10px] border border-stone-200 bg-stone-50 px-3 text-[13px] text-stone-900 placeholder:text-stone-400"
                  />
                </label>
                <button
                  type="submit"
                  disabled={mcpBusy || isSuspended}
                  className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-[10px] bg-stone-900 px-4 text-[13px] font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <KeyRound size={14} aria-hidden />
                  {mcpBusy ? t("Membuat…", "Creating…") : t("Buat Token MCP", "Create MCP Token")}
                </button>
              </form>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                  {t("Token Aktif Anda", "Active Tokens")} ({mcpTokens.length}/5)
                </h3>
                {mcpLoading && mcpTokens.length === 0 ? (
                  <p className="py-3 text-xs text-stone-500" role="status">
                    {t("Memuat daftar token…", "Loading tokens…")}
                  </p>
                ) : mcpTokens.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-stone-200 px-4 py-4 text-xs text-stone-500">
                    {t("Belum ada token MCP aktif. Buat satu token di atas untuk mulai menghubungkan client AI.", "No active MCP tokens yet. Create one above to connect your AI client.")}
                  </p>
                ) : (
                  <div className="divide-y divide-stone-200 rounded-xl border border-stone-200">
                    {mcpTokens.map((tk) => (
                      <div key={tk.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                        <div>
                          <p className="font-semibold text-stone-900">{tk.name}</p>
                          <p className="mt-0.5 font-mono text-[11px] text-stone-500">
                            {tk.tokenPrefix}•••• · {t("Dibuat", "Created")} {formatWibDateTime(tk.createdAt) ?? tk.createdAt}
                            {tk.lastUsedAt ? ` · ${t("Dipakai", "Last used")} ${formatWibDateTime(tk.lastUsedAt) ?? tk.lastUsedAt}` : ""}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={mcpBusy || isSuspended}
                          onClick={() => void handleRevokeToken(tk.id)}
                          className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          <Trash2 size={12} aria-hidden />
                          {t("Cabut", "Revoke")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    {t("Konfigurasi MCP Streamable HTTP", "MCP Streamable HTTP Config")}
                  </h3>
                  <button
                    type="button"
                    onClick={() => void copyText("mcp-json", mcpConfigSnippet)}
                    className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2.5 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                  >
                    {copiedKey === "mcp-json" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                    {copiedKey === "mcp-json" ? t("Tersalin", "Copied") : t("Salin JSON", "Copy JSON")}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl border border-stone-200 bg-stone-950 p-3.5 text-[11px] leading-relaxed text-stone-100">
                  <code>{mcpConfigSnippet}</code>
                </pre>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                  {t("Tools Khusus Member Login (8)", "Member-Only Tools (8)")}
                </h3>
                <ul className="space-y-1.5 text-xs">
                  {MCP_TOOLS_SUMMARY.map((tool) => (
                    <li key={tool.name} className="rounded-lg border border-stone-200 bg-stone-50/70 px-3 py-2">
                      <span className="font-mono font-semibold text-stone-900">{tool.name}</span>
                      <p className="mt-0.5 text-[11px] text-stone-600">
                        {locale === "en" ? tool.descEn : tool.descId}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
