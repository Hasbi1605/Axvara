import { QueryBudgetExceeded, type DatabaseAccess } from "@/lib/db-access";
import { parseExpiry } from "@/lib/expiry";
import { resolveVariantCopyDetailed } from "./resolve";
import { cleanSupplierLines } from "./text";

const CHECKED_KEY = "copy_review_checked_at";
const ALERTED_KEY = "copy_review_alerted";
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** Settings read, CAS claim, one joined SELECT, dedupe-map write, seen-snapshot upsert. */
const STATEMENTS = 5;
const MESSAGE_LIMIT = 3900;
const DIFF_LINES_PER_VARIANT = 4;
const DIFF_LINE_CHARS = 90;
/** Variants recorded per run; bigger first-run seeds finish over the next windows. */
const SEEN_ROWS_PER_RUN = 1500;
const ADMIN_LINK = "https://axvara.tech/admin?section=products";

type CopyReviewCheckResult = {
  checked: boolean;
  changed?: number;
  alerted?: number;
  supplier_changed?: number;
  skipped?: string;
  error?: string;
};

const text = (value: unknown): string | null => value == null || !String(value).trim() ? null : String(value);
// Keep 15 complete lines inside Telegram's 4096-character message ceiling.
const name = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 80);

const norm = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const clip = (value: string, max: number): string => value.length > max ? `${value.slice(0, max - 1)}…` : value;

type SupplierChange = {
  id: number; supplierKey: string; status: string; seenStatus: string; line: string;
  terms: string | null; deliveryTerms: string | null; tags: string[]; diff: string[];
};

/** Normalized line diff (cosmetic noise ignored): added lines first, then removed. */
function lineDiff(oldText: string | null, newText: string | null): string[] {
  const before = cleanSupplierLines(oldText).map(line => line.text);
  const after = cleanSupplierLines(newText).map(line => line.text);
  const beforeKeys = new Set(before.map(norm));
  const afterKeys = new Set(after.map(norm));
  return [
    ...after.filter(line => !beforeKeys.has(norm(line))).map(line => `+ ${clip(line, DIFF_LINE_CHARS)}`),
    ...before.filter(line => !afterKeys.has(norm(line))).map(line => `- ${clip(line, DIFF_LINE_CHARS)}`),
  ];
}

function variantBlock(change: SupplierChange): string {
  const head = `${change.line}${change.tags.length ? ` [${change.tags.join(" · ")}]` : ""}`;
  return [head, ...(change.diff.length ? change.diff.map(line => `  ${line}`) : ["  (urutan/rincian berubah)"])].join("\n");
}

