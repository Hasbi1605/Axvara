"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { AsyncConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Badge, Button, Card, Checkbox, Input, Label, NativeSelect, Textarea } from "./ui";
import { formatRupiah } from "@/lib/utils";
import { formatWibDateTime, orderKindLabel, paymentMethodLabel } from "@/lib/console/orders";
import { walletActivityLabel } from "@/lib/i18n/wallet";

type AccountStatus = "active" | "suspended" | "deactivated" | "banned";
type EffectiveStatus = AccountStatus | "deleted";
type StatusFilter = "all" | EffectiveStatus;
type ExtraFilter = "all" | "has_balance" | "pin_locked" | "telegram_linked";
type SortOption = "newest" | "balance_desc" | "orders_desc";
type DetailTab = "wallet" | "security" | "orders" | "profile";
type WalletDirection = "credit" | "debit" | "set";
type WalletReason = "admin_adjustment" | "bonus" | "penalty_deduction" | "refund" | "affiliate_commission";

type MemberSummary = {
  id: string;
  email: string;
  name: string;
  whatsapp: string | null;
  referralCode: string;
  hasPin: boolean;
  pinLockedUntil: string | null;
  accountStatus: AccountStatus;
  effectiveStatus: EffectiveStatus;
  suspendedUntil: string | null;
  statusReason: string | null;
  adminNotes: string | null;
  deletedAt: string | null;
  createdAt: string;
  telegramUserId: string | null;
  shoppingBalance: number;
  affiliateBalance: number;
  orderCount: number;
  referredCount: number;
};

type MemberCounts = {
  total: number;
  active: number;
  suspended: number;
  deactivated: number;
  banned: number;
  deleted: number;
};

type LedgerRow = {
  id: number;
  walletKind: string;
  amount: number;
  balanceAfter: number;
  reason: string;
  reference: string | null;
  note: string | null;
  idempotencyKey: string;
  createdAt: string;
};

type RecentOrderRow = {
  code: string;
  orderKind: "apps" | "games" | "pedia";
  title: string;
  subtotal: number;
  paymentMethod: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  salesChannel: string;
  createdAt: string;
  paidAt: string | null;
};

type RecentTopupRow = {
  code: string;
  amount: number;
  method: string;
  status: string;
  paymentStatus: string;
  salesChannel: string;
  provider: string | null;
  txStatus: string | null;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string | null;
};

type MemberDetail = MemberSummary & {
  referredByCode: string | null;
  pinFailedAttempts: number;
  statusUpdatedAt: string | null;
  sessionEpoch: number;
};

const EMPTY_COUNTS: MemberCounts = {
  total: 0,
  active: 0,
  suspended: 0,
  deactivated: 0,
  banned: 0,
  deleted: 0,
};

function statusBadgeMeta(status: EffectiveStatus): {
  label: string;
  variant: "success" | "warning" | "secondary" | "destructive";
} {
  switch (status) {
    case "active":
      return { label: "Aktif", variant: "success" };
    case "suspended":
      return { label: "Suspended", variant: "warning" };
    case "deactivated":
      return { label: "Nonaktif", variant: "secondary" };
    case "banned":
      return { label: "Banned", variant: "destructive" };
    case "deleted":
      return { label: "Dihapus", variant: "destructive" };
  }
}

