// src/lib/telegram/promo-games-pedia.ts — Alternatif promo harian Channel untuk
// AXVARA Games dan Axvara Pedia (3 format per layanan, A/B/C). Fungsi murni:
// data katalog dilempar dari luar (belum terhubung ke cron/pengirim). Gaya
// mengikuti promo Market (`promo-digest.ts`): judul bold, garis pemisah,
// header kategori emoji standar (PLAIN_EMOJI_MARK), logo animasi via custom emoji,
// dan batas 4096 karakter terlihat (`telegramVisibleLength`).
import { siteOrigin } from "@/lib/site-url";
import { SITE } from "@/lib/site";
import { escapeHtml, formatRupiah } from "@/lib/telegram/messages/format";
import type { InlineKeyboardMarkup } from "@/lib/telegram/types";
import { PLAIN_EMOJI_MARK } from "@/lib/telegram/custom-emoji";
import { brandHtml } from "@/lib/telegram/app-logo-emoji";
import { regionFlagHtml } from "@/lib/telegram/flag-emoji";
import { GAME_ITEM_EMOJI, GAME_ITEM_EMOJI_ANIMATED, gameLogoHtml, gamesMarkHtml } from "@/lib/telegram/games-emoji";
import { gamesItemIcon } from "@/lib/games/item-icons";
import { PEDIA_METRIC_LABEL, pediaPlatform } from "@/lib/pedia/platforms";
import {
  TELEGRAM_MESSAGE_MAX_CHARS,
  TELEGRAM_PROMO_SEPARATOR_LEN,
  telegramVisibleLength,
} from "@/lib/telegram/promo-digest";

const SEPARATOR = "-".repeat(TELEGRAM_PROMO_SEPARATOR_LEN);

/** Gabungkan header + blok + penutup; buang blok paling bawah sampai muat. "" bila tak ada blok. */
function fit(header: string, blocks: string[], footer: string, maxLen: number, joiner = "\n\n"): string {
  const list = blocks.filter(Boolean);
  if (list.length === 0) return "";
  const build = (n: number) => [header, list.slice(0, n).join(joiner), footer].filter(Boolean).join("\n\n");
  for (let n = list.length; n >= 1; n--) {
    const text = build(n);
    if (telegramVisibleLength(text) <= maxLen) return text;
  }
  return build(1);
}

// ---------------------------------------------------------------------------
// GAMES
// ---------------------------------------------------------------------------

export type GamesPromoNominal = {
  name: string;
  price: number;
  /** ISO-2 bila nominal khusus region (mis. "ID"); null = umum. */
  regionCode?: string | null;
  /** Kategori varian katalog ("topup", "pass", …) — dipakai untuk memilih ikon. */
  category?: string | null;
};

export type GamesPromoGame = {
  slug: string;
  name: string;
  currency?: string | null;
  /** Harga terendah yang bisa dijual (katalog publik `min_price`). */
  minPrice: number | null;
  /** Nominal populer terpilih, urut harga naik. */
  nominals: GamesPromoNominal[];
  /** Satu membership/pass perwakilan (baris terakhir Games A); null/absen = tidak ada di katalog. */
  pass?: GamesPromoNominal | null;
};

/**
 * Nominal "populer" per game = jumlah yang paling sering dibeli pemain (bukan
 * nominal paling murah yang cuma 3–5 diamond). Token = angka awal nama varian
 * tanpa titik/spasi ("1.090 (980+110) …" → "1090"; "300+30 …" → "300+30").
 */
export const GAMES_PROMO_NOMINAL_TARGETS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "mobile-legends": ["86", "172", "257", "344"],
  "free-fire": ["70", "140", "355", "720"],
  "free-fire-max": ["70", "140", "355", "720"],
  "pubg-mobile": ["60", "325", "660", "1800"],
  "genshin-impact": ["60", "300+30", "980+110"],
  "honor-of-kings": ["80+8", "240", "400"],
  "valorant": ["1000", "1475", "2525"],
  "call-of-duty-mobile": ["53", "128", "321"],
  "honkai-star-rail": ["60", "330", "1090"],
  "magic-chess-go-go": ["19", "44", "85"],
});

/** Game yang dipakai Games A/C dan rotasi Spotlight B (urutan = urutan tampil). */
export const GAMES_PROMO_GAME_ORDER: readonly string[] = [
  "mobile-legends", "free-fire", "pubg-mobile", "genshin-impact", "honor-of-kings",
  "valorant", "call-of-duty-mobile", "honkai-star-rail", "magic-chess-go-go",
];