/** At most five statements; a checkpoint CAS owns the entire 30-minute window. */
export async function checkCopyReviewChanges(db: DatabaseAccess, now = Date.now()): Promise<CopyReviewCheckResult> {
  let checked = false;
  try {
    const chatId = (process.env.TELEGRAM_ADMIN_CHAT_ID ?? "").trim();
    if (!chatId || process.env.TELEGRAM_BOT_ENABLED !== "true") return { checked, skipped: "telegram_disabled" };
    if (!db.canSpend(STATEMENTS)) return { checked, skipped: "query_budget" };
    const settings = await db.queryAll(`SELECT key, value FROM store_settings WHERE key IN (?, ?)`, CHECKED_KEY, ALERTED_KEY);
    const previous = String(settings.find(row => row.key === CHECKED_KEY)?.value ?? "");
    const last = parseExpiry(previous);
    if (last !== null && now - last < CHECK_INTERVAL_MS) return { checked, skipped: "interval" };
    const raw = String(settings.find(row => row.key === ALERTED_KEY)?.value ?? "{}");
    const alerted = JSON.parse(raw) as Record<string, string>;
    if (!alerted || typeof alerted !== "object" || Array.isArray(alerted)
      || Object.values(alerted).some(value => typeof value !== "string")) {
      return { checked, error: "invalid_alerted_state" };
    }
    const claim = await db.execRun(
      `INSERT INTO store_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
       WHERE COALESCE(store_settings.value, '')=?`,
      CHECKED_KEY, new Date(now).toISOString(), previous,
    );
    if (claim.changes !== 1) return { checked, skipped: "claimed" };
    checked = true;
    const rows = await db.queryAll(
      `SELECT pv.id, p.name AS product_name, pv.label, pv.wr_variant_id,
              pv.admin_terms, pv.admin_activation, pv.admin_terms_en, pv.admin_activation_en, pv.admin_copy_fingerprint,
              wv.wr_terms, wv.wr_delivery_terms, sp.sk_description, sp.sk_seller_note,
              ss.supplier_key AS seen_key, ss.terms AS seen_terms, ss.delivery_terms AS seen_delivery_terms, ss.copy_status AS seen_status
         FROM product_variants pv JOIN products p ON p.id=pv.product_id
         LEFT JOIN wr_variants wv ON wv.wr_variant_id=pv.wr_variant_id
         LEFT JOIN sk_products sp ON sp.sk_variant_id=pv.sk_variant_id
         LEFT JOIN supplier_copy_seen ss ON ss.variant_id=pv.id
        WHERE pv.is_active=1 AND p.is_active=1 AND p.archived_at IS NULL
          AND (pv.wr_variant_id IS NOT NULL OR pv.sk_variant_id IS NOT NULL)
        ORDER BY p.id, pv.id`,
    );
    const changed: { id: string; supplierKey: string; line: string }[] = [];
    const supplierChanges: SupplierChange[] = [];
    const fresh: SupplierChange[] = [];
    for (const row of rows) {
      const terms = text(row.wr_terms) ?? text(row.sk_description);
      const deliveryTerms = text(row.wr_delivery_terms) ?? text(row.sk_seller_note);
      const resolution = resolveVariantCopyDetailed(terms, deliveryTerms, {
        terms: text(row.admin_terms), activation: text(row.admin_activation),
        termsEn: text(row.admin_terms_en), activationEn: text(row.admin_activation_en),
        fingerprint: text(row.admin_copy_fingerprint),
      });
      const line = `• ${name(row.product_name)} — ${name(row.label)} (${text(row.wr_variant_id) ? "WR" : "SK"})`;
      if (resolution.reviewKind === "changed") changed.push({ id: String(row.id), supplierKey: resolution.supplierKey, line });
      // Curated copy is keyed by the supplier text, so its own source (not an admin override) tells us if it was lost.
      const status = resolution.auto?.source ?? "none";
      const entry: SupplierChange = { id: Number(row.id), supplierKey: resolution.supplierKey, status, seenStatus: String(row.seen_status ?? ""), line, terms, deliveryTerms, tags: [], diff: [] };
      if (row.seen_key == null) { fresh.push(entry); continue; }
      if (String(row.seen_key) === resolution.supplierKey) continue;
      if (entry.seenStatus === "axvara" && status !== "axvara") entry.tags.push("Kurasi lepas");
      if (text(row.admin_terms_en) || text(row.admin_activation_en)) entry.tags.push("EN perlu dicek");
      if (text(row.admin_terms) || text(row.admin_activation)) entry.tags.push("Suntingan admin");
      entry.diff = [...lineDiff(text(row.seen_terms), terms), ...lineDiff(text(row.seen_delivery_terms), deliveryTerms)];
      if (entry.diff.length > DIFF_LINES_PER_VARIANT) entry.diff = [...entry.diff.slice(0, DIFF_LINES_PER_VARIANT), `… +${entry.diff.length - DIFF_LINES_PER_VARIANT} baris lain`];
      supplierChanges.push(entry);
    }
    const pending = changed.filter(variant => alerted[variant.id] !== variant.supplierKey);
    const diffIds = new Set(supplierChanges.map(change => String(change.id)));
    if (pending.length || supplierChanges.length) {
      const { sendMessage } = await import("@/lib/telegram/api");
      const oldLines = pending.filter(variant => !diffIds.has(variant.id));
      const oldCap = supplierChanges.length ? 5 : 15;
      const blocks: string[] = [];
      if (oldLines.length) blocks.push([
        `⚠️ Teks supplier berubah — S&K perlu ditinjau (${oldLines.length} varian)`,
        ...oldLines.slice(0, oldCap).map(variant => variant.line),
        ...(oldLines.length > oldCap ? [`+${oldLines.length - oldCap} lainnya`] : []),
      ].join("\n"));
      const footer = [
        ...(pending.length ? ["Varian yang sudah kamu sunting tetap menampilkan suntinganmu ke pembeli. Tinjau di admin: Produk → filter Tinjauan S&K."]
          : ["Tinjau di admin: Produk → filter Tinjauan S&K."]),
        ADMIN_LINK,
      ].join("\n");
      if (supplierChanges.length) {
        const header = `🔄 Supplier mengubah teks (${supplierChanges.length} varian)`;
        let used = blocks.join("\n").length + header.length + footer.length + 40;
        const shown: string[] = [];
        for (const change of supplierChanges.slice(0, 8)) {
          const block = variantBlock(change);
          if (used + block.length + 1 > MESSAGE_LIMIT) break;
          shown.push(block); used += block.length + 1;
        }
        blocks.push([header, ...shown, ...(supplierChanges.length > shown.length ? [`+${supplierChanges.length - shown.length} lainnya`] : [])].join("\n"));
      }
      // No parse_mode: supplier-controlled names and lines remain literal plain text.
      const result = await sendMessage({ chat_id: chatId, disable_web_page_preview: true,
        text: [...blocks, footer].join("\n"),
      }).catch(() => null);
      if (result?.ok !== true) return { checked, changed: changed.length, alerted: 0, error: "telegram_failed" };
    }
    const next = JSON.stringify(Object.fromEntries(changed.map(variant => [variant.id, variant.supplierKey])));
    // Add fingerprints only after send success; a no-alert pass may only prune.
    if (next !== raw) await db.execRun(
      `INSERT INTO store_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      ALERTED_KEY, next,
    );
    // Snapshot new (silent seed) and alerted variants in one statement; texts come from the same join.
    const record = [...supplierChanges, ...fresh].slice(0, SEEN_ROWS_PER_RUN);
    if (record.length) await db.execRun(
      `INSERT INTO supplier_copy_seen (variant_id, supplier_key, terms, delivery_terms, copy_status, seen_at)
       SELECT pv.id, json_extract(j.value,'$[1]'),
              COALESCE(NULLIF(trim(wv.wr_terms), ''), NULLIF(trim(sp.sk_description), '')),
              COALESCE(NULLIF(trim(wv.wr_delivery_terms), ''), NULLIF(trim(sp.sk_seller_note), '')),
              json_extract(j.value,'$[2]'), datetime('now')
         FROM json_each(?) j
         JOIN product_variants pv ON pv.id=json_extract(j.value,'$[0]')
         LEFT JOIN wr_variants wv ON wv.wr_variant_id=pv.wr_variant_id
         LEFT JOIN sk_products sp ON sp.sk_variant_id=pv.sk_variant_id
        WHERE true
       ON CONFLICT(variant_id) DO UPDATE SET supplier_key=excluded.supplier_key, terms=excluded.terms,
         delivery_terms=excluded.delivery_terms, copy_status=excluded.copy_status, seen_at=excluded.seen_at`,
      JSON.stringify(record.map(entry => [entry.id, entry.supplierKey, entry.status])),
    );
    const alertedIds = new Set([...pending.map(variant => variant.id), ...diffIds]);
    return { checked, changed: changed.length, alerted: alertedIds.size, ...(supplierChanges.length ? { supplier_changed: supplierChanges.length } : {}) };
  } catch (error) {
    return { checked, error: error instanceof QueryBudgetExceeded ? "query_budget" : "check_failed" };
  }
}
