"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/ui/Toast";
import { Badge, Button, Card, Input, NativeSelect } from "./ui";
import { formatRupiah } from "@/lib/utils";
import { formatWibDateTime } from "@/lib/console/orders";
import { walletActivityLabel } from "@/lib/i18n/wallet";

type MemberSummary = {
  id: string;
  email: string;
  name: string;
  whatsapp: string | null;
  referralCode: string;
  hasPin: boolean;
  pinLockedUntil: string | null;
  deletedAt: string | null;
  createdAt: string;
  telegramUserId: string | null;
  shoppingBalance: number;
  affiliateBalance: number;
  orderCount: number;
  referredCount: number;
};

type LedgerRow = {
  id: number;
  walletKind: string;
  amount: number;
  balanceAfter: number;
  reason: string;
  reference: string | null;
  idempotencyKey: string;
  createdAt: string;
};

type MemberDetail = MemberSummary & {
  referredByCode: string | null;
  pinFailedAttempts: number;
};

export function MembersManager() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [walletKind, setWalletKind] = useState<"shopping" | "affiliate">("shopping");
  const [direction, setDirection] = useState<"credit" | "debit">("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState<"admin_adjustment" | "refund" | "affiliate_commission">("admin_adjustment");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async (search: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "50" });
      if (search.trim()) qs.set("q", search.trim());
      const res = await fetch(`/api/admin/members?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      const data = (await res.json()) as { members: MemberSummary[]; total: number };
      setMembers(data.members ?? []);
      setTotal(data.total ?? 0);
    } catch {
      toast.error("Gagal memuat daftar member.");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadDetail = useCallback(async (buyerId: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/admin/members?buyerId=${encodeURIComponent(buyerId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("detail_failed");
      const data = (await res.json()) as { member: MemberDetail; ledger: LedgerRow[] };
      setDetail(data.member);
      setLedger(data.ledger ?? []);
    } catch {
      toast.error("Gagal memuat detail member.");
    } finally {
      setDetailLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadList(q), q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [q, loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else {
      setDetail(null);
      setLedger([]);
    }
  }, [selectedId, loadDetail]);

  const runAction = async (payload: Record<string, unknown>, successMsg: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toast.error(data?.error || "Aksi gagal dijalankan.");
        return false;
      }
      toast.success(successMsg);
      if (selectedId) await loadDetail(selectedId);
      await loadList(q);
      return true;
    } catch {
      toast.error("Koneksi gagal.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitAdjustment = async () => {
    if (!detail) return;
    const numeric = Math.floor(Number(amount.replace(/\D/g, "")));
    if (!Number.isSafeInteger(numeric) || numeric < 1) {
      toast.error("Masukkan nominal bulat positif.");
      return;
    }
    const ok = await runAction(
      {
        action: "adjust_wallet",
        buyerId: detail.id,
        walletKind,
        direction,
        amount: numeric,
        reason,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        idempotencyKey: `${detail.id}:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`,
      },
      `Mutasi ${direction === "credit" ? "kredit" : "debit"} ${formatRupiah(numeric)} berhasil.`,
    );
    if (ok) {
      setAmount("");
      setReference("");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-admin-fg">Member & Wallet</h2>
          <p className="text-xs text-admin-muted">{total} akun terdaftar · kelola saldo, PIN, dan tautan Telegram</p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cari email, nama, kode ref, Telegram…"
            className="h-9 w-64 text-xs"
          />
          <Button type="button" variant="outline" size="sm" onClick={() => void loadList(q)}>
            Muat ulang
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,1fr)]">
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
                        <td className="px-3 py-2.5 text-right font-mono text-admin-fg">{formatRupiah(m.shoppingBalance)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-admin-muted">{formatRupiah(m.affiliateBalance)}</td>
                        <td className="px-3 py-2.5 text-center font-mono text-admin-muted">{m.orderCount}</td>
                        <td className="px-3 py-2.5">
                          {m.deletedAt ? (
                            <Badge variant="outline" className="text-admin-danger">Dihapus</Badge>
                          ) : (
                            <Badge variant="outline" className="text-admin-success">
                              Aktif{m.telegramUserId ? " · TG" : ""}
                            </Badge>
                          )}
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
              Pilih member di sebelah kiri untuk melihat detail saldo, ledger, dan aksi.
            </p>
          ) : detailLoading || !detail ? (
            <p className="py-12 text-center text-xs text-admin-muted">Memuat detail…</p>
          ) : (
            <div className="space-y-4">
              <div className="border-b border-admin-border pb-3">
                <h3 className="text-sm font-semibold text-admin-fg">{detail.name}</h3>
                <p className="text-xs text-admin-muted">{detail.email}</p>
                <p className="mt-1 font-mono text-[11px] text-admin-muted">
                  ID: {detail.id} · Ref: {detail.referralCode}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-admin-border bg-admin-bg p-2.5">
                    <span className="text-[11px] text-admin-muted">Saldo Belanja</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-admin-fg">{formatRupiah(detail.shoppingBalance)}</p>
                  </div>
                  <div className="rounded-lg border border-admin-border bg-admin-bg p-2.5">
                    <span className="text-[11px] text-admin-muted">Saldo Affiliate</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-admin-fg">{formatRupiah(detail.affiliateBalance)}</p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {detail.hasPin && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void runAction({ action: "reset_pin", buyerId: detail.id }, "PIN member berhasil direset.")}
                  >
                    Reset PIN{detail.pinLockedUntil ? " (Terkunci)" : ""}
                  </Button>
                )}
                {detail.telegramUserId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="text-admin-warning"
                    onClick={() => void runAction({ action: "unlink_telegram", buyerId: detail.id }, "Tautan Telegram dilepas.")}
                  >
                    Putus Telegram ({detail.telegramUserId})
                  </Button>
                )}
              </div>

              {!detail.deletedAt && (
                <div className="space-y-2.5 rounded-lg border border-admin-border bg-admin-bg p-3">
                  <p className="text-xs font-semibold text-admin-fg">Penyesuaian Saldo (Teraudit)</p>
                  <div className="grid grid-cols-2 gap-2">
                    <NativeSelect
                      value={walletKind}
                      onChange={(e) => setWalletKind(e.target.value as "shopping" | "affiliate")}
                      className="h-8 text-xs"
                    >
                      <option value="shopping">Saldo Belanja</option>
                      <option value="affiliate">Saldo Affiliate</option>
                    </NativeSelect>
                    <NativeSelect
                      value={direction}
                      onChange={(e) => setDirection(e.target.value as "credit" | "debit")}
                      className="h-8 text-xs"
                    >
                      <option value="credit">+ Kredit (Tambah)</option>
                      <option value="debit">- Debit (Kurangi)</option>
                    </NativeSelect>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      inputMode="numeric"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))}
                      placeholder="Nominal Rp"
                      className="h-8 text-xs"
                    />
                    <NativeSelect
                      value={reason}
                      onChange={(e) => setReason(e.target.value as "admin_adjustment" | "refund" | "affiliate_commission")}
                      className="h-8 text-xs"
                    >
                      <option value="admin_adjustment">Penyesuaian admin</option>
                      <option value="refund">Refund manual</option>
                      <option value="affiliate_commission">Komisi affiliate</option>
                    </NativeSelect>
                  </div>
                  <Input
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="Referensi (opsional, mis. AXV-…)"
                    className="h-8 text-xs"
                  />
                  <Button type="button" size="sm" disabled={busy} onClick={() => void submitAdjustment()} className="w-full">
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
        </Card>
      </div>
    </div>
  );
}