const nominalToken = (name: string): string | null => {
  const m = /^(?:go go\s+)?(\d[\d.]*(?:\s*\+\s*\d[\d.]*)?)/i.exec(name.trim());
  return m ? m[1].replace(/[.\s]/g, "") : null;
};

export type GamesPromoDetailProduct = {
  name: string;
  price: number;
  available: boolean;
  category?: string | null;
  region_code?: string | null;
  type_label?: string | null;
};

/**
 * Pass/membership pilihan per game (owner 29 Nov 2026). Game tanpa entri di sini
 * memakai pass standar termurah. Bundel "2x"/"X3" tidak pernah dipilih.
 */
export const GAMES_PROMO_PASS_PREFER: Readonly<Record<string, RegExp>> = Object.freeze({
  "mobile-legends": /\bweekly diamond pass\b/i,
  "free-fire": /\b(?:weekly membership|membership mingguan)\b/i,
  "free-fire-max": /\b(?:weekly membership|membership mingguan)\b/i,
  "genshin-impact": /\bblessing of the welkin moon\b/i,
  "honkai-star-rail": /\bexpress supply pass\b/i,
});

const PASS_NAME_RE = /\b(?:pass|membership|member|welkin|weekly|wdp|start?light|express supply|battle pass|prime|weekly card)\b/i;
const PASS_BUNDLE_RE = /\b\d+\s*x\b|\bx\s*\d+\b/i;
// Region tanpa kode ISO di katalog (region_code null) — bukan untuk akun Indonesia.
const UNMAPPED_REGION_RE = /^(?:europe|latin america)\b/i;

const isPromoPass = (p: GamesPromoDetailProduct): boolean => {
  const category = p.category ?? "topup";
  if (["first_topup", "pack", "promo", "special"].includes(category)) return false;
  return category === "pass" || PASS_NAME_RE.test(p.name);
};

/** Pass/membership tunggal termurah (Indonesia/umum) untuk Games A; null bila katalog tak punya. */
export function gamesPromoPassFromDetail(
  slug: string,
  products: readonly GamesPromoDetailProduct[],
): GamesPromoNominal | null {
  const prefer = GAMES_PROMO_PASS_PREFER[slug];
  const candidates = products
    .filter((p) => p.available && p.price > 0 && isPromoPass(p))
    .filter((p) => !p.region_code || p.region_code === "ID")
    .filter((p) => !UNMAPPED_REGION_RE.test(p.name) && !UNMAPPED_REGION_RE.test(p.type_label ?? ""))
    .filter((p) => !PASS_BUNDLE_RE.test(p.name));
  const preferred = prefer ? candidates.filter((p) => prefer.test(p.name)) : [];
  const pick = [...(preferred.length ? preferred : candidates)].sort((a, b) => a.price - b.price)[0];
  return pick
    ? { name: pick.name, price: pick.price, regionCode: pick.region_code ?? null, category: pick.category ?? "pass" }
    : null;
}

/** Jumlah unit token ("300+30" → 330) untuk mencegah dua nominal berjumlah sama. */
const tokenQty = (token: string): number => token.split("+").reduce((sum, part) => sum + Number(part), 0);

/**
 * Detail katalog publik → `GamesPromoGame`. Hanya varian tersedia kategori topup
 * region Indonesia/umum (SKU all region tanpa tipe ikut, tanpa bendera).
 * Sebaran harga (owner 29 Nov 2026): 1 nominal masuk termurah, 2 nominal populer
 * pertama dari target, lalu 1 paket besar (target terakhir); maksimal `count`,
 * jumlah unit tidak boleh kembar (yang lebih murah menang), urut harga naik.
 * Target kosong/kurang → isi dengan varian termurah >= Rp5.000.
 */
