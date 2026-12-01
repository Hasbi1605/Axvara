import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyWrError,
  getWrBaseUrl,
  isWrAutoOrderEnabled,
  isWrEnabled,
  isWrSandbox,
  isWrSyncEnabled,
  verifyWebhookSignature,
  WrApiError,
  WrInsufficientBalanceError,
  WrNetworkError,
  WrOutOfStockError,
} from "@/lib/warung-rebahan/client";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Warung Rebahan feature flags", () => {
  it("master switch mematikan segalanya walau sub-flag aktif", () => {
    vi.stubEnv("WARUNG_REBAHAN_ENABLED", "false");
    vi.stubEnv("WARUNG_REBAHAN_SYNC_ENABLED", "true");
    vi.stubEnv("WARUNG_REBAHAN_AUTO_ORDER_ENABLED", "true");
    expect(isWrEnabled()).toBe(false);
    expect(isWrSyncEnabled()).toBe(false);
    expect(isWrAutoOrderEnabled()).toBe(false);
  });

  it("sync default aktif saat master on, auto-order default mati", () => {
    vi.stubEnv("WARUNG_REBAHAN_ENABLED", "true");
    vi.stubEnv("WARUNG_REBAHAN_SYNC_ENABLED", "");
    vi.stubEnv("WARUNG_REBAHAN_AUTO_ORDER_ENABLED", "");
    expect(isWrEnabled()).toBe(true);
    expect(isWrSyncEnabled()).toBe(true);
    expect(isWrAutoOrderEnabled()).toBe(false);
  });

  it("sandbox hanya aktif bila eksplisit true", () => {
    vi.stubEnv("WARUNG_REBAHAN_SANDBOX", "");
    expect(isWrSandbox()).toBe(false);
    vi.stubEnv("WARUNG_REBAHAN_SANDBOX", "true");
    expect(isWrSandbox()).toBe(true);
  });

  it("base URL default dan trim trailing slash", () => {
    vi.stubEnv("WARUNG_REBAHAN_BASE_URL", "");
    expect(getWrBaseUrl()).toBe("https://warungrebahan.com/api/v1");
    vi.stubEnv("WARUNG_REBAHAN_BASE_URL", "https://warungrebahan.com/api/v1///");
    expect(getWrBaseUrl()).toBe("https://warungrebahan.com/api/v1");
  });
});

describe("Warung Rebahan error classification", () => {
  it("saldo tidak cukup menjadi WrInsufficientBalanceError", () => {
    const err = classifyWrError("Saldo tidak mencukupi", 400, "/order");
    expect(err).toBeInstanceOf(WrInsufficientBalanceError);
    expect(err).toBeInstanceOf(WrApiError);
  });

  it("stok habis menjadi WrOutOfStockError", () => {
    const err = classifyWrError("Stok produk habis", 400, "/order");
    expect(err).toBeInstanceOf(WrOutOfStockError);
  });

  it("error lain menjadi WrApiError biasa", () => {
    const err = classifyWrError("Variant tidak ditemukan", 404, "/order");
    expect(err).toBeInstanceOf(WrApiError);
    expect(err).not.toBeInstanceOf(WrInsufficientBalanceError);
    expect(err).not.toBeInstanceOf(WrOutOfStockError);
    expect(err.status).toBe(404);
  });
});

