import Link from "next/link";
import type { Metadata } from "next";
import { marked } from "marked";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { linkifySegments } from "@/lib/product-copy/text";
import { isSafeHttpsUrl, normalizeArticle, publicArticle } from "@/lib/articles";
import { queryFirst } from "@/lib/db";
import { absoluteUrl } from "@/lib/site-seo";
import { parseExpiry } from "@/lib/expiry";
import { formatWibDateTime } from "@/lib/utils";
import { requestLocale } from "@/lib/i18n/server-locale";

export const runtime = "edge";
export const dynamic = "force-dynamic";

type Article = {
  slug: string;
  title: string;
  excerpt: string | null;
  cover_url: string | null;
  content: string;
  published_at: string | null;
  source_urls: string[];
  author_name?: string | null;
};

type JsonNode = {
  type?: string;
  text?: string;
  attrs?: { href?: string; src?: string; alt?: string; level?: number };
  marks?: { type?: string; attrs?: { href?: string } }[];
  content?: JsonNode[];
};

type MarkdownToken = {
  type: string;
  text?: string;
  depth?: number;
  href?: string;
  ordered?: boolean;
  start?: number | "";
  tokens?: MarkdownToken[];
  items?: MarkdownToken[];
  header?: MarkdownToken[];
  rows?: MarkdownToken[][];
};

async function getArticle(slug: string): Promise<Article | null> {
  const row = await queryFirst("SELECT * FROM articles WHERE slug=?", slug);
  if (!row) return null;
  const article = normalizeArticle(row);
  if (article.status !== "published") return null;
  return publicArticle(article, true) as unknown as Article;
}

/**
 * Dulu artikel tidak punya metadata sendiri: SEMUA artikel tampil dengan judul
 * dan deskripsi beranda, tanpa canonical dan tanpa gambar preview — judul
 * ganda di Google dan link WhatsApp/Telegram tanpa gambar.
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const en = (await requestLocale()) === "en";
  const article = await getArticle(slug).catch(() => null);
  if (!article) return { title: en ? "Article not found | AXVARA" : "Artikel tidak ditemukan | AXVARA", robots: { index: false } };
  const canonical = `/artikel/${article.slug}`;
  const description = String(article.excerpt || article.title).replace(/\s+/g, " ").trim().slice(0, 160);
  const images = article.cover_url ? [{ url: absoluteUrl(article.cover_url) }] : [{ url: "/og/axvara-og-2026-11.png", width: 1200, height: 630 }];
  const publishedMs = parseExpiry(article.published_at);
  return {
    title: `${article.title} | AXVARA`,
    description,
    alternates: { canonical },
    // openGraph halaman menggantikan milik root: ulangi siteName/locale.
    openGraph: {
      type: "article",
      url: canonical,
      siteName: "AXVARA",
      locale: en ? "en_US" : "id_ID",
      title: article.title,
      description,
      publishedTime: publishedMs !== null ? new Date(publishedMs).toISOString() : undefined,
      images,
    },
    twitter: { card: "summary_large_image", title: article.title, description, images: images.map((image) => image.url) },
  };
}

function safeImageSource(source?: string) {
  return Boolean(source?.startsWith("/r2/articles/content/"));
}

const ARTICLE_LINK_CLASS = "text-[#00E5FF] underline decoration-[#00E5FF]/40 underline-offset-2 hover:text-white";

/**
 * Embed video YouTube server-only tanpa iframe mentah di Markdown
 * (2026-10-03, permintaan owner: tutorial supplier wajib ada player di
 * antara teks, bukan cuma link).
 *
 * Sintaks di konten: baris tersendiri berisi `@youtube:VIDEO_ID`
 * (11 char alnum/`-`/`_`, mis. `@youtube:8emqddsjPsE`). Render = facade
 * ringan: thumbnail hqdefault + tombol play, klik baru memuat iframe
 * youtube-nocookie (hemat LCP, hemat kuota). iframe dirender sebagai JSX —
 * bukan dari string Markdown — jadi tidak ada HTML mentah dari konten yang
 * lolos; ID divalidasi ketat, URL embed di-hardcode.
 */
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_TAG_RE = /^@youtube:([A-Za-z0-9_-]{11})$/;