export function gamesPromoGameFromDetail(
  game: { slug: string; name: string; currency?: string | null },
  products: readonly GamesPromoDetailProduct[],
  minPrice: number | null,
  count = 4,
): GamesPromoGame {
  const pool = products
    .filter((p) => p.available && p.price > 0 && (p.category ?? "topup") === "topup")
    .filter((p) => !p.region_code || p.region_code === "ID")
    .filter((p) => nominalToken(p.name) != null);
  const qtyOf = (p: GamesPromoDetailProduct) => tokenQty(nominalToken(p.name) as string);
  const chosen: GamesPromoDetailProduct[] = [];
  const add = (p: GamesPromoDetailProduct | undefined) => {
    if (!p) return;
    const same = chosen.findIndex((c) => qtyOf(c) === qtyOf(p));
    if (same >= 0) {
      if (p.price < chosen[same].price) chosen[same] = p;
      return;
    }
    if (chosen.length < count) chosen.push(p);
  };
  // Harga sama → ambil jumlah terbanyak (mis. 3 vs 5 Diamond sama-sama Rp1.700).
  const cheapest = (list: readonly GamesPromoDetailProduct[]) =>
    [...list].sort((a, b) => a.price - b.price || qtyOf(b) - qtyOf(a))[0];

  add(cheapest(pool));
  const targets = GAMES_PROMO_NOMINAL_TARGETS[game.slug] ?? [];
  const ordered = targets.length > 2
    ? [targets[0], targets[1], targets[targets.length - 1], ...targets.slice(2, -1)]
    : [...targets];
  for (const target of ordered) {
    if (chosen.length >= count) break;
    add(cheapest(pool.filter((p) => nominalToken(p.name) === target)));
  }
  if (chosen.length < Math.min(3, count)) {
    for (const p of [...pool].sort((a, b) => a.price - b.price)) {
      if (chosen.length >= Math.min(3, count)) break;
      if (p.price >= 5000 && !chosen.some((c) => c.price === p.price)) add(p);
    }
  }
  const nominals = chosen
    .sort((a, b) => a.price - b.price)
    .map((p) => ({ name: p.name, price: p.price, regionCode: p.region_code ?? null, category: p.category ?? "topup" }));
  const pass = gamesPromoPassFromDetail(game.slug, products);
  return { slug: game.slug, name: game.name, currency: game.currency ?? null, minPrice, nominals, pass };
}

/** Rapikan nama varian untuk pembeli: buang awalan "Go Go " dan sufiks region "(Indonesia)"/"(ID)". */
export function gamesPromoNominalLabel(name: string): string {
  return name.replace(/^go go\s+/i, "").replace(/\s*\((?:indonesia|id)\)\s*$/i, "").trim();
}

function itemIconHtml(game: GamesPromoGame, nominal: GamesPromoNominal, index: number, total: number): string {
  const fallback = game.currency === "diamond" ? "💎" : "🪙";
  const file = gamesItemIcon(
    game.slug,
    { name: nominal.name, category: (nominal.category ?? "topup") as never },
    { index, total },
  ).split("/").pop()?.replace(/\.webp$/, "") ?? "";
  const id = GAME_ITEM_EMOJI_ANIMATED[file] ?? GAME_ITEM_EMOJI[file];
  const off = ["off", "false", "0"].includes((process.env.TELEGRAM_CUSTOM_EMOJI ?? "").trim().toLowerCase());
  return id && !off ? `<tg-emoji emoji-id="${id}">${fallback}</tg-emoji>` : fallback;
}

function nominalLine(game: GamesPromoGame, nominal: GamesPromoNominal, index: number, total: number): string {
  const flag = nominal.regionCode ? regionFlagHtml(nominal.regionCode) : null;
  return `${itemIconHtml(game, nominal, index, total)} ${escapeHtml(gamesPromoNominalLabel(nominal.name))}${flag ? ` ${flag}` : ""} — ${formatRupiah(nominal.price)}`;
}

const gamesTitle = (text: string) => `${gamesMarkHtml()} <b>${text}</b>`;
const gamesOf = (games: readonly GamesPromoGame[]) => games.filter((g) => g.nominals.length > 0 || g.minPrice != null);

/**
 * Games A — daftar harga: per game 2–4 nominal dari murah sampai paket besar,
 * lalu 1 membership/pass bila ada. Logo game + logo AXVARA Games berputar 3D;
 * tiap baris memakai ikon item web (animasi bila tersedia).
 */
export function gamesPromoA(games: readonly GamesPromoGame[], maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  const withNominals = games.filter((g) => g.nominals.length > 0);
  const header = [
    gamesTitle("HARGA TOP UP GAME HARI INI"),
    SEPARATOR,
    "Diamond, UC, dan voucher game favorit tanpa ribet.\nMasukkan ID, bayar QRIS, top up diproses otomatis.",
    SEPARATOR,
  ].join("\n");
  const blocks = withNominals.map((g) =>
    [`${PLAIN_EMOJI_MARK}${gameLogoHtml(g.slug)} <b>${escapeHtml(g.name.toUpperCase())}</b>`,
      ...g.nominals.map((n, i) => nominalLine(g, n, i, g.nominals.length)),
      ...(g.pass ? [nominalLine(g, g.pass, 0, 1)] : [])].join("\n"));
  return fit(header, blocks, "Masih banyak game lain di katalog, tinggal pilih tombol di bawah.", maxLen);
}

