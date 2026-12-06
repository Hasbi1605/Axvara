export type ConsoleSectionKey =
  | "overview"
  | "pesanan"
  | "saldo"
  | "topup"
  | "affiliate"
  | "keamanan"
  | "pengaturan"
  | "telegram";

const VALID_SECTIONS = new Set<ConsoleSectionKey>([
  "pesanan",
  "saldo",
  "topup",
  "affiliate",
  "keamanan",
  "pengaturan",
  "telegram",
]);

/** Detect retired `/akun/pedia-hub` URLs so the server redirects cleanly to `/pedia/monitoring`. */
export function isLegacyPediaHubPathname(
  paramsSection: string[] | undefined,
  headerPathname: string | null,
): boolean {
  if (paramsSection && paramsSection.length === 1 && paramsSection[0] === "pedia-hub") {
    return true;
  }
  if (!headerPathname) return false;
  const clean = headerPathname.replace(/\.rsc$/i, "").replace(/\/+$/, "");
  return clean === "/akun/pedia-hub";
}

/** Resolve canonical buyer-console section key from a pathname string. */
export function parseAccountPathname(
  pathname: string | null | undefined,
): ConsoleSectionKey | "not_found" {
  if (!pathname) return "overview";
  const withoutRsc = pathname.replace(/\.rsc$/i, "");
  const clean =
    withoutRsc.length > 1 && withoutRsc.endsWith("/")
      ? withoutRsc.slice(0, -1)
      : withoutRsc;
  if (clean === "/akun") return "overview";
  const match = clean.match(/^\/akun\/([^/]+)$/);
  if (!match) return "not_found";
  const seg = match[1];
  return VALID_SECTIONS.has(seg as ConsoleSectionKey)
    ? (seg as ConsoleSectionKey)
    : "not_found";
}

/**
 * Resolve the requested console section using Next.js params first, falling back
 * to the middleware-propagated `x-axv-pathname` header when Next.js 15 Edge
 * optional catch-all inside route groups drops `params.section`.
 */
export function resolveServerAccountSection(
  paramsSection: string[] | undefined,
  headerPathname: string | null,
): ConsoleSectionKey | "not_found" {
  if (paramsSection && paramsSection.length > 0) {
    return paramsSection.length === 1
      ? parseAccountPathname(`/akun/${paramsSection[0]}`)
      : "not_found";
  }
  if (headerPathname) {
    return parseAccountPathname(headerPathname);
  }
  return "overview";
}
