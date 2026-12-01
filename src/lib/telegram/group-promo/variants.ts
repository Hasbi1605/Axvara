// src/lib/telegram/group-promo/variants.ts — Varian teks promo untuk share ke grup
// Telegram (userbot). Murni (tanpa D1/jaringan): HTML promo channel -> varian
// `text` (tanpa link), `en` (USD + link CTA) dan `en_text` (USD + mention CTA).
//
// Kamus EN menutup SEMUA kalimat/label tetap dari promo-digest.ts (Market pagi/sore),
// promo-games-pedia.ts (Games A/B/C, Pedia A/B/C) dan label metrik Pedia. Teks dinamis
// dari katalog (nama produk/game/paket, nama kategori di luar taksonomi baku) tidak
// diterjemahkan. Semua nominal "Rp…" dikonversi ke USD memakai kurs segar.

import { USD_FX_MAX_AGE_MS, idrToUsdCents, type FxSnapshot } from "@/lib/payments/fx";
import { formatUsdCents } from "@/lib/i18n/format";
import { SITE } from "@/lib/site";
import { escapeHtml } from "@/lib/telegram/messages/format";
import { PLAIN_EMOJI_MARK } from "@/lib/telegram/custom-emoji";
import { TELEGRAM_MESSAGE_MAX_CHARS, telegramVisibleLength } from "@/lib/telegram/promo-digest";

export type VariantLinks = { botUsername: string; channelUsername: string };

const defaultLinks = (): VariantLinks => ({ botUsername: SITE.adminTelegram, channelUsername: SITE.channelTelegram });

// ---------------------------------------------------------------------------
// Kamus EN
// ---------------------------------------------------------------------------