const SPOTLIGHT_HOOK: Readonly<Record<string, string>> = {
  "mobile-legends": "Lagi push rank? Diamond MLBB tinggal ketik ID dan bayar QRIS, nggak perlu antre top up di tempat lain.",
  "free-fire": "Mau skin atau bundle baru? Isi diamond Free Fire sekarang, harga nominal kecil sampai besar tersedia.",
  "free-fire-max": "Main Free Fire MAX tiap hari? Diamond-nya bisa langsung diisi dari sini.",
  "pubg-mobile": "Mau Royale Pass atau crate baru? Top up UC PUBG Mobile cukup dengan ID pemain.",
  "genshin-impact": "Banner baru sudah jalan. Genesis Crystal tinggal pilih nominal dan masukkan UID.",
  "honor-of-kings": "Token Honor of Kings siap buat skin favorit, pilih nominal lalu bayar QRIS.",
  "valorant": "Butuh VP buat skin atau battle pass? Pilih nominal Valorant Points di bawah.",
  "call-of-duty-mobile": "Mau CP buat battle pass CODM? Pilih nominal, masukkan ID, selesai.",
  "honkai-star-rail": "Stock Oneiric Shard buat tarik karakter baru? Nominal populer ada di bawah.",
  "magic-chess-go-go": "Main Magic Chess Go Go? Diamond-nya tersedia dari nominal kecil.",
};

/** Pilih game Spotlight berdasarkan tanggal (rotasi harian dari game yang punya nominal). */
export function pickGamesSpotlight(games: readonly GamesPromoGame[], now = new Date()): GamesPromoGame | null {
  const ready = games.filter((g) => g.nominals.length > 0);
  if (ready.length === 0) return null;
  const day = Math.floor((now.getTime() + 7 * 3_600_000) / 86_400_000);
  return ready[day % ready.length];
}

/** Games B — spotlight 1 game: kalimat pembuka + 3–4 nominal + info mulai dari. */
export function gamesPromoB(game: GamesPromoGame | null, maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  if (!game || game.nominals.length === 0) return "";
  const hook = escapeHtml(SPOTLIGHT_HOOK[game.slug] ?? `Top up ${game.name} tinggal pilih nominal, masukkan ID, lalu bayar QRIS.`);
  const header = [
    gamesTitle(`GAME PILIHAN HARI INI: ${escapeHtml(game.name.toUpperCase())}`),
    SEPARATOR,
    hook,
    SEPARATOR,
  ].join("\n");
  const lines = game.nominals.map((n, i) => nominalLine(game, n, i, game.nominals.length));
  const body = `${PLAIN_EMOJI_MARK}${gameLogoHtml(game.slug)} <b>Nominal yang sering dibeli</b>\n${lines.join("\n")}`;
  const footer = game.minPrice != null
    ? `Mulai dari ${formatRupiah(game.minPrice)} untuk nominal paling kecil. Lihat semua nominal lewat tombol di bawah.`
    : "Lihat semua nominal lewat tombol di bawah.";
  return fit(header, [body], footer, maxLen);
}

/** Games C — ringkas: satu baris per game "mulai dari Rp…". */
export function gamesPromoC(games: readonly GamesPromoGame[], maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  const rows = gamesOf(games).filter((g) => g.minPrice != null);
  const header = `${gamesTitle("TOP UP GAME, MULAI DARI")}\n${SEPARATOR}`;
  const lines = rows.map((g) => `${gameLogoHtml(g.slug)} ${escapeHtml(g.name)} — mulai ${formatRupiah(g.minPrice as number)}`);
  return fit(header, lines, "Bayar QRIS, top up diproses otomatis. Daftar lengkap di tombol bawah.", maxLen, "\n");
}

export function gamesPromoKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[
      { text: "🎮 Top Up di Bot", url: `https://t.me/${SITE.adminTelegram}?start=beli`, style: "success" },
      { text: "🌐 Website", url: `${siteOrigin()}/games`, style: "primary" },
    ]],
  };
}

// ---------------------------------------------------------------------------
// PEDIA
// ---------------------------------------------------------------------------