export function MembersManager() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [extraFilter, setExtraFilter] = useState<ExtraFilter>("all");
  const [sort, setSort] = useState<SortOption>("newest");
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [counts, setCounts] = useState<MemberCounts>(EMPTY_COUNTS);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("wallet");
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [recentOrders, setRecentOrders] = useState<RecentOrderRow[]>([]);
  const [recentTopups, setRecentTopups] = useState<RecentTopupRow[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  // Wallet form state
  const [walletKind, setWalletKind] = useState<"shopping" | "affiliate">("shopping");
  const [direction, setDirection] = useState<WalletDirection>("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState<WalletReason>("admin_adjustment");
  const [reference, setReference] = useState("");
  const [walletNote, setWalletNote] = useState("");
  const [notifyMember, setNotifyMember] = useState(true);

  // Security / status governance form state
  const [targetStatus, setTargetStatus] = useState<AccountStatus>("suspended");
  const [suspendDurationHours, setSuspendDurationHours] = useState<string>("72");
  const [statusReasonInput, setStatusReasonInput] = useState("");
  const [revokeSessionsOnStatus, setRevokeSessionsOnStatus] = useState(false);

  // Profile / notes form state
  const [editName, setEditName] = useState("");
  const [editWhatsapp, setEditWhatsapp] = useState("");
  const [editAdminNotes, setEditAdminNotes] = useState("");

  const [busy, setBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    variant: "danger" | "default";
    payload: Record<string, unknown>;
    successMsg: string;
    clearWalletForm?: boolean;
  } | null>(null);

  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  const resetForms = useCallback(() => {
    setWalletKind("shopping");
    setDirection("credit");
    setAmount("");
    setReason("admin_adjustment");
    setReference("");
    setWalletNote("");
    setNotifyMember(true);
    setTargetStatus("suspended");
    setSuspendDurationHours("72");
    setStatusReasonInput("");
    setRevokeSessionsOnStatus(false);
    setEditName("");
    setEditWhatsapp("");
    setEditAdminNotes("");
  }, []);

  const listQueryString = useMemo(() => {
    const qs = new URLSearchParams({ limit: "50", sort });
    if (q.trim()) qs.set("q", q.trim());
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (extraFilter !== "all") qs.set("filter", extraFilter);
    return qs.toString();
  }, [q, statusFilter, extraFilter, sort]);

  const exportCsvUrl = useMemo(() => {
    const qs = new URLSearchParams({ export: "csv", sort });
    if (q.trim()) qs.set("q", q.trim());
    if (statusFilter !== "all") qs.set("status", statusFilter);
    if (extraFilter !== "all") qs.set("filter", extraFilter);
    return `/api/admin/members?${qs.toString()}`;
  }, [q, statusFilter, extraFilter, sort]);

  const loadList = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/members?${listQueryString}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error("load_failed");
      const data = (await res.json()) as {
        members: MemberSummary[];
        total: number;
        counts?: MemberCounts;
      };
      if (controller.signal.aborted) return;
      setMembers(data.members ?? []);
      setTotal(data.total ?? 0);
      setCounts(data.counts ?? { ...EMPTY_COUNTS, total: data.total ?? 0 });
    } catch {
      if (!controller.signal.aborted) toast.error("Gagal memuat daftar member.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [listQueryString, toast]);

  const syncProfileAndStatusForms = useCallback((member: MemberDetail) => {
    setEditName(member.name);
    setEditWhatsapp(member.whatsapp ?? "");
    setEditAdminNotes(member.adminNotes ?? "");
    setStatusReasonInput(member.statusReason ?? "");
    if (member.effectiveStatus === "active") {
      setTargetStatus("suspended");
      setRevokeSessionsOnStatus(false);
    } else if (member.effectiveStatus !== "deleted") {
      setTargetStatus(member.effectiveStatus);
      setRevokeSessionsOnStatus(member.effectiveStatus === "deactivated" || member.effectiveStatus === "banned");
    }
  }, []);

  const loadDetail = useCallback(
    async (buyerId: string) => {
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      setDetailLoading(true);
      try {
        const res = await fetch(`/api/admin/members?buyerId=${encodeURIComponent(buyerId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error("detail_failed");
        const data = (await res.json()) as {
          member: MemberDetail;
          ledger: LedgerRow[];
          recentOrders?: RecentOrderRow[];
          recentTopups?: RecentTopupRow[];
        };
        if (controller.signal.aborted) return;
        setDetail(data.member);
        setLedger(data.ledger ?? []);
        setRecentOrders(data.recentOrders ?? []);
        setRecentTopups(data.recentTopups ?? []);
        syncProfileAndStatusForms(data.member);
      } catch {
        if (!controller.signal.aborted) toast.error("Gagal memuat detail member.");
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    },
    [syncProfileAndStatusForms, toast],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadList(), q ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      listAbortRef.current?.abort();
    };
  }, [q, loadList]);

  useEffect(() => {
    resetForms();
    setPendingConfirm(null);
    if (selectedId) {
      setDetailTab("wallet");
      setDetail(null);
      setLedger([]);
      setRecentOrders([]);
      setRecentTopups([]);
      void loadDetail(selectedId);
    } else {
      detailAbortRef.current?.abort();
      setDetail(null);
      setLedger([]);
      setRecentOrders([]);
      setRecentTopups([]);
    }
    return () => {
      detailAbortRef.current?.abort();
    };
  }, [selectedId, loadDetail, resetForms]);

  const runAction = async (payload: Record<string, unknown>, successMsg: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; outcome?: string } | null;
      if (!res.ok) {
        const msg = data?.error || "Aksi gagal dijalankan.";
        toast.error(msg);
        throw new Error(msg);
      }
      toast.success(data?.outcome === "noop" ? "Saldo akhir sudah sama; tidak ada perubahan." : successMsg);
      if (selectedId) await loadDetail(selectedId);
      await loadList();
    } catch (err) {
      if (err instanceof Error && err.message) throw err;
      toast.error("Koneksi gagal.");
      throw new Error("Koneksi gagal.");
    } finally {
      setBusy(false);
    }
  };

  const currentWalletBalance = detail
    ? walletKind === "shopping"
      ? detail.shoppingBalance
      : detail.affiliateBalance
    : 0;
  const parsedAmount = amount === "" ? NaN : Math.floor(Number(amount.replace(/\D/g, "")));
  const hasValidAmount = Number.isSafeInteger(parsedAmount) && (direction === "set" ? parsedAmount >= 0 : parsedAmount >= 1);
  const previewDelta = !hasValidAmount
    ? 0
    : direction === "credit"
      ? parsedAmount
      : direction === "debit"
        ? -parsedAmount
        : parsedAmount - currentWalletBalance;
  const previewResult = Math.max(0, currentWalletBalance + previewDelta);
  const insufficientForPreview = direction === "debit" && hasValidAmount && parsedAmount > currentWalletBalance;

  const requestAdjustmentConfirm = () => {
    if (!detail) return;
    if (!hasValidAmount) {
      toast.error(direction === "set" ? "Masukkan saldo akhir bulat (>= 0)." : "Masukkan nominal bulat positif (>= Rp1).");
      return;
    }
    if (insufficientForPreview) {
      toast.error("Nominal pengurangan melebihi saldo member saat ini.");
      return;
    }
    if (direction === "set" && parsedAmount === currentWalletBalance) {
      toast.error("Saldo akhir sama dengan saldo saat ini.");
      return;
    }
    const kindLabel = walletKind === "shopping" ? "Saldo Belanja" : "Saldo Affiliate";
    const actionLabel =
      direction === "credit"
        ? `tambah ${formatRupiah(parsedAmount)}`
        : direction === "debit"
          ? `kurangi ${formatRupiah(parsedAmount)}`
          : `atur menjadi ${formatRupiah(parsedAmount)} (${previewDelta >= 0 ? "+" : "−"}${formatRupiah(Math.abs(previewDelta))})`;
    setPendingConfirm({
      title: `Konfirmasi Mutasi ${kindLabel}`,
      description: `Terapkan ${actionLabel} pada ${kindLabel} milik ${detail.name} (${detail.email})?${walletNote.trim() ? ` Catatan: "${walletNote.trim()}".` : ""}${notifyMember ? " Member akan menerima notifikasi." : ""}`,
      confirmLabel: previewDelta < 0 ? "Ya, kurangi saldo" : "Ya, simpan saldo",
      variant: previewDelta < 0 ? "danger" : "default",
      payload: {
        action: "adjust_wallet",
        buyerId: detail.id,
        walletKind,
        direction,
        amount: parsedAmount,
        reason,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        ...(walletNote.trim() ? { note: walletNote.trim() } : {}),
        notifyMember,
        idempotencyKey: `${detail.id}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`,
      },
      successMsg:
        direction === "set"
          ? `Saldo akhir diatur menjadi ${formatRupiah(parsedAmount)}.`
          : `Mutasi ${direction === "credit" ? "penambahan" : "pengurangan"} ${formatRupiah(parsedAmount)} berhasil.`,
      clearWalletForm: true,
    });
  };

  const requestStatusConfirm = (nextStatus: AccountStatus, customReason?: string) => {
    if (!detail) return;
    const durationNum =
      nextStatus === "suspended" && suspendDurationHours !== "permanent"
        ? Number.parseInt(suspendDurationHours, 10)
        : null;
    const finalReason = (customReason ?? statusReasonInput).trim();
    const labels: Record<AccountStatus, { title: string; btn: string; variant: "danger" | "default"; desc: string }> = {
      active: {
        title: "Pulihkan Akun Member?",
        btn: "Ya, pulihkan aktif",
        variant: "default",
        desc: `Akun ${detail.name} (${detail.email}) akan diaktifkan kembali sehingga bisa bertransaksi di web dan Telegram.`,
      },
      suspended: {
        title: "Suspend Akun Member?",
        btn: "Ya, suspend akun",
        variant: "danger",
        desc: `Akun ${detail.name} akan dibekukan ${durationNum ? `selama ${durationNum} jam` : "secara permanen sampai dipulihkan"}. Member hanya bisa melihat riwayat (read-only) dan tidak bisa checkout/mutasi.`,
      },
      deactivated: {
        title: "Nonaktifkan Akun Member?",
        btn: "Ya, nonaktifkan",
        variant: "danger",
        desc: `Akun ${detail.name} akan dinonaktifkan; akses API console dan tautan wallet Telegram diblokir sampai admin mengaktifkannya kembali.`,
      },
      banned: {
        title: "Banned Permanen Member?",
        btn: "Ya, banned permanen",
        variant: "danger",
        desc: `Akun ${detail.name} akan di-banned permanen di AXVARA (dan Clerk bila aktif) serta seluruh sesi aktif diputus seketika.`,
      },
    };
    const meta = labels[nextStatus];
    setPendingConfirm({
      title: meta.title,
      description: `${meta.desc}${finalReason ? ` Alasan: "${finalReason}".` : ""}`,
      confirmLabel: meta.btn,
      variant: meta.variant,
      payload: {
        action: "set_status",
        buyerId: detail.id,
        status: nextStatus,
        ...(nextStatus === "suspended" ? { durationHours: durationNum } : {}),
        ...(nextStatus !== "active" && finalReason ? { reason: finalReason } : {}),
        revokeSessions: nextStatus === "active" ? false : revokeSessionsOnStatus,
      },
      successMsg: `Status member diubah menjadi ${statusBadgeMeta(nextStatus).label}.`,
    });
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (editName.trim().length < 2) {
      toast.error("Nama minimal 2 karakter.");
      return;
    }
    await runAction(
      {
        action: "update_member",
        buyerId: detail.id,
        name: editName.trim(),
        whatsapp: editWhatsapp.trim(),
        adminNotes: editAdminNotes.trim() || null,
      },
      "Profil dan catatan admin tersimpan.",
    ).catch(() => undefined);
  };

  const statusTabs: Array<{ key: StatusFilter; label: string; count: number }> = [
    { key: "all", label: "Semua", count: counts.total },
    { key: "active", label: "Aktif", count: counts.active },
    { key: "suspended", label: "Suspended", count: counts.suspended },
    { key: "deactivated", label: "Nonaktif", count: counts.deactivated },
    { key: "banned", label: "Banned", count: counts.banned },
    { key: "deleted", label: "Dihapus", count: counts.deleted },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-admin-fg">Member &amp; Wallet</h2>
          <p className="text-xs text-admin-muted">
            {total} akun terdaftar · kelola saldo, status akun, PIN, sesi login, dan tautan Telegram
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cari email, nama, WA, kode ref, TG…"
            className="h-9 w-60 text-xs"
          />
          <NativeSelect
            aria-label="Filter kondisi member"
            value={extraFilter}
            onChange={(e) => setExtraFilter(e.target.value as ExtraFilter)}
            className="h-9 w-40 text-xs"
          >
            <option value="all">Semua kondisi</option>
            <option value="has_balance">Saldo &gt; Rp0</option>
            <option value="pin_locked">PIN terkunci</option>
            <option value="telegram_linked">Telegram tertaut</option>
          </NativeSelect>
          <NativeSelect
            aria-label="Urutkan member"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortOption)}
            className="h-9 w-36 text-xs"
          >
            <option value="newest">Terbaru</option>
            <option value="balance_desc">Saldo tertinggi</option>
            <option value="orders_desc">Order terbanyak</option>
          </NativeSelect>
          <a
            href={exportCsvUrl}
            download
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-admin-border bg-admin-card px-3 text-xs font-medium text-admin-fg transition hover:bg-admin-subtle"
          >
            <Download className="size-3.5" aria-hidden />
            Export CSV
          </a>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadList()}>
            Muat ulang
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter status member">
        {statusTabs.map((tab) => {
          const selected = statusFilter === tab.key;
          return (
            <Button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={selected}
              variant={selected ? "default" : "outline"}
              size="sm"
              onClick={() => setStatusFilter(tab.key)}
              className={`h-8 gap-1.5 rounded-lg px-2.5 text-xs ${
                selected
                  ? "border border-admin-primary bg-admin-primary/15 text-admin-fg hover:bg-admin-primary/20"
                  : "text-admin-muted hover:text-admin-fg"
              }`}
            >
              <span>{tab.label}</span>
              <span className="rounded bg-admin-subtle px-1.5 py-0.5 font-mono text-[10px] text-admin-fg">
                {tab.count}
              </span>
            </Button>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(360px,1fr)]">
        <Card className="overflow-hidden p-0">
          {loading ? (
            <div className="p-8 text-center text-xs text-admin-muted">Memuat member…</div>
          ) : members.length === 0 ? (
            <div className="p-8 text-center text-xs text-admin-muted">Belum ada member ditemukan.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-admin-border text-[11px] uppercase tracking-wider text-admin-muted">
                    <th className="px-4 py-2.5">Member</th>
                    <th className="px-3 py-2.5 text-right">Saldo Belanja</th>
                    <th className="px-3 py-2.5 text-right">Affiliate</th>
                    <th className="px-3 py-2.5 text-center">Order</th>
                    <th className="px-3 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-admin-border/60">
                  {members.map((m) => {
                    const active = selectedId === m.id;
                    const badge = statusBadgeMeta(m.effectiveStatus);
                    const pinLocked =
                      Boolean(m.pinLockedUntil) && new Date(m.pinLockedUntil as string).getTime() > Date.now();
                    return (
                      <tr
                        key={m.id}
                        onClick={() => setSelectedId(m.id)}
                        className={`cursor-pointer transition ${active ? "bg-admin-subtle" : "hover:bg-admin-subtle/50"}`}
                      >
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-admin-fg">{m.name}</p>
                          <p className="text-[11px] text-admin-muted">{m.email}</p>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-admin-fg">
                          {formatRupiah(m.shoppingBalance)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-admin-muted">
                          {formatRupiah(m.affiliateBalance)}
                        </td>
                        <td className="px-3 py-2.5 text-center font-mono text-admin-muted">{m.orderCount}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge variant={badge.variant}>{badge.label}</Badge>
                            {m.telegramUserId && <Badge variant="info">TG</Badge>}
                            {pinLocked && <Badge variant="warning">PIN Lock</Badge>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="p-4">
          {!selectedId ? (
            <p className="py-12 text-center text-xs text-admin-muted">
              Pilih member di sebelah kiri untuk mengelola saldo, status akun, PIN, dan riwayat order.
            </p>
          ) : detailLoading || !detail ? (
            <p className="py-12 text-center text-xs text-admin-muted">Memuat detail…</p>
          ) : (
            <div className="space-y-4">
              <div className="border-b border-admin-border pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-admin-fg">{detail.name}</h3>
                      <Badge variant={statusBadgeMeta(detail.effectiveStatus).variant}>
                        {statusBadgeMeta(detail.effectiveStatus).label}
                      </Badge>
                    </div>
                    <p className="text-xs text-admin-muted">{detail.email}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSelectedId(null)}
                    className="h-7 shrink-0 px-2 text-[11px]"
                  >
                    Tutup
                  </Button>
                </div>
                <p className="mt-1 font-mono text-[11px] text-admin-muted">
                  ID: {detail.id} · Ref: {detail.referralCode}
                  {detail.referredCount > 0 ? ` · ${detail.referredCount} ref` : ""}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-admin-border bg-admin-bg p-2.5">
                    <span className="text-[11px] text-admin-muted">Saldo Belanja</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-admin-fg">
                      {formatRupiah(detail.shoppingBalance)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-admin-border bg-admin-bg p-2.5">
                    <span className="text-[11px] text-admin-muted">Saldo Affiliate</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-admin-fg">
                      {formatRupiah(detail.affiliateBalance)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1 rounded-lg border border-admin-border bg-admin-bg p-1" role="tablist">
                {(
                  [
                    ["wallet", "Saldo"],
                    ["security", "Status & PIN"],
                    ["orders", `Order (${recentOrders.length})`],
                    ["profile", "Profil"],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={detailTab === key}
                    variant={detailTab === key ? "secondary" : "ghost"}
                    size="sm"
                    onClick={() => setDetailTab(key)}
                    className={`h-8 rounded-md px-2 text-[11px] font-medium ${
                      detailTab === key
                        ? "bg-admin-card text-admin-fg shadow-sm hover:bg-admin-card"
                        : "text-admin-muted hover:text-admin-fg"
                    }`}
                  >
                    {label}
                  </Button>
                ))}
              </div>

              {detailTab === "wallet" && (
                <div className="space-y-4">
                  {!detail.deletedAt && (
                    <div className="space-y-2.5 rounded-lg border border-admin-border bg-admin-bg p-3">
                      <p className="text-xs font-semibold text-admin-fg">Edit Saldo Member (Teraudit)</p>
                      <div className="grid grid-cols-2 gap-2">
                        <NativeSelect
                          aria-label="Kantong saldo"
                          value={walletKind}
                          onChange={(e) => setWalletKind(e.target.value as "shopping" | "affiliate")}
                          className="h-8 text-xs"
                        >
                          <option value="shopping">Saldo Belanja</option>
                          <option value="affiliate">Saldo Affiliate</option>
                        </NativeSelect>
                        <NativeSelect
                          aria-label="Arah mutasi saldo"
                          value={direction}
                          onChange={(e) => setDirection(e.target.value as WalletDirection)}
                          className="h-8 text-xs"
                        >
                          <option value="credit">+ Tambah Saldo</option>
                          <option value="debit">− Kurangi Saldo</option>
                          <option value="set">= Set Saldo Akhir</option>
                        </NativeSelect>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          inputMode="numeric"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
                          placeholder={direction === "set" ? "Saldo akhir Rp (boleh 0)" : "Nominal Rp"}
                          className="h-8 text-xs"
                        />
                        <NativeSelect
                          aria-label="Alasan mutasi saldo"
                          value={reason}
                          onChange={(e) => setReason(e.target.value as WalletReason)}
                          className="h-8 text-xs"
                        >
                          <option value="admin_adjustment">Penyesuaian admin</option>
                          <option value="bonus">Bonus / hadiah</option>
                          <option value="penalty_deduction">Pemotongan / penalti</option>
                          <option value="refund">Refund manual</option>
                          <option value="affiliate_commission">Komisi affiliate</option>
                        </NativeSelect>
                      </div>
                      <Input
                        value={reference}
                        onChange={(e) => setReference(e.target.value)}
                        placeholder="Referensi (opsional, mis. AXP-…)"
                        className="h-8 text-xs"
                      />
                      <Input
                        value={walletNote}
                        maxLength={240}
                        onChange={(e) => setWalletNote(e.target.value)}
                        placeholder="Catatan untuk member (tampil di mutasi)"
                        className="h-8 text-xs"
                      />
                      <div className="flex items-center gap-2 pt-0.5">
                        <Checkbox
                          id="notify-member-wallet"
                          checked={notifyMember}
                          onCheckedChange={(checked) => setNotifyMember(checked === true)}
                        />
                        <Label htmlFor="notify-member-wallet" className="text-xs font-normal text-admin-muted">
                          Kirim notifikasi Telegram/Email ke member
                        </Label>
                      </div>
                      {hasValidAmount && (
                        <div className="rounded-md border border-admin-border bg-admin-card px-2.5 py-2 text-[11px]">
                          <div className="flex justify-between text-admin-muted">
                            <span>Saldo saat ini</span>
                            <span className="font-mono">{formatRupiah(currentWalletBalance)}</span>
                          </div>
                          <div className="flex justify-between text-admin-muted">
                            <span>Selisih mutasi</span>
                            <span
                              className={`font-mono ${
                                previewDelta > 0
                                  ? "text-admin-success"
                                  : previewDelta < 0
                                    ? "text-admin-danger"
                                    : ""
                              }`}
                            >
                              {previewDelta > 0 ? "+" : previewDelta < 0 ? "−" : ""}
                              {formatRupiah(Math.abs(previewDelta))}
                            </span>
                          </div>
                          <div className="mt-1 flex justify-between border-t border-admin-border/60 pt-1 font-semibold text-admin-fg">
                            <span>Saldo akhir</span>
                            <span className="font-mono">
                              {insufficientForPreview ? "Saldo tidak cukup" : formatRupiah(previewResult)}
                            </span>
                          </div>
                        </div>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || insufficientForPreview}
                        onClick={requestAdjustmentConfirm}
                        className="w-full"
                      >
                        {busy ? "Memproses…" : "Terapkan Mutasi Saldo"}
                      </Button>
                    </div>
                  )}

                  <div>
                    <p className="mb-2 text-xs font-semibold text-admin-fg">Mutasi Terakhir ({ledger.length})</p>
                    {ledger.length === 0 ? (
                      <p className="text-xs text-admin-muted">Belum ada mutasi.</p>
                    ) : (
                      <ul className="max-h-64 divide-y divide-admin-border/60 overflow-y-auto rounded-lg border border-admin-border text-xs">
                        {ledger.map((row) => (
                          <li key={row.id} className="flex items-baseline justify-between gap-2 px-3 py-2">
                            <div className="min-w-0">
                              <p className="font-medium text-admin-fg">{walletActivityLabel(row.reason, "id")}</p>
                              {row.note && <p className="text-[11px] text-admin-fg/80">{row.note}</p>}
                              <p className="truncate text-[11px] text-admin-muted">
                                {row.walletKind} · {row.reference ? `${row.reference} · ` : ""}
                                {formatWibDateTime(row.createdAt, "id")}
                              </p>
                            </div>
                            <div className="shrink-0 text-right font-mono">
                              <span className={row.amount > 0 ? "text-admin-success" : "text-admin-danger"}>
                                {row.amount > 0 ? "+" : "−"}
                                {formatRupiah(Math.abs(row.amount))}
                              </span>
                              <p className="text-[10px] text-admin-muted">{formatRupiah(row.balanceAfter)}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {detailTab === "security" && (
                <div className="space-y-4">
                  <div className="space-y-2 rounded-lg border border-admin-border bg-admin-bg p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-admin-muted">Status efektif</span>
                      <Badge variant={statusBadgeMeta(detail.effectiveStatus).variant}>
                        {statusBadgeMeta(detail.effectiveStatus).label}
                      </Badge>
                    </div>
                    {detail.suspendedUntil && (
                      <div className="flex items-center justify-between">
                        <span className="text-admin-muted">Suspend hingga</span>
                        <span className="font-mono text-admin-warning">
                          {formatWibDateTime(detail.suspendedUntil, "id")}
                        </span>
                      </div>
                    )}
                    {detail.statusReason && (
                      <p className="rounded bg-admin-card p-2 text-[11px] text-admin-fg/85">
                        Alasan: {detail.statusReason}
                      </p>
                    )}
                    <div className="flex items-center justify-between text-[11px] text-admin-muted">
                      <span>Percobaan PIN gagal: {detail.pinFailedAttempts}</span>
                      <span>Session epoch: v{detail.sessionEpoch}</span>
                    </div>
                    {detail.pinLockedUntil && (
                      <p className="text-[11px] text-admin-warning">
                        PIN terkunci hingga {formatWibDateTime(detail.pinLockedUntil, "id")}
                      </p>
                    )}
                  </div>

                  {!detail.deletedAt && (
                    <div className="space-y-2.5 rounded-lg border border-admin-border bg-admin-bg p-3">
                      <p className="text-xs font-semibold text-admin-fg">Kelola Status Akun</p>
                      <div className="flex flex-wrap gap-1.5">
                        {detail.effectiveStatus !== "active" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            className="text-admin-success"
                            onClick={() => requestStatusConfirm("active", "")}
                          >
                            Pulihkan Aktif
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant={targetStatus === "suspended" ? "default" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            setTargetStatus("suspended");
                            setRevokeSessionsOnStatus(false);
                          }}
                        >
                          Suspend
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={targetStatus === "deactivated" ? "default" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            setTargetStatus("deactivated");
                            setRevokeSessionsOnStatus(true);
                          }}
                        >
                          Nonaktifkan
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={targetStatus === "banned" ? "destructive" : "outline"}
                          disabled={busy}
                          onClick={() => {
                            setTargetStatus("banned");
                            setRevokeSessionsOnStatus(true);
                          }}
                        >
                          Banned
                        </Button>
                      </div>

                      {targetStatus === "suspended" && (
                        <NativeSelect
                          aria-label="Durasi suspend"
                          value={suspendDurationHours}
                          onChange={(e) => setSuspendDurationHours(e.target.value)}
                          className="h-8 text-xs"
                        >
                          <option value="24">Suspend 24 jam</option>
                          <option value="72">Suspend 3 hari</option>
                          <option value="168">Suspend 7 hari</option>
                          <option value="720">Suspend 30 hari</option>
                          <option value="permanent">Suspend permanen (sampai dipulihkan)</option>
                        </NativeSelect>
                      )}

                      <Input
                        value={statusReasonInput}
                        maxLength={300}
                        onChange={(e) => setStatusReasonInput(e.target.value)}
                        placeholder="Alasan status (opsional, tampil pada banner member)"
                        className="h-8 text-xs"
                      />

                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="revoke-sessions-on-status"
                          checked={revokeSessionsOnStatus}
                          onCheckedChange={(checked) => setRevokeSessionsOnStatus(checked === true)}
                        />
                        <Label htmlFor="revoke-sessions-on-status" className="text-xs font-normal text-admin-muted">
                          Putus semua sesi login aktif member
                        </Label>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant={targetStatus === "banned" ? "destructive" : "default"}
                        disabled={busy}
                        onClick={() => requestStatusConfirm(targetStatus)}
                        className="w-full"
                      >
                        Terapkan Status ({statusBadgeMeta(targetStatus).label})
                      </Button>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {(detail.pinLockedUntil || detail.pinFailedAttempts > 0) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setPendingConfirm({
                            title: "Buka Kunci PIN Transaksi?",
                            description: `Kunci percobaan gagal (${detail.pinFailedAttempts}x) akan direset tanpa menghapus PIN milik ${detail.name}.`,
                            confirmLabel: "Buka Kunci PIN",
                            variant: "default",
                            payload: { action: "unlock_pin", buyerId: detail.id },
                            successMsg: "Kunci PIN member dibuka.",
                          })
                        }
                      >
                        Buka Kunci PIN
                      </Button>
                    )}
                    {detail.hasPin && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setPendingConfirm({
                            title: "Reset PIN Transaksi member?",
                            description: `PIN Transaksi milik ${detail.name} (${detail.email}) akan dihapus dan kunci lockout dibuka. Member perlu membuat PIN baru di akunnya.`,
                            confirmLabel: "Reset PIN",
                            variant: "danger",
                            payload: { action: "reset_pin", buyerId: detail.id },
                            successMsg: "PIN member berhasil direset.",
                          })
                        }
                      >
                        Reset PIN{detail.pinLockedUntil ? " (Terkunci)" : ""}
                      </Button>
                    )}
                    {!detail.deletedAt && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          setPendingConfirm({
                            title: "Putus Semua Sesi Login Member?",
                            description: `Semua token bridge subdomain dan sesi aktif milik ${detail.name} akan dipaksa keluar.`,
                            confirmLabel: "Putus Semua Sesi",
                            variant: "danger",
                            payload: { action: "revoke_sessions", buyerId: detail.id },
                            successMsg: "Semua sesi login member diputus.",
                          })
                        }
                      >
                        Putus Semua Sesi Login
                      </Button>
                    )}
                    {detail.telegramUserId && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        className="text-admin-warning"
                        onClick={() =>
                          setPendingConfirm({
                            title: "Putus tautan Telegram member?",
                            description: `Tautan Telegram ID ${detail.telegramUserId} dari akun ${detail.name} (${detail.email}) akan dilepas. Chat bot tidak lagi bisa mengakses saldo akun web ini.`,
                            confirmLabel: "Putus Telegram",
                            variant: "danger",
                            payload: { action: "unlink_telegram", buyerId: detail.id },
                            successMsg: "Tautan Telegram dilepas.",
                          })
                        }
                      >
                        Putus Telegram ({detail.telegramUserId})
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {detailTab === "orders" && (
                <div className="space-y-4">
                  <div>
                    <p className="mb-2 text-xs font-semibold text-admin-fg">
                      Pesanan Terakhir ({recentOrders.length})
                    </p>
                    {recentOrders.length === 0 ? (
                      <p className="text-xs text-admin-muted">Belum ada pesanan.</p>
                    ) : (
                      <ul className="max-h-56 divide-y divide-admin-border/60 overflow-y-auto rounded-lg border border-admin-border text-xs">
                        {recentOrders.map((ord) => (
                          <li key={ord.code} className="space-y-0.5 px-3 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-admin-fg">{ord.code}</span>
                              <span className="font-mono text-admin-fg">{formatRupiah(ord.subtotal)}</span>
                            </div>
                            <p className="truncate text-[11px] text-admin-fg/85">{ord.title}</p>
                            <p className="text-[11px] text-admin-muted">
                              {orderKindLabel(ord.orderKind)} · {ord.status} ({ord.fulfillmentStatus}) ·{" "}
                              {formatWibDateTime(ord.createdAt, "id")}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div>
                    <p className="mb-2 text-xs font-semibold text-admin-fg">
                      Riwayat Top Up ({recentTopups.length})
                    </p>
                    {recentTopups.length === 0 ? (
                      <p className="text-xs text-admin-muted">Belum ada riwayat top up.</p>
                    ) : (
                      <ul className="max-h-48 divide-y divide-admin-border/60 overflow-y-auto rounded-lg border border-admin-border text-xs">
                        {recentTopups.map((topup) => (
                          <li key={topup.code} className="space-y-0.5 px-3 py-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-admin-fg">{topup.code}</span>
                              <span className="font-mono text-admin-fg">{formatRupiah(topup.amount)}</span>
                            </div>
                            <p className="text-[11px] text-admin-muted">
                              {paymentMethodLabel(topup.method, "id")} · {topup.status} ·{" "}
                              {formatWibDateTime(topup.createdAt, "id")}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {detailTab === "profile" && (
                <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-3">
                  <div>
                    <Label htmlFor="member-edit-name" className="mb-1 block text-xs text-admin-muted">
                      Nama Member
                    </Label>
                    <Input
                      id="member-edit-name"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      minLength={2}
                      maxLength={80}
                      required
                      disabled={Boolean(detail.deletedAt) || busy}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="member-edit-wa" className="mb-1 block text-xs text-admin-muted">
                      Nomor WhatsApp (opsional)
                    </Label>
                    <Input
                      id="member-edit-wa"
                      value={editWhatsapp}
                      onChange={(e) => setEditWhatsapp(e.target.value)}
                      maxLength={24}
                      placeholder="08… atau +62…"
                      disabled={Boolean(detail.deletedAt) || busy}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="member-admin-notes" className="mb-1 block text-xs text-admin-muted">
                      Catatan Internal Admin (rahasia, tidak dilihat member)
                    </Label>
                    <Textarea
                      id="member-admin-notes"
                      value={editAdminNotes}
                      onChange={(e) => setEditAdminNotes(e.target.value)}
                      maxLength={1_000}
                      rows={4}
                      placeholder="Catatan riwayat komplain, verifikasi manual, atau flag risiko…"
                      disabled={Boolean(detail.deletedAt) || busy}
                      className="text-xs"
                    />
                  </div>
                  {!detail.deletedAt && (
                    <Button type="submit" size="sm" disabled={busy} className="w-full">
                      {busy ? "Menyimpan…" : "Simpan Profil & Catatan"}
                    </Button>
                  )}
                </form>
              )}
            </div>
          )}
        </Card>
      </div>

      {pendingConfirm && (
        <AsyncConfirmDialog
          title={pendingConfirm.title}
          description={pendingConfirm.description}
          confirmLabel={pendingConfirm.confirmLabel}
          variant={pendingConfirm.variant}
          onClose={() => setPendingConfirm(null)}
          onConfirm={async () => {
            await runAction(pendingConfirm.payload, pendingConfirm.successMsg);
            if (pendingConfirm.clearWalletForm) {
              setAmount("");
              setReference("");
              setWalletNote("");
            }
          }}
        />
      )}
    </div>
  );
}