/** [Indonesia (persis seperti keluaran template), Inggris]. Pencocokan tidak peka huruf besar/kecil. */
export const EN_PHRASES: ReadonlyArray<readonly [string, string]> = [
  // Market pagi/sore (promo-digest.ts)
  ["PRODUK AXVARA READY PAGI INI", "AXVARA PRODUCTS READY THIS MORNING"],
  ["PRODUK AXVARA READY SORE INI", "AXVARA PRODUCTS READY THIS EVENING"],
  ["Sedia semua kebutuhan aplikasi dan tools premium favorit anda.", "Everything you need in your favorite premium apps and tools."],
  ["Murah, mudah, cepat, dan bergaransi.", "Affordable, easy, fast, and warranty-backed."],
  ["AI &amp; Chatbot", "AI &amp; Chatbot"],
  ["Streaming &amp; Hiburan", "Streaming &amp; Entertainment"],
  ["Produktivitas &amp; Office", "Productivity &amp; Office"],
  ["Desain &amp; Video", "Design &amp; Video"],
  ["Developer &amp; Tools", "Developer &amp; Tools"],
  ["Bundle Hemat", "Bundle Deals"],
  ["Produk Premium", "Premium Products"],
  ["Order melalui Website:", "Order via Website:"],
  ["Order melalui Bot Telegram:", "Order via Telegram Bot:"],
  ["naikkan followers, likes & views", "boost your followers, likes & views"],

  // Games A/B/C (promo-games-pedia.ts)
  ["HARGA TOP UP GAME HARI INI", "TODAY'S GAME TOP-UP PRICES"],
  ["Diamond, UC, dan voucher game favorit tanpa ribet.", "Diamonds, UC, and your favorite game vouchers, no hassle."],
  ["Masukkan ID, bayar QRIS, top up diproses otomatis.", "Enter your ID, pay via QRIS, and your top-up is processed automatically."],
  ["Masih banyak game lain di katalog, tinggal pilih tombol di bawah.", "Plenty more games in the catalog, just use the links below."],
  ["GAME PILIHAN HARI INI:", "GAME OF THE DAY:"],
  ["Nominal yang sering dibeli", "Popular amounts"],
  ["Lihat semua nominal lewat tombol di bawah.", "See all amounts via the links below."],
  ["TOP UP GAME, MULAI DARI", "GAME TOP-UP, STARTING FROM"],
  ["Bayar QRIS, top up diproses otomatis. Daftar lengkap di tombol bawah.", "Pay via QRIS, top-ups are processed automatically. Full list via the links below."],
  ["Lagi push rank? Diamond MLBB tinggal ketik ID dan bayar QRIS, nggak perlu antre top up di tempat lain.", "Pushing rank? MLBB diamonds are just an ID and a QRIS payment away, no need to queue at other top-up shops."],
  ["Mau skin atau bundle baru? Isi diamond Free Fire sekarang, harga nominal kecil sampai besar tersedia.", "Want a new skin or bundle? Top up Free Fire diamonds now, from small to large amounts."],
  ["Main Free Fire MAX tiap hari? Diamond-nya bisa langsung diisi dari sini.", "Playing Free Fire MAX every day? Top up its diamonds right from here."],
  ["Mau Royale Pass atau crate baru? Top up UC PUBG Mobile cukup dengan ID pemain.", "Want the Royale Pass or a new crate? Top up PUBG Mobile UC with just your player ID."],
  ["Banner baru sudah jalan. Genesis Crystal tinggal pilih nominal dan masukkan UID.", "A new banner is live. Just pick an amount of Genesis Crystals and enter your UID."],
  ["Token Honor of Kings siap buat skin favorit, pilih nominal lalu bayar QRIS.", "Honor of Kings tokens are ready for your favorite skins, pick an amount then pay via QRIS."],
  ["Butuh VP buat skin atau battle pass? Pilih nominal Valorant Points di bawah.", "Need VP for skins or the battle pass? Pick a Valorant Points amount below."],
  ["Mau CP buat battle pass CODM? Pilih nominal, masukkan ID, selesai.", "Want CP for the CODM battle pass? Pick an amount, enter your ID, done."],
  ["Stock Oneiric Shard buat tarik karakter baru? Nominal populer ada di bawah.", "Stocking up on Oneiric Shards to pull new characters? Popular amounts are below."],
  ["Main Magic Chess Go Go? Diamond-nya tersedia dari nominal kecil.", "Playing Magic Chess Go Go? Diamonds are available starting from small amounts."],
  ["Membership Mingguan", "Weekly Membership"],

  // Pedia A/B/C
  ["AXVARA PEDIA: NAIKKAN SOSMED KAMU", "AXVARA PEDIA: BOOST YOUR SOCIAL MEDIA"],
  ["Followers, likes, dan views untuk akun sosmed kamu.", "Followers, likes, and views for your social media accounts."],
  ["Tempel link, bayar QRIS, pesanan jalan otomatis.", "Paste your link, pay via QRIS, and your order runs automatically."],
  ["Jumlah bisa kamu atur sendiri, tidak harus 1.000. Ada pilihan Indonesia, global, dan layanan dengan refill.", "Set any quantity you like, it doesn't have to be 1,000. Indonesia, global, and refill-backed options available."],
  ["PAKET FAVORIT AXVARA PEDIA", "AXVARA PEDIA FAVORITE PACKAGES"],
  ["Layanan yang paling sering dipilih, lengkap dengan garansi refill dari layanan.", "Our most popular services, with the refill guarantee from each service."],
  ["Syarat refill mengikuti ketentuan tiap layanan di halaman order.", "Refill terms follow each service's terms on the order page."],
  ["Refill seumur hidup", "Lifetime refill"],
  ["Drop rendah", "Low drop"],
  ["Campuran", "Mixed"],
  ["AXVARA PEDIA, HARGA PER 1.000", "AXVARA PEDIA, PRICE PER 1,000"],
  ["Harga mulai dari, tergantung layanan yang dipilih. Pesan lewat tombol di bawah.", "Starting prices, depending on the selected service. Order via the links below."],
  // Label metrik Pedia (PEDIA_METRIC_LABEL) yang berbahasa Indonesia
  ["Tayangan", "Views"],
  ["Subscriber", "Subscribers"],
  ["Kunjungan profil", "Profile visits"],
  ["Pendengar bulanan", "Monthly listeners"],
  ["Komentar", "Comments"],
  ["Koneksi", "Connections"],
  ["Traffic website", "Website traffic"],
];

/** Pola berparameter (nama game/hari dinamis). Dijalankan sebelum kamus statis. */
const EN_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/Top up (.+?) tinggal pilih nominal, masukkan ID, lalu bayar QRIS\./g, "Top up $1: just pick an amount, enter your ID, then pay via QRIS."],
  [/Mulai dari (Rp[\d.]+) untuk nominal paling kecil\./g, "Starting from $1 for the smallest amount."],
  [/Refill (\d+) hari/g, "$1-day refill"],
  // "— mulai Rp1.700" (Games C, Pedia A); catatan kecepatan dinamis ("Mulai 0–4 jam") tidak disentuh.
  [/\bmulai (?=Rp\d)/g, "from "],
  [/\bMulai (?=Rp\d)/g, "From "],
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PHRASE_MAP = new Map(EN_PHRASES.map(([id, en]) => [id.toLowerCase(), [id, en] as const]));
const PHRASE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...EN_PHRASES].map(([id]) => id).sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);