/** Satu baris layanan untuk Pedia A/C: harga terendah per 1.000 untuk platform+metrik. */
export type PediaPromoRow = {
  platform: string;
  metric: string;
  /** Harga jual terendah per 1.000 unit (Rp). */
  per1k: number;
};

/** Satu paket pilihan untuk Pedia B. */
export type PediaPromoPackage = {
  platform: string;
  metric: string;
  title: string;
  qty: number;
  price: number;
  per1k: number;
  /** Hari refill; 0/null = tanpa refill, >= 3650 = seumur hidup. */
  refillDays: number | null;
  speed: string | null;
  region: "indonesia" | "global" | "mixed" | null;
  dropLabel: "no_drop" | "less_drop" | "high_drop" | "unknown" | null;
};

type CatalogTierLike = {
  public_name?: string | null;
  price_per_1k?: number | null;
  refill_days: number;
  refill_mode?: "api" | "manual" | "none";
  drop_label?: "no_drop" | "less_drop" | "high_drop" | "unknown";
  speed_note?: string | null;
  region?: "indonesia" | "global" | "mixed";
  prices: Record<string, number>;
};
type CatalogProductLike = { slug: string; platform: string; metric: string; tiers: CatalogTierLike[] };

/** Produk inti yang ditampilkan di Pedia A/C (urutan = urutan tampil). */
export const PEDIA_PROMO_SLUGS: readonly string[] = [
  "followers-instagram", "likes-instagram", "views-reels-instagram",
  "followers-tiktok", "likes-tiktok", "views-tiktok",
  "subscriber-youtube", "likes-youtube", "views-youtube",
  "followers-facebook", "likes-facebook", "views-facebook",
  "members-telegram",
];

/** Paket pilihan Pedia B: produk yang dipilih, lalu tier dengan refill termurah. */
export const PEDIA_PROMO_FAVORITES: readonly string[] = [
  "followers-instagram", "followers-tiktok", "likes-instagram", "views-tiktok", "subscriber-youtube",
];

export function pediaPromoRowsFromCatalog(products: readonly CatalogProductLike[]): PediaPromoRow[] {
  const rows: PediaPromoRow[] = [];
  for (const slug of PEDIA_PROMO_SLUGS) {
    const product = products.find((p) => p.slug === slug);
    if (!product) continue;
    const prices = product.tiers.map((t) => Number(t.price_per_1k)).filter((n) => Number.isFinite(n) && n > 0);
    if (prices.length === 0) continue;
    rows.push({ platform: product.platform, metric: product.metric, per1k: Math.round(Math.min(...prices)) });
  }
  return rows;
}

export function pediaPromoPackagesFromCatalog(
  products: readonly CatalogProductLike[],
  slugs: readonly string[] = PEDIA_PROMO_FAVORITES,
): PediaPromoPackage[] {
  const out: PediaPromoPackage[] = [];
  for (const slug of slugs) {
    const product = products.find((p) => p.slug === slug);
    if (!product) continue;
    const priced = product.tiers.filter((t) => Number(t.price_per_1k) > 0 && Object.keys(t.prices).length > 0);
    // Pilih yang punya refill (>= 30 hari) dan bukan high drop, termurah; kalau tak ada, termurah apa adanya.
    const refilled = priced.filter((t) => t.refill_mode !== "none" && t.refill_days >= 30 && t.drop_label !== "high_drop");
    const pool = refilled.length ? refilled : priced;
    const tier = [...pool].sort((a, b) => Number(a.price_per_1k) - Number(b.price_per_1k))[0];
    if (!tier) continue;
    const qtyKey = tier.prices["1000"] != null ? "1000" : Object.keys(tier.prices).sort((a, b) => Number(a) - Number(b))[0];
    out.push({
      platform: product.platform,
      metric: product.metric,
      title: String(tier.public_name ?? product.slug),
      qty: Number(qtyKey),
      price: tier.prices[qtyKey],
      per1k: Math.round(Number(tier.price_per_1k)),
      refillDays: tier.refill_mode === "none" ? 0 : tier.refill_days,
      speed: tier.speed_note ?? null,
      region: tier.region ?? null,
      dropLabel: tier.drop_label ?? null,
    });
  }
  return out;
}

const platformLabel = (id: string): string => pediaPlatform(id)?.label ?? id;
const metricLabel = (id: string): string => PEDIA_METRIC_LABEL[id] ?? id;
const qtyText = (n: number): string => n.toLocaleString("id-ID");
const pediaTitle = (text: string) => `🚀 <b>${text}</b>`;

