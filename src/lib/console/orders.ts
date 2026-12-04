import type { Locale } from "@/lib/i18n/locale";

export type RealOrderStatus = "pending" | "lunas" | "kadaluarsa" | "dibatalkan";
export type RealOrderKind = "apps" | "games" | "pedia";

export type AccountOrderItem = {
  code: string;
  orderKind: RealOrderKind;
  title: string;
  itemCount: number;
  subtotal: number;
  paymentMethod: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  salesChannel: string;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string | null;
  trackingUrl: string;
};

export type DailySpendPoint = {
  day: string;
  amount: number;
  count: number;
};

export type AccountOrdersResponse = {
  ok: boolean;
  orders: AccountOrderItem[];
  summary: {
    totalOrders: number;
    activeOrders: number;
    paidOrders: number;
    totalSpend: number;
    dailySpend: DailySpendPoint[];
  };
};

export function formatRp(value: number, locale: Locale = "id"): string {
  const n = Number.isFinite(value) ? Math.round(value) : 0;
  const abs = Math.abs(n).toLocaleString(locale === "en" ? "en-US" : "id-ID");
  return n < 0 ? `-Rp${abs}` : `Rp${abs}`;
}

export function formatWibDateTime(raw: string | null | undefined, locale: Locale = "id"): string {
  if (!raw) return "—";
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return String(raw);
  try {
    const fmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return `${fmt.format(date)} WIB`;
  } catch {
    return `${raw} UTC`;
  }
}

export function formatWibMonthYear(raw: string | null | undefined, locale: Locale = "id"): string {
  if (!raw) return "";
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      month: "short",
      year: "numeric",
    }).format(date);
  } catch {
    return "";
  }
}

export function formatShortDay(isoDay: string, locale: Locale = "id"): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDay;
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
      timeZone: "UTC",
      day: "2-digit",
      month: "short",
    }).format(date);
  } catch {
    return isoDay;
  }
}

export function orderKindLabel(kind: string): string {
  if (kind === "games") return "Games";
  if (kind === "pedia") return "Pedia";
  return "Market";
}

export function paymentMethodLabel(method: string, locale: Locale = "id"): string {
  const m = String(method || "").toLowerCase();
  if (m === "wallet") return locale === "en" ? "Shopping Balance" : "Saldo Belanja";
  if (m === "qris") return "QRIS";
  if (m.startsWith("nowpayments:")) return `Crypto (${m.slice(12).toUpperCase()})`;
  if (m.startsWith("sekalipay_gateway:")) return m.slice(18).toUpperCase();
  return method || "—";
}

export function orderStatusMeta(
  status: string,
  fulfillmentStatus?: string,
): { label: string; english: string; tone: "success" | "progress" | "warning" | "danger" | "neutral" | "gold" | "cyan" } {
  const s = String(status || "").toLowerCase();
  const f = String(fulfillmentStatus || "").toLowerCase();
  if (s === "lunas") {
    if (f === "delivered" || f === "completed") {
      return { label: "Terkirim", english: "Delivered", tone: "success" };
    }
    if (f === "needs_admin" || f === "failed") {
      return { label: "Perlu bantuan", english: "Needs help", tone: "warning" };
    }
    return { label: "Diproses", english: "Processing", tone: "progress" };
  }
  if (s === "pending") {
    return { label: "Menunggu bayar", english: "Awaiting payment", tone: "gold" };
  }
  if (s === "kadaluarsa") {
    return { label: "Kedaluwarsa", english: "Expired", tone: "neutral" };
  }
  if (s === "dibatalkan") {
    return { label: "Dibatalkan", english: "Cancelled", tone: "danger" };
  }
  return { label: status || "—", english: status || "—", tone: "neutral" };
}
