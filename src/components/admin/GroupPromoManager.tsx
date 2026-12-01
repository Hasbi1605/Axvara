"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, PauseCircle, PlayCircle, RefreshCw, Save, Trash2, UserPlus } from "lucide-react";
import { Badge, Button, Card, Checkbox, Input, Label, NativeSelect, Skeleton, Switch } from "./ui";
import { formatWibDateTime } from "@/lib/utils";
import { AsyncConfirmDialog } from "@/components/ui/ConfirmDialog";

type Slot = "morning" | "games" | "pedia" | "evening";
type Mode = "forward" | "text" | "en" | "en_text";

interface PromoConfig { enabled: boolean; slots: Record<Slot, boolean>; minGapSec: number; dailyStarsCap?: number }
interface PromoPause { until: string; reason: string; active: boolean }
interface PromoGroup {
  id: number;
  chat_id: string;
  username: string | null;
  title: string;
  mode: Mode;
  enabled: number | boolean;
  notes: string | null;
  last_sent_at: string | null;
  last_status: string | null;
  last_error: string | null;
  consecutive_failures: number;
  deleted_count: number;
  disabled_reason: string | null;
  auto_switched_at: string | null;
  paid_stars?: number;
  cta_channel?: number | boolean;
  custom_emoji?: number | boolean;
  sent_total?: number;
  failed_total?: number;
}
interface PromoDelivery {
  id: number;
  slot: string;
  group_id: number;
  group_title: string | null;
  variant: string;
  status: string;
  error: string | null;
  updated_at: string | null;
  sent_at: string | null;
}
interface PromoState {
  config: PromoConfig;
  pause: PromoPause | null;
  businessDate: string;
  starsSpentToday: number;
  groups: PromoGroup[];
  today: Record<string, Record<string, number>>;
  recent: PromoDelivery[];
}

const SLOTS: { key: Slot; label: string }[] = [
  { key: "morning", label: "Ready Pagi 09.00" },
  { key: "games", label: "Promo Games 13.00" },
  { key: "pedia", label: "Promo Pedia 15.00" },
  { key: "evening", label: "Ready Sore 17.00" },
];
const SLOT_LABEL: Record<string, string> = Object.fromEntries(SLOTS.map((s) => [s.key, s.label]));
const MODES: { value: Mode; label: string }[] = [
  { value: "forward", label: "Forward channel" },
  { value: "text", label: "Teks ID (tanpa foto/link)" },
  { value: "en", label: "EN/USD + link" },
  { value: "en_text", label: "EN/USD teks" },
];
const MODE_LABEL: Record<string, string> = Object.fromEntries(MODES.map((m) => [m.value, m.label]));
const PAUSE_HOURS = [1, 6, 24, 72];
const COUNT_COLUMNS: { label: string; statuses: string[] }[] = [
  { label: "Terkirim", statuses: ["sent"] },
  { label: "Antre", statuses: ["pending", "sending"] },
  { label: "Gagal", statuses: ["failed"] },
  { label: "Dihapus grup", statuses: ["deleted"] },
  { label: "Dilewati", statuses: ["skipped"] },
  { label: "Tidak pasti", statuses: ["unknown"] },
];
const STATUS_LABEL: Record<string, string> = {
  sent: "Terkirim", pending: "Antre", sending: "Mengirim", failed: "Gagal",
  deleted: "Dihapus grup", skipped: "Dilewati", unknown: "Tidak pasti", switched: "Mode dialihkan",
};
const STATUS_VARIANT: Record<string, "success" | "warning" | "destructive" | "secondary"> = {
  sent: "success", pending: "warning", sending: "warning", failed: "destructive",
  deleted: "destructive", skipped: "secondary", unknown: "warning", switched: "warning",
};

type Filter = "all" | "active" | "inactive" | "problem";
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "Semua" }, { key: "active", label: "Aktif" },
  { key: "inactive", label: "Nonaktif" }, { key: "problem", label: "Bermasalah" },
];