function YouTubeEmbed({ videoId, title }: { videoId: string; title: string }) {
  const embedUrl = `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`;
  return (
    <div className="my-6 overflow-hidden rounded-xl border border-white/10 bg-black/40">
      <div className="relative aspect-video w-full">
        <iframe
          src={embedUrl}
          title={title}
          className="absolute inset-0 h-full w-full"
          loading="lazy"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    </div>
  );
}

/**
 * Teks artikel dengan link yang bisa diklik (2026-10-03, permintaan owner):
 * URL/bare-domain/handle bot di teks polos jadi <a> — tanpa
 * dangerouslySetInnerHTML. Dipakai ulang linkifySegments milik PDP agar
 * aturannya konsisten (email kredensial bukan link, javascript: ditolak).
 */
function ArticleRichText({ text }: { text: string }) {
  const segments = linkifySegments(text);
  if (segments.length === 1 && segments[0].href === null) return <>{text}</>;
  return (
    <>
      {segments.map((segment, i) => {
        if (segment.href === null) return <span key={i}>{segment.text}</span>;
        // Path internal (/artikel/..., /lacak-pesanan, ...) = navigasi dalam
        // toko: tanpa _blank. Eksternal tetap tab baru.
        if (segment.href.startsWith("/")) {
          return <a key={i} href={segment.href} className={ARTICLE_LINK_CLASS}>{segment.text}</a>;
        }
        return (
          <a key={i} href={segment.href} target="_blank" rel="noreferrer" className={ARTICLE_LINK_CLASS}>
            {segment.text}
          </a>
        );
      })}
    </>
  );
}

function renderLegacyJson(value: string): ReactNode | null {
  let document: JsonNode;
  try {
    document = JSON.parse(value) as JsonNode;
  } catch {
    return null;
  }
  if (document.type !== "doc") return null;

  const render = (node: JsonNode, key: string): ReactNode => {
    const children = node.content?.map((child, index) => render(child, `${key}-${index}`));
    if (node.type === "text") {
      let output: ReactNode = <ArticleRichText key={`${key}-t`} text={node.text ?? ""} />;
      for (const [index, mark] of (node.marks ?? []).entries()) {
        if (mark.type === "bold") output = <strong key={`${key}-b${index}`} className="font-semibold text-white">{output}</strong>;
        if (mark.type === "italic") output = <em key={`${key}-i${index}`}>{output}</em>;
        if (mark.type === "strike") output = <del key={`${key}-s${index}`}>{output}</del>;
        if (mark.type === "link" && isSafeHttpsUrl(mark.attrs?.href)) {
          output = <a key={`${key}-a${index}`} href={mark.attrs.href} target="_blank" rel="noopener noreferrer" className={ARTICLE_LINK_CLASS}>{output}</a>;
        }
      }
      return output;
    }
    if (node.type === "heading") {
      return node.attrs?.level === 3
        ? <h3 key={key} className="mt-7 text-lg font-bold text-white">{children}</h3>
        : <h2 key={key} className="mt-8 font-display text-xl font-bold text-white">{children}</h2>;
    }
    if (node.type === "paragraph") return <p key={key} className="my-3 text-[15px] leading-[1.8] text-white/75">{children}</p>;
    if (node.type === "bulletList") return <ul key={key} className="my-4 list-disc space-y-1.5 pl-6 text-white/75">{children}</ul>;
    if (node.type === "orderedList") return <ol key={key} className="my-4 list-decimal space-y-1.5 pl-6 text-white/75">{children}</ol>;
    if (node.type === "listItem") return <li key={key}>{children}</li>;
    if (node.type === "blockquote") return <blockquote key={key} className="my-5 border-l-2 border-[#00E5FF] pl-4 text-white/65">{children}</blockquote>;
    if (node.type === "horizontalRule") return <hr key={key} className="my-8 border-white/10" />;
    if (node.type === "hardBreak") return <br key={key} />;
    if (node.type === "image" && safeImageSource(node.attrs?.src)) {
      // eslint-disable-next-line @next/next/no-img-element
      return <img key={key} src={node.attrs?.src} alt={node.attrs?.alt ?? ""} className="my-6 w-full rounded-xl" />;
    }
    return <span key={key}>{children}</span>;
  };
  return document.content?.map((node, index) => render(node, String(index))) ?? null;
}

