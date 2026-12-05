import { z } from "zod";

export const ARTICLE_STATUSES = ["draft", "review", "scheduled", "published", "rejected"] as const;
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

export function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 600) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export const httpsSourceUrlSchema = z
  .string()
  .trim()
  .max(600)
  .refine(isSafeHttpsUrl, "URL sumber harus menggunakan https:// yang valid");

export const articleInputSchema = z.object({
  title: z.string().trim().min(6).max(140),
  content: z.string().trim().min(50).max(50_000),
  cover_url: z.string().trim().max(600).nullable().optional(),
  source_urls: z.array(httpsSourceUrlSchema).max(20).default([]),
  status: z.enum(ARTICLE_STATUSES).optional(),
  scheduled_at: z.string().datetime().nullable().optional(),
});

const unsafeMarkdown = /<\/?(?:script|style|iframe|object|embed|form)\b|\son\w+\s*=|javascript:/i;
export function isSafeMarkdown(value: string): boolean {
  if (unsafeMarkdown.test(value)) return false;
  try {
    const doc = JSON.parse(value) as { type?:string; content?:unknown[] };
    if (doc.type !== "doc") return true;
    const nodes = new Set(["doc","paragraph","text","heading","bulletList","orderedList","listItem","blockquote","hardBreak","horizontalRule","image"]);
    const marks = new Set(["bold","italic","strike","link"]);
    const walk=(node:unknown):boolean=>{if(!node||typeof node!=="object")return true;const n=node as {type?:string;attrs?:{href?:string;src?:string};marks?:{type?:string;attrs?:{href?:string}}[];content?:unknown[]};if(!n.type||!nodes.has(n.type))return false;if(n.type==="image"&&!(typeof n.attrs?.src==="string"&&n.attrs.src.startsWith("/r2/articles/content/")))return false;if(n.marks?.some(m=>!m.type||!marks.has(m.type)||(m.type==="link"&&!isSafeHttpsUrl(m.attrs?.href))))return false;return !n.content||n.content.every(walk)};
    return walk(doc);
  } catch { return true; }
}

export function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "artikel";
}

/**
 * Ekstrak teks polos dari dokumen TipTap JSON (audit AU-H2-6): jalan rekursif
 * hanya mengambil `node.text`, tanda pemisah antar-blok (paragraf/heading/
 * listItem) jadi spasi, lalu normalisasi + potong 160 karakter. JANGAN
 * stringify seluruh JSON — kunci (`type`, `content`, `marks`, …) dulu bocor
 * ke excerpt publik/SEO.
 */
function tipTapPlainText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { type?: string; text?: unknown; content?: unknown[]; attrs?: { src?: unknown } };
  if (n.type === "text") return typeof n.text === "string" ? n.text : "";
  if (n.type === "hardBreak") return " ";
  if (!Array.isArray(n.content) || n.content.length === 0) return "";
  const block = n.type === "paragraph" || n.type === "heading" || n.type === "listItem" || n.type === "blockquote";
  const inner = n.content.map(tipTapPlainText).join(block ? " " : "");
  return block ? ` ${inner} ` : inner;
}

export function excerptFromMarkdown(value: string): string {
  try {
    const json = JSON.parse(value) as { type?: string; content?: unknown[] };
    if (json.type === "doc") {
      const text = tipTapPlainText(json).replace(/\s+/g, " ").trim();
      return text.length > 160 ? `${text.slice(0,157).trimEnd()}…` : text;
    }
  } catch { /* legacy Markdown */ }
  const first = value.split(/\n\s*\n/).find((part) => part.trim() && !part.trim().startsWith("#")) ?? value;
  const clean = first.replace(/!?(?:\[[^\]]*\])?\([^)]*\)/g, "")
    .replace(/[`*_>#~-]/g, "").replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 157).trimEnd()}…` : clean;
}

export function normalizeArticle(row: Record<string, unknown>): Record<string, unknown> & { status: ArticleStatus; is_published: number; source_urls: string[] } {
  const status = (row.status as ArticleStatus | undefined) ?? ((row.is_published as number) === 1 ? "published" : "draft");
  let sourceUrls: unknown = row.source_urls ?? [];
  if (typeof row.source_urls === "string") {
    try { sourceUrls = JSON.parse(row.source_urls || "[]"); }
    catch { sourceUrls = []; }
  }
  const safeSourceUrls = Array.isArray(sourceUrls)
    ? sourceUrls.filter(isSafeHttpsUrl).map((u) => u.trim())
    : [];
  return { ...row, status, is_published: status === "published" ? 1 : 0,
    source_urls: safeSourceUrls };
}

function maskEditorialActor(value: unknown, fallback: string | null): unknown {
  if (value == null) return value;
  const text = String(value).trim();
  if (!text) return fallback;
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if ((adminEmail && text.toLowerCase() === adminEmail) || text.includes("@")) {
    return fallback;
  }
  return text;
}

export function agentArticle(row: Record<string, unknown>) {
  const article = normalizeArticle(row);
  return {
    ...article,
    author_name: article.author_type === "admin"
      ? "AXVARA"
      : maskEditorialActor(article.author_name, "AXVARA"),
    reviewed_by: article.reviewed_by == null
      ? article.reviewed_by
      : maskEditorialActor(article.reviewed_by, "admin"),
  };
}

export function publicArticle(row: Record<string, unknown>, detail = false) {
  const article = normalizeArticle(row);
  return {
    id: article.id, slug: article.slug, title: article.title, excerpt: article.excerpt,
    cover_url: article.cover_url, published_at: article.published_at, updated_at: article.updated_at,
    ...(detail ? { content: article.content, source_urls: article.source_urls, author_name: "AXVARA" } : {}),
  };
}
