"use client";
import { useEffect, useState } from "react";
import { useConsolePreferences } from "./ConsolePreferences";
import { GhostLink, Panel } from "./ui";

type Step = { state: "loading" | "expired" | "error" } | { state: "review"; account: string; telegram: string } | { state: "confirm"; url: string | null; command: string };
const btn = "inline-flex min-h-11 items-center justify-center rounded-[10px] cx-primary px-4 text-sm font-semibold text-white disabled:opacity-50";
const send = (request: string, action: "preview" | "approve", signal?: AbortSignal) => fetch("/api/account/telegram", {
  method: "POST", credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", signal,
  headers: { "Content-Type": "application/json" }, body: JSON.stringify({ request,action }),
});

export function TelegramLinkPanel({ request }: { request: string }) {
  const { t } = useConsolePreferences();
  const [step,setStep] = useState<Step>({ state: "loading" });
  const [busy,setBusy] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    if (!/^[0-9a-f]{48}$/.test(request)) { setStep({state:"expired"}); return; }
    const controller = new AbortController();
    setStep({state:"loading"});
    void (async () => {
      try {
        const res = await send(request,"preview",controller.signal);
        if (!res.ok) { if (!controller.signal.aborted) setStep({ state: res.status===409 ? "expired" : "error" }); return; }
        const { telegram, buyerEmail } = await res.json();
        if (!controller.signal.aborted) setStep({ state:"review", account:buyerEmail, telegram: telegram.username ? `@${telegram.username} (ID ${telegram.id})` : `ID ${telegram.id}` });
      } catch { if (!controller.signal.aborted) setStep({state:"error"}); }
    })();
    return () => controller.abort();
  }, [request,retry]);
  async function approve() {
    setBusy(true);
    try {
      const res = await send(request,"approve");
      if (!res.ok) { setStep({state:res.status===409 ? "expired" : "error"}); return; }
      const {url,command} = await res.json();
      setStep({state:"confirm", url, command});
    } catch { setStep({state:"error"}); } finally { setBusy(false); }
  }
  return <Panel labelledBy="telegram-title" className="max-w-xl space-y-4">
    <h1 id="telegram-title" className="font-display text-2xl font-semibold">{t("Hubungkan Telegram", "Link Telegram")}</h1>
    <div className="space-y-4 text-sm" aria-live="polite">
      {step.state === "loading" && <p>{t("Memeriksa undangan…", "Checking invitation…")}</p>}
      {step.state === "expired" && <p>{t("Undangan tidak berlaku. Buka Wallet → Hubungkan akun di chat pribadi bot untuk membuat undangan baru.", "Invalid invitation. Open Wallet → Link account in your private bot chat for a new one.")}</p>}
      {step.state === "error" && <><p>{t("Belum bisa memeriksa penautan. Status akun belum terkonfirmasi.", "Could not check the link. Account status is unconfirmed.")}</p><button type="button" className={btn} onClick={()=>setRetry(n=>n+1)}>{t("Coba lagi", "Try again")}</button></>}
      {step.state === "review" && <><p>{t("Pastikan kedua akun di bawah ini milikmu. Setelah terhubung, chat ini bisa melihat saldo dan riwayat Wallet.", "Check that both accounts are yours. Once linked, this chat can see your wallet and history.")}</p>
        <dl className="grid gap-3 rounded-xl border border-stone-200 p-4 break-words"><div><dt>{t("Akun AXVARA", "AXVARA account")}</dt><dd className="font-semibold">{step.account}</dd></div><div><dt>Telegram</dt><dd className="font-semibold">{step.telegram}</dd></div></dl>
        <button type="button" className={btn} onClick={approve} disabled={busy}>{busy ? t("Menyiapkan…", "Preparing…") : t("Ya, keduanya milik saya", "Yes, both are mine")}</button></>}
      {step.state === "confirm" && <><p>{t("Satu langkah lagi: buka bot dan ketuk Konfirmasi di chat pribadi dalam 10 menit. Akun belum terhubung sampai kamu menyetujuinya di sana.", "One more step: open the bot and confirm in your private chat within 10 minutes. Your accounts are not linked until then.")}</p>{step.url ? <a href={step.url} rel="noreferrer" className={btn}>{t("Lanjutkan di Telegram", "Continue in Telegram")}</a> : <p>{t("Untuk bot uji lokal, gunakan:", "In the local test bot, use:")} <code className="break-all select-all">{step.command}</code></p>}</>}
    </div><GhostLink href="/akun/saldo">{t("Kembali ke saldo", "Back to wallet")}</GhostLink>
  </Panel>;
}