function upperKeepEntities(text: string): string {
  return text.replace(/&[#A-Za-z0-9]+;|[^&]+|&/g, (part) => (part.startsWith("&") ? part : part.toUpperCase()));
}

function caseLike(match: string, source: string, translation: string): string {
  if (match === source) return translation;
  // Entitas ("&amp;") tetap huruf kecil pada teks yang sudah di-uppercase builder: abaikan saat menilai.
  const plain = match.replace(/&[#A-Za-z0-9]+;/g, "");
  const letters = plain.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 2 && plain === plain.toUpperCase()) return upperKeepEntities(translation);
  if (/^[a-z]/.test(match) && /^[A-Z][a-z]/.test(translation)) return translation[0].toLowerCase() + translation.slice(1);
  return translation;
}

function translateSegment(segment: string): string {
  let out = segment;
  for (const [pattern, replacement] of EN_PATTERNS) out = out.replace(pattern, replacement);
  out = out.replace(PHRASE_RE, (match) => {
    const entry = PHRASE_MAP.get(match.toLowerCase());
    return entry ? caseLike(match, entry[0], entry[1]) : match;
  });
  // Pemisah ribuan format Indonesia pada kuantitas Pedia ("/1.000", "1.000 followers").
  out = out.replace(/\/1\.000(?!\d)/g, "/1,000");
  out = out.replace(/(^|\n)(\d{1,3}(?:\.\d{3})+)(?= [a-z])/g, (_m, lead: string, num: string) => `${lead}${num.replace(/\./g, ",")}`);
  return out;
}

/** Hanya segmen teks di luar tag HTML yang diterjemahkan (atribut emoji/link aman). */
function mapTextSegments(html: string, fn: (text: string) => string): string {
  return html.split(/(<[^>]*>)/).map((part) => (part.startsWith("<") && part.endsWith(">") ? part : fn(part))).join("");
}

const RUPIAH_RE = /Rp\s?(\d{1,3}(?:\.\d{3})+|\d+)/g;

function convertPrices(html: string, fx: FxSnapshot): string | null {
  let failed = false;
  const out = mapTextSegments(html, (text) => text.replace(RUPIAH_RE, (_m, digits: string) => {
    const idr = Number(digits.replace(/\./g, ""));
    try {
      return formatUsdCents(idrToUsdCents(idr, fx), "en");
    } catch {
      failed = true;
      return _m;
    }
  }));
  return failed ? null : out;
}

function fxIsFresh(fx: FxSnapshot | null | undefined, nowMs: number): fx is FxSnapshot {
  if (!fx) return false;
  const at = Date.parse(fx.effectiveAt);
  return Number.isFinite(at) && at <= nowMs && nowMs - at <= USD_FX_MAX_AGE_MS;
}

// ---------------------------------------------------------------------------
// Pas ke batas 4096 karakter terlihat
// ---------------------------------------------------------------------------

const isProductLine = (line: string) => line.includes(" — ") && /(?:Rp|\$)\s?\d/.test(line);
const isHeaderLine = (line: string) => line.startsWith(PLAIN_EMOJI_MARK);

/**
 * Buang baris produk paling bawah sampai teks terlihat <= `maxVisible`. Tidak pernah
 * memotong di tengah baris/tag; header kategori yang jadi kosong ikut dibuang.
 */
export function fitVisible(html: string, maxVisible: number = TELEGRAM_MESSAGE_MAX_CHARS): string {
  if (telegramVisibleLength(html) <= maxVisible) return html;
  const lines = html.split("\n");
  while (telegramVisibleLength(lines.join("\n")) > maxVisible) {
    let idx = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (isProductLine(lines[i])) { idx = i; break; }
    }
    if (idx < 0) break;
    lines.splice(idx, 1);
    // Header yang kehilangan semua barisnya (diikuti kosong/header lain/akhir) ikut dibuang.
    for (let i = lines.length - 1; i >= 0; i--) {
      if (isHeaderLine(lines[i]) && (i === lines.length - 1 || lines[i + 1] === "" || isHeaderLine(lines[i + 1]))) lines.splice(i, 1);
    }
    for (let i = lines.length - 1; i > 0; i--) {
      if (lines[i] === "" && lines[i - 1] === "") lines.splice(i, 1);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Varian
// ---------------------------------------------------------------------------

/** Baris ajakan untuk varian teks: mention (tanpa link) agar lolos grup yang melarang link. */
export type CtaOptions = { includeChannel: boolean; plainEmoji?: boolean };
const WITH_CHANNEL: CtaOptions = { includeChannel: true };

/** `includeChannel=false`: hanya baris bot (grup yang menghapus teks promo channel). */
export function textCta(links: VariantLinks = defaultLinks(), options: CtaOptions = WITH_CHANNEL): string {
  const bot = `\n\n🛒 Order: @${links.botUsername}`;
  return options.includeChannel ? `${bot}\n📢 Channel: @${links.channelUsername}` : bot;
}

/** Ganti `<tg-emoji>` dengan emoji biasa (fallback di dalam tag). */
export function plainEmojiHtml(html: string): string {
  return html.replace(/<tg-emoji\b[^>]*>([\s\S]*?)<\/tg-emoji>/gi, "$1");
}

/** Varian tanpa channel: buang baris isi yang menyebut kata "channel" atau @mention channel. */
function stripChannelMentions(html: string, links: VariantLinks): string {
  const mention = `@${links.channelUsername}`.toLowerCase();
  return html
    .split("\n")
    .filter((line) => !/\bchannel\b/i.test(line) && !line.toLowerCase().includes(mention))
    .join("\n");
}

/** Baris ajakan EN dengan link (tombol hilang pada forward drop_author). */
export function enLinkCta(siteOrigin: string, links: VariantLinks = defaultLinks()): string {
  return `\n\n🛒 <a href="https://t.me/${links.botUsername}?start=beli">Order via Bot</a>` +
    ` · 🌐 <a href="${escapeHtml(siteOrigin)}">Website</a>` +
    ` · 📢 <a href="https://t.me/${links.channelUsername}">Channel</a>`;
}

/** Hapus `<a>` (sisakan teks), URL telanjang, dan rujukan "tombol di bawah" yang hilang di forward drop_author. */
function stripLinks(html: string): string {
  return html
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
    .replace(/[ \t]*:?[ \t]*https?:\/\/[^\s<]+/gi, "")
    .replace(/\bdi tombol bawah\b/gi, "di link bawah")
    .replace(/\btombol di bawah\b/gi, "link di bawah");
}

/**
 * Varian ID `text`: tanpa `<a>`/URL, tag `<b>`, `<i>`, `<tg-emoji>` dipertahankan,
 * ditutup baris mention Bot + Channel. Panjang terlihat dijaga <= 4096.
 */
export function toTextVariant(html: string, links: VariantLinks = defaultLinks(), options: CtaOptions = WITH_CHANNEL): string {
  const cta = textCta(links, options);
  let body = options.includeChannel ? stripLinks(html) : stripChannelMentions(stripLinks(html), links);
  if (options.plainEmoji) body = plainEmojiHtml(body);
  return fitVisible(body, TELEGRAM_MESSAGE_MAX_CHARS - telegramVisibleLength(cta)) + cta;
}

/**
 * Terjemahkan HTML promo ke Inggris + harga USD. `null` bila kurs tidak ada/basi
 * (jangan kirim EN dengan kurs tebakan). `reserve` = karakter terlihat yang disisakan
 * untuk baris CTA yang ditambahkan pemanggil.
 */
export function toEnglish(
  html: string,
  fx: FxSnapshot | null | undefined,
  options: { reserve?: number; nowMs?: number } = {},
): string | null {
  if (!fxIsFresh(fx, options.nowMs ?? Date.now())) return null;
  const translated = mapTextSegments(html, translateSegment);
  const priced = convertPrices(translated, fx);
  if (priced == null) return null;
  return fitVisible(priced, TELEGRAM_MESSAGE_MAX_CHARS - Math.max(0, options.reserve ?? 0));
}

/** Varian `en`: EN + USD + baris link CTA (dipakai dengan pratinjau banner). */
export function buildEnglishLinkVariant(
  html: string,
  fx: FxSnapshot | null | undefined,
  siteOrigin: string,
  links: VariantLinks = defaultLinks(),
  nowMs?: number,
): string | null {
  const cta = enLinkCta(siteOrigin, links);
  const body = toEnglish(html, fx, { reserve: telegramVisibleLength(cta), nowMs });
  return body == null ? null : body + cta;
}

/** Varian `en_text`: EN + USD tanpa link, ditutup mention Bot + Channel. */
export function buildEnglishTextVariant(
  html: string,
  fx: FxSnapshot | null | undefined,
  links: VariantLinks = defaultLinks(),
  nowMs?: number,
  options: CtaOptions = WITH_CHANNEL,
): string | null {
  const cta = textCta(links, options);
  const body = toEnglish(html, fx, { reserve: telegramVisibleLength(cta), nowMs });
  return body == null ? null : toTextVariant(body, links, options);
}
