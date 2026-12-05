"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Badge, Button, Checkbox, Input, Label, Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/admin/ui";
import { inputStyles } from "@/components/admin/ui/input";
import { MoneyInput } from "@/components/ui/MoneyInput";
import type { OrderWalletRefundInfo } from "@/lib/wallet/order-refund";
import { cn, formatRupiah, formatWibDateTime } from "@/lib/utils";

type Props = {
  orderCode: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
  onNotifySuccess?: (message: string) => void;
};

const ERROR_MESSAGES: Record<string, string> = {
  admin: "Sesi admin berakhir. Masuk ulang untuk melanjutkan.",
  not_found: "Pesanan tidak ditemukan.",
  no_wallet_owner:
    "Pesanan ini belum terhubung ke akun member AXVARA (checkout tamu). Minta pembeli login & klaim di /akun/pesanan, atau gunakan Catat refund/replace.",
  refund_idempotency_conflict: "Kunci idempotensi bentrok; muat ulang rincian refund.",
  invalid_refund_amount: "Nominal refund harus antara Rp1 sampai sisa plafon pesanan.",
  rate: "Terlalu banyak permintaan. Tunggu sebentar.",
  unavailable: "Layanan database sementara tidak tersedia.",
};

function friendlyError(code: string | undefined): string {
  if (!code) return "Gagal memproses refund ke Saldo AXVARA.";
  return ERROR_MESSAGES[code] ?? code;
}