const isCtaChannel = (g: PromoGroup) => g.cta_channel === undefined || g.cta_channel === true || Number(g.cta_channel) === 1;
const isCustomEmoji = (g: PromoGroup) => g.custom_emoji === undefined || g.custom_emoji === true || Number(g.custom_emoji) === 1;
const isEnabled = (g: PromoGroup) => g.enabled === true || Number(g.enabled) === 1;
const isProblem = (g: PromoGroup) =>
  Boolean(g.disabled_reason) || g.last_status === "failed" || g.last_status === "unknown" ||
  Number(g.consecutive_failures) > 0 || Number(g.deleted_count) > 0;

function relativeWib(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "Belum pernah";
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return "—";
  const diff = Math.max(0, Math.round((now - ts) / 1000));
  const abs = formatWibDateTime(value) ?? value;
  if (diff < 60) return `baru saja (${abs} WIB)`;
  if (diff < 3600) return `${Math.floor(diff / 60)} mnt lalu (${abs} WIB)`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu (${abs} WIB)`;
  return `${Math.floor(diff / 86400)} hari lalu (${abs} WIB)`;
}

function normalizeState(data: unknown): PromoState | null {
  const d = data as Partial<PromoState> | null;
  if (!d || typeof d !== "object" || !d.config || !Array.isArray(d.groups)) return null;
  return {
    config: d.config,
    pause: d.pause ?? null,
    businessDate: d.businessDate ?? "",
    starsSpentToday: Number(d.starsSpentToday) || 0,
    groups: d.groups,
    today: d.today ?? {},
    recent: Array.isArray(d.recent) ? d.recent : [],
  };
}

export default function GroupPromoManager() {
  const [state, setState] = useState<PromoState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: "success" | "error"; text: string; key: string } | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [slots, setSlots] = useState<Record<Slot, boolean>>({ morning: true, games: true, pedia: true, evening: true });
  const [minGap, setMinGap] = useState("60");
  const [starsCap, setStarsCap] = useState("8");
  const [starDrafts, setStarDrafts] = useState<Record<number, string>>({});
  const [pauseHours, setPauseHours] = useState("6");

  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [removeTarget, setRemoveTarget] = useState<PromoGroup | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});

  const [addTarget, setAddTarget] = useState("");
  const [addMode, setAddMode] = useState<Mode>("forward");
  const [addError, setAddError] = useState<string | null>(null);

  const applyState = useCallback((next: PromoState) => {
    setState(next);
    setEnabled(next.config.enabled);
    setSlots({ ...next.config.slots });
    setMinGap(String(next.config.minGapSec));
    setStarsCap(String(next.config.dailyStarsCap ?? 8));
    setNoteDrafts({});
    setStarDrafts({});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetch("/api/admin/telegram/group-promo", { cache: "no-store" });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Share promo grup gagal dimuat.");
      const next = normalizeState(data);
      if (!next) throw new Error("Respons share promo grup tidak valid.");
      applyState(next);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : "Share promo grup gagal dimuat.");
    } finally {
      setLoading(false);
    }
  }, [applyState]);
  useEffect(() => { void load(); }, [load]);

  /** Kirim satu mutasi; sukses = muat ulang dari server. Mengembalikan true bila berhasil. */
  const mutate = async (key: string, body: Record<string, unknown>, successText: string): Promise<boolean> => {
    if (pending) return false;
    setPending(key);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/telegram/group-promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!response.ok || data.ok === false) throw new Error(data.error || "Perubahan gagal disimpan.");
      setNotice({ type: "success", text: successText, key });
      const fresh = normalizeState(data);
      if (fresh) applyState(fresh);
      else await load();
      return true;
    } catch (cause) {
      setNotice({ type: "error", text: cause instanceof Error ? cause.message : "Perubahan gagal disimpan.", key });
      return false;
    } finally {
      setPending(null);
    }
  };

  const busy = pending !== null;
  const gapNumber = Number(minGap);
  const gapValid = Number.isInteger(gapNumber) && gapNumber >= 30 && gapNumber <= 600;

  const capNumber = Number(starsCap);
  const capValid = starsCap.trim() !== "" && Number.isInteger(capNumber) && capNumber >= 0 && capNumber <= 100;

  const commitStars = (g: PromoGroup) => {
    const draft = starDrafts[g.id];
    if (draft === undefined) return;
    const n = Number(draft);
    if (draft.trim() === "" || !Number.isInteger(n) || n < 0 || n > 10 || n === Number(g.paid_stars ?? 0)) {
      setStarDrafts((prev) => { const { [g.id]: _drop, ...rest } = prev; return rest; });
      return;
    }
    void mutate(`stars-${g.id}`, { action: "update_group", id: g.id, paid_stars: n }, `Stars/pesan ${g.title} disimpan.`);
  };

  const saveConfig = () =>
    void mutate("config", { action: "save_config", enabled, slots, minGapSec: gapNumber, dailyStarsCap: capNumber }, "Pengaturan share promo disimpan.");

  const submitAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    const target = addTarget.trim();
    if (!target) { setAddError("Isi @username atau chat id grup."); return; }
    setAddError(null);
    const isChatId = /^-\d+$/.test(target);
    const ok = await mutate("add", {
      action: "add_group",
      ...(isChatId ? { chat_id: target } : { username: target }),
      mode: addMode,
    }, "Grup ditambahkan.");
    if (ok) setAddTarget("");
  };

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (state?.groups ?? []).filter((g) => {
      if (filter === "active" && !isEnabled(g)) return false;
      if (filter === "inactive" && isEnabled(g)) return false;
      if (filter === "problem" && !isProblem(g)) return false;
      if (!q) return true;
      return `${g.title} ${g.username ?? ""}`.toLowerCase().includes(q);
    });
  }, [state, filter, query]);

  const pauseActive = Boolean(state?.pause?.active);
  const statusBadge = !state ? null : pauseActive
    ? <Badge variant="warning">Dijeda sampai {formatWibDateTime(state.pause!.until) ?? state.pause!.until} WIB</Badge>
    : state.config.enabled ? <Badge variant="success">Aktif</Badge> : <Badge variant="secondary">Nonaktif</Badge>;

  return (
    <Card className="p-4 sm:p-6" aria-label="Share Promo ke Grup Telegram">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold text-admin-fg">Share Promo ke Grup Telegram</h3>
          <p className="mt-1 text-xs leading-5 text-admin-muted">
            Userbot akun owner membagikan promo channel ke grup terdaftar pada slot harian.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {statusBadge}
          <Button variant="outline" size="sm" disabled={loading || busy} onClick={() => void load()}>
            <RefreshCw aria-hidden="true" /> Muat ulang grup
          </Button>
        </div>
      </div>

      {loading ? (
        <div role="status" className="mt-4 space-y-3">
          <Skeleton className="h-28 w-full" /><Skeleton className="h-40 w-full" />
          <span className="sr-only">Memuat share promo grup…</span>
        </div>
      ) : loadError || !state ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-admin-danger/25 bg-admin-danger/10 p-4 text-sm text-admin-danger">
          <p>{loadError || "Share promo grup gagal dimuat."}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>Coba lagi</Button>
        </div>
      ) : (
        <>
          {notice && !(notice.type === "error" && notice.key === "add") && (
            <p role={notice.type === "error" ? "alert" : "status"}
              className={`mt-4 rounded-md border p-3 text-xs ${notice.type === "error" ? "border-admin-danger/25 bg-admin-danger/10 text-admin-danger" : "border-admin-success/25 bg-admin-success/10 text-admin-success"}`}>
              {notice.text}
            </p>
          )}

          {/* Pengaturan + jeda */}
          <div className="mt-4 rounded-md border border-admin-border p-3">
            {pauseActive && (
              <p className="mb-3 text-xs text-admin-warning">
                Dijeda sampai {formatWibDateTime(state.pause!.until) ?? state.pause!.until} WIB · alasan: {state.pause!.reason}
              </p>
            )}
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm font-medium text-admin-fg">Share promo ke grup aktif</p>
              <Switch aria-label="Share promo ke grup aktif" checked={enabled} disabled={busy} onCheckedChange={setEnabled} />
            </div>
            <fieldset className="mt-3" disabled={busy}>
              <legend className="text-xs font-medium text-admin-muted">Slot harian (WIB)</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {SLOTS.map((slot) => (
                  <label key={slot.key} className="flex items-center gap-2 rounded-md bg-admin-subtle px-2.5 py-2 text-sm text-admin-fg">
                    <Checkbox aria-label={slot.label} checked={slots[slot.key]}
                      onCheckedChange={(checked) => setSlots((prev) => ({ ...prev, [slot.key]: checked === true }))} />
                    {slot.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <Label className="grid gap-2">
                Jeda antar grup (detik, 30–600)
                <Input type="number" min={30} max={600} step={1} inputMode="numeric" className="w-40" value={minGap}
                  disabled={busy} onChange={(e) => setMinGap(e.target.value)} />
              </Label>
              <Label className="grid gap-2">
                Batas Stars harian (0–100)
                <Input type="number" min={0} max={100} step={1} inputMode="numeric" className="w-40" value={starsCap}
                  disabled={busy} onChange={(e) => setStarsCap(e.target.value)} />
              </Label>
              <Button size="sm" disabled={busy || !gapValid || !capValid} onClick={saveConfig}>
                {pending === "config" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />} Simpan
              </Button>
            </div>
            {!gapValid && <p role="alert" className="mt-2 text-xs text-admin-danger">Jeda harus bilangan bulat 30–600 detik.</p>}
            {!capValid && <p role="alert" className="mt-2 text-xs text-admin-danger">Batas Stars harus bilangan bulat 0–100.</p>}
            <p className="mt-2 text-xs text-admin-muted" data-testid="stars-today">
              Stars hari ini: {state.starsSpentToday} / {state.config.dailyStarsCap ?? 8}
            </p>
            <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-admin-border pt-3">
              <Label className="grid gap-2">
                Durasi jeda darurat
                <NativeSelect className="w-32" value={pauseHours} disabled={busy} onChange={(e) => setPauseHours(e.target.value)}>
                  {PAUSE_HOURS.map((h) => <option key={h} value={h}>{h} jam</option>)}
                </NativeSelect>
              </Label>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => void mutate("pause", { action: "pause", hours: Number(pauseHours) }, `Share promo dijeda ${pauseHours} jam.`)}>
                {pending === "pause" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <PauseCircle aria-hidden="true" />} Jeda
              </Button>
              <Button variant="outline" size="sm" disabled={busy || !pauseActive}
                onClick={() => void mutate("resume", { action: "resume" }, "Share promo dilanjutkan.")}>
                {pending === "resume" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <PlayCircle aria-hidden="true" />} Lanjutkan
              </Button>
            </div>
          </div>

          {/* Ringkasan hari ini */}
          <div className="mt-4">
            <h4 className="text-sm font-medium text-admin-fg">Ringkasan hari ini{state.businessDate ? ` (${state.businessDate})` : ""}</h4>
            <div className="mt-2 divide-y divide-admin-border rounded-md border border-admin-border">
              {SLOTS.map((slot) => {
                const counts = state.today[slot.key] ?? {};
                return (
                  <div key={slot.key} className="grid gap-2 p-3 sm:grid-cols-[10rem_1fr]" data-testid={`today-${slot.key}`}>
                    <p className="text-sm font-medium text-admin-fg">{slot.label}</p>
                    <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-admin-muted">
                      {COUNT_COLUMNS.map((col) => (
                        <div key={col.label} className="flex gap-1">
                          <dt>{col.label}:</dt>
                          <dd className="font-medium text-admin-fg">{col.statuses.reduce((n, s) => n + (Number(counts[s]) || 0), 0)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Daftar grup */}
          <div className="mt-4">
            <h4 className="text-sm font-medium text-admin-fg">Grup ({state.groups.length})</h4>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter grup">
                {FILTERS.map((f) => (
                  <Button key={f.key} size="sm" type="button" variant={filter === f.key ? "default" : "outline"}
                    aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</Button>
                ))}
              </div>
              <Label className="grid min-w-40 flex-1 gap-1 sm:max-w-xs">
                <span className="sr-only">Cari grup</span>
                <Input type="search" placeholder="Cari nama grup…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </Label>
            </div>

            {state.groups.length === 0 ? (
              <p className="mt-3 rounded-md border border-dashed border-admin-border p-4 text-sm text-admin-muted">Belum ada grup terdaftar. Tambahkan di bawah.</p>
            ) : visibleGroups.length === 0 ? (
              <p className="mt-3 rounded-md border border-dashed border-admin-border p-4 text-sm text-admin-muted">Tidak ada grup yang cocok dengan filter.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {visibleGroups.map((g) => (
                  <li key={g.id} className="grid gap-3 rounded-md border border-admin-border p-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.3fr)_12rem_auto_minmax(0,1.5fr)_auto]" data-testid={`group-${g.id}`}>
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-admin-fg">{g.title}</p>
                      {g.username ? (
                        <a className="inline-flex items-center gap-1 text-xs text-admin-info underline underline-offset-4" href={`https://t.me/${g.username}`} target="_blank" rel="noreferrer">
                          @{g.username} <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      ) : <p className="font-mono text-xs text-admin-muted">{g.chat_id}</p>}
                      <div className="mt-1 flex flex-wrap gap-1">
                        {Number(g.paid_stars) > 0 && <Badge variant="warning">⭐ {g.paid_stars}/pesan</Badge>}
                        {g.disabled_reason && <Badge variant="destructive">Nonaktif: {g.disabled_reason}</Badge>}
                        {g.auto_switched_at && <Badge variant="warning">Mode dialihkan otomatis</Badge>}
                        {Number(g.deleted_count) > 0 && <Badge variant="warning">Dihapus {g.deleted_count} kali</Badge>}
                      </div>
                    </div>
                    <Label className="grid gap-1 text-xs">
                      Mode
                      <NativeSelect value={g.mode} disabled={busy} aria-label={`Mode untuk ${g.title}`}
                        onChange={(e) => void mutate(`mode-${g.id}`, { action: "update_group", id: g.id, mode: e.target.value }, `Mode ${g.title} diubah.`)}>
                        {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </NativeSelect>
                    </Label>
                    <div className="grid gap-2">
                    <Label className="grid gap-1 text-xs">
                      Bayar Stars/pesan
                      <Input type="number" min={0} max={10} step={1} inputMode="numeric" className="w-24" disabled={busy}
                        value={starDrafts[g.id] ?? String(g.paid_stars ?? 0)}
                        onChange={(e) => setStarDrafts((prev) => ({ ...prev, [g.id]: e.target.value }))}
                        onBlur={() => commitStars(g)}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitStars(g); } }} />
                    </Label>
                    <div className="grid gap-1">
                      <div className="flex items-center gap-2">
                        <Switch aria-label={`Sebut channel di versi teks untuk ${g.title}`} checked={isCtaChannel(g)} disabled={busy}
                          onCheckedChange={(checked) => void mutate(`cta-${g.id}`, { action: "update_group", id: g.id, cta_channel: checked }, `Sebut channel ${g.title} ${checked ? "dinyalakan" : "dimatikan"}.`)} />
                        <span className="text-xs text-admin-muted">Sebut channel di versi teks</span>
                      </div>
                      <span className="text-xs text-admin-muted">Matikan bila bot grup menghapus teks yang mempromosikan channel (mode teks saja).</span>
                      <div className="flex items-center gap-2">
                        <Switch aria-label={`Emoji animasi di versi teks untuk ${g.title}`} checked={isCustomEmoji(g)} disabled={busy}
                          onCheckedChange={(checked) => void mutate(`emoji-${g.id}`, { action: "update_group", id: g.id, custom_emoji: checked }, `Emoji animasi ${g.title} ${checked ? "dinyalakan" : "dimatikan"}.`)} />
                        <span className="text-xs text-admin-muted">Emoji animasi di versi teks</span>
                      </div>
                      <span className="text-xs text-admin-muted">Matikan bila bot grup menghapus pesan ber-custom emoji (mode teks saja).</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch aria-label={`Aktifkan ${g.title}`} checked={isEnabled(g)} disabled={busy}
                        onCheckedChange={(checked) => void mutate(`enabled-${g.id}`, { action: "update_group", id: g.id, enabled: checked }, `${g.title} ${checked ? "diaktifkan" : "dinonaktifkan"}.`)} />
                      <span className="text-xs text-admin-muted">{isEnabled(g) ? "Aktif" : "Nonaktif"}</span>
                    </div>
                    </div>
                    <div className="min-w-0 space-y-1 text-xs text-admin-muted">
                      <p>Terakhir kirim: {relativeWib(g.last_sent_at)}</p>
                      <p>
                        Status:{" "}
                        {g.last_status ? <Badge variant={STATUS_VARIANT[g.last_status] ?? "secondary"}>{STATUS_LABEL[g.last_status] ?? g.last_status}</Badge> : "—"}
                      </p>
                      {g.last_error && <p className="break-words text-admin-danger">{g.last_error}</p>}
                      <Label className="grid gap-1 text-xs">
                        Catatan
                        <Input value={noteDrafts[g.id] ?? g.notes ?? ""} maxLength={200} disabled={busy}
                          onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [g.id]: e.target.value }))}
                          onBlur={() => {
                            const draft = noteDrafts[g.id];
                            if (draft === undefined || draft === (g.notes ?? "")) return;
                            void mutate(`notes-${g.id}`, { action: "update_group", id: g.id, notes: draft }, "Catatan disimpan.");
                          }} />
                      </Label>
                    </div>
                    <div className="flex items-start">
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => setRemoveTarget(g)} aria-label={`Hapus ${g.title}`}>
                        <Trash2 aria-hidden="true" /> Hapus
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Tambah grup */}
          <form className="mt-4 rounded-md border border-admin-border bg-admin-subtle p-3" onSubmit={(e) => void submitAdd(e)}>
            <h4 className="text-sm font-medium text-admin-fg">Tambah grup</h4>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <Label className="grid min-w-48 flex-1 gap-2">
                @username atau chat id (-100…)
                <Input value={addTarget} maxLength={120} placeholder="@grupku atau -1001234567890" disabled={busy}
                  onChange={(e) => setAddTarget(e.target.value)} />
              </Label>
              <Label className="grid gap-2">
                Mode awal
                <NativeSelect value={addMode} disabled={busy} onChange={(e) => setAddMode(e.target.value as Mode)}>
                  {MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </NativeSelect>
              </Label>
              <Button size="sm" type="submit" disabled={busy}>
                {pending === "add" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />} Tambah grup
              </Button>
            </div>
            {addError && <p role="alert" className="mt-2 text-xs text-admin-danger">{addError}</p>}
            {notice?.type === "error" && notice.key === "add" && <p role="alert" className="mt-2 text-xs text-admin-danger">{notice.text}</p>}
          </form>

          {/* Pengiriman terbaru */}
          <div className="mt-4">
            <h4 className="text-sm font-medium text-admin-fg">Pengiriman terbaru (maks 50)</h4>
            {state.recent.length === 0 ? (
              <p className="mt-2 rounded-md border border-dashed border-admin-border p-4 text-sm text-admin-muted">Belum ada pengiriman.</p>
            ) : (
              <ul className="mt-2 divide-y divide-admin-border rounded-md border border-admin-border">
                {state.recent.slice(0, 50).map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2.5 text-xs text-admin-muted">
                    <span className="w-40 shrink-0">{formatWibDateTime(d.sent_at || d.updated_at) ?? "—"} WIB</span>
                    <span>{SLOT_LABEL[d.slot] ?? d.slot}</span>
                    <span className="min-w-0 break-words font-medium text-admin-fg">{d.group_title ?? `#${d.group_id}`}</span>
                    <span>{MODE_LABEL[d.variant] ?? d.variant}</span>
                    <Badge variant={STATUS_VARIANT[d.status] ?? "secondary"}>{STATUS_LABEL[d.status] ?? d.status}</Badge>
                    {d.error && <span className="break-words text-admin-danger">{d.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {removeTarget && (
            <AsyncConfirmDialog
              title="Hapus grup dari daftar?"
              description={`${removeTarget.title} dan riwayat pengiriman ke grup ini akan dihapus. Pengiriman antre dibatalkan.`}
              confirmLabel="Hapus grup"
              onClose={() => setRemoveTarget(null)}
              onConfirm={async () => {
                const ok = await mutate(`remove-${removeTarget.id}`, { action: "remove_group", id: removeTarget.id }, `${removeTarget.title} dihapus.`);
                if (!ok) throw new Error("Grup gagal dihapus.");
              }}
            />
          )}
        </>
      )}
    </Card>
  );
}