/** Pedia A — tabel layanan per platform: metrik + "mulai Rp… /1.000". */
export function pediaPromoA(rows: readonly PediaPromoRow[], maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  const header = [
    pediaTitle("AXVARA PEDIA: NAIKKAN SOSMED KAMU"),
    SEPARATOR,
    "Followers, likes, dan views untuk akun sosmed kamu.\nTempel link, bayar QRIS, pesanan jalan otomatis.",
    SEPARATOR,
  ].join("\n");
  const platforms: string[] = [];
  for (const row of rows) if (!platforms.includes(row.platform)) platforms.push(row.platform);
  const blocks = platforms.map((platform) =>
    [`${PLAIN_EMOJI_MARK}${brandHtml(platform, "📱")} <b>${escapeHtml(platformLabel(platform).toUpperCase())}</b>`,
      ...rows.filter((r) => r.platform === platform)
        .map((r) => `✅ ${escapeHtml(metricLabel(r.metric))} — mulai ${formatRupiah(r.per1k)}/1.000`)].join("\n"));
  return fit(header, blocks, "Jumlah bisa kamu atur sendiri, tidak harus 1.000. Ada pilihan Indonesia, global, dan layanan dengan refill.", maxLen);
}

function refillText(days: number | null): string | null {
  if (!days || days <= 0) return null;
  if (days >= 3650) return "Refill seumur hidup";
  return `Refill ${days} hari`;
}

const REGION_TEXT = { indonesia: "Indonesia", global: "Global", mixed: "Campuran" } as const;
const DROP_TEXT = { no_drop: "No drop", less_drop: "Drop rendah" } as const;

/** Pedia B — paket favorit: 3–5 layanan dengan manfaat nyata dari data (refill, region, kecepatan). */
export function pediaPromoB(packages: readonly PediaPromoPackage[], maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  const header = [
    pediaTitle("PAKET FAVORIT AXVARA PEDIA"),
    SEPARATOR,
    "Layanan yang paling sering dipilih, lengkap dengan garansi refill dari layanan.",
    SEPARATOR,
  ].join("\n");
  const numbers = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"];
  const blocks = packages.slice(0, 5).map((p, i) => {
    const perks = [
      refillText(p.refillDays),
      p.dropLabel === "no_drop" || p.dropLabel === "less_drop" ? DROP_TEXT[p.dropLabel] : null,
      p.region ? REGION_TEXT[p.region] : null,
      p.speed ? p.speed : null,
    ].filter(Boolean) as string[];
    return [
      `${PLAIN_EMOJI_MARK}${numbers[i]} ${brandHtml(p.platform, "📱")} <b>${escapeHtml(platformLabel(p.platform))} — ${escapeHtml(p.title)}</b>`,
      `${qtyText(p.qty)} ${escapeHtml(metricLabel(p.metric).toLowerCase())} — ${formatRupiah(p.price)}`,
      ...(perks.length ? [`✅ ${perks.map(escapeHtml).join(" · ")}`] : []),
    ].join("\n");
  });
  return fit(header, blocks, "Syarat refill mengikuti ketentuan tiap layanan di halaman order.", maxLen);
}

/** Pedia C — ringkas: satu baris per platform dengan harga per metrik. */
export function pediaPromoC(rows: readonly PediaPromoRow[], maxLen = TELEGRAM_MESSAGE_MAX_CHARS): string {
  const header = `${pediaTitle("AXVARA PEDIA, HARGA PER 1.000")}\n${SEPARATOR}`;
  const platforms: string[] = [];
  for (const row of rows) if (!platforms.includes(row.platform)) platforms.push(row.platform);
  const lines = platforms.map((platform) => {
    const parts = rows.filter((r) => r.platform === platform)
      .map((r) => `${escapeHtml(metricLabel(r.metric))} ${formatRupiah(r.per1k)}`);
    return `${brandHtml(platform, "📱")} <b>${escapeHtml(platformLabel(platform))}</b> — ${parts.join(" · ")}`;
  });
  return fit(header, lines, "Harga mulai dari, tergantung layanan yang dipilih. Pesan lewat tombol di bawah.", maxLen, "\n");
}

export function pediaPromoKeyboard(): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[
      { text: "📈 Order di Bot", url: `https://t.me/${SITE.adminTelegram}?start=beli`, style: "success" },
      { text: "🌐 Website", url: `${siteOrigin()}/pedia`, style: "primary" },
    ]],
  };
}
