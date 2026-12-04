import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { createDatabaseAccess } from "@/lib/db-access";
import { telegramSenderLocale } from "@/lib/telegram/preferences";
import { brandIcon } from "@/lib/telegram/app-logo-emoji";
import { privateWalletMessage, walletAmount, walletActivityLabel } from "@/lib/i18n/wallet";
import type { InlineKeyboardButton } from "@/lib/telegram/types";
import { consumeWalletLink, getWalletLinkHint, issueWalletLinkRequest, readLinkedTelegramWallet } from "@/lib/wallet/link";
import { getOrCreateWalletTopup, getPendingWalletTopup, refreshWalletTopup, TOPUP_AMOUNTS, type TopupBill } from "@/lib/wallet/topups";
import { replaceWithText, type ScreenSourceMeta } from "./shared";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const button = (text: string, callback_data: string, extra?: Partial<InlineKeyboardButton>): InlineKeyboardButton => ({ text, callback_data, ...extra });
const origin = () => process.env.NODE_ENV === "production" ? "https://axvara.tech" :
  /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/?$/.test(process.env.SITE_URL || "") ? new URL(process.env.SITE_URL!).origin : "http://localhost:3000";

export async function handleWalletScreen(params:string[],chatId:number,from?:{id:number;language_code?:string},chatType?:string,messageId?:number,source?:ScreenSourceMeta) {
  const show = (text:string,rows:InlineKeyboardButton[][]=[],plain = false) => replaceWithText({chat_id:chatId,message_id:messageId,text:plain ? text : esc(text),
    ...(plain ? {} : { parse_mode:"HTML" as const }),disable_web_page_preview:true,reply_markup:{inline_keyboard:rows}},source);
  const locale = await telegramSenderLocale(from);
  const t = (id:string, english:string) => locale === "en" ? english : id;
  const rp = (amount:number) => walletAmount(amount,locale);
  if (!isBuyerAccountEnabled()) { await show(t("Wallet belum tersedia. Kembali ke menu dengan /start.","Wallet is unavailable. Send /start to return to the menu.")); return; }
  if (chatType!=="private" || !Number.isSafeInteger(chatId) || chatId<=0 || chatId!==from?.id) {
    await show(privateWalletMessage(locale)); return;
  }
  const tg={kind:"telegram",id:String(from.id),chatId:String(chatId)} as const;
  const db=createDatabaseAccess();
  const back=[button("👛 Wallet","wl:home")], menu=[button(t("🏠 Menu utama","🏠 Main menu"),"home")];
  const [action,arg,method,intent]=params;
  const displayBill=async (bill:TopupBill)=>{
    const rows:InlineKeyboardButton[][]=[];
    let details:string;
    if (bill.payment_status==="paid") details=t("✅ Pembayaran diterima. Saldo sudah masuk.","✅ Payment received. Balance credited.");
    else if (bill.expired || bill.status!=="pending") details=t("⚠ Tagihan tidak aktif. Jangan bayar.","⚠ Invoice no longer active. Do not pay.");
    else if (!bill.last_error && bill.tx_status==="pending" && bill.method==="qris" && bill.qris_url && bill.payable_amount) {
      const url=`${origin()}/api/payments/qris/${bill.code}/image`;
      details=t(`📱 Bayar tepat ${rp(bill.payable_amount)} melalui QRIS.`,`📱 Pay exactly ${rp(bill.payable_amount)} via QRIS.`);
      if (process.env.NODE_ENV==="production") rows.push([{text:t("📱 Buka QRIS","📱 Open QRIS"),url}]); else details+=`\n${url}`;
    } else if (!bill.last_error && bill.tx_status==="pending" && bill.method==="crypto" && bill.pay_address && bill.pay_amount_text && bill.pay_currency) {
      details=t(`🪙 Kirim tepat ${bill.pay_amount_text}`,`🪙 Send exactly ${bill.pay_amount_text}`)+` ${bill.pay_currency.toUpperCase()}\n${t("Jaringan","Network")}: ${bill.pay_network || "BSC"}\n${bill.pay_address}`;
    } else details=t("⏳ Tagihan sedang diperiksa. Jangan bayar dulu atau membuat tagihan kedua.","⏳ Invoice under review. Do not pay or create another invoice yet.");
    if (bill.status==="pending" && !bill.expired) rows.push([button(t("🔄 Perbarui status","🔄 Refresh status"),`wl:refresh:${bill.code}`)]);
    await show(`${t("💳 Isi Saldo","💳 Top up")} · ${bill.code}\n${t("Saldo Belanja","Shopping Balance")}: +${rp(bill.amount)}\n${details}\n${t("⏱ Batas waktu","⏱ Deadline")}: ${bill.expires_at} UTC`,[...rows,back]);
  };
  try {
    if (action==="review") {
      const hint=await getWalletLinkHint(db,tg,arg);
      await show(t(`🔗 Hubungkan Telegram ini ke akun AXVARA ${hint}? Konfirmasi hanya jika keduanya milikmu.`,`🔗 Link this Telegram to AXVARA ${hint}? Confirm only if both accounts are yours.`),
        [[button(t("✅ Konfirmasi","✅ Confirm"),`wl:ok:${arg}`,{style:"success"})],back]); return;
    }
    if (action==="ok") await consumeWalletLink(db,tg,arg);
    const view=await readLinkedTelegramWallet(db,tg);
    if (!view) {
      if (action==="link") {
        const url=`${origin()}/akun/telegram?request=${await issueWalletLinkRequest(db,tg)}&lang=${locale}`;
        const text=t("🔗 Masuk atau daftar di web, periksa kedua akun, lalu kembali untuk konfirmasi. Tautan pribadi berlaku 15 menit; jangan dibagikan.","🔗 Sign in or register on the web, review both accounts, then return to confirm. This private link expires in 15 minutes; do not share it.");
        if (process.env.NODE_ENV==="production") await show(text,[[{text:t("🔗 Hubungkan akun","🔗 Link account"),url}],back]);
        else await show(`${text}\n\n${url}`,[back],true);
      } else await show(t("👛 Wallet\nHubungkan akun untuk menyimpan saldo. Kamu tetap bisa belanja tanpa menautkan akun.","👛 Wallet\nLink an account before storing money. You can still shop as a guest."),[[button(t("🔗 Hubungkan akun","🔗 Link account"),"wl:link",{style:"success"})],menu]);
      return;
    }
    if (action==="history") {
      const lines=view.history.map(e=>`${e.amount>0?"+":"−"}${rp(Math.abs(e.amount))} · ${e.wallet_kind==="affiliate"?"Affiliate":t("Belanja","Shopping")} · ${walletActivityLabel(e.reason,locale)}\n${e.reference??""} · ${e.created_at} UTC`);
      await show([t("🧾 Riwayat Wallet","🧾 Wallet activity"),...lines.length?lines:[t("Belum ada transaksi.","No transactions yet.")]].join("\n\n"),[back]); return;
    }
    if (action==="pay" && (method==="qris" || method==="crypto")) {
      await displayBill(await getOrCreateWalletTopup(db,tg,Number(arg),method,intent,locale)); return;
    }
    if (action==="refresh") {
      const bill=await refreshWalletTopup(db,tg,arg);
      if (bill) await displayBill(bill); else await show(t("⚠ Tagihan tidak ditemukan.","⚠ Invoice not found."),[back]);
      return;
    }
    const pending=await getPendingWalletTopup(db,tg);
    if (pending && ["amounts","method","bill"].includes(action)) { await displayBill(pending); return; }
    if (action==="amounts") {
      const rows:InlineKeyboardButton[][]=[];
      for (let i=0;i<TOPUP_AMOUNTS.length;i+=2) rows.push(TOPUP_AMOUNTS.slice(i,i+2).map(n=>button(`💰 ${rp(n)}`,`wl:method:${n}`)));
      await show(t("💳 Berapa rupiah yang ingin ditambahkan ke Saldo Belanja?","💳 How much would you like to add to your Shopping Balance?"),[...rows,back]); return;
    }
    if (action==="method" && TOPUP_AMOUNTS.includes(Number(arg))) {
      const id=crypto.randomUUID().replace(/-/g,"").slice(0,16);
      await show(`${t("💳 Isi Saldo Belanja","💳 Top up Shopping Balance")} · ${rp(Number(arg))}\n${t("Pilih metode pembayaran.","Choose a payment method.")}`,
        [[button("QRIS",`wl:pay:${arg}:qris:${id}`,brandIcon("qris")),button("Crypto · USDT (BSC)",`wl:pay:${arg}:crypto:${id}`,brandIcon("USDT"))],back]); return;
    }
    await show(`👛 Wallet\n\n${t("Saldo Belanja","Shopping Balance")}: ${rp(view.shopping)}\n${t("Saldo Affiliate","Affiliate Balance")}: ${rp(view.affiliate)}`,
      [[button(t("➕ Isi Saldo","➕ Top up"),"wl:amounts",{style:"success"}),button(t("🧾 Riwayat","🧾 Activity"),"wl:history")],...(pending?[[button(t("🧾 Lihat tagihan","🧾 View invoice"),"wl:bill")]]:[]),menu]);
  } catch(error) {
    const msg=String(error);
    const text=msg.includes("wallet_method_unavailable")?t("Metode ini belum tersedia untuk nominal tersebut. Pilih nominal atau metode lain.","This method is unavailable for that amount. Choose another amount or method."):
      msg.includes("wallet_link_invalid")?t("Tautan tidak berlaku. Mulai lagi dari Wallet di chat asal.","Invalid or expired link. Start again from Wallet in the original chat."):
      msg.includes("wallet_link_conflict")?t("Akun tidak dapat ditautkan. Akun yang sudah ada tidak diganti atau digabung.","Cannot link accounts. Existing accounts are not replaced or merged."):
      t("Wallet belum bisa dimuat. Buka kembali untuk melihat status terakhir.","Could not load Wallet. Open it again to check its latest status.");
    await show(text,[back]);
  }
}
