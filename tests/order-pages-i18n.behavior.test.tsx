// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const CODE = "AXV-20261128-ENFIRST1";
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useParams: () => ({ code: CODE }),
  usePathname: () => "/x",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => searchParams,
}));
vi.mock("@/lib/payment-maintenance", () => ({ isPaymentMaintenanceEnabled: () => false }));
vi.mock("@/components/storefront/DeviceOrders", () => ({ DeviceOrders: () => null }));
vi.mock("@/components/storefront/StoreWhatsAppLink", () => ({ StoreWhatsAppLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));

import OrderSuccessPage from "@/app/(shop)/pesanan/[code]/page";
import LacakPesananClient from "@/app/(shop)/lacak-pesanan/lacak-pesanan-client";
import CheckoutPage from "@/app/(shop)/checkout/page";
import { DisplayPreferencesProvider } from "@/hooks/useDisplayPrices";
import { useCart, type CartItem } from "@/stores/cart";

const clearCookies = () => document.cookie.split(";").forEach(c => { document.cookie = `${c.split("=")[0].trim()}=; Max-Age=0; Path=/`; });
beforeEach(() => { window.scrollTo = vi.fn(); Element.prototype.scrollIntoView = vi.fn(); clearCookies(); localStorage.clear(); searchParams = new URLSearchParams(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); clearCookies(); localStorage.clear(); });

it("pesanan first render uses the display locale (EN) with localized QRIS loader and a11y text", async () => {
  document.cookie = "axv_locale=en; Path=/";
  const expires = new Date(Date.now() + 600_000).toISOString();
  localStorage.setItem("axvara-orders", JSON.stringify([{ code: CODE, status: "pending", createdAt: new Date().toISOString(), subtotal: 5000, items: [], expiresAt: expires,
    qris: { payable_amount: 5012, unique_code: 12, image_url: "/qr.png", expires_at: expires } }]));
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  render(<DisplayPreferencesProvider><OrderSuccessPage /></DisplayPreferencesProvider>);
  expect(await screen.findByText("Loading QRIS…")).toBeTruthy();
  expect(screen.getByAltText(`Dynamic QRIS for order ${CODE}`)).toBeTruthy();
  expect(screen.getByAltText("Official QRIS logo")).toBeTruthy();
  expect(screen.queryByText("Memuat QRIS…")).toBeNull();
});

it("pesanan page maps server errors in EN", async () => {
  document.cookie = "axv_locale=en; Path=/";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Gagal memuat pesanan" }), { status: 500 })));
  render(<DisplayPreferencesProvider><OrderSuccessPage /></DisplayPreferencesProvider>);
  expect(await screen.findByText("Could not load the order")).toBeTruthy();
});

it("lacak maps a raw API error to EN and keeps ID untouched", async () => {
  document.cookie = "axv_locale=en; Path=/";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Format kode tidak valid. Contoh: AXV-20260917-AB12CD34." }), { status: 400 })));
  const view = render(<DisplayPreferencesProvider><LacakPesananClient /></DisplayPreferencesProvider>);
  fireEvent.change(screen.getByLabelText(/Order code/i), { target: { value: "AXV-20261024-PROGRESS" } });
  const contact = screen.getByLabelText(/WhatsApp number or email/i);
  fireEvent.change(contact, { target: { value: "buyer@example.test" } });
  await act(async () => { fireEvent.submit(contact.closest("form")!); });
  expect(await screen.findByText("Invalid code format. Example: AXV-20260917-AB12CD34.")).toBeTruthy();
  view.unmount();
  clearCookies();
  render(<DisplayPreferencesProvider><LacakPesananClient /></DisplayPreferencesProvider>);
  fireEvent.change(screen.getByLabelText(/Kode pesanan/), { target: { value: "AXV-20261024-PROGRESS" } });
  const c2 = screen.getByLabelText(/No. WA atau email checkout/);
  fireEvent.change(c2, { target: { value: "buyer@example.test" } });
  await act(async () => { fireEvent.submit(c2.closest("form")!); });
  expect(await screen.findByText("Format kode tidak valid. Contoh: AXV-20260917-AB12CD34.")).toBeTruthy();
});

const qris = { id: "qris", kind: "qris", label: "QRIS", available: true, account_number: "", account_name: "", qris_url: null };
const customConfig = { title: "Data Akun untuk Aktivasi", note: "Data hanya dipakai oleh admin untuk memproses aktivasi akun kamu.", fields: [
  { key: "account_email", label: "Email akun", type: "email", required: true }, { key: "account_password", label: "Password akun", type: "password", required: true }] };
const item = { id: "1", slug: "g", name: "Gemini Pro", nameEn: "Gemini Pro EN", description: "", categorySlug: "ai", image: "/x.png", price: 10000, qty: 1, variantId: 11, variantLabel: "30 Hari", buyerFieldKey: "custom", customBuyerFields: customConfig } as unknown as CartItem;

function stubCheckout(quote: () => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/api/checkout/quote" ? quote() : new Response("{}", { status: 404 }))));
}
async function fillRequired() {
  fireEvent.change(await screen.findByLabelText(/^Account email/), { target: { value: "buyer@example.test" } });
  fireEvent.change(screen.getByLabelText(/^Account password/), { target: { value: "secret-pass" } });
  fireEvent.change(screen.getByLabelText(/Active WhatsApp number/), { target: { value: "081234567890" } });
  fireEvent.change(screen.getByLabelText(/^Email \*/), { target: { value: "buyer@example.test" } });
}

it("checkout EN: preset field labels, admin name_en and translated variant label", async () => {
  document.cookie = "axv_locale=en; Path=/"; document.cookie = "axv_currency=IDR; Path=/";
  useCart.setState({ items: [item] });
  stubCheckout(() => new Response(JSON.stringify({ ok: true, items: [{ product_id: 1, variant_id: 11, name: "Gemini Pro — 30 Hari", price: 10000, qty: 1, stock: -1, image: "/x.png" }], subtotal: 10000, quoteToken: "fixture-quote-token-0000", paymentMethods: [qris], locale: "en" })));
  render(<DisplayPreferencesProvider><CheckoutPage /></DisplayPreferencesProvider>);
  await fillRequired();
  await waitFor(() => expect((screen.getByRole("radio", { name: /QRIS/ }) as HTMLInputElement).checked).toBe(true));
  expect(screen.getAllByText("Gemini Pro EN — 30 Days").length).toBeGreaterThan(0);
  expect(screen.getByText(/Account Details for Activation/)).toBeTruthy();
  expect(screen.getByText("This data is only used by the admin to activate your account.")).toBeTruthy();
  expect(screen.queryByText("Email akun")).toBeNull();
  expect(screen.queryByText(/Gemini Pro — 30 Hari/)).toBeNull();
});

it("checkout EN: a raw Indonesian server error is shown in English", async () => {
  document.cookie = "axv_locale=en; Path=/"; document.cookie = "axv_currency=IDR; Path=/";
  useCart.setState({ items: [item] });
  stubCheckout(() => new Response(JSON.stringify({ error: "Quote checkout tidak valid atau sudah kedaluwarsa. Muat ulang checkout." }), { status: 409 }));
  render(<DisplayPreferencesProvider><CheckoutPage /></DisplayPreferencesProvider>);
  await fillRequired();
  expect((await screen.findAllByText("The checkout quote is invalid or has expired. Reload checkout.")).length).toBeGreaterThan(0);
});