function makeNonce(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function OrderWalletRefundDialog({ orderCode, open, onOpenChange, onSaved, onNotifySuccess }: Props) {
  const ids = useId();
  const [info, setInfo] = useState<OrderWalletRefundInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const noncesRef = useRef<Map<string, string>>(new Map());

  const loadInfo = useCallback(async (signal?: AbortSignal) => {
    if (!orderCode) return;
    setLoading(true);
    setLoadError("");
    try {
      const res = await fetch("/api/admin/refund", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "order_status", code: orderCode }),
        signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        refund?: OrderWalletRefundInfo;
        error?: string;
      };
      if (signal?.aborted) return;
      if (!res.ok || !data.refund) {
        setLoadError(friendlyError(data.error));
        return;
      }
      setInfo(data.refund);
      setAmount(data.refund.remainingRefundable > 0 ? data.refund.suggestedAmount : null);
      setNote(
        data.refund.orderKind === "pedia" && data.refund.pediaStatus
          ? data.refund.suggestedReason
          : "",
      );
      setConfirmed(false);
    } catch (cause) {
      if (signal?.aborted || (cause instanceof DOMException && cause.name === "AbortError")) return;
      setLoadError("Gagal memuat status refund pesanan.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [orderCode]);

  useEffect(() => {
    if (!open || !orderCode) return;
    noncesRef.current.clear();
    setInfo(null);
    setLoadError("");
    setSubmitError("");
    setConfirmed(false);
    const controller = new AbortController();
    void loadInfo(controller.signal);
    return () => controller.abort();
  }, [open, orderCode, loadInfo]);

  if (!open) return null;

  const maxRefund = info?.remainingRefundable ?? 0;
  const parsedAmount = typeof amount === "number" && Number.isSafeInteger(amount) ? amount : 0;
  const amountValid = parsedAmount > 0 && parsedAmount <= maxRefund;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!info || !info.canCreditWallet || !amountValid || !confirmed || submitting) return;
    const keySlot = `${info.code}:${parsedAmount}`;
    let nonce = noncesRef.current.get(keySlot);
    if (!nonce) {
      nonce = makeNonce();
      noncesRef.current.set(keySlot, nonce);
    }
    const idempotencyKey = `wallet:order-refund:${info.code}:${nonce}`;
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await fetch("/api/admin/refund", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "order_credit_wallet",
          code: info.code,
          amount: parsedAmount,
          idempotencyKey,
          note: note.trim() || undefined,
          markPediaHandled: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        outcome?: string;
        creditedAmount?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setSubmitError(friendlyError(data.error));
        return;
      }
      const credited = Number(data.creditedAmount ?? parsedAmount);
      onNotifySuccess?.(
        data.outcome === "replayed"
          ? `Refund ${formatRupiah(credited)} sudah pernah dikreditkan ke Saldo AXVARA.`
          : `Refund ${formatRupiah(credited)} berhasil masuk ke Saldo AXVARA pembeli.`,
      );
      onSaved?.();
      onOpenChange(false);
    } catch {
      setSubmitError("Koneksi bermasalah saat mengirim refund.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <SheetContent side="right" className="flex w-full max-w-none flex-col sm:max-w-md">
        <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" noValidate>
          <div className="border-b border-admin-border px-5 pb-4 pt-5 pr-12">
            <SheetTitle className="text-base font-semibold">Refund ke Saldo AXVARA</SheetTitle>
            <SheetDescription className="mt-1 font-mono text-xs text-admin-muted">
              {orderCode}
            </SheetDescription>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 text-sm">
            {loading && <p role="status" className="text-xs text-admin-muted">Memuat rincian plafon &amp; akun member…</p>}
            {loadError && (
              <div role="alert" className="space-y-2 rounded-xl border border-admin-danger/30 bg-admin-danger/10 p-3 text-xs text-admin-danger">
                <p>{loadError}</p>
                <Button type="button" size="sm" variant="outline" onClick={() => void loadInfo()}>Coba lagi</Button>
              </div>
            )}

            {info && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    {info.orderKind === "games" ? "Games" : info.orderKind === "pedia" ? "Pedia" : "Market"}
                  </Badge>
                  <Badge variant={info.status === "lunas" ? "success" : "secondary"}>{info.status}</Badge>
                  {info.pediaStatus && <Badge variant="secondary">Item: {info.pediaStatus}</Badge>}
                </div>

                {info.owner.ok ? (
                  <div className="rounded-xl border border-admin-success/30 bg-admin-success/10 p-3 text-xs">
                    <p className="font-semibold text-admin-fg">
                      Penerima: {info.owner.name || info.owner.email}
                    </p>
                    {info.owner.email && <p className="mt-0.5 text-admin-muted">{info.owner.email}</p>}
                    <p className="mt-1 text-[11px] text-admin-muted">
                      {info.owner.source === "telegram_link" ? "Terhubung via Telegram tertaut" : "Akun member Web langsung"}
                    </p>
                  </div>
                ) : (
                  <div role="status" className="rounded-xl border border-admin-warning/35 bg-admin-warning/10 p-3 text-xs leading-5 text-admin-warning">
                    {info.owner.reason === "telegram_unlinked"
                      ? "Pembeli Telegram belum menautkan akun member AXVARA. Minta pembeli menautkan akun terlebih dahulu, atau lakukan refund manual di luar website."
                      : info.owner.reason === "account_deleted"
                        ? "Akun member pembeli sudah dihapus; saldo tidak dapat dikreditkan ke dompet."
                        : "Pesanan dibuat sebagai tamu (belum terhubung ke akun member). Minta pembeli login & klaim di /akun/pesanan, atau gunakan Catat refund/replace."}
                  </div>
                )}

                <div className="space-y-1.5 rounded-xl border border-admin-border bg-admin-subtle p-3 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-admin-muted">Plafon refund pesanan</span>
                    <span className="font-semibold tabular-nums text-admin-fg">{formatRupiah(info.refundableCeiling)}</span>
                  </div>
                  {info.walletRefunded > 0 && (
                    <div className="flex justify-between gap-2">
                      <span className="text-admin-muted">Sudah masuk Saldo AXVARA</span>
                      <span className="font-medium tabular-nums text-admin-success">-{formatRupiah(info.walletRefunded)}</span>
                    </div>
                  )}
                  {info.manualExpenseRefunded > 0 && (
                    <div className="flex justify-between gap-2">
                      <span className="text-admin-muted">Refund manual tercatat</span>
                      <span className="font-medium tabular-nums text-admin-warning">-{formatRupiah(info.manualExpenseRefunded)}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 border-t border-admin-border pt-1.5">
                    <span className="font-semibold text-admin-fg">Sisa plafon bisa direfund</span>
                    <span className="font-semibold tabular-nums text-admin-fg">{formatRupiah(info.remainingRefundable)}</span>
                  </div>
                </div>

                {info.entries.length > 0 && (
                  <div className="space-y-1.5 rounded-xl border border-admin-border p-3 text-xs">
                    <p className="font-medium text-admin-fg">Riwayat refund Saldo order ini</p>
                    {info.entries.map((entry) => (
                      <div key={entry.id} className="flex justify-between gap-2 text-admin-muted">
                        <span>{formatWibDateTime(entry.createdAt) ?? entry.createdAt}</span>
                        <span className="font-semibold tabular-nums text-admin-success">{formatRupiah(entry.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {info.canCreditWallet ? (
                  <div className="space-y-3 border-t border-admin-border pt-3">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={parsedAmount === info.remainingRefundable ? "default" : "outline"}
                        onClick={() => setAmount(info.remainingRefundable)}
                      >
                        Penuh ({formatRupiah(info.remainingRefundable)})
                      </Button>
                      {info.suggestedAmount > 0 && info.suggestedAmount < info.remainingRefundable && (
                        <Button
                          type="button"
                          size="sm"
                          variant={parsedAmount === info.suggestedAmount ? "default" : "outline"}
                          onClick={() => setAmount(info.suggestedAmount)}
                        >
                          Saran sistem ({formatRupiah(info.suggestedAmount)})
                        </Button>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={`${ids}-amount`}>Nominal refund ke Saldo AXVARA (Rp)</Label>
                      <MoneyInput
                        id={`${ids}-amount`}
                        value={amount}
                        onChange={setAmount}
                        allowEmpty
                        placeholder="0"
                        className={cn(inputStyles, "h-10 tabular-nums")}
                      />
                      {parsedAmount > maxRefund && (
                        <p className="text-xs text-admin-danger">
                          Melebihi sisa plafon ({formatRupiah(maxRefund)}).
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={`${ids}-note`}>
                        Catatan refund <span className="font-normal text-admin-muted">(opsional)</span>
                      </Label>
                      <Input
                        id={`${ids}-note`}
                        value={note}
                        maxLength={140}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="mis. Stok manual habis / partial supplier"
                        className="h-10"
                      />
                    </div>

                    <label
                      htmlFor={`${ids}-confirm`}
                      className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-admin-border bg-admin-subtle p-3 text-xs leading-5 text-admin-muted"
                    >
                      <Checkbox
                        id={`${ids}-confirm`}
                        checked={confirmed}
                        onCheckedChange={(v) => setConfirmed(v === true)}
                        className="mt-0.5"
                      />
                      <span>
                        Saya memastikan nominal ini benar; dana langsung masuk ke Saldo Belanja pembeli dan tercatat di Pengeluaran Refund.
                      </span>
                    </label>
                  </div>
                ) : info.remainingRefundable === 0 ? (
                  <p role="status" className="rounded-xl border border-admin-border bg-admin-subtle p-3 text-xs text-admin-muted">
                    Seluruh plafon pesanan ini sudah direfund.
                  </p>
                ) : null}
              </>
            )}

            {submitError && (
              <p role="alert" className="rounded-xl border border-admin-danger/30 bg-admin-danger/10 p-3 text-xs text-admin-danger">
                {submitError}
              </p>
            )}
          </div>

          <div className="flex gap-2 border-t border-admin-border px-5 py-4">
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              Tutup
            </Button>
            {info?.canCreditWallet && (
              <Button
                type="submit"
                className="flex-1"
                disabled={submitting || loading || !amountValid || !confirmed}
              >
                {submitting ? "Mengirim…" : "Kirim ke Saldo AXVARA"}
              </Button>
            )}
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
