import { isBuyerAccountEnabled } from "@/lib/buyer-account/config";
import { createDatabaseAccess } from "@/lib/db-access";
import { telegramSenderLocale } from "@/lib/telegram/preferences";
import { brandIcon } from "@/lib/telegram/app-logo-emoji";
import { privateWalletMessage, walletAmount, walletActivityLabel } from "@/lib/i18n/wallet";
import type { InlineKeyboardButton } from "@/lib/telegram/types";
import { consumeWalletLink, getWalletLinkHint, issueWalletLinkRequest, readLinkedTelegramWallet } from "@/lib/wallet/link";
import { getOrCreateWalletTopup, getPendingWalletTopup, listWalletTopupOptions, refreshWalletTopup, TOPUP_AMOUNTS, type TopupBill, type TopupMethod } from "@/lib/wallet/topups";
import { cancelGuardForBinancePayRow, cancelGuardForNowpaymentsRow } from "@/lib/payments/payment-view";
import { walletTopupBillActionRows } from "@/lib/telegram/keyboards";
import { replaceWithText, sendCachedPhoto, type ScreenSourceMeta } from "./shared";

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
  const displayBill=async (bill:TopupBill, isFreshCreate = false)=>{
    const rows:InlineKeyboardButton[][]=[];
    let details:string;
    let htmlBody:string|null=null;
    const isUnderReview = /manual_review|partial|underpaid|late|unknown|race/i.test(String(bill.last_error ?? ""));
    const canAct = bill.status==="pending" && !bill.expired && bill.payment_status!=="paid";
    if (bill.payment_status==="paid") details=t("✅ Pembayaran diterima. Saldo sudah masuk.","✅ Payment received. Balance credited.");
    else if (isUnderReview) details=t("⏳ Tagihan sedang diperiksa manual oleh admin. Jangan bayar lagi atau membuat tagihan kedua.","⏳ Invoice is under manual admin review. Do not pay again or create another invoice.");
    else if (bill.expired || bill.status!=="pending") details=t("⚠ Tagihan tidak aktif. Jangan bayar.","⚠ Invoice no longer active. Do not pay.");
    else if (!bill.last_error && bill.tx_status==="pending" && bill.provider==="binance_pay" && bill.pay_amount_text && bill.recipient_id) {
      const idCopy = `<code>${esc(bill.recipient_id)}</code>`;
      const amtCopy = `<code>${esc(bill.pay_amount_text)}</code>`;
      const rName = esc(bill.recipient_name || "AXVARA");
      htmlBody = [
        `<b>💛 ${esc(t("Isi Saldo · Binance Pay (USDT)", "Top Up · Binance Pay (USDT)"))}</b>`,
        `<code>${esc(bill.code)}</code>`,
        `${esc(t("Saldo Belanja", "Shopping Balance"))}: +${esc(rp(bill.amount))}`,
        ``,
        `<b>Binance ID:</b> ${idCopy}`,
        `<b>${esc(t("Nominal PERSIS", "EXACT Amount"))}:</b> ${amtCopy} USDT`,
        `<b>${esc(t("Penerima", "Recipient"))}:</b> ${rName}`,
        `<i>${esc(t("(Tanpa memo/catatan · 0% biaya jaringan)", "(No memo/note · 0% network fee)"))}</i>`,
        ``,
        t(
          "💡 Transfer <b>nominal PERSIS</b> (termasuk 4 desimal) dalam <b>USDT</b> agar otomatis masuk 20–60 detik. Jika terlanjur membulatkan nominal, klik tombol <b>Sudah bayar? Masukkan Order ID</b> di bawah.",
          "💡 Transfer the <b>EXACT amount</b> (incl. 4 decimals) in <b>USDT</b> for auto-detection in 20–60s. If you rounded the decimals, tap <b>Already paid? Enter Order ID</b> below.",
        ),
        `⏱ ${esc(t("Batas waktu", "Deadline"))}: ${esc(bill.expires_at)} UTC`,
      ].join("\n");
      details = "";
    } else if (!bill.last_error && bill.tx_status==="pending" && bill.method==="qris" && bill.qris_url && bill.payable_amount) {
      const url=`${origin()}/api/payments/qris/${bill.code}/image`;
      details=t(`📱 Bayar tepat ${rp(bill.payable_amount)} melalui QRIS.`,`📱 Pay exactly ${rp(bill.payable_amount)} via QRIS.`);
      if (process.env.NODE_ENV==="production") rows.push([{text:t("📱 Buka QRIS","📱 Open QRIS"),url}]); else details+=`\n${url}`;
    } else if (!bill.last_error && bill.tx_status==="pending" && bill.method==="crypto" && bill.pay_address && bill.pay_amount_text && bill.pay_currency) {
      const netLabel = bill.network_label || bill.pay_network || "BNB Smart Chain";
      htmlBody = [
        `<b>🪙 ${esc(t("Isi Saldo · Crypto", "Top Up · Crypto"))}</b> · <code>${esc(bill.code)}</code>`,
        `${esc(t("Saldo Belanja", "Shopping Balance"))}: +${esc(rp(bill.amount))}`,
        ``,
        `${esc(t("Kirim tepat", "Send exactly"))} <b><code>${esc(bill.pay_amount_text)}</code> ${esc(bill.pay_currency.toUpperCase())}</b>`,
        `${esc(t("Jaringan", "Network"))}: <b>${esc(netLabel)}</b>`,
        `${esc(t("Alamat", "Address"))}: <code>${esc(bill.pay_address)}</code>`,
        `⏱ ${esc(t("Batas waktu", "Deadline"))}: ${esc(bill.expires_at)} UTC`,
      ].join("\n");
      details = "";
    } else details=t("⏳ Tagihan sedang diperiksa. Jangan bayar dulu atau membuat tagihan kedua.","⏳ Invoice under review. Do not pay or create another invoice yet.");
    if (canAct && !isUnderReview && bill.provider === "binance_pay") {
      rows.push([button(t("🔎 Sudah bayar? Masukkan Order ID", "🔎 Already paid? Enter Order ID"), `wl:bnpid:${bill.code}`, { style: "primary" })]);
    }
    rows.push(...walletTopupBillActionRows({
      orderCode: bill.code,
      canRefresh: canAct,
      canCancel: canAct && !isUnderReview,
      locale,
    }));
    const fullKeyboard = [...rows, back];
    if (htmlBody && bill.provider === "binance_pay" && bill.qr_image_url && isFreshCreate && process.env.NODE_ENV === "production") {
      const qrUrl = `${origin()}${bill.qr_image_url}`;
      const photoRes = await sendCachedPhoto({
        chat_id: chatId,
        photo: qrUrl,
        caption: htmlBody,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: fullKeyboard },
      }).catch(() => ({ ok: false as const, error_code: undefined as number | undefined }));
      if (photoRes.ok) {
        if (messageId && messageId > 0) {
          const { deleteMessage } = await import("@/lib/telegram/api");
          await deleteMessage(chatId, messageId).catch(() => {});
        }
        return;
      }
      if (photoRes.error_code == null) return;
    }
    if (htmlBody) {
      await replaceWithText({
        chat_id: chatId,
        message_id: messageId,
        text: htmlBody,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: fullKeyboard },
      }, source);
      return;
    }
    await show(`${t("💳 Isi Saldo","💳 Top up")} · ${bill.code}\n${t("Saldo Belanja","Shopping Balance")}: +${rp(bill.amount)}\n${details}\n${t("⏱ Batas waktu","⏱ Deadline")}: ${bill.expires_at} UTC`, fullKeyboard);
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
    if (action==="bnpid" && arg) {
      const { promptBinancePayOrderId } = await import("./binance-pay-verify");
      await promptBinancePayOrderId(chatId, messageId ?? 0, arg, { id: from.id, first_name: "" }, "wallet", locale);
      return;
    }
    if (action==="bnpid_cancel" && arg) {
      const { cancelBinancePayOrderIdPrompt } = await import("./binance-pay-verify");
      await cancelBinancePayOrderIdPrompt(chatId, messageId ?? 0, arg, { id: from.id, first_name: "" }, "wallet", locale);
      return;
    }
    if (action==="pay") {
      const resolvedMethod: TopupMethod | null =
        method === "qris" ? "qris"
        : method === "crypto" ? "crypto"
        : method === "bnp" || method === "binance_pay" ? "binance_pay"
        : method === "np_usdtbsc" ? "nowpayments:usdtbsc"
        : method === "np_usdtmatic" ? "nowpayments:usdtmatic"
        : method === "np_usdttrc20" ? "nowpayments:usdttrc20"
        : method === "np_usdtton" ? "nowpayments:usdtton"
        : null;
      if (resolvedMethod) {
        await displayBill(await getOrCreateWalletTopup(db, tg, Number(arg), resolvedMethod, intent, locale), true);
        return;
      }
    }
    if (action==="refresh") {
      const bill=await refreshWalletTopup(db,tg,arg);
      if (bill) await displayBill(bill); else await show(t("⚠ Tagihan tidak ditemukan.","⚠ Invoice not found."),[back]);
      return;
    }
    if (action==="cancel") {
      const targetCode = String(arg || "").trim().toUpperCase();
      if (!/^AXV-\d{8}-[A-F0-9]{8}$/.test(targetCode) || !db.d1) {
        await show(t("⚠ Tagihan tidak ditemukan.","⚠ Invoice not found."),[back]);
        return;
      }
      const row = await db.d1.prepare(
        `SELECT o.code, o.status, o.payment_status, o.paid_at,
                pt.provider AS payment_provider, pt.status AS tx_status,
                pt.provider_status_text, pt.actually_paid_text, pt.pay_amount_text,
                pt.provider_payment_id, pt.last_error AS payment_last_error, pt.paid_at AS tx_paid_at
           FROM wallet_accounts a
           JOIN wallet_topups w ON w.wallet_account_id=a.id
           JOIN orders o ON o.code=w.order_code
           LEFT JOIN payment_transactions pt ON pt.order_code=o.code
          WHERE a.buyer_id IS NOT NULL AND a.telegram_user_id=?
            AND o.code=? AND o.order_kind='wallet_topup'
          LIMIT 1`,
      ).bind(tg.id, targetCode).first() as Record<string, unknown> | null;
      if (!row) {
        await show(t("⚠ Tagihan tidak ditemukan.","⚠ Invoice not found."),[back]);
        return;
      }
      if (String(row.payment_provider ?? "") === "nowpayments") {
        const guard = cancelGuardForNowpaymentsRow({
          provider: row.payment_provider,
          provider_status_text: row.provider_status_text,
          actually_paid_text: row.actually_paid_text,
          pay_amount_text: row.pay_amount_text,
          last_error: row.payment_last_error,
        });
        if (guard.cancelBlocked) {
          await show(
            locale === "en"
              ? "⏳ Crypto payment is being confirmed or under review. Self-cancellation is unavailable — contact admin if funds were not sent."
              : (guard.reason || "⏳ Pembayaran sedang diperiksa; pembatalan tidak tersedia."),
            [back],
          );
          return;
        }
      }
      if (String(row.payment_provider ?? "") === "binance_pay") {
        const guard = cancelGuardForBinancePayRow({
          provider: row.payment_provider,
          provider_payment_id: row.provider_payment_id,
          last_error: row.payment_last_error,
          paid_at: row.tx_paid_at ?? row.paid_at,
        });
        if (guard.cancelBlocked) {
          await show(
            locale === "en"
              ? "⏳ Binance Pay payment is under review. Self-cancellation is unavailable — contact admin if needed."
              : (guard.reason || "⏳ Pembayaran sedang diperiksa; pembatalan tidak tersedia."),
            [back],
          );
          return;
        }
      }
      if (
        (row.payment_provider === "sekalipay_gateway" &&
          (row.payment_last_error ||
            row.tx_paid_at ||
            ["paid", "completed"].includes(String(row.provider_status_text ?? "").toLowerCase()))) ||
        /manual_review|partial|underpaid|late|unknown|race/i.test(String(row.payment_last_error ?? "")) ||
        row.paid_at ||
        row.tx_paid_at
      ) {
        await show(
          t(
            "⏳ Pembayaran sedang diperiksa; pembatalan mandiri tidak tersedia.",
            "⏳ Payment is under review; self-cancellation is unavailable.",
          ),
          [back],
        );
        return;
      }
      if (String(row.status) !== "pending" || !["unpaid", "pending"].includes(String(row.payment_status))) {
        await show(
          t(
            "❌ Tagihan isi saldo sudah tidak aktif atau telah selesai.",
            "❌ This top-up invoice is no longer pending.",
          ),
          [back],
        );
        return;
      }
      const guardId = `${targetCode}:wallet-topup-cancel:${crypto.randomUUID()}`;
      try {
        await db.d1.batch([
          db.d1.prepare(
            `INSERT INTO operation_guards(operation_id, valid)
             SELECT ?, CASE WHEN EXISTS(
               SELECT 1 FROM wallet_accounts a
               JOIN wallet_topups w ON w.wallet_account_id=a.id
               JOIN orders o ON o.code=w.order_code
               WHERE a.buyer_id IS NOT NULL AND a.telegram_user_id=?
                 AND o.code=? AND o.order_kind='wallet_topup'
                 AND o.status='pending' AND o.payment_status IN ('unpaid','pending') AND o.paid_at IS NULL
             ) AND NOT EXISTS(
               SELECT 1 FROM payment_transactions pt
               WHERE pt.order_code=?
                 AND (
                   pt.status NOT IN ('initializing','pending','unpaid','expired','failed','cancelled')
                   OR pt.paid_at IS NOT NULL
                   OR COALESCE(pt.last_error,'') LIKE '%manual_review%'
                   OR (pt.provider='nowpayments' AND (
                     LOWER(COALESCE(pt.provider_status_text,'')) NOT IN ('','waiting','expired')
                     OR COALESCE(pt.actually_paid_text,'') NOT IN ('','0','0.0','0.00')
                   ))
                   OR (pt.provider='binance_pay' AND (
                     COALESCE(pt.last_error,'') != ''
                     OR COALESCE(pt.provider_payment_id,'') != ''
                   ))
                   OR (pt.provider='sekalipay_gateway' AND (
                     COALESCE(pt.last_error,'') != ''
                     OR LOWER(COALESCE(pt.provider_status_text,'')) IN ('paid','completed')
                   ))
                 )
             ) THEN 1 ELSE 0 END`,
          ).bind(guardId, tg.id, targetCode, targetCode),
          db.d1.prepare(
            `UPDATE payment_transactions SET status='cancelled', updated_at=datetime('now')
              WHERE order_code=? AND status IN ('initializing','pending','unpaid','expired')`,
          ).bind(targetCode),
          db.d1.prepare(
            `UPDATE orders SET status='dibatalkan', payment_status='failed', updated_at=datetime('now')
              WHERE code=? AND order_kind='wallet_topup' AND status='pending'
                AND payment_status IN ('unpaid','pending') AND paid_at IS NULL`,
          ).bind(targetCode),
          db.d1.prepare(`DELETE FROM operation_guards WHERE operation_id=?`).bind(guardId),
        ]);
      } catch {
        await show(
          t(
            "❌ Tagihan tidak dapat dibatalkan karena statusnya baru saja berubah.",
            "❌ Invoice could not be cancelled because its status just changed.",
          ),
          [back],
        );
        return;
      }
      await show(
        t(
          `✅ Tagihan isi saldo ${targetCode} berhasil dibatalkan. Kamu bisa membuat nominal baru kapan saja.`,
          `✅ Top-up invoice ${targetCode} has been cancelled. You can create a new top-up anytime.`,
        ),
        [[button(t("➕ Isi Saldo","➕ Top up"),"wl:amounts",{style:"success"})], back],
      );
      return;
    }
    const pending=await getPendingWalletTopup(db,tg);
    if (pending && ["amounts","method","net","bill"].includes(action)) { await displayBill(pending); return; }
    if (action==="amounts") {
      const rows:InlineKeyboardButton[][]=[];
      for (let i=0;i<TOPUP_AMOUNTS.length;i+=2) rows.push(TOPUP_AMOUNTS.slice(i,i+2).map(n=>button(`💰 ${rp(n)}`,`wl:method:${n}`)));
      await show(t("💳 Berapa rupiah yang ingin ditambahkan ke Saldo Belanja?","💳 How much would you like to add to your Shopping Balance?"),[...rows,back]); return;
    }
    if (action==="method" && TOPUP_AMOUNTS.includes(Number(arg))) {
      const amt = Number(arg);
      const id = crypto.randomUUID().replace(/-/g,"").slice(0,16);
      const opts = await listWalletTopupOptions(db, amt);
      const methodRows: InlineKeyboardButton[][] = [];
      if (opts.qris) {
        methodRows.push([button("QRIS", `wl:pay:${amt}:qris:${id}`, brandIcon("qris"))]);
      }
      if (opts.binance_pay && opts.binance_pay_offer) {
        methodRows.push([button(`💛 Binance Pay · ${opts.binance_pay_offer.amount_text} USDT`, `wl:pay:${amt}:bnp:${id}`)]);
      }
      if (opts.crypto) {
        const availCount = opts.crypto_options.filter((c) => c.available).length;
        const firstAvail = opts.crypto_options.find((c) => c.available);
        const label = availCount > 1
          ? t(`Crypto · USDT (${availCount} jaringan)`, `Crypto · USDT (${availCount} networks)`)
          : firstAvail
            ? `Crypto · USDT (${firstAvail.network_label})`
            : "Crypto · USDT";
        const cbData = availCount > 1
          ? `wl:net:${amt}`
          : firstAvail
            ? `wl:pay:${amt}:np_${firstAvail.ticker}:${id}`
            : `wl:pay:${amt}:crypto:${id}`;
        methodRows.push([button(label, cbData, brandIcon("USDT"))]);
      }
      if (methodRows.length === 0) {
        methodRows.push([button("QRIS", `wl:pay:${amt}:qris:${id}`, brandIcon("qris")), button("Crypto · USDT (BSC)", `wl:pay:${amt}:crypto:${id}`, brandIcon("USDT"))]);
      }
      await show(`${t("💳 Isi Saldo Belanja","💳 Top up Shopping Balance")} · ${rp(amt)}\n${t("Pilih metode pembayaran.","Choose a payment method.")}`,
        [...methodRows, back]); return;
    }
    if (action==="net" && TOPUP_AMOUNTS.includes(Number(arg))) {
      const amt = Number(arg);
      const id = crypto.randomUUID().replace(/-/g,"").slice(0,16);
      const opts = await listWalletTopupOptions(db, amt);
      const avail = opts.crypto_options.filter((c) => c.available);
      const netRows: InlineKeyboardButton[][] = avail.map((c) => [
        button(
          `USDT · ${c.network_label}${c.amount_text ? ` · $${c.amount_text}` : ""}`,
          `wl:pay:${amt}:np_${c.ticker}:${id}`,
          brandIcon("USDT"),
        ),
      ]);
      const belowMin = opts.crypto_options.filter((c) => !c.available && c.min_total_text);
      const note = belowMin.length
        ? `\n\n${t("Belum tersedia untuk nominal ini:", "Unavailable for this amount:")}\n` +
          belowMin.map((c) => `• USDT ${c.network_label} (min. US$${c.min_total_text})`).join("\n")
        : "";
      await show(
        `${t("🪙 Pilih Jaringan USDT", "🪙 Choose USDT Network")} · ${rp(amt)}${note}`,
        [...netRows, [button(t("◀️ Pilih metode lain", "◀️ Other methods"), `wl:method:${amt}`)], back],
      );
      return;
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
