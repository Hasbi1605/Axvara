import type { Locale } from "@/lib/i18n/locale";
import type { VariantCopy } from "@/lib/product-copy/format";

export type RealOrderStatus = "pending" | "lunas" | "kadaluarsa" | "dibatalkan";
export type RealOrderKind = "apps" | "games" | "pedia";

export type AccountOrderPediaMeta = {
  itemStatus: string;
  quantity: number;
  remains: number | null;
  refillEligible: boolean;
  refillDays: number;
  refillStatus: string | null;
  cancelEligible: boolean;
  cancelMode: "pending" | "queued" | "supplier" | null;
  cancelStatus: string | null;
};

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
  accessPin?: string | null;
  refundedAmount?: number;
  pedia?: AccountOrderPediaMeta;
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

export type AccountOrderLineItem = {
  name: string;
  qty: number;
  price: number;
};

export type AccountOrderCredential = {
  label?: string;
  details: string;
  completedAt: string | null;
  terms?: VariantCopy | null;
};

export type AccountOrderQris = {
  payableAmount: number | null;
  uniqueCode: number | null;
  imageUrl: string | null;
  expiresAt: string | null;
  status: string | null;
};

export type AccountOrderAutomaticProgress = {
  label: string;
  stage: "preparing" | "queued" | "running" | "ready" | "needs_check" | "failed";
  ready: number;
  total: number;
  queuePosition: number | null;
  updatedAt: string | null;
  estimateProfile?: "short";
  step?: { current: number; total: number | null };
  attentionNote?: { id: string; en: string };
};

export type AccountOrderGamesDetail = {
  gameName: string;
  gameSlug: string;
  publisher: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  customerNo: string;
  customerNickname: string | null;
  gamesStatus: string;
  sn: string | null;
  manualRefundRequired: boolean;
  walletRefundedAmount: number;
};

export type AccountOrderPediaDetail = AccountOrderPediaMeta & {
  productName: string;
  platform: string;
  serviceName: string;
  target: string;
  startCount: number | null;
  done: number | null;
  percent: number | null;
  completedAt: string | null;
  etaStart: string | null;
  etaFinish: string | null;
  walletRefundedAmount: number;
};

export type AccountOrderDetail = {
  code: string;
  orderKind: RealOrderKind;
  title: string;
  itemCount: number;
  subtotal: number;
  paymentMethod: string;
  paymentProvider: string | null;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  salesChannel: string;
  locale: Locale;
  createdAt: string;
  paidAt: string | null;
  expiresAt: string | null;
  customerWaMasked: string;
  customerEmailMasked: string | null;
  accessPin?: string | null;
  refundedAmount: number;
  canCancelPending: boolean;
  items: AccountOrderLineItem[];
  qris: AccountOrderQris | null;
  payment: Record<string, unknown> | null;
  delivery?: {
    credentialsReady: boolean;
    queuedDelivery: boolean;
    instantDelivery: boolean;
    supplierOwned: boolean;
    supplierRunning: boolean;
    uniqueUnitsProgress?: { ready: number; total: number };
    automaticProgress: AccountOrderAutomaticProgress[];
  };
  credentials?: AccountOrderCredential[];
  games?: AccountOrderGamesDetail;
  pedia?: AccountOrderPediaDetail;
};

export type AccountOrderDetailResponse = {
  ok: boolean;
  order: AccountOrderDetail;
};

const RP_FORMATTERS: Record<Locale, Intl.NumberFormat> = {
  id: new Intl.NumberFormat("id-ID"),
  en: new Intl.NumberFormat("en-US"),
};
const WIB_DT_FORMATTERS: Record<Locale, Intl.DateTimeFormat> = {
  id: new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }),
  en: new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }),
};
const WIB_MONTH_YEAR_FORMATTERS: Record<Locale, Intl.DateTimeFormat> = {
  id: new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", month: "short", year: "numeric" }),
  en: new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", month: "short", year: "numeric" }),
};
const SHORT_DAY_FORMATTERS: Record<Locale, Intl.DateTimeFormat> = {
  id: new Intl.DateTimeFormat("id-ID", { timeZone: "UTC", day: "2-digit", month: "short" }),
  en: new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short" }),
};

export function formatRp(value: number, locale: Locale = "id"): string {
  const n = Number.isFinite(value) ? Math.round(value) : 0;
  const abs = (locale === "en" ? RP_FORMATTERS.en : RP_FORMATTERS.id).format(Math.abs(n));
  return n < 0 ? `-Rp${abs}` : `Rp${abs}`;
}

export function formatWibDateTime(raw: string | null | undefined, locale: Locale = "id"): string {
  if (!raw) return "—";
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return String(raw);
  try {
    return `${(locale === "en" ? WIB_DT_FORMATTERS.en : WIB_DT_FORMATTERS.id).format(date)} WIB`;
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
    return (locale === "en" ? WIB_MONTH_YEAR_FORMATTERS.en : WIB_MONTH_YEAR_FORMATTERS.id).format(date);
  } catch {
    return "";
  }
}

export function formatShortDay(isoDay: string, locale: Locale = "id"): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDay;
  try {
    return (locale === "en" ? SHORT_DAY_FORMATTERS.en : SHORT_DAY_FORMATTERS.id).format(date);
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
  if (m === "binance_pay") return "Binance Pay (USDT)";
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
