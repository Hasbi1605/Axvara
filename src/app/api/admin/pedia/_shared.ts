import { isPediaBalanceBlocked, isPediaBalanceRejection } from "@/lib/pedia/balance-block";
import { callPediaProxy, type PediaProvider } from "@/lib/pedia/proxy";

// A successful IndoSMM services response also proves the VPS rate-unit gate passed.
export async function providerPricingGate(provider: PediaProvider): Promise<string | null> {
  const balance = await callPediaProxy<{ balance?: unknown; currency?: unknown }>(provider, "balance", {}, 15_000);
  if (!balance.ok) return "provider_unavailable";
  if (balance.data.currency !== "IDR" || balance.data.balance == null || !Number.isFinite(Number(balance.data.balance)) || Number(balance.data.balance) < 0) return "unsupported_currency";
  const services = await callPediaProxy<unknown>(provider, "services", {}, 30_000);
  return services.ok && Array.isArray(services.data) && services.data.length ? null : "pricing_unverified";
}

/** Penolakan saldo: supplier pasti belum membuat order, jadi aman dicoba ulang 1 klik. */
export function isBalanceRetry(item: Record<string, unknown>): boolean {
  if (item.supplier_order_id) return false;
  return isPediaBalanceBlocked(item) || (String(item.status) === "needs_check" && isPediaBalanceRejection(item.last_error));
}

export function canResubmit(item: Record<string, unknown>): boolean {
  // Once add was attempted, absence cannot be established from a timeout/error string.
  // Pengecualian: penolakan saldo IndoSMM (2xx {error}) terbukti belum membuat order.
  if (item.supplier_order_id) return false;
  return Number(item.submit_attempts) === 0 || isBalanceRetry(item);
}