function ArticleBody({ content }: { content: string }) {
  const legacy = renderLegacyJson(content);
  if (legacy) return <>{legacy}</>;
  const tokens = marked.lexer(content, { gfm: true, breaks: false }) as unknown as MarkdownToken[];

  const renderTokens = (items: MarkdownToken[] | undefined, prefix: string): ReactNode[] => (
    (items ?? []).map((token, index) => {
      const key = `${prefix}-${index}`;
      const children = renderTokens(token.tokens, `${key}-c`);
      if (token.type === "space" || token.type === "html") return null;
      if (token.type === "text" || token.type === "escape") {
        if (!token.tokens) return <ArticleRichText key={key} text={token.text ?? ""} />;
        return <span key={key}>{children}</span>;
      }
      if (token.type === "strong") return <strong key={key} className="font-semibold text-white">{children}</strong>;
      if (token.type === "em") return <em key={key}>{children}</em>;
      if (token.type === "del") return <del key={key}>{children}</del>;
      // Codespan berisi URL polos (mis. `https://...` hasil tulisan manual)
      // ikut jadi link klik — bukan hiasan biru (laporan owner 2026-10-03).
      if (token.type === "codespan") {
        const raw = token.text ?? "";
        const segments = linkifySegments(raw);
        const linked = segments.filter((segment) => segment.href !== null);
        if (linked.length === 1 && segments.every((segment) => segment.href !== null || !segment.text.trim())) {
          const segment = linked[0];
          if (segment.href !== null) {
            return <a key={key} href={segment.href} target="_blank" rel="noreferrer" className={`${ARTICLE_LINK_CLASS} break-all`}>{segment.text}</a>;
          }
        }
        return <code key={key} className="rounded bg-white/10 px-1.5 py-0.5 text-[13px] text-[#00E5FF]">{token.text}</code>;
      }
      if (token.type === "br") return <br key={key} />;
      // Tag embed YouTube: baris tersendiri `@youtube:VIDEO_ID` dalam konten
      // Markdown → player 16:9 di antara teks. ID tidak valid = teks polos
      // (fail-closed, bukan iframe rusak). Berlaku untuk paragraf polos hasil
      // lexer (marked memecah `@youtube:x` jadi teks biasa di dalam paragraph).
      if (token.type === "paragraph") {
        const raw = String(token.text ?? "").trim();
        const tag = YOUTUBE_TAG_RE.exec(raw);
        if (tag && YOUTUBE_ID_RE.test(tag[1])) {
          return <YouTubeEmbed key={key} videoId={tag[1]} title="Video tutorial YouTube" />;
        }
        return <p key={key} className="my-3 text-[15px] leading-[1.8] text-white/75">{children}</p>;
      }
      if (token.type === "link") return isSafeHttpsUrl(token.href)
        ? <a key={key} href={token.href} target="_blank" rel="noopener noreferrer" className={ARTICLE_LINK_CLASS}>{children}</a>
        : <span key={key}>{children}</span>;
      if (token.type === "image") return safeImageSource(token.href)
        ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={key} src={token.href} alt={token.text ?? ""} className="my-6 w-full rounded-xl" />
        )
        : null;
      if (token.type === "heading") return token.depth === 3
        ? <h3 key={key} className="mt-7 text-lg font-bold text-white">{children}</h3>
        : <h2 key={key} className="mt-8 font-display text-xl font-bold text-white">{children}</h2>;
      if (token.type === "blockquote") return <blockquote key={key} className="my-5 border-l-2 border-[#00E5FF] pl-4 text-white/65">{children}</blockquote>;
      if (token.type === "hr") return <hr key={key} className="my-8 border-white/10" />;
      if (token.type === "code") return <pre key={key} className="my-5 overflow-x-auto rounded-xl bg-black/30 p-4 text-sm text-white/80"><code>{token.text}</code></pre>;
      if (token.type === "list") {
        const listItems = (token.items ?? []).map((item, itemIndex) => <li key={`${key}-i${itemIndex}`}>{renderTokens(item.tokens, `${key}-i${itemIndex}`)}</li>);
        return token.ordered
          ? <ol key={key} start={typeof token.start === "number" ? token.start : undefined} className="my-4 list-decimal space-y-1.5 pl-6 text-white/75">{listItems}</ol>
          : <ul key={key} className="my-4 list-disc space-y-1.5 pl-6 text-white/75">{listItems}</ul>;
      }
      if (token.type === "table") {
        return <div key={key} className="my-6 overflow-x-auto"><table className="w-full border-collapse text-sm text-white/75"><thead><tr>{(token.header ?? []).map((cell, cellIndex) => <th key={`${key}-h${cellIndex}`} className="border border-white/15 bg-white/5 px-3 py-2 text-left text-white">{renderTokens(cell.tokens, `${key}-h${cellIndex}`)}</th>)}</tr></thead><tbody>{(token.rows ?? []).map((row, rowIndex) => <tr key={`${key}-r${rowIndex}`}>{row.map((cell, cellIndex) => <td key={`${key}-r${rowIndex}c${cellIndex}`} className="border border-white/10 px-3 py-2">{renderTokens(cell.tokens, `${key}-r${rowIndex}c${cellIndex}`)}</td>)}</tr>)}</tbody></table></div>;
      }
      return children.length ? <span key={key}>{children}</span> : token.text ?? null;
    })
  );

  return <>{renderTokens(tokens, "md")}</>;
}