describe("Warung Rebahan API client fetch", () => {
  for (const mode of ["proxy", "direct"] as const) {
    it.each(["/order", "/jaspay/order"])(`${mode} unreadable 2xx %s is a network/ambiguous result`, async endpoint => {
      vi.stubEnv("WARUNG_REBAHAN_API_KEY", "fixture");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", mode === "proxy" ? "https://proxy.fixture" : "");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "fixture");
      vi.stubGlobal("fetch", vi.fn(async () => new Response("not-json", { status: 200 })));
      const { wrFetch } = await import("@/lib/warung-rebahan/client");
      await expect(wrFetch(endpoint)).rejects.toBeInstanceOf(WrNetworkError);
    });
    it.each([
      ["Saldo tidak mencukupi", WrInsufficientBalanceError],
      ["Stok produk habis", WrOutOfStockError],
    ])(`${mode} valid success:false %s remains a definitive rejection`, async (message, ErrorClass) => {
      vi.stubEnv("WARUNG_REBAHAN_API_KEY", "fixture");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", mode === "proxy" ? "https://proxy.fixture" : "");
      vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "fixture");
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false, message })));
      const { createOrder } = await import("@/lib/warung-rebahan/client");
      await expect(createOrder({ variant_id: "fixture" })).rejects.toBeInstanceOf(ErrorClass);
    });
  }
  it("mengirim api_key dan mengembalikan data saat success", async () => {
    vi.stubEnv("WARUNG_REBAHAN_ENABLED", "true");
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "test-key");
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          ok: true,
          json: async () => ({
            success: true,
            message: "ok",
            data: { balance: 245000, currency: "IDR" },
          }),
        };
      }),
    );
    const { fetchBalance } = await import("@/lib/warung-rebahan/client");
    const balance = await fetchBalance();
    expect(balance).toEqual({ balance: 245000, currency: "IDR" });
    expect(seenBody.api_key).toBe("test-key");
  });

  it("success=false melempar WrApiError", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: false, message: "API key salah", data: null }),
      })),
    );
    const { fetchBalance } = await import("@/lib/warung-rebahan/client");
    await expect(fetchBalance()).rejects.toBeInstanceOf(WrApiError);
  });

  it("mode proxy: ke /wr/* + token, tanpa api_key asli", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "");
    vi.stubEnv(
      "WARUNG_REBAHAN_PROXY_URL",
      "https://axvara-wa-gateway-82ca358cd56f.herokuapp.com/",
    );
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "proxy-secret");
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        seenUrl = url;
        seenHeaders = ((init?.headers ?? {}) as Record<string, string>);
        seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>; // proxy test
        return {
          ok: true,
          json: async () => ({
            success: true,
            message: "ok",
            data: { balance: 100000, currency: "IDR" },
          }),
        };
      }),
    );
    const { fetchBalance } = await import("@/lib/warung-rebahan/client");
    expect(await fetchBalance()).toEqual({ balance: 100000, currency: "IDR" });
    expect(seenUrl).toBe(
      "https://axvara-wa-gateway-82ca358cd56f.herokuapp.com/wr/balance",
    );
    expect(seenHeaders["x-proxy-token"]).toBe("proxy-secret");
    expect("api_key" in seenBody).toBe(false);
  });

  it("mode proxy tanpa token melempar sebelum fetch", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchBalance } = await import("@/lib/warung-rebahan/client");
    await expect(fetchBalance()).rejects.toThrow("WARUNG_REBAHAN_PROXY_TOKEN");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("menolak host di luar warungrebahan.com (SSRF-safe)", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "k");
    vi.stubEnv("WARUNG_REBAHAN_BASE_URL", "https://evil.example/api");
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchBalance } = await import("@/lib/warung-rebahan/client");
    await expect(fetchBalance()).rejects.toBeInstanceOf(WrNetworkError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("timeout dibungkus menjadi WrNetworkError", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "k");
    vi.stubEnv("WARUNG_REBAHAN_BASE_URL", "");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("aborted", "AbortError");
      }),
    );
    const { fetchProducts } = await import("@/lib/warung-rebahan/client");
    await expect(fetchProducts()).rejects.toBeInstanceOf(WrNetworkError);
  });

  it("kontrak proxy (source proxy tidak di repo): hanya endpoint allowlist + https + token", async () => {
    // Blocker audit: source Heroku tidak ada di repo ini — kontrak sisi
    // AXVARA dikunci di sini (URL, token, timeout, response shape).
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "t");
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        seen.push(String(url));
        // Kontrak respons: {success, message, data} seperti upstream.
        return { ok: true, json: async () => ({ success: true, message: "ok", data: [] }) };
      }),
    );
    const mod = await import("@/lib/warung-rebahan/client");
    await mod.fetchProducts();
    await mod.fetchTransactions();
    expect(seen).toEqual(["https://proxy.example/wr/products", "https://proxy.example/wr/transactions"]);
    // Proxy URL http ditolak (token tidak boleh lewat plaintext).
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "http://proxy.example");
    await expect(mod.fetchBalance()).rejects.toThrow();
  });

  it("timeout baca WR non-order (22 dtk) hanya berlaku untuk /transactions (eksplisit) & /jaspay/products; order & default /transactions tetap 12 dtk", async () => {
    vi.useFakeTimers();
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.example");
    vi.stubEnv("WARUNG_REBAHAN_PROXY_TOKEN", "t");
    const delayedFetch = (delayMs: number, payload: unknown) => vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.json(payload)), delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      });
    }));
    const mod = await import("@/lib/warung-rebahan/client");

    // 1) /jaspay/products default memakai WR_READ_TIMEOUT_MS (22s) → 15s berhasil.
    vi.stubGlobal("fetch", delayedFetch(15_000, { success: true, message: "ok", data: [{ product: "zoom" }] }));
    const jpOk = mod.fetchJaspayProducts();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await jpOk).toEqual([{ product: "zoom" }]);

    // 2) /transactions default (jalur pembeli) tetap 12s → 15s timeout.
    vi.stubGlobal("fetch", delayedFetch(15_000, { success: true, message: "ok", data: [] }));
    const txDefault = mod.fetchTransactions().catch((err) => err);
    await vi.advanceTimersByTimeAsync(12_100);
    expect(await txDefault).toBeInstanceOf(WrNetworkError);

    // 3) /transactions dengan timeoutMs cron (22s) → 15s berhasil, namun >22s tetap dibatasi WR_READ_TIMEOUT_MS.
    vi.stubGlobal("fetch", delayedFetch(15_000, { success: true, message: "ok", data: [{ order_id: "RBHN-1" }] }));
    const txCron = mod.fetchTransactions({ timeoutMs: mod.WR_READ_TIMEOUT_MS });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await txCron).toEqual([{ order_id: "RBHN-1" }]);

    vi.stubGlobal("fetch", delayedFetch(25_000, { success: true, message: "ok", data: [] }));
    const txCapped = mod.fetchTransactions({ timeoutMs: 30_000 }).catch((err) => err);
    await vi.advanceTimersByTimeAsync(22_100);
    expect(await txCapped).toBeInstanceOf(WrNetworkError);

    // 4) Endpoint tulis (/order, /jaspay/order) TIDAK boleh melampaui 12s walau argumen ke-4 diberikan.
    for (const endpoint of ["/order", "/jaspay/order"]) {
      vi.stubGlobal("fetch", delayedFetch(15_000, { success: true, message: "ok", data: {} }));
      const orderReq = mod.wrFetch(endpoint, {}, Infinity, 22_000).catch((err) => err);
      await vi.advanceTimersByTimeAsync(12_100);
      expect(await orderReq).toBeInstanceOf(WrNetworkError);
    }
  });
});

