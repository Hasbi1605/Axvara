"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Link2, Loader2, Pin, RefreshCw, Save, Send, ShieldCheck } from "lucide-react";
import { Badge, Button, Card, Input, Label, PageHeader, Skeleton, Switch } from "./ui";
import { formatWibDateTime } from "@/lib/utils";
import { useToast } from "@/components/ui/Toast";
import { AsyncConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { ChannelSenderStatus } from "@/lib/telegram/channel-sender-status";
import GroupPromoManager from "./GroupPromoManager";
import { describeLastDelivery, senderStatusBadge } from "./channel-sender-format";

interface TelegramChannelState {
  channelUsername: string;
  channelTitle: string;
  forceSubEnabled: boolean;
  channelPromoEnabled: boolean;
  /** Promo Games 13.00 WIB ke Channel (default aktif; opsional untuk respons lama). */
  gamesPromoEnabled?: boolean;
  /** Promo Pedia 15.00 WIB ke Channel (default aktif; opsional untuk respons lama). */
  pediaPromoEnabled?: boolean;
  dmPromoEnabled: boolean;
  /** Kartu restok DM per varian (default mati; opsional untuk respons lama). */
  restockCardsEnabled?: boolean;
  cacheTtlSeconds: number;
  /** Sambutan DM + approve otomatis permintaan gabung (tersedia dari server; opsional untuk respons lama). */
  welcomeEnabled?: boolean;
  welcomeInviteLink?: string | null;
}

interface ChannelVerifyResult {
  ok: boolean;
  channelUsername: string;
  botUsername: string | null;
  isAdmin: boolean;
  canPostMessages: boolean;
  status: string | null;
  error?: string;
}

interface HealthData {
  bot_configured: boolean;
  bot_enabled: boolean;
  fulfillment_enabled: boolean;
  encryption_key_set: boolean;
  whatsapp_configured: boolean;
  whatsapp_enabled: boolean;
  whatsapp_discovery: boolean;
  whatsapp_payment: boolean;
  whatsapp_proof_intake: boolean;
  webhook?: {
    url?: string;
    pending_updates?: number;
    last_error?: string | null;
    allowed_updates?: string[] | null;
    missing_updates?: string[];
    error?: string;
  };
  telegram_channel?: TelegramChannelState;
  telegram_channel_sender?: ChannelSenderStatus;
  telegram_orders?: { status: string; count: number }[];
  whatsapp_orders?: { payment_status: string; count: number }[];
  fulfillment_jobs?: { status: string; count: number }[];
  whatsapp_outbox?: { status: string; count: number }[];
  fulfillment_action?: { orders: { code: string; product: string; status: string; updated_at: string }[]; total: number; whatsapp_outbox_failed_7d: number };
}

const DEFAULT_CHANNEL_STATE: TelegramChannelState = {
  channelUsername: "axvaratech",
  channelTitle: "Axvara Official",
  forceSubEnabled: false,
  channelPromoEnabled: false,
  gamesPromoEnabled: true,
  pediaPromoEnabled: true,
  dmPromoEnabled: true,
  restockCardsEnabled: false,
  cacheTtlSeconds: 21_600,
  welcomeEnabled: false,
  welcomeInviteLink: null,
};

export default function BotAutomationManager() {
  const toast = useToast();
  const [health, setHealth] = useState<HealthData | null>(null);
  const [channelCfg, setChannelCfg] = useState<TelegramChannelState>(DEFAULT_CHANNEL_STATE);
  const [channelSaving, setChannelSaving] = useState(false);
  // true hanya setelah pengaturan channel benar-benar dimuat dari server; default
  // lokal tidak boleh pernah tersimpan.
  const [channelLoaded, setChannelLoaded] = useState(false);
  const [channelVerifying, setChannelVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ChannelVerifyResult | null>(null);
  const [inviteCreating, setInviteCreating] = useState(false);
  const [pinConfirm, setPinConfirm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    setChannelLoaded(false);
    try {
      const response = await fetch("/api/admin/bot/health", { cache: "no-store" });
      const data = await response.json().catch(() => ({})) as HealthData & { error?: string };
      if (!response.ok) throw new Error(data.error || "Status otomasi gagal dimuat");
      setHealth(data);
      if (data.telegram_channel) {
        setChannelCfg(data.telegram_channel);
        setChannelLoaded(true);
      } else {
        setChannelLoaded(false);
      }
    } catch (cause) {
      setChannelLoaded(false);
      setError(cause instanceof Error ? cause.message : "Status otomasi gagal dimuat");
    }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void fetchHealth(); }, [fetchHealth]);

  const setTelegramWebhook = async () => {
    setWebhookLoading(true);
    try {
      const response = await fetch("/api/admin/telegram/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set" }) });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; webhook_url?: string; description?: string; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.description || data.error || "Webhook gagal dipasang");
      toast.success("Webhook Telegram berhasil diperbarui.");
      await fetchHealth();
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "Webhook gagal dipasang"); }
    finally { setWebhookLoading(false); }
  };

  /** Simpan konfigurasi channel penuh; `true` bila server menerima. */
  const persistChannel = async (next: TelegramChannelState, options: { resetVerify: boolean }): Promise<boolean> => {
    setChannelSaving(true);
    try {
      const response = await fetch("/api/admin/telegram/channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          channelUsername: next.channelUsername,
          channelTitle: next.channelTitle,
          forceSubEnabled: next.forceSubEnabled,
          channelPromoEnabled: next.channelPromoEnabled,
          gamesPromoEnabled: next.gamesPromoEnabled !== false,
          pediaPromoEnabled: next.pediaPromoEnabled !== false,
          dmPromoEnabled: next.dmPromoEnabled,
          restockCardsEnabled: Boolean(next.restockCardsEnabled),
          cacheTtlSeconds: next.cacheTtlSeconds,
          welcomeEnabled: Boolean(next.welcomeEnabled),
        }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; config?: TelegramChannelState; dmPromoEnabled?: boolean; restockCardsEnabled?: boolean; webhook_synced?: boolean; error?: string };
      if (!response.ok || !data.ok || !data.config) {
        throw new Error(data.error || "Pengaturan channel gagal disimpan.");
      }
      setChannelCfg({
        ...data.config,
        dmPromoEnabled: data.dmPromoEnabled ?? next.dmPromoEnabled,
        restockCardsEnabled: data.restockCardsEnabled ?? Boolean(next.restockCardsEnabled),
        welcomeInviteLink: data.config.welcomeInviteLink ?? next.welcomeInviteLink ?? null,
      });
      if (options.resetVerify) setVerifyResult(null);
      if (data.webhook_synced) {
        toast.success("Pengaturan channel disimpan & webhook Telegram diperbarui.");
        await fetchHealth();
      } else {
        toast.success("Pengaturan channel Telegram disimpan.");
      }
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Pengaturan channel gagal disimpan.");
      return false;
    } finally {
      setChannelSaving(false);
    }
  };

  const saveChannelSettings = async () => {
    if (!channelLoaded) return;
    await persistChannel(channelCfg, { resetVerify: true });
  };

  // Saklar tersimpan langsung saat diubah (optimistis); gagal = kembalikan nilai lama.
  const toggleChannelSwitch = async (patch: Partial<Pick<TelegramChannelState, "forceSubEnabled" | "channelPromoEnabled" | "gamesPromoEnabled" | "pediaPromoEnabled" | "dmPromoEnabled" | "restockCardsEnabled" | "welcomeEnabled">>) => {
    if (!channelLoaded || channelSaving) return;
    const previous: Partial<TelegramChannelState> = {};
    for (const key of Object.keys(patch) as (keyof typeof patch)[]) previous[key] = channelCfg[key];
    const next = { ...channelCfg, ...patch };
    setChannelCfg(next);
    const ok = await persistChannel(next, { resetVerify: false });
    if (!ok) setChannelCfg((current) => ({ ...current, ...previous }));
  };

  const createWelcomeInvite = async () => {
    if (!channelLoaded || inviteCreating) return;
    setInviteCreating(true);
    try {
      const response = await fetch("/api/admin/telegram/channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_welcome_invite" }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; config?: TelegramChannelState; webhook_synced?: boolean; error?: string };
      if (!response.ok || !data.ok || !data.config) throw new Error(data.error || "Tautan undangan gagal dibuat.");
      setChannelCfg((current) => ({ ...current, welcomeInviteLink: data.config?.welcomeInviteLink ?? null }));
      if (data.webhook_synced) {
        toast.success("Tautan undangan welcome dibuat & webhook Telegram diperbarui.");
        await fetchHealth();
      } else {
        toast.success("Tautan undangan welcome dibuat.");
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Tautan undangan gagal dibuat.");
    } finally {
      setInviteCreating(false);
    }
  };

  const copyWelcomeInvite = async () => {
    if (!channelCfg.welcomeInviteLink) return;
    try {
      await navigator.clipboard.writeText(channelCfg.welcomeInviteLink);
      toast.success("Tautan undangan disalin.");
    } catch {
      toast.error("Gagal menyalin tautan. Salin manual dari kotak di atas.");
    }
  };

  const postWelcomePin = async () => {
    const response = await fetch("/api/admin/telegram/channel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "post_welcome_pin" }),
    });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; pinned?: boolean; pinError?: string; error?: string };
    if (!response.ok || !data.ok) throw new Error(data.error || "Posting welcome gagal dikirim.");
    if (data.pinned) toast.success("Posting welcome terkirim dan di-pin.");
    else toast.error(`Posting welcome terkirim, tetapi belum di-pin: ${data.pinError || "pin gagal"}. Pin manual di channel.`);
  };

  const verifyChannelAdmin = async () => {
    setChannelVerifying(true);
    try {
      const response = await fetch("/api/admin/telegram/channel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          channelUsername: channelCfg.channelUsername,
        }),
      });
      const data = await response.json().catch(() => ({})) as ChannelVerifyResult;
      if (!response.ok) throw new Error(data.error || "Gagal memeriksa status admin bot.");
      setVerifyResult(data);
      if (data.ok) {
        toast.success(`${data.botUsername || "Bot"} aktif sebagai Admin di @${data.channelUsername}.`);
      } else {
        toast.error(data.error || "Bot belum menjadi Admin channel.");
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Gagal memeriksa status admin bot.");
    } finally {
      setChannelVerifying(false);
    }
  };

  return <div className="mt-4 space-y-6">
    <PageHeader title="Kanal & Fulfillment" description="Pantau kanal aktif dan pengiriman yang memerlukan tindakan." actions={<Button variant="outline" size="sm" disabled={loading} onClick={() => void fetchHealth()}><RefreshCw /> Muat ulang</Button>} />
    {loading ? <div role="status" className="space-y-4"><Skeleton className="h-64 w-full" /><Skeleton className="h-40 w-full" /><span className="sr-only">Memuat kanal dan otomasi…</span></div> : error ? <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-admin-danger/25 bg-admin-danger/10 p-4 text-sm text-admin-danger"><p>{error}. Status kanal belum diketahui.</p><Button variant="outline" size="sm" onClick={() => void fetchHealth()}>Coba lagi</Button></div> : <>
      <div className="grid gap-4 lg:grid-cols-2">
        <ChannelCard title="Telegram" ready={Boolean(health?.bot_configured && health.bot_enabled)} rows={[["Token", health?.bot_configured], ["Bot aktif", health?.bot_enabled], ["Webhook", Boolean(health?.webhook?.url && !health.webhook.error)]]}>
          <p className="mt-3 break-all font-mono text-xs text-admin-muted">{health?.webhook?.url || "Webhook belum tersedia"}</p>
          {health?.webhook?.allowed_updates && health.webhook.allowed_updates.length > 0 && (
            <p className="mt-1 font-mono text-xs text-admin-muted">Update: {health.webhook.allowed_updates.join(", ")}</p>
          )}
          {health?.webhook?.missing_updates && health.webhook.missing_updates.length > 0 && (
            <p className="mt-1 text-xs text-admin-warning">
              Update belum terdaftar: {health.webhook.missing_updates.join(", ")} — klik &quot;Pasang/perbarui webhook&quot;.
            </p>
          )}
          {health?.webhook?.last_error && <p className="mt-1 text-xs text-admin-danger">{health.webhook.last_error}</p>}
          <Button size="sm" onClick={() => void setTelegramWebhook()} disabled={webhookLoading || !health?.bot_configured} className="mt-4">{webhookLoading ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />} Pasang/perbarui webhook</Button>
        </ChannelCard>
        <ChannelCard title="WhatsApp" ready={Boolean(health?.whatsapp_configured && health.whatsapp_enabled)} rows={[["Gateway", health?.whatsapp_configured], ["Bot aktif", health?.whatsapp_enabled]]}>
          <p className="mt-3 text-sm text-admin-fg">Grup &amp; siaran aktif · pembelian via WA dipensiunkan</p>
          <p className="mt-3 text-xs leading-5 text-admin-muted">Status ini memeriksa konfigurasi server. Koneksi sesi Baileys tetap perlu dilaporkan oleh health endpoint gateway Heroku.</p>
        </ChannelCard>
      </div>
      <Card className="p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold text-admin-fg">Channel Resmi Telegram &amp; Wajib Join</h3>
            <p className="mt-1 text-xs leading-5 text-admin-muted">
              Channel publik untuk wajib join dan promo 09.00 &amp; 17.00 WIB.
            </p>
          </div>
          <Badge variant={channelCfg.forceSubEnabled ? "success" : "secondary"}>
            {channelCfg.forceSubEnabled ? "Wajib join aktif" : "Wajib join nonaktif"}
          </Badge>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Label className="grid gap-2">
            Username channel (tanpa @)
            <Input
              value={channelCfg.channelUsername}
              maxLength={64}
              placeholder="axvaratech"
              disabled={channelSaving || !channelLoaded}
              onChange={(e) => {
                setChannelCfg((prev) => ({ ...prev, channelUsername: e.target.value }));
                setVerifyResult(null);
              }}
            />
          </Label>
          <Label className="grid gap-2">
            Nama tampil channel
            <Input
              value={channelCfg.channelTitle}
              maxLength={80}
              placeholder="Axvara Official"
              disabled={channelSaving || !channelLoaded}
              onChange={(e) => setChannelCfg((prev) => ({ ...prev, channelTitle: e.target.value }))}
            />
          </Label>
        </div>
        <div className="mt-4 divide-y divide-admin-border rounded-md border border-admin-border">
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Wajib join channel (Smart Force-Join)</p>
              <p className="text-xs text-admin-muted">Cek saat /start dan belanja. Pesanan &amp; bantuan tetap bisa.</p>
            </div>
            <Switch
              aria-label="Wajib join channel (Smart Force-Join)"
              checked={channelCfg.forceSubEnabled}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ forceSubEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Auto-promo pagi &amp; sore ke Channel</p>
              <p className="text-xs text-admin-muted">Katalog ready + tombol Order &amp; Website.</p>
            </div>
            <Switch
              aria-label="Auto-promo pagi & sore ke Channel"
              checked={channelCfg.channelPromoEnabled}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ channelPromoEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Promo Games 13.00</p>
              <p className="text-xs text-admin-muted">Daftar harga top up game populer tiap hari pukul 13.00 WIB. Hanya jalan bila auto-promo Channel aktif.</p>
            </div>
            <Switch
              aria-label="Promo Games 13.00"
              checked={channelCfg.gamesPromoEnabled !== false}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ gamesPromoEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Promo Pedia 15.00</p>
              <p className="text-xs text-admin-muted">Harga layanan sosmed Pedia tiap hari pukul 15.00 WIB. Hanya jalan bila auto-promo Channel aktif.</p>
            </div>
            <Switch
              aria-label="Promo Pedia 15.00"
              checked={channelCfg.pediaPromoEnabled !== false}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ pediaPromoEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Auto-promo pagi &amp; sore ke DM Bot</p>
              <p className="text-xs text-admin-muted">Katalog ready ke DM pengguna bot.</p>
            </div>
            <Switch
              aria-label="Auto-promo pagi & sore ke DM Bot"
              checked={channelCfg.dmPromoEnabled}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ dmPromoEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Kartu restok (DM)</p>
              <p className="text-xs text-admin-muted">Kabar stok baru per varian ke DM pengguna bot. Senyap 22.00–07.00 WIB.</p>
            </div>
            <Switch
              aria-label="Kartu restok (DM)"
              checked={Boolean(channelCfg.restockCardsEnabled)}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ restockCardsEnabled: checked })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-admin-fg">Welcome channel (sapaan DM + setujui otomatis)</p>
              <p className="text-xs text-admin-muted">Pendatang lewat tautan undangan di bawah menerima DM sambutan, lalu langsung disetujui.</p>
            </div>
            <Switch
              aria-label="Welcome channel (sapaan DM + setujui otomatis)"
              checked={Boolean(channelCfg.welcomeEnabled)}
              disabled={channelSaving || !channelLoaded}
              onCheckedChange={(checked) => void toggleChannelSwitch({ welcomeEnabled: checked })}
            />
          </div>
        </div>
        <div className="mt-4 rounded-md border border-admin-border bg-admin-subtle p-3" aria-label="Welcome channel">
          <h4 className="text-sm font-medium text-admin-fg">Welcome channel</h4>
          <p className="mt-1 text-xs leading-5 text-admin-muted">
            Bot hanya bisa mengirim DM ke orang yang meminta bergabung, jadi bagikan tautan undangan ini (bukan t.me/{channelCfg.channelUsername}).
            Bot harus Admin channel dengan hak &quot;Undang pengguna lewat tautan&quot; dan &quot;Sematkan pesan&quot;. Setelah deploy, pasang ulang webhook agar update permintaan gabung masuk.
          </p>
          {channelCfg.welcomeInviteLink ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <code className="min-w-0 break-all rounded bg-admin-bg px-2 py-1 text-xs text-admin-fg">{channelCfg.welcomeInviteLink}</code>
              <Button variant="outline" size="sm" type="button" onClick={() => void copyWelcomeInvite()}><Copy aria-hidden="true" /> Salin</Button>
            </div>
          ) : (
            <p className="mt-3 text-xs text-admin-muted">Belum ada tautan undangan welcome.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={inviteCreating || !channelLoaded || !health?.bot_configured} onClick={() => void createWelcomeInvite()}>
              {inviteCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Link2 aria-hidden="true" />} {channelCfg.welcomeInviteLink ? "Buat link undangan baru" : "Buat link undangan"}
            </Button>
            <Button variant="outline" size="sm" disabled={!channelLoaded || !health?.bot_configured} onClick={() => setPinConfirm(true)}>
              <Pin aria-hidden="true" /> Kirim &amp; pin posting welcome
            </Button>
          </div>
        </div>
        {pinConfirm && (
          <AsyncConfirmDialog
            title="Kirim & pin posting welcome?"
            description={`Satu posting sambutan akan dikirim ke @${channelCfg.channelUsername} dan di-pin tanpa notifikasi. Jangan ditekan dua kali agar tidak dobel.`}
            confirmLabel="Kirim & pin"
            variant="default"
            onClose={() => setPinConfirm(false)}
            onConfirm={postWelcomePin}
          />
        )}
        {!channelLoaded && (
          <p role="alert" className="mt-3 text-xs text-admin-danger">
            Pengaturan channel belum berhasil dimuat dari server. Muat ulang sebelum mengubah.
          </p>
        )}
        <ChannelSenderBlock sender={health?.telegram_channel_sender} />
        {verifyResult && (
          <div
            role="status"
            className={`mt-4 rounded-md border p-3 text-xs leading-5 ${
              verifyResult.ok
                ? "border-admin-success/30 bg-admin-success/10 text-admin-success"
                : "border-admin-warning/30 bg-admin-warning/10 text-admin-warning"
            }`}
          >
            {verifyResult.ok ? (
              <p className="flex items-center gap-2 font-medium">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                {verifyResult.botUsername || "Bot"} aktif sebagai Administrator di @{verifyResult.channelUsername} dengan izin kirim pesan.
              </p>
            ) : (
              <p>{verifyResult.error || "Bot belum menjadi Administrator channel."}</p>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" disabled={channelSaving || !channelLoaded} onClick={() => void saveChannelSettings()}>
            {channelSaving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />} Simpan pengaturan channel
          </Button>
          <Button variant="outline" size="sm" disabled={channelVerifying || !channelLoaded || !health?.bot_configured} onClick={() => void verifyChannelAdmin()}>
            {channelVerifying ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />} Cek status admin bot
          </Button>
        </div>
      </Card>
      <GroupPromoManager />
    <Card className="p-4 sm:p-6">
      <h3 className="font-semibold">Perlu tindakan</h3>
      <div className="mt-4 divide-y divide-admin-border">{health?.fulfillment_action?.orders?.length ? health.fulfillment_action.orders.map(order => <div key={order.code} className="flex flex-wrap items-start justify-between gap-3 py-3"><div className="min-w-0"><a className="break-all text-sm font-medium underline underline-offset-4" href={`/admin?section=orders&q=${encodeURIComponent(order.code)}`}>{order.code}</a><p className="mt-1 break-words text-sm text-admin-muted">{order.product}</p><p className="mt-1 text-xs text-admin-muted">{formatWibDateTime(order.updated_at)} WIB</p></div><Badge variant={order.status === "failed" ? "destructive" : "warning"}>{order.status === "failed" ? "Gagal kirim" : order.status === "manual_required" ? "Perlu tindakan" : "Antrean tertahan"}</Badge></div>) : <p className="py-4 text-sm text-admin-muted">Tidak ada pengiriman yang macet</p>}</div>
      <p className="mt-4 text-xs text-admin-muted">Pesan WhatsApp gagal 7 hari: {health?.fulfillment_action?.whatsapp_outbox_failed_7d ?? 0}</p>
    </Card></>}
  </div>;
}

function ChannelCard({ title, ready, rows, children }: { title: string; ready: boolean; rows: [string, boolean | undefined][]; children: React.ReactNode }) {
  return <Card className="p-4"><div className="flex items-center justify-between gap-3"><h3 className="min-w-0 text-sm font-semibold text-admin-fg">{title}</h3><Badge variant={ready ? "success" : "destructive"}>{ready ? "Siap" : "Perlu konfigurasi"}</Badge></div><div className="mt-4 grid grid-cols-2 gap-2">{rows.map(([label, ok]) => <div key={label} className="flex items-center gap-2 rounded-md bg-admin-subtle px-2.5 py-2 text-xs font-medium text-admin-fg"><span aria-hidden="true" className={`inline-block size-2 rounded-full ${ok ? "bg-admin-success" : "bg-admin-danger"}`} />{label}<span className="sr-only">{ok ? ": aktif" : ": belum"}</span></div>)}</div>{children}</Card>;
}

function ChannelSenderBlock({ sender }: { sender: ChannelSenderStatus | undefined }) {
  if (!sender) return null;
  const badge = senderStatusBadge(sender);
  return (
    <div className="mt-4 rounded-md border border-admin-border bg-admin-subtle p-3" aria-label="Pengirim channel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-admin-fg">Pengirim channel</h4>
        {badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
      </div>
      <p className="mt-1 text-xs text-admin-muted">
        {sender.mode === "userbot" ? "Userbot akun owner" : "Bot"}
        {!sender.configured && " · konfigurasi belum lengkap"}
      </p>
      <p className="mt-1 text-xs text-admin-muted">{describeLastDelivery(sender.lastDelivery)}</p>
    </div>
  );
}