export default async function ArtikelDetail({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const article = await getArticle(slug);
  if (!article) return notFound();
  const canonicalUrl = `https://axvara.tech/artikel/${article.slug}`;
  const publishedMs = parseExpiry(article.published_at);
  const safeSources = (Array.isArray(article.source_urls) ? article.source_urls : []).filter(isSafeHttpsUrl);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: article.title,
    description: article.excerpt ?? article.title,
    image: article.cover_url ? absoluteUrl(article.cover_url) : undefined,
    datePublished: publishedMs !== null ? new Date(publishedMs).toISOString() : undefined,
    author: { "@type": "Organization", name: "AXVARA" },
    mainEntityOfPage: canonicalUrl,
  };
  // Avoid closing the JSON-LD script when editorial text contains "</script>".
  const safeJsonLd = JSON.stringify(jsonLd).replace(/</g, "\\u003c");

  return (
    <div className="mx-auto max-w-[720px] px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
      <Link prefetch={false} href="/artikel" className="text-sm text-white/50 hover:text-white">← Semua artikel</Link>
      <p className="mt-6 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#00E5FF]/70">Artikel</p>
      <h1 className="mt-2 font-display text-[28px] font-bold leading-[1.05] tracking-[-0.02em] text-white sm:text-[36px]">{article.title}</h1>
      {article.excerpt && <p className="mt-3 text-[15px] leading-6 text-white/60">{article.excerpt}</p>}
      {article.published_at && <p className="mt-2 text-xs text-white/35">{formatWibDateTime(article.published_at, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) ?? ""} · AXVARA</p>}
      {article.cover_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={article.cover_url} alt={article.title} className="mt-6 aspect-[16/9] w-full rounded-[20px] bg-white/5 object-cover" />
      )}
      <article className="mt-6"><ArticleBody content={article.content} /></article>

      {safeSources.length > 0 && (
        <aside className="mt-9 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <h2 className="text-sm font-semibold text-white">Sumber riset</h2>
          <ul className="mt-2 space-y-1">
            {safeSources.map((source) => (
              <li key={source}><a href={source} target="_blank" rel="noopener noreferrer" className="break-all text-xs text-[#00E5FF] hover:underline">{source}</a></li>
            ))}
          </ul>
        </aside>
      )}

      <div className="mt-10 flex flex-wrap gap-2">
        <a href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(canonicalUrl)}`} target="_blank" rel="noreferrer" className="ax-glass-card h-9 rounded-full px-4 text-sm text-white/70 hover:text-white">Share Facebook</a>
        <a href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(article.title)}&url=${encodeURIComponent(canonicalUrl)}`} target="_blank" rel="noreferrer" className="ax-glass-card h-9 rounded-full px-4 text-sm text-white/70 hover:text-white">Share X</a>
        <a href={`https://wa.me/?text=${encodeURIComponent(`${article.title} ${canonicalUrl}`)}`} target="_blank" rel="noreferrer" className="h-9 rounded-full bg-[#25D366] px-4 text-sm font-bold text-white">Share WA</a>
      </div>

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd }} />
    </div>
  );
}