async function hmacHex(secret: string, raw: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("Warung Rebahan webhook signature", () => {
  it("H-04 proxy mode: signature with 'via-proxy' is REJECTED, real API key is ACCEPTED", async () => {
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.fixture");
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "real-wr-api-key-fixture");
    vi.stubEnv("WARUNG_REBAHAN_WEBHOOK_SECRET", "");
    const raw = JSON.stringify({ event: "order.completed", data: { order_id: "ORD-PROXY" } });
    expect(await verifyWebhookSignature(raw, await hmacHex("via-proxy", raw))).toBe(false);
    expect(await verifyWebhookSignature(raw, await hmacHex("real-wr-api-key-fixture", raw))).toBe(true);
  });

  it("H-04: returns false when both webhook secret and API key are unset even in proxy mode", async () => {
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.fixture");
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "");
    vi.stubEnv("WARUNG_REBAHAN_WEBHOOK_SECRET", "");
    const raw = JSON.stringify({ event: "order.completed", data: { order_id: "ORD-NONE" } });
    expect(await verifyWebhookSignature(raw, await hmacHex("via-proxy", raw))).toBe(false);
    expect(await verifyWebhookSignature(raw, await hmacHex("anything", raw))).toBe(false);
  });

  it("H-04: WARUNG_REBAHAN_WEBHOOK_SECRET takes precedence over API key", async () => {
    vi.stubEnv("WARUNG_REBAHAN_PROXY_URL", "https://proxy.fixture");
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "api-key-fixture");
    vi.stubEnv("WARUNG_REBAHAN_WEBHOOK_SECRET", "webhook-secret-fixture");
    const raw = JSON.stringify({ event: "order.completed", data: { order_id: "ORD-PREC" } });
    expect(await verifyWebhookSignature(raw, await hmacHex("webhook-secret-fixture", raw))).toBe(true);
    expect(await verifyWebhookSignature(raw, await hmacHex("api-key-fixture", raw))).toBe(false);
  });

  it("menerima HMAC-SHA256 yang valid dan menolak yang salah", async () => {
    vi.stubEnv("WARUNG_REBAHAN_API_KEY", "webhook-secret-sama");
    vi.stubEnv("WARUNG_REBAHAN_WEBHOOK_SECRET", "webhook-secret-sama");
    const raw = JSON.stringify({ event: "order.completed", data: { order_id: "ORD-1" } });
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("webhook-secret-sama"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
    const hex = Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(await verifyWebhookSignature(raw, hex)).toBe(true);
    expect(await verifyWebhookSignature(raw, `sha256=${hex}`)).toBe(true);
    expect(await verifyWebhookSignature(raw, "00".repeat(32))).toBe(false);
    expect(await verifyWebhookSignature(raw, "bukan-hex")).toBe(false);
  });
});
