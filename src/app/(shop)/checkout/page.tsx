"use client";

import { marketRefundNotice } from "@/lib/warranty-policy";
import { isPaymentMaintenanceEnabled } from "@/lib/payment-maintenance";
import { ManualOrderPanel } from "@/components/shared/PaymentMaintenanceNotice";
import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Eye, EyeOff, Info, Lock } from "lucide-react";
import { checkoutContactKey } from "@/components/storefront/WrCredentialsPanel";
import { orderCheckoutPath, rememberCheckoutCredentialGrant, rememberDeviceForOrder } from "@/lib/order-access-client";
import { isValidWaNumber } from "@/lib/order-contact";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { estimatedUnitPrice, useCart } from "@/stores/cart";
import { bulkCopy, quoteTotalSavings, quoteVariantQty, tierPriceChanges, usableBulkTiers, type BulkVariantFields, type TierExpectation } from "@/lib/bulk-display";
import type { BulkTier } from "@/lib/bulk-pricing";
import { PaymentMethodPicker, type WalletPaymentSlot } from "@/components/storefront/PaymentMethodPicker";
import { useBuyerAccountEnabled } from "@/components/shared/BuyerAccountContext";
import {
  buildBuyerPortalHref,
  hasBuyerSessionHint,
  isCrossSubdomainHost,
  notifyMemberNavSessionChanged,
  useMemberNavSession,
} from "@/hooks/useMemberNavSession";
import { asPayLocale, isAvailableGateway, parsePayOptions, payCopy, reconcileSelection, usdFor, usdPreferenceCopy, usdPreferenceView, type PayLocale, type SelectionResult, type UsdPreferenceView } from "@/lib/payment-ui";
import { deriveNameFromEmail, formatRupiah } from "@/lib/utils";
import type { Product } from "@/lib/products";
import { fetchWithTimeout, FetchTimeoutError } from "@/lib/fetch-timeout";
import { SLOW_MS, useLoadingStage } from "@/hooks/useLoadingStage";
import { startNavigation } from "@/stores/navigation";
import { CheckoutSkeleton, InlineSpinner } from "@/components/storefront/Skeletons";
import { buyerDeliveryEtaJaspay, buyerDeliveryEtaPixel, formatVariantLabel } from "@/lib/catalog";
import { usePreferences } from "@/hooks/usePreferences";
import { useDisplayContext } from "@/hooks/useDisplayPrices";
import { useModalA11y } from "@/hooks/useModalA11y";
import { productDisplayName, translateProductName } from "@/lib/i18n/product-name";
import { translateVariantLabel } from "@/lib/i18n/variant-copy";
import { checkoutMessage, localizeCustomFieldsConfig } from "@/lib/i18n/checkout-copy";
import type { BuyerFieldKey, CustomBuyerFieldDef, CustomBuyerFieldsConfig } from "@/lib/buyer-fields";


type QuotedItem = { buyer_fields?: { muse_invite_code?: string; invite_email?: string; custom_fingerprint?: string; pv_fingerprint?: string; pv_email_masked?: string }; product_id: number; variant_id?: number; name: string; price: number; base_price?: number; applied_tier_min_qty?: number; qty: number; stock: number; image: string; queued_delivery?: boolean; automatic_processing?: boolean };
type QuoteIssue = { product_id?: number; slug?: string; variant_id?: number; min_qty?: number; type: string; message: string };
type PriceChange = { product_id: number; variant_id?: number; name: string; previous_price: number; current_price: number; message: string; tier?: boolean };

import { rowMatchesIssue } from "@/lib/checkout-line-identity";

const CIRCLED_STEPS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"] as const;
const formatStepHeading = (step: number, label: string) =>
  `${CIRCLED_STEPS[step - 1] ?? `${step}.`} ${label}`;

type DirectProduct = Product & {
  buyerFieldKey?: BuyerFieldKey | null;
  customBuyerFields?: CustomBuyerFieldsConfig | null;
  pixelverifInput?: boolean;
  maxQty?: number | null;
  variantId?: number;
  variantLabel?: string;
  bulkTiers?: BulkTier[];
};

type CatalogVariant = BulkVariantFields & {
  id: number;
  label: string;
  duration_value?: number | null;
  duration_unit?: string | null;
  duration_label?: string | null;
  supplier_variant?: boolean;
  label_duration?: string | null;
  price: number;
  stock: number;
  min_qty?: number;
  max_qty?: number | null;
  buyer_field_key?: BuyerFieldKey | null;
  custom_buyer_fields?: CustomBuyerFieldsConfig | null;
  pixelverif_input?: boolean;
  fulfillment_mode?: string;
  inventory_available?: number | null;
};

function CheckoutInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const cartItems = useCart((s) => s.items);
  const clear = useCart((s) => s.clear);
  const { locale: explicitLocale } = usePreferences();
  const { resolvedLocale } = useDisplayContext();

  // Direct checkout from product card via ?buy=slug — fetch authoritative from D1 (B01)
  const [directProduct, setDirectProduct] = React.useState<DirectProduct | null>(null);
  const [directLoading, setDirectLoading] = React.useState(false);
  const [directError, setDirectError] = React.useState<string | null>(null);
  const buySlug = searchParams.get("buy");
  const buyVariantId = searchParams.get("variant");
  // Qty dari PDP stepper (?qty=) ala marketplace. Tanpa param = 1 (perilaku
  // lama). Selalu di-clamp server oleh quote — ini hanya preferensi awal.
  const buyQtyRaw = searchParams.get("qty");
  const buyQty = (() => {
    const n = Math.floor(Number(buyQtyRaw));
    return Number.isFinite(n) && n >= 1 ? Math.min(100, n) : 1;
  })();
  React.useEffect(() => {
    if (!buySlug) { setDirectProduct(null); setDirectError(null); return; }
    setDirectProduct(null);
    setDirectError(null);
    setDirectLoading(true);
    // Exact slug (issue #14): sebelumnya q=slug memindai seluruh katalog
    // lewat LIKE; kini filter slug exact di server (1 baris).
    // Produk + varian diambil paralel: dulu berurutan sehingga Beli Langsung
    // menunggu 3 round-trip (produk → varian → quote) di jaringan lambat.
    const catalogRequest = buyVariantId
      ? fetchWithTimeout(`/api/catalog?slug=${encodeURIComponent(buySlug)}`, {}, 25_000)
      : null;
    catalogRequest?.catch(() => undefined);
    fetchWithTimeout(`/api/products?active=1&slug=${encodeURIComponent(buySlug)}`, {}, 25_000)
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then(async (j) => {
        const found = (j.products as Product[] | undefined)?.[0];
        if (!found || found.slug !== buySlug) throw new Error("Produk tidak ditemukan atau sedang nonaktif.");
        if (found.variantCount && found.variantCount > 0) {
          if (!buyVariantId || !catalogRequest) {
            throw new Error("Pilih varian dari halaman detail produk terlebih dahulu.");
          }
          const catRes = await catalogRequest;
          if (!catRes.ok) throw new Error("Pilihan varian gagal dimuat.");
          const catData = await catRes.json() as { product?: { id?: number; slug?: string; merged_variants?: boolean; variants?: (CatalogVariant & { product_id?: number })[] } };
          // Identitas varian diikat ke produk katalog (temuan audit: URL lama
          // ?buy=slug-lama&variant=<id-produk-lain> memakai varian produk lain
          // karena find() hanya mencocokkan id tanpa memastikan product_id).
          // Pada grup bermode `merge_variants`, /api/catalog mengembalikan
          // varian anggota aktif grup yang sama (`merged_variants: true`);
          // server /api/checkout/quote tetap memverifikasi keanggotaan grupnya.
          const catSlug = String(catData.product?.slug ?? "");
          const catProductId = Number(catData.product?.id ?? 0);
          const isMergedGroup = catData.product?.merged_variants === true;
          const variant = (catData.product?.variants || []).find((v) => String(v.id) === buyVariantId);
          const variantProductId = Number(variant?.product_id ?? 0);
          if (catSlug && catSlug !== buySlug) {
            throw new Error("Varian tidak cocok dengan produk. Pilih ulang dari halaman produk.");
          }
          if (variant && found.id && catProductId && String(found.id) !== String(catProductId)) {
            throw new Error("Varian tidak cocok dengan produk. Pilih ulang dari halaman produk.");
          }
          if (variant && variantProductId && found.id && String(variantProductId) !== String(found.id) && !isMergedGroup) {
            throw new Error("Varian tidak cocok dengan produk. Pilih ulang dari halaman produk.");
          }
          // Varian stok di bawah minimum (stock < min, stock !== -1) tidak
          // bisa dibeli dalam jumlah berapa pun — tolak di sini, bukan di
          // quote (paritas product-detail + QuickVariantModal + cart).
          //
          // Stok EFEKTIF (revisi sore 2026-10-02): unique memakai min(kolom,
          // inventory) — inline dengan helper yang sama dengan PDP agar
          // direct-checkout tidak lolos saat unit habis walau kolom > 0.
          const variantEff = variant && String(variant.fulfillment_mode ?? "manual").trim().toLowerCase() === "unique" && variant.inventory_available != null
            ? Math.min(Math.max(0, Number(variant.stock ?? 0)), Math.max(0, Number(variant.inventory_available)))
            : Number(variant?.stock ?? 0);
          const variantMin = Math.max(1, Number(variant?.min_qty ?? 1) || 1);
          if (!variant || variantEff === 0 || (variantEff !== -1 && variantEff < variantMin)) {
            throw new Error("Varian tidak tersedia. Pilih ulang dari halaman produk.");
          }
          setDirectProduct({
            ...found,
            id: isMergedGroup && variantProductId > 0 ? String(variantProductId) : found.id,
            price: variant.price,
            stock: variantEff === -1 ? undefined : variantEff,
            variantId: variant.id,
            variantLabel: formatVariantLabel(variant),
            minQty: Math.max(1, Number(variant.min_qty ?? 1) || 1),
            maxQty: variant.max_qty,
            buyerFieldKey: variant.buyer_field_key,
            customBuyerFields: variant.custom_buyer_fields ?? null,
            pixelverifInput: variant.pixelverif_input === true,
            bulkTiers: usableBulkTiers(variant, variant.price),
          } as DirectProduct & { minQty: number });
          return;
        }
        setDirectProduct(found);
      })
      .catch((error) => setDirectError(error instanceof Error ? error.message : "Gagal memuat produk."))
      .finally(() => setDirectLoading(false));
  }, [buySlug, buyVariantId]);
  const buyProduct = buySlug ? directProduct : null;
  const isDirect = Boolean(buySlug);
  const items = useMemo(
    () => isDirect
      ? (buyProduct ? [{ ...buyProduct, qty: buyQty, id: buyProduct.id, price: buyProduct.price, image: buyProduct.image, name: buyProduct.name, variantId: buyProduct.variantId, variantLabel: buyProduct.variantLabel, minQty: (buyProduct as { minQty?: number }).minQty, bulkTiers: buyProduct.bulkTiers }] : [])
      : cartItems,
    [isDirect, buyProduct, buyQty, cartItems],
  );
  const subtotal = items.reduce((a, b) => a + b.price * b.qty, 0);
  // Jalur manual E-Wallet/Bank + upload bukti sudah pensiun (tidak dirender).
  // Metode = ID yang ditandatangani quote (qris | gateway | crypto) dan dikirim
  // apa adanya sebagai `payment_method`; tidak ada ID tebakan klien.
  const [method, setMethod] = useState<string | null>(null);
  const [payLocale, setPayLocale] = useState<PayLocale>("id");
  const [methodLocked, setMethodLocked] = useState(false);
  const [usdPref, setUsdPref] = useState<UsdPreferenceView>(null);
  const [selectionNotice, setSelectionNotice] = useState<SelectionResult["notice"]>(null);
  const selectedLabelRef = React.useRef<string | null>(null);
  const explicitDeselectRef = React.useRef(false);
  const [wa, setWa] = useState("");
  const [email, setEmail] = useState("");
  const [museCode, setMuseCode] = useState("");
  const needsMuseCode = items.some(item => item.buyerFieldKey === "muse_invite_code");
  const [inviteEmail, setInviteEmail] = useState("");
  const needsInviteEmail = items.some(item => item.buyerFieldKey === "invite_email");
  const customFieldGroups = useMemo(() => {
    const seen = new Set<number>();
    const out: { variantId: number; label: string; product: { name: string; nameEn?: string | null }; variantLabel?: string; config: CustomBuyerFieldsConfig }[] = [];
    for (const item of items) {
      if (item.buyerFieldKey !== "custom" || !item.customBuyerFields?.fields?.length || !item.variantId) continue;
      if (seen.has(item.variantId)) continue;
      seen.add(item.variantId);
      out.push({
        variantId: item.variantId,
        label: item.variantLabel ? `${item.name} — ${item.variantLabel}` : item.name,
        product: { name: item.name, nameEn: item.nameEn },
        variantLabel: item.variantLabel,
        config: item.customBuyerFields,
      });
    }
    return out;
  }, [items]);
  const needsCustomFields = customFieldGroups.length > 0;
  const [customValues, setCustomValues] = useState<Record<number, Record<string, string>>>({});
  const [customFieldState, setCustomFieldState] = useState<Record<string, "pristine" | "dirty" | "blurred">>({});
  const [showCustomSecret, setShowCustomSecret] = useState<Record<string, boolean>>({});
  const setCustomValue = (variantId: number, key: string, value: string) => {
    setQuoteToken(null);
    setCustomValues((prev) => ({ ...prev, [variantId]: { ...(prev[variantId] ?? {}), [key]: value } }));
    const id = `${variantId}:${key}`;
    setCustomFieldState((prev) => (!prev[id] || prev[id] === "pristine" ? { ...prev, [id]: "dirty" } : prev));
  };
  const markCustomBlurred = (variantId: number, key: string) => {
    const id = `${variantId}:${key}`;
    setCustomFieldState((prev) => (prev[id] === "dirty" ? { ...prev, [id]: "blurred" } : prev));
  };
  const normalizeCustomMap = useCallback((variantId: number, config: CustomBuyerFieldsConfig) => {
    const raw = customValues[variantId] ?? {};
    const out: Record<string, string> = {};
    for (const field of config.fields) {
      const val = raw[field.key] ?? "";
      const norm = field.type === "password" ? val : field.type === "email" ? val.trim().toLowerCase() : val.trim();
      if (norm) out[field.key] = norm;
    }
    return out;
  }, [customValues]);
  const customFieldValid = (variantId: number, field: CustomBuyerFieldDef): boolean => {
    const raw = customValues[variantId]?.[field.key] ?? "";
    const val = field.type === "password" ? raw : raw.trim();
    if (!val) return field.required === false;
    if (field.type === "email") return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val) && val.length <= 254;
    return val.length <= 500;
  };
  const customFieldsValid = customFieldGroups.every((group) =>
    group.config.fields.every((field) => customFieldValid(group.variantId, field)),
  );
  const [pvEmail, setPvEmail] = useState("");
  const [pvPassword, setPvPassword] = useState("");
  const [pvTotp, setPvTotp] = useState("");
  const [showPvPassword, setShowPvPassword] = useState(false);
  type FieldInteractState = "pristine" | "dirty" | "blurred";
  type ActivationFieldKey = "email" | "password" | "totp" | "muse" | "invite_email";
  const [activationFieldState, setActivationFieldState] = useState<Record<ActivationFieldKey, FieldInteractState>>({
    email: "pristine",
    password: "pristine",
    totp: "pristine",
    muse: "pristine",
    invite_email: "pristine",
  });
  const markActivationDirty = (key: ActivationFieldKey) => {
    setActivationFieldState((prev) => (prev[key] === "pristine" ? { ...prev, [key]: "dirty" } : prev));
  };
  const markActivationBlurred = (key: ActivationFieldKey) => {
    setActivationFieldState((prev) => (prev[key] === "dirty" ? { ...prev, [key]: "blurred" } : prev));
  };
  const pixelverifCount = items.filter(item => item.pixelverifInput === true).length;
  const needsPixelverif = pixelverifCount > 0;
  const multiplePixelverif = pixelverifCount > 1;
  // Matches PIXELVERIF_GMAIL_REGEX & PIXELVERIF_TOTP_REGEX in src/lib/pixelverif/purchase.ts.
  const pvEmailValid = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@gmail\.com$/.test(pvEmail.trim().toLowerCase());
  const pvPasswordValid = pvPassword.length > 0 && pvPassword.length <= 200;
  const pvTotpClean = pvTotp.replace(/[\s-]/g, "").toUpperCase();
  const pvTotpValid = /^[A-Z2-7]{16,64}={0,6}$/.test(pvTotpClean);
  const pvValid = !multiplePixelverif && pvEmailValid && pvPasswordValid && pvTotpValid;
  const museValid = /^[A-Za-z0-9]{6}$/.test(museCode.trim());
  const inviteEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail.trim()) && inviteEmail.trim().length <= 254;
  const contactEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [agreed, setAgreed] = useState(false);
  const buyerAccountEnabled = useBuyerAccountEnabled();
  const memberSession = useMemberNavSession(buyerAccountEnabled || hasBuyerSessionHint());
  const memberWallet = useMemo(
    () =>
      memberSession.status === "member"
        ? { shopping: memberSession.shopping, hasPin: memberSession.hasPin }
        : null,
    [memberSession],
  );
  const [walletPin, setWalletPin] = useState("");
  const userPickedMethodRef = React.useRef(false);
  const walletAutoSelectedRef = React.useRef(false);

  useEffect(() => {
    if (memberSession.status !== "member") return;
    if (memberSession.user.email) setEmail((prev) => (prev.trim() ? prev : memberSession.user.email));
    if (memberSession.user.whatsapp) setWa((prev) => (prev.trim() ? prev : memberSession.user.whatsapp));
  }, [memberSession]);

  // --- Fix 1: Authoritative checkout quote ---
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quotedItems, setQuotedItems] = useState<QuotedItem[]>([]);
  const [quotedSubtotal, setQuotedSubtotal] = useState(0);
  const [quotedPaymentMethods, setQuotedPaymentMethods] = useState<unknown[]>([]);
  const [quoteIssues, setQuoteIssues] = useState<QuoteIssue[]>([]);
  const [priceChanges, setPriceChanges] = useState<PriceChange[]>([]);
  const [showIssueDialog, setShowIssueDialog] = useState(false);
  const issueDialogRef = React.useRef<HTMLDivElement>(null);
  const issueCancelRef = React.useRef<HTMLButtonElement>(null);
  const closeIssueDialog = useCallback(() => setShowIssueDialog(false), []);
  const issueDialogOpen = showIssueDialog && (quoteIssues.length > 0 || priceChanges.length > 0);
  useModalA11y({ active: issueDialogOpen, containerRef: issueDialogRef, initialFocusRef: issueCancelRef, onClose: closeIssueDialog });
  const [quoteToken, setQuoteToken] = useState<string | null>(null);
  const [quoteAccepted, setQuoteAccepted] = useState(false);
  const uiLocale = explicitLocale ?? (quoteToken ? payLocale : resolvedLocale ?? payLocale);
  const en = uiLocale === "en";
  const text = (id: string, english: string) => en ? english : id;
  const message = (value: string) => checkoutMessage(value, uiLocale);
  // Label/judul/catatan kolom khusus + nama grup ikut locale; kunci, tipe dan
  // validasi tidak berubah (customFieldGroups mentah tetap dipakai validasi).
  const localizedCustomGroups = customFieldGroups.map((group) => ({
    ...group,
    label: en && group.variantLabel ? `${productDisplayName(group.product, "en")} — ${translateVariantLabel(group.variantLabel, "en")}` : en ? productDisplayName(group.product, "en") : group.label,
    config: localizeCustomFieldsConfig(group.config, uiLocale),
  }));
  // Validasi inline input aktivasi hanya tampil setelah user berinteraksi dan
  // keluar dari field (blur), lalu hilang langsung saat diperbaiki.
  const pvEmailError = activationFieldState.email === "blurred" && !pvEmailValid
    ? (pvEmail.trim()
        ? text("Gunakan alamat @gmail.com yang valid.", "Use a valid @gmail.com address.")
        : text("Email Gmail wajib diisi.", "Gmail address is required."))
    : "";
  const pvPasswordError = activationFieldState.password === "blurred" && !pvPasswordValid
    ? text("Password Gmail wajib diisi.", "Gmail password is required.")
    : "";
  const pvTotpError = activationFieldState.totp === "blurred" && !pvTotpValid
    ? (/^\d{6}$/.test(pvTotpClean)
        ? text("Masukkan kunci setup (min. 16 karakter), bukan kode OTP 6 digit.", "Enter the setup key (at least 16 characters), not the 6-digit OTP code.")
        : text("Kunci setup 2FA harus 16–64 karakter (huruf A–Z dan angka 2–7).", "2FA setup key must be 16–64 characters (A–Z and 2–7)."))
    : "";
  const museError = activationFieldState.muse === "blurred" && !museValid
    ? text("Kode Invite Muse harus tepat 6 huruf/angka.", "Muse invite code must be exactly 6 letters or numbers.")
    : "";
  const inviteEmailError = activationFieldState.invite_email === "blurred" && !inviteEmailValid
    ? (inviteEmail.trim()
        ? text("Format email yang ingin di-invite tidak valid.", "Enter a valid invitation email address.")
        : text("Email yang ingin di-invite wajib diisi.", "Invitation email is required."))
    : "";
  const getCustomFieldError = (variantId: number, field: CustomBuyerFieldDef): string => {
    const id = `${variantId}:${field.key}`;
    if (customFieldState[id] !== "blurred" || customFieldValid(variantId, field)) return "";
    const raw = customValues[variantId]?.[field.key] ?? "";
    const val = field.type === "password" ? raw : raw.trim();
    if (!val) return text(`${field.label} wajib diisi.`, `${field.label} is required.`);
    if (field.type === "email") return text(`Format ${field.label} tidak valid.`, `Enter a valid ${field.label.toLowerCase()}.`);
    return text(`${field.label} terlalu panjang.`, `${field.label} is too long.`);
  };
  const firstCustomError = (() => {
    for (const group of localizedCustomGroups) {
      for (const field of group.config.fields) {
        const err = getCustomFieldError(group.variantId, field);
        if (err) return `${field.label}: ${err}`;
      }
    }
    return "";
  })();
  const activationErrorAnnouncement = pvEmailError
    ? `${text("Email Gmail", "Gmail address")}: ${pvEmailError}`
    : pvPasswordError
      ? `${text("Password Gmail", "Gmail password")}: ${pvPasswordError}`
      : pvTotpError
        ? `${text("Kunci Setup 2FA", "2FA setup key")}: ${pvTotpError}`
        : museError
          ? `${text("Kode Invite Muse", "Muse invite code")}: ${museError}`
          : inviteEmailError
            ? `${text("Email yang ingin di-invite", "Email to invite")}: ${inviteEmailError}`
            : firstCustomError;
  // Email SELALU wajib (revamp 2026-09-23 ala Sekalipay): semua produk
  // Axvara digital — order tanpa email = macet. Flag server emailRequired
  // (migrasi 0033) tetap dibaca quote tapi tidak lagi mengubah validasi.
  // Ringkasan accordion mobile (Batch C): state HARUS di sini bersama hooks
  // lain — di bawah ada early return (direct loading/error, keranjang
  // kosong) dan hook setelah return = crash "Rendered more hooks".
  const [summaryOpen, setSummaryOpen] = useState(true);
  const quoteRequestId = React.useRef(0);
  const tierExpectRef = React.useRef<TierExpectation[]>([]);
  // Kode pesanan yang sudah dibuat: layar "membuka pembayaran" tampil sampai
  // /pesanan/[code] dirender, bukan kembali ke form (atau "Keranjang kosong").
  const [redirectCode, setRedirectCode] = useState<string | null>(null);
  const [redirectPaidViaWallet, setRedirectPaidViaWallet] = useState(false);
  const quoteStage = useLoadingStage(quoteLoading, [SLOW_MS]);
  const submitStage = useLoadingStage(loading, [4_000, 12_000]);
  const redirectStage = useLoadingStage(Boolean(redirectCode), [SLOW_MS]);
  // CTA sticky ditekan di dasar form panjang; tanpa ini layar pendek
  // "Pesanan dibuat" muncul di luar viewport dan pembeli hanya melihat footer.
  useEffect(() => {
    if (redirectCode) window.scrollTo({ top: 0 });
  }, [redirectCode]);

  const fetchQuote = useCallback(async (quoteItems: { slug: string; variant_id?: number; qty: number; expected_price: number }[]) => {
    if (quoteItems.length === 0) return;
    const requestId = ++quoteRequestId.current;
    setQuoteLoading(true);
    setQuoteError(null);
    setQuoteIssues([]);
    setPriceChanges([]);
    setShowIssueDialog(false);
    setQuoteToken(null);
    setQuoteAccepted(false);
    try {
      const r = await fetchWithTimeout("/api/checkout/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: quoteItems }),
      }, 25_000);
      const j = await r.json().catch(() => ({}));
      if (requestId !== quoteRequestId.current) return;
      if (r.status === 409 && j.ok === false && Array.isArray(j.issues)) {
        setQuoteIssues(j.issues as QuoteIssue[]);
        setShowIssueDialog(true);
        setQuotedItems([]);
        setQuotedSubtotal(0);
        setQuotedPaymentMethods([]);
        return;
      }
      if (!r.ok) throw new Error(j.error || `Quote gagal (${r.status})`);
      const serverChanges = Array.isArray(j.changes) ? j.changes as PriceChange[] : [];
      // Perubahan harga TIER sungguhan (config berubah di server) ikut dilaporkan;
      // melewati ambang tier karena qty berubah tidak (lihat tierPriceChanges).
      const changes: PriceChange[] = [...serverChanges, ...tierPriceChanges(tierExpectRef.current, Array.isArray(j.items) ? j.items as QuotedItem[] : [], serverChanges)];
      setQuotedItems(j.items ?? []);
      setQuotedSubtotal(j.subtotal ?? 0);
      setQuotedPaymentMethods(Array.isArray(j.paymentMethods) ? j.paymentMethods : []);
      const quoteLocale = asPayLocale(j.displayPreferences?.locale ?? j.locale);
      setPayLocale(quoteLocale);
      setUsdPref(usdPreferenceView(j.displayPreferences, quoteLocale));
      setMethodLocked(false);
      setQuoteToken(j.quoteToken ?? null);
      setPriceChanges(changes);
      if (changes.length > 0) {
        setShowIssueDialog(true);
      } else {
        setQuoteAccepted(true);
      }
    } catch (err) {
      if (requestId !== quoteRequestId.current) return;
      setQuoteError(err instanceof Error ? err.message : "Gagal memuat harga");
    } finally {
      if (requestId === quoteRequestId.current) setQuoteLoading(false);
    }
  }, []);

  // expected_price = harga DASAR baris (item.price tidak pernah dimutasi jadi
  // harga tier): quote server membandingkannya dengan harga dasar, sehingga
  // melewati ambang tier tidak memicu dialog "Perubahan Harga" palsu.
  const quoteRequestItems = useMemo(
    () => items.map((item) => ({
      slug: item.slug,
      variant_id: item.variantId,
      qty: Number(item.qty) || 1,
      expected_price: Number(item.price),
      ...(item.buyerFieldKey === "muse_invite_code" ? { buyer_fields: { muse_invite_code: museCode.trim() } } : {}),
      ...(item.buyerFieldKey === "invite_email" ? { buyer_fields: { invite_email: inviteEmail.trim().toLowerCase() } } : {}),
      ...(item.buyerFieldKey === "custom" && item.customBuyerFields && item.variantId ? { buyer_fields: { custom_values: normalizeCustomMap(item.variantId, item.customBuyerFields) } } : {}),
      ...(item.pixelverifInput === true ? { buyer_fields: { pv_email: pvEmail.trim(), pv_password: pvPassword, pv_totp_secret: pvTotp.trim() } } : {}),
    })),
    [items, museCode, inviteEmail, normalizeCustomMap, pvEmail, pvPassword, pvTotp],
  );
  // Estimasi satuan dari tier yang tersimpan (hanya baris yang membawa cache
  // tier; baris lama tanpa cache tidak menghasilkan peringatan tier).
  const tierExpectations: TierExpectation[] = items.flatMap((item) => {
    const row = item as typeof item & { bulkTiers?: BulkTier[] };
    return row.variantId !== undefined && row.bulkTiers !== undefined ? [{ variantId: row.variantId, unit: estimatedUnitPrice(items as never, row as never) }] : [];
  });
  tierExpectRef.current = tierExpectations;
  const quoteKey = JSON.stringify(quoteRequestItems);
  // Keranjang diperbarui melalui store; beli langsung melalui qty URL.
  const setQty = useCart((s) => s.setQty);
  // Pencocokan baris memakai helper modul rowMatchesIssue: variant_id bila
  // ada (kunci utama), plus product_id-atau-slug bila tersedia — TANPA pernah
  // mewajibkan slug yang hilang (issue product_id-only tanpa slug tetap pulih).
  const belowMinIssues = quoteIssues.filter((i) => i.type === "below_minimum");
  const issueText = (issue: QuoteIssue) => {
    if (!en) return issue.message;
    const matched = items.find((item) => rowMatchesIssue(item, issue));
    const name = matched ? productDisplayName(matched, "en") : undefined;
    const stock = issue.message.match(/stok tersisa (\d+) \(diminta (\d+)\)/);
    const known: Record<string, string> = {
      missing: "Item not found.", inactive: "Item unavailable.", out_of_stock: "Item sold out.",
      insufficient_stock: stock ? `Stock remaining: ${stock[1]} (requested: ${stock[2]}).` : "Insufficient stock.",
      invalid_quantity: "Invalid quantity.", variant_required: "Choose a variant.",
      below_minimum: `Minimum purchase: ${issue.min_qty ?? "—"}.`,
      pixelverif_blocked: "This Gmail was previously found ineligible for this offer and can't be ordered again. Use another Gmail.",
    };
    return known[issue.type] ? `${name ? `${name}: ` : ""}${known[issue.type]}` : issue.message;
  };
  const adjustToMinimum = () => {
    for (const issue of belowMinIssues) {
      const matches = items.filter((it) => rowMatchesIssue(it, issue));
      if (matches.length !== 1) continue;
      const target = matches[0];
      const m = Math.max(1, Math.floor(Number(issue.min_qty ?? target.minQty ?? 1)));
      if (m > target.qty) {
        if (isDirect) {
          // Beli Langsung tidak memakai store: ganti URL lalu navigasi ulang
          // agar searchParams berubah dan quote refetch dari qty baru.
          const url = new URL(window.location.href);
          url.searchParams.set("qty", String(m));
          router.replace(`${url.pathname}?${url.searchParams}`);
        } else {
          setQty(target.id, m, target.variantId);
        }
      }
    }
    setShowIssueDialog(false);
  };

  // Fetch quote whenever product identity, quantity, or snapshot price changes.
  // Debounce Pixel Verification credential edits (400 ms) so typing never fires
  // a quote POST per keystroke while still invalidating stale tokens immediately.
  useEffect(() => {
    if (items.length === 0 || directLoading || (needsMuseCode && !/^[A-Za-z0-9]{6}$/.test(museCode.trim())) || (needsInviteEmail && !inviteEmailValid) || (needsCustomFields && !customFieldsValid) || (needsPixelverif && !pvValid)) {
      quoteRequestId.current += 1;
      setQuoteLoading(false);
      setQuoteToken(null);
      setQuotedItems([]);
      setQuotedPaymentMethods([]);
      setQuoteError(null);
      setQuoteIssues([]);
      setShowIssueDialog(false);
      return;
    }
    if (!needsPixelverif && !needsInviteEmail && !needsCustomFields) {
      void fetchQuote(quoteRequestItems);
      return;
    }
    // Invalidate any previously signed quote token immediately while waiting
    // out the 400 ms debounce so a quick typo fix + Bayar click can never
    // submit new Google credentials with a stale pv_fingerprint token (409).
    quoteRequestId.current += 1;
    setQuoteToken(null);
    setQuoteAccepted(false);
    setQuoteError(null);
    setQuoteLoading(true);
    const timer = window.setTimeout(() => {
      void fetchQuote(quoteRequestItems);
    }, 400);
    return () => window.clearTimeout(timer);
  // quoteKey intentionally represents the complete item contract.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey, directLoading, fetchQuote]);

  // Auto-select QRIS (revamp 2026-09-23, kini dari ID quote): pilihan yang masih
  // ada dipertahankan; bila hilang, QRIS dipilih EKSPLISIT sebelum pesanan
  // dibuat (+ pemberitahuan), tanpa fallback rel tersembunyi. Hanya jalan
  // setelah quote valid (token ada) agar pilihan tidak terhapus saat quote
  // sedang dimuat/ditolak. Hook ini HARUS sebelum early return (aturan hooks).
  const payOptions = useMemo(() => parsePayOptions(quotedPaymentMethods), [quotedPaymentMethods]);
  const isWalletMethod = method === "wallet";
  const selectedOption = isWalletMethod ? null : payOptions.find((option) => option.id === method) ?? null;
  const copyForLocale = payCopy(uiLocale);
  useEffect(() => {
    if (!quoteToken) return;
    if (method === "wallet") return;
    // Deselect eksplisit (menutup grup terpilih) TIDAK boleh di-reseed ke QRIS.
    if (method === null && explicitDeselectRef.current) return;
    const result = reconcileSelection(payOptions, method, selectedLabelRef.current);
    if (result.selectedId !== method) setMethod(result.selectedId);
    if (result.notice) setSelectionNotice(result.notice);
  }, [payOptions, quoteToken, method]);
  useEffect(() => { selectedLabelRef.current = selectedOption?.label ?? selectedLabelRef.current; }, [selectedOption]);

  // Display items: prefer quoted (authoritative), fallback to cart snapshot.
  // Key komposit produk+varian (temuan audit: dua varian produk sama memakai
  // product_id yang sama sehingga React me-reuse baris dan qty tertukar).
  type DisplayLine = { id: unknown; slug: string; variantId?: number; name: string; price: number; qty: number; image: string; basePrice?: number; tierMin?: number; variantQty?: number };
  const slugOfQuoted = (qi: QuotedItem): string => {
    if (isDirect && buySlug) return buySlug;
    const matched = items.find((it) =>
      (qi.variant_id !== undefined && it.variantId === qi.variant_id)
      || String(it.id) === String(qi.product_id),
    );
    return matched?.slug ?? "";
  };
  // Nama baris quote = "<produk> — <varian>" berbahasa ID. Untuk pembeli EN,
  // pakai name_en admin dari baris keranjang yang cocok (bila ada) dan
  // terjemahkan label varian; nilai tersimpan/server tidak berubah.
  const cartMatchOf = (ref: { product_id?: number; variant_id?: number }) => items.find((it) =>
    (ref.variant_id !== undefined && it.variantId === ref.variant_id)
    || (ref.product_id !== undefined && String(it.id) === String(ref.product_id)),
  );
  const localLineName = (name: string, ref?: { product_id?: number; variant_id?: number }): string => {
    if (!en) return name;
    const match = ref ? cartMatchOf(ref) : undefined;
    if (match && name.startsWith(match.name)) {
      const rest = name.slice(match.name.length).match(/^(\s*[—–-]?\s*)([\s\S]*)$/);
      return `${productDisplayName(match, "en")}${rest ? `${rest[1]}${translateVariantLabel(rest[2], "en")}` : ""}`;
    }
    return translateProductName(name, "en");
  };
  const displayItems: DisplayLine[] = quotedItems.length > 0
    ? quotedItems.map((qi) => ({ id: qi.product_id, slug: slugOfQuoted(qi), variantId: qi.variant_id, name: qi.name, price: qi.price, qty: qi.qty, image: qi.image, basePrice: qi.base_price, tierMin: qi.applied_tier_min_qty, variantQty: quoteVariantQty(quotedItems, qi) }))
    : items;
  const shownLineName = (it: { id: unknown; variantId?: number; name: string }) => localLineName(it.name, { product_id: Number(it.id), variant_id: it.variantId });
  // Hemat grosir HANYA dari quote server (base_price hadir bila tier berlaku);
  // total sudah terdiskon, jadi tidak ada baris pengurang tambahan.
  const bulkCopyId = bulkCopy(uiLocale);
  const bulkSavings = quotedItems.length > 0 ? quoteTotalSavings(quotedItems) : 0;
  const bulkLineNotes = (it: DisplayLine) => (
    <>
      {it.tierMin && it.basePrice !== undefined && it.basePrice > it.price && (
        <p className="text-[11px] text-white/45">{bulkCopyId.line(it.tierMin)}</p>
      )}
      {it.tierMin && it.variantQty !== undefined && it.variantQty > it.qty && (
        <p className="text-[11px] text-white/45">{bulkCopyId.aggregated(it.variantQty)}</p>
      )}
    </>
  );
  const bulkIncluded = bulkSavings > 0 ? <p className="text-[11px] text-emerald-300/80">{bulkCopyId.included(formatRupiah(bulkSavings))}</p> : null;
  const rowKeyOf = (it: { id: unknown; slug?: unknown; variantId?: unknown }) => `${String(it.slug ?? "")}|${String(it.id)}|${String(it.variantId ?? "")}`;
  // Nama produk Made By Order (dari quote server, bukan
  // tebakan client) — dipakai untuk peringatan waktu sebelum bayar.
  const queuedNames = quotedItems.filter((qi) => qi.queued_delivery === true && qi.automatic_processing !== true).map((qi) => localLineName(qi.name, qi));
  const automaticItems = quotedItems.filter((qi) => qi.queued_delivery === true && qi.automatic_processing === true);
  const automaticNames = automaticItems.map((qi) => localLineName(qi.name, qi));
  const automaticPixelOnly = automaticItems.length > 0 && automaticItems.every((qi) => Boolean(qi.buyer_fields?.pv_fingerprint));
  const displaySubtotal = quotedItems.length > 0 ? quotedSubtotal : subtotal;
  const walletCanPay = Boolean(memberWallet && displaySubtotal > 0 && memberWallet.shopping >= displaySubtotal);
  useEffect(() => {
    if (!quoteToken) return;
    if (walletCanPay) {
      if (!userPickedMethodRef.current && !explicitDeselectRef.current && !walletAutoSelectedRef.current) {
        walletAutoSelectedRef.current = true;
        setSelectionNotice(null);
        setMethod("wallet");
      }
    } else if (method === "wallet") {
      walletAutoSelectedRef.current = false;
      const result = reconcileSelection(payOptions, null, null);
      setMethod(result.selectedId);
    }
  }, [walletCanPay, quoteToken, method, payOptions]);
  const checkoutReturnHref = useMemo(() => {
    const qs = searchParams.toString();
    const back = qs ? `/checkout?${qs}` : "/checkout";
    return `/masuk?redirect_url=${encodeURIComponent(back)}`;
  }, [searchParams]);
  const walletSlot: WalletPaymentSlot | null = useMemo(() => {
    if (!buyerAccountEnabled && !memberWallet) return null;
    const crossHost = isCrossSubdomainHost();
    if (!memberWallet) {
      const crossReturn =
        crossHost && typeof window !== "undefined"
          ? `${window.location.origin}${window.location.pathname}${window.location.search}`
          : null;
      return {
        status: "guest",
        loginHref: crossHost
          ? buildBuyerPortalHref(crossReturn ? `/masuk?redirect_url=${encodeURIComponent(crossReturn)}` : checkoutReturnHref)
          : checkoutReturnHref,
        crossHost,
      };
    }
    if (displaySubtotal <= 0) {
      return null;
    }
    if (!walletCanPay) {
      return {
        status: "insufficient",
        balance: memberWallet.shopping,
        shortfall: Math.max(0, displaySubtotal - memberWallet.shopping),
        topupHref: buildBuyerPortalHref("/akun/topup"),
        crossHost,
      };
    }
    return {
      status: "ready",
      balance: memberWallet.shopping,
      hasPin: memberWallet.hasPin,
      pin: walletPin,
      onPinChange: setWalletPin,
    };
  }, [buyerAccountEnabled, memberWallet, walletCanPay, displaySubtotal, checkoutReturnHref, walletPin]);
  // Total dan biaya metode terpilih: angka dari quote server saja, tanpa
  // penjumlahan/gross-up lokal. Gateway hanya bila estimasinya dihitung dari
  // subtotal quote yang sama (gagal-tertutup); crypto menampilkan USD server.
  const gatewaySel = quotedItems.length > 0 && isAvailableGateway(selectedOption) && selectedOption.subtotalIdr === quotedSubtotal ? selectedOption : null;
  const cryptoSel = quotedItems.length > 0 && selectedOption?.kind === "crypto" && selectedOption.available ? selectedOption : null;
  const binanceSel = quotedItems.length > 0 && selectedOption?.kind === "binance_pay" && selectedOption.available ? selectedOption : null;
  const totalLabel = gatewaySel ? copyForLocale.totalRow : (cryptoSel || binanceSel) ? copyForLocale.usdTotal : "Total";
  const totalText = gatewaySel ? formatRupiah(gatewaySel.totalIdr) : cryptoSel ? usdFor(cryptoSel.usdText, uiLocale) : binanceSel ? usdFor(binanceSel.usdText, uiLocale) : formatRupiah(displaySubtotal);
  // Preferensi USD: angka terkonversi HANYA dari server; bila tak tersedia, jujur tetap Rupiah.
  const usdCopy = usdPreferenceCopy(uiLocale);
  const usdPrefNote = quotedItems.length > 0 && usdPref && !cryptoSel && !binanceSel ? (
    <p className="text-[11px] leading-4 text-white/50" data-testid="usd-preference-note">{usdPref.kind === "equivalent" ? usdCopy.equivalent(usdPref.text) : usdCopy.unavailable}</p>
  ) : null;
  const methodExtras = gatewaySel ? (
    <div className="space-y-1" data-testid="gateway-summary">
      <div className="flex justify-between gap-3 text-[13px] text-white/60" data-testid="gateway-subtotal">
        <span>{copyForLocale.subtotalRow}</span><span className="shrink-0 tabular-nums">{formatRupiah(gatewaySel.subtotalIdr)}</span>
      </div>
      <div className="flex justify-between gap-3 text-[13px] text-white/60" data-testid="gateway-fee">
        <span>{copyForLocale.feeRow(gatewaySel.label)}</span><span className="shrink-0 tabular-nums">{formatRupiah(gatewaySel.feeIdr)}</span>
      </div>
      <p className="text-[11px] text-white/50">{copyForLocale.gatewayFinalNote}</p>
    </div>
  ) : binanceSel ? (
    <div className="space-y-1 text-[13px] text-white/60" data-testid="binance-pay-breakdown">
      {binanceSel.baseText && (
        <div className="flex justify-between gap-3" data-testid="binance-pay-subtotal">
          <span>{copyForLocale.cryptoSubtotalRow}</span><span className="shrink-0 tabular-nums">{usdFor(binanceSel.baseText, uiLocale)}</span>
        </div>
      )}
      {binanceSel.surchargeText && (
        <div className="flex justify-between gap-3" data-testid="binance-pay-service-fee">
          <span>{copyForLocale.binancePayServiceFeeRow}</span><span className="shrink-0 tabular-nums">{usdFor(binanceSel.surchargeText, uiLocale)}</span>
        </div>
      )}
      <p className="text-[11px] text-white/50">{copyForLocale.binancePayUniqueNote}</p>
    </div>
  ) : cryptoSel ? (
    // Revisi owner 6 Nov: rincian crypto cukup dua baris (Subtotal USD + Biaya layanan) di atas Total;
    // baris kurs dan catatan gas dihapus dari ringkasan (instruksi jaringan tetap di halaman pembayaran).
    <div className="space-y-1 text-[13px] text-white/60" data-testid="crypto-breakdown">
      {cryptoSel.baseText && (
        <div className="flex justify-between gap-3" data-testid="crypto-subtotal">
          <span>{copyForLocale.cryptoSubtotalRow}</span><span className="shrink-0 tabular-nums">{usdFor(cryptoSel.baseText, uiLocale)}</span>
        </div>
      )}
      {cryptoSel.surchargeText && (
        <div className="flex justify-between gap-3" data-testid="crypto-service-fee">
          <span>{copyForLocale.cryptoServiceFeeRow}</span><span className="shrink-0 tabular-nums">{usdFor(cryptoSel.surchargeText, uiLocale)}</span>
        </div>
      )}
    </div>
  ) : null;

  if (redirectCode) {
    return (
      <div className="mx-auto max-w-[520px] px-4 py-16 text-center" role="status" aria-live="polite">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#00E5FF]/10">
          <InlineSpinner className="h-8 w-8" />
        </div>
        <h1 className="mt-5 font-display text-xl font-bold text-white">
          {redirectPaidViaWallet
            ? text("Lunas via Saldo AXVARA", "Paid via AXVARA Balance")
            : text("Pesanan dibuat", "Order created")}
        </h1>
        <p className="mt-1 font-mono text-sm font-bold tracking-[0.08em] text-[#00E5FF]">{redirectCode}</p>
        <p className="mt-3 text-sm leading-6 text-white/60">
          {redirectPaidViaWallet
            ? text(
                "Pembayaran dengan Saldo AXVARA berhasil. Membuka halaman detail pesanan…",
                "Payment via AXVARA Balance succeeded. Opening your order details…",
              )
            : selectedOption?.kind === "qris" || !selectedOption
              ? text(
                  "Membuka halaman pembayaran QRIS… Jangan tutup halaman atau buat pesanan ulang.",
                  "Opening the QRIS payment page… Do not close this page or create another order.",
                )
              : copyForLocale.redirect}
        </p>
        {redirectStage >= 1 && (
          <p className="mt-4 text-xs leading-5 text-[#FFD66B]/90">
            {text("Koneksi lambat. Pesananmu aman —", "Slow connection. Your order is safe —")}{" "}
            <a href={`/pesanan/${encodeURIComponent(redirectCode)}`} className="font-semibold text-[#00E5FF] underline underline-offset-2">
              {redirectPaidViaWallet
                ? text("buka halaman pesanan", "open the order page")
                : text("buka halaman pembayaran", "open the payment page")}
            </a>
          </p>
        )}
      </div>
    );
  }
  if (buySlug && !directError && (directLoading || !directProduct)) {
    return <CheckoutSkeleton label={text("Memuat produk…", "Loading product…")} />;
  }
  if (buySlug && directError) {
    return (
      <div className="mx-auto max-w-[640px] px-4 py-16 text-center">
        <h1 className="text-red-300">{message(directError)}</h1>
        <Link prefetch={false} href="/#katalog" className="mt-3 inline-block text-sm text-[#00E5FF]">{text("Kembali ke katalog", "Back to catalog")}</Link>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-[640px] px-4 py-16 text-center">
        <h1 className="text-white/60">{text("Keranjang kosong", "Your cart is empty")}</h1>
        <Link prefetch={false} href="/#katalog" className="text-[#00E5FF] text-sm mt-3 inline-block">{text("← Kembali belanja", "← Continue shopping")}</Link>
      </div>
    );
  }

  const submit = async () => {
    setError(null);
    setFieldErrors({});
    const fe: Record<string,string> = {};
    if (!wa.trim()) fe.wa = "No WA wajib diisi.";
    else if (!isValidWaNumber(wa)) fe.wa = "No WA tidak valid. Gunakan format internasional (+62 / +60 / kode negara) atau 08…";
    // Email SELALU wajib (revamp 2026-09-23 ala Sekalipay): semua produk
    // Axvara digital — order lunas tanpa email = macet. Minta SEBELUM bayar.
    if (!email.trim()) fe.email = "Tulis email aktif — detail pesanan & produk dikirim ke email ini.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) fe.email = "Format email tidak valid.";
    if (Object.keys(fe).length) {
      setFieldErrors(fe); setError("Lengkapi data pembeli untuk melanjutkan.");
      const firstInvalid = fe.wa ? "wa" : "email";
      requestAnimationFrame(() => {
        const input = document.getElementById(`checkout-${firstInvalid}`);
        input?.focus({ preventScroll: true });
        const field = input?.closest("[data-checkout-field]") ?? input;
        const reducedMotion = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        field?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
      });
      return;
    }
    if (!method) {
      setError("Pilih metode pembayaran terlebih dahulu");
      return;
    }
    if (isWalletMethod) {
      if (!walletCanPay) {
        setError(text("Saldo Belanja tidak mencukupi. Pilih metode lain atau top up saldo terlebih dahulu.", "Insufficient Shopping Balance. Choose another method or top up first."));
        return;
      }
      if (memberWallet?.hasPin && !/^\d{6}$/.test(walletPin)) {
        setError(text("Masukkan 6 digit PIN Transaksi Anda untuk membayar dengan Saldo Belanja.", "Enter your 6-digit Transaction PIN to pay with Shopping Balance."));
        return;
      }
    } else if (!selectedOption || !selectedOption.available) {
      setError("Pilih metode pembayaran terlebih dahulu");
      return;
    }
    if (quoteLoading) {
      setError("Tunggu harga selesai dimuat.");
      return;
    }
    if (quoteError || !quoteToken || !quoteAccepted || quoteIssues.length > 0 || quotedItems.length === 0) {
      setError("Harga atau stok belum tervalidasi. Muat ulang checkout dan konfirmasi perubahan.");
      return;
    }
    if (!agreed) {
      setError("Centang persetujuan ketentuan third-party & garansi terlebih dahulu.");
      // Bawa pembeli ke checkbox yang terlihat (mobile & desktop punya id
      // berbeda); di mobile checkbox jauh di atas sticky CTA.
      const box = ["checkout-agree-mobile", "checkout-agree"]
        .map((id) => document.getElementById(id))
        .find((el) => el && el.getClientRects().length > 0);
      box?.scrollIntoView({ behavior: "smooth", block: "center" });
      box?.focus({ preventScroll: true });
      return;
    }
    const emailClean = email.trim();
    // Nama layak tampil (bukan prefix email mentah) — lihat deriveNameFromEmail.
    const fallbackName = deriveNameFromEmail(emailClean);
    setLoading(true);
    // ID metode terpilih dari quote yang sama dengan quote_token; server
    // mencocokkannya dengan snapshot yang ditandatangani.
    const payMethod = isWalletMethod ? "wallet" : selectedOption!.id;
    // Nama dihapus dari form (revamp 2026-09-23 ala Sekalipay): fallback
    // dari prefix email agar kolom DB NOT NULL + notif admin tetap bernama.
    // Pixel credentials come from local form state only (quote response and
    // token carry just a fingerprint); Muse code keeps the quoted echo.
    const payloadItems = quotedItems.map((item) => {
      const customGroup = item.buyer_fields?.custom_fingerprint && item.variant_id
        ? customFieldGroups.find((g) => g.variantId === item.variant_id)
        : undefined;
      return {
        product_id: item.product_id,
        variant_id: item.variant_id,
        qty: item.qty,
        ...(item.buyer_fields?.muse_invite_code || item.buyer_fields?.invite_email || customGroup || item.buyer_fields?.pv_fingerprint ? {
          buyer_fields: {
            ...(item.buyer_fields?.muse_invite_code ? { muse_invite_code: item.buyer_fields.muse_invite_code } : {}),
            ...(item.buyer_fields?.invite_email ? { invite_email: item.buyer_fields.invite_email } : {}),
            ...(customGroup ? { custom_values: normalizeCustomMap(customGroup.variantId, customGroup.config) } : {}),
            ...(item.buyer_fields?.pv_fingerprint ? { pv_email: pvEmail.trim(), pv_password: pvPassword, pv_totp_secret: pvTotp.trim() } : {}),
          },
        } : {}),
      };
    });
    let redirected = false;
    try {
      // 60 dtk: jalur ini menunggu stok + QRIS/Wallet + notifikasi admin di server.
      const orderPayload = JSON.stringify({
        customer_name: fallbackName,
        customer_wa: wa.trim(),
        customer_email: email.trim(),
        items: payloadItems,
        payment_method: payMethod,
        proof_url: null,
        quote_token: quoteToken,
        ...(isWalletMethod && memberWallet?.hasPin ? { pin: walletPin } : {}),
      });
      const r = isWalletMethod
        ? await fetchWithTimeout("/api/account/orders/pay-wallet", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: orderPayload,
          }, 60_000)
        : await fetchWithTimeout("/api/orders", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: orderPayload,
          }, 60_000);
      const j = await r.json().catch(() => ({}));
      // Harga berubah antara quote dan submit: jangan sekadar melempar teks
      // error mentah. Ambil harga terbaru supaya pembeli melihat nominal baru
      // dan bisa memutuskan, bukan buntu di pesan "Gagal buat pesanan".
      if (r.status === 409 && j.error === "price_changed") {
        setQuoteAccepted(false);
        await fetchQuote(quoteRequestItems);
        throw new Error(j.message || "Harga produk berubah. Periksa harga terbaru lalu lanjutkan.");
      }
      if (r.status === 409 && j.error_code === "checkout_order_closed") {
        setQuoteToken(null);
        setQuoteAccepted(false);
        setQuoteError("checkout_order_closed");
        return;
      }
      // Gateway/crypto gagal/ambigu: order + klaim lama dibiarkan expire (tidak
      // dibatalkan), tetapi quote lama TIDAK boleh dipakai untuk metode lain
      // (reuse orders.quote_id akan mengembalikan order lama). Kosongkan
      // metode+pilihan, ambil quote baru lewat jalur fetchQuote yang sama, dan
      // jangan submit ulang otomatis. Kontak/keranjang/persetujuan tetap.
      if (!r.ok && j.error_code === "payment_method_unavailable") {
        setError(typeof j.error === "string" && j.error ? j.error : "Metode pembayaran ini sedang gangguan. Silakan coba metode pembayaran lain.");
        // Jangan biarkan efek auto-select mengembalikan QRIS: pembeli wajib memilih metode lain sendiri.
        explicitDeselectRef.current = true;
        setMethod(null);
        setQuoteToken(null);
        await fetchQuote(quoteRequestItems);
        return;
      }
      if (!r.ok) throw new Error(j.error || `Gagal buat pesanan (${r.status})`);
      const code = j.code as string;
      if (isWalletMethod) {
        notifyMemberNavSessionChanged();
      } else if (memberWallet) {
        void fetch("/api/account/orders/claim", {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        }).catch(() => undefined);
      }
      // Also keep a local copy for UX fallback (pesanan page can fetch from server if local missing)
      // Tanpa WA/email: perangkat bersama tidak boleh menyimpan kontak pembeli
      // secara permanen (server sudah menyamarkannya di setiap respons).
      try {
        // `qris` dari respons create: halaman pesanan langsung menampilkan QR
        // tanpa menunggu round-trip GET pertama.
        const localOrder = { code, name: fallbackName, method: payMethod, items: displayItems, subtotal: j.subtotal ?? displaySubtotal, fileName: null, status: isWalletMethod && j.paid ? "lunas" : "pending", createdAt: new Date().toISOString(), qris: j.qris ?? null };
        const existing = JSON.parse(localStorage.getItem("axvara-orders") || "[]");
        localStorage.setItem("axvara-orders", JSON.stringify([...existing, localOrder]));
      } catch {}
      // Buka otomatis detail akun di halaman pesanan TAB INI, termasuk setelah
      // dimuat ulang: sessionStorage hilang sendiri saat tab ditutup.
      try { sessionStorage.setItem(checkoutContactKey(code), wa.trim()); } catch {}
      setRedirectPaidViaWallet(isWalletMethod);
      setRedirectCode(code);
      redirected = true;
      if (!isDirect) clear();
      const target = orderCheckoutPath(`/pesanan/${code}`, code, j.buyer_access_session);
      rememberCheckoutCredentialGrant(code, j.checkout_credential_grant);
      if (typeof j.checkout_credential_grant === "string" && j.checkout_credential_grant) void rememberDeviceForOrder(code, j.checkout_credential_grant);
      startNavigation(target, { overlay: false });
      router.push(target);
    } catch (e) {
      // Timeout/putus jaringan: server mungkin sudah membuat pesanan. Quote
      // token yang sama membuat percobaan ulang idempoten (orders.quote_id
      // UNIQUE → pesanan yang sama dikembalikan), jadi aman menekan Bayar lagi.
      if (e instanceof FetchTimeoutError || e instanceof TypeError) {
        // Kunci metode: percobaan ulang dengan metode lain bisa salah ikat ke
        // pesanan yang mungkin sudah dibuat; terbuka lagi setelah quote baru.
        setMethodLocked(true);
        setError("Koneksi terputus saat membuat pesanan. Tekan Bayar lagi — pesanan yang sama dilanjutkan, tidak dibuat dobel.");
      } else {
        setError(e instanceof Error ? e.message : "Gagal buat pesanan");
      }
    } finally {
      if (!redirected) setLoading(false);
    }
  };

  // Sticky bottom CTA (mobile) + rail CTA (desktop) memanggil submit yang
  // sama dengan tombol utama di kolom kiri — satu handler, tanpa duplikasi
  // logika validasi/quote.
  // `!agreed` sengaja TIDAK menonaktifkan tombol (audit ronde 4, W-M3):
  // tombol disabled tidak memanggil submit(), sehingga pesan "Centang
  // persetujuan…" di atas tidak pernah tampil dan sticky CTA mobile mati
  // tanpa penjelasan. Klik kini menjelaskan + membawa ke checkbox.
  const ctaDisabled = loading || quoteLoading || (!isWalletMethod && (!selectedOption || !selectedOption.available)) || (isWalletMethod && !walletCanPay) || !quoteToken || !quoteAccepted || quoteIssues.length > 0;
  // Label bertahap: proses create (stok + QRIS) bisa belasan detik di
  // jaringan lambat; spinner dengan teks yang sama terlihat macet.
  const submitLabel = submitStage === 0 ? text("Membuat pesanan…", "Creating order…") : submitStage === 1 ? (isWalletMethod ? text("Memproses Saldo Belanja…", "Charging Shopping Balance…") : selectedOption && selectedOption.kind !== "qris" ? copyForLocale.stagePrepare : text("Menyiapkan QRIS…", "Preparing QRIS…")) : text("Koneksi lambat, tetap di halaman ini…", "Slow connection, please stay on this page…");
  const ctaLabel = loading ? submitLabel : isWalletMethod ? text(`Bayar dengan Saldo · ${formatRupiah(displaySubtotal)}`, `Pay with Balance · ${formatRupiah(displaySubtotal)}`) : gatewaySel ? copyForLocale.ctaGateway(gatewaySel.totalIdr) : binanceSel ? copyForLocale.ctaCrypto(binanceSel.usdText) : cryptoSel ? copyForLocale.ctaCrypto(cryptoSel.usdText) : copyForLocale.ctaQris(displaySubtotal);

  // --- Blok metode: SATU definisi, dirender di kolom kiri (revamp
  // 2026-09-23 ala Sekalipay: Metode ① → Data ②). Rail kanan desktop
  // TIDAK lagi memuatnya. Didefinisikan sebagai variabel agar
  // state/validasi tetap satu sumber.
  const paymentBlock = (
    <div>
      <h2 className="text-sm font-semibold text-white">{text("① Metode Pembayaran", "① Payment Method")}</h2>
      {needsPixelverif && !pvValid ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#00E5FF]/20 bg-[#00E5FF]/[0.05] px-3.5 py-2.5 text-xs leading-5 text-white/75" role="status">
          <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[#00E5FF]" />
          <span>{text("Lengkapi data akun Google di bawah untuk menampilkan metode pembayaran.", "Complete the Google account details below to load payment methods.")}</span>
        </div>
      ) : needsMuseCode && !museValid ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#00E5FF]/20 bg-[#00E5FF]/[0.05] px-3.5 py-2.5 text-xs leading-5 text-white/75" role="status">
          <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[#00E5FF]" />
          <span>{text("Isi Kode Invite Muse di bawah untuk menampilkan metode pembayaran.", "Enter your Muse invite code below to load payment methods.")}</span>
        </div>
      ) : needsInviteEmail && !inviteEmailValid ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#00E5FF]/20 bg-[#00E5FF]/[0.05] px-3.5 py-2.5 text-xs leading-5 text-white/75" role="status">
          <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[#00E5FF]" />
          <span>{text("Isi email yang ingin di-invite di bawah untuk menampilkan metode pembayaran.", "Enter the email address to invite below to load payment methods.")}</span>
        </div>
      ) : needsCustomFields && !customFieldsValid ? (
        <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#00E5FF]/20 bg-[#00E5FF]/[0.05] px-3.5 py-2.5 text-xs leading-5 text-white/75" role="status">
          <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-[#00E5FF]" />
          <span>{text("Lengkapi data khusus di bawah untuk menampilkan metode pembayaran.", "Complete the required details below to load payment methods.")}</span>
        </div>
      ) : quoteLoading ? (
        <div className="mt-3 text-sm text-white/50" role="status">
          <div className="flex items-center gap-2">
            <span className="w-4 h-4 rounded-full border-2 border-white/20 border-t-[#00E5FF] animate-spin" />
            {text("Memuat harga & metode pembayaran…", "Loading prices and payment methods…")}
          </div>
          {quoteStage >= 1 && <p className="mt-2 text-xs text-[#FFD66B]/90">{text("Koneksi lambat — harga masih divalidasi server, tunggu sebentar.", "Slow connection — the server is still checking prices.")}</p>}
        </div>
      ) : quoteError ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-2">
          <p className="text-sm text-red-300" role="alert">{quoteError === "checkout_order_closed" ? text("Pesanan ini sudah ditutup.", "This order is closed.") : message(quoteError)}</p>
          <button type="button" onClick={() => void fetchQuote(quoteRequestItems)} className="shrink-0 text-xs font-semibold text-[#00E5FF]">{quoteError === "checkout_order_closed" ? text("Ambil harga terbaru", "Get a new quote") : text("Coba lagi", "Try again")}</button>
        </div>
      ) : (
        <>
      <div className="mt-3 space-y-3">
        <PaymentMethodPicker
          options={payOptions}
          selectedId={method}
          onSelect={(id) => {
            userPickedMethodRef.current = true;
            explicitDeselectRef.current = id === null;
            setSelectionNotice(null);
            setMethod(id);
          }}
          locale={uiLocale}
          disabled={loading || methodLocked}
          wallet={walletSlot}
          notice={methodLocked ? copyForLocale.locked : selectionNotice ? (selectionNotice.kind === "fallback" ? (selectionNotice.unavailable ? copyForLocale.unavailableForTotalNotice(selectionNotice.fromLabel) : copyForLocale.fallbackNotice(selectionNotice.fromLabel)) : copyForLocale.clearedNotice) : null}
        />
      </div>
        </>
      )}
    </div>
  );

  // Checkbox S&K: SATU definisi fungsi agar bisa dirender 1x per viewport
  // (mobile di kolom kiri, desktop di rail) tanpa duplikat id + tetap satu
  // state `agreed`.
  const renderAgreeBlock = (inputId: string) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left">
      <input
        id={inputId}
        type="checkbox"
        checked={agreed}
        onChange={(e) => setAgreed(e.target.checked)}
        className="mt-1 h-4 w-4 shrink-0 accent-[#00E5FF]"
      />
      <span className="text-xs leading-5 text-white/60">
        {text("Saya paham AXVARA adalah", "I understand AXVARA is an")} <span className="font-semibold text-white">{text("third-party independen, bukan official store", "independent third party, not an official store")}</span>{text(", dan saya setuju dengan", ", and I agree to the")}{" "}
        <Link prefetch={false} href="/garansi-replace" target="_blank" rel="noreferrer" className="font-semibold text-[#00E5FF] hover:underline">{text("ketentuan layanan & garansi", "service and warranty terms")}</Link>{" "}
        {text("serta ketentuan di deskripsi tiap produk.", "and the terms in each product description.")}
        <span className="mt-1 block">{marketRefundNotice[uiLocale]}</span>
      </span>
    </label>
  );

  let nextCheckoutStep = 3;
  const museStep = needsMuseCode ? nextCheckoutStep++ : 0;
  const inviteStep = needsInviteEmail ? nextCheckoutStep++ : 0;
  const customStepStart = nextCheckoutStep;
  nextCheckoutStep += customFieldGroups.length;
  const pixelStep = needsPixelverif ? nextCheckoutStep++ : 0;

  return (
    <div className="mx-auto max-w-[1100px] px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      <h1 className="font-display font-bold text-2xl text-white tracking-[-0.02em]">Checkout</h1>
      <p className="text-sm text-white/50">{text("Pilih pembayaran, isi data, lalu selesaikan pesanan.", "Choose a payment method, enter your details, and complete your order.")}</p>

      {/* Ringkasan accordion — MOBILE ONLY (lg:hidden). Di desktop ringkasan
          hidup di rail kanan yang sticky; di mobile rail jatuh ke bawah dan
          CTA tenggelam — accordion di atas mengembalikan total ke viewport
          awal tanpa menambah field. */}
      <div className="mt-4 lg:hidden ax-glass-card rounded-[20px] overflow-hidden">
        <button
          type="button"
          onClick={() => setSummaryOpen((v) => !v)}
          aria-expanded={summaryOpen}
          aria-controls="checkout-summary-mobile"
          className="w-full flex items-center justify-between px-4 py-3 text-left"
        >
          <span className="text-sm font-semibold text-white">{text("Ringkasan Pesanan", "Order Summary")}</span>
          <span className="flex items-center gap-2">
            {/* Total header hanya saat accordion TERTUTUP (pola struk:
                total tampil 1x per state). Saat terbuka, total pindah ke
                footer body agar tidak kembar 2x dalam satu pill.
                Pengecualian: saat quote loading body belum punya total,
                header tetap menampilkannya. */}
            {(!summaryOpen || quoteLoading) && (
              <span className="font-display font-bold text-white text-sm">{totalText}</span>
            )}
            <svg viewBox="0 0 24 24" className={`w-4 h-4 text-white/50 transition-transform ${summaryOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9l6 6 6-6" /></svg>
          </span>
        </button>
        {summaryOpen && (
          <div id="checkout-summary-mobile" className="px-4 pb-4">
            {quoteLoading ? (
              <div className="flex items-center gap-2 text-sm text-white/50">
                <span className="w-4 h-4 rounded-full border-2 border-white/20 border-t-[#00E5FF] animate-spin" />
                {text("Memuat…", "Loading…")}
              </div>
            ) : (
              <div className="space-y-3">
                {displayItems.map((it) => (
                  <div key={rowKeyOf(it)} className="flex gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={it.image} alt={shownLineName(it)} className="w-12 h-12 rounded-xl object-cover" />
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] text-white leading-4 line-clamp-2">{shownLineName(it)}</p>
                      {/* Subline qty: "Qty N × unit" hanya informatif bila
                          qty > 1 (kedua angka beda). Untuk qty 1, angka kanan
                          sudah = harga — jangan ulang lagi. */}
                      <p className="text-[11px] text-white/50">
                        {it.qty > 1 ? `Qty ${it.qty} × ${formatRupiah(it.price)}` : `Qty ${it.qty}`}
                        {it.slug && (
                          <>
                            {" · "}
                            <Link prefetch={false} href={`/produk/${it.slug}`} target="_blank" rel="noreferrer" className="text-[#00E5FF]/80 hover:text-[#00E5FF] hover:underline">
                              {text("Lihat S&K", "View terms")}
                            </Link>
                          </>
                        )}
                      </p>
                      {bulkLineNotes(it)}
                    </div>
                    <span className="text-[13px] font-semibold text-white">{formatRupiah(it.price * it.qty)}</span>
                  </div>
                ))}
                {methodExtras}
                <div className="pt-3 border-t border-white/10 flex justify-between">
                  <span className="text-[13px] text-white/60">{totalLabel}</span>
                  <span className="font-display font-bold text-white">{totalText}</span>
                </div>
                {usdPrefNote}
                {bulkIncluded}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Keep the shared WA/email errors and focus handling on click and Enter. */}
      <form noValidate onSubmit={(event) => { event.preventDefault(); if (!ctaDisabled && !issueDialogOpen) void submit(); }} className="mt-6 grid lg:grid-cols-[1fr_380px] gap-6 items-start">
        {/* Kiri — METODE + DATA + S&K (revamp 2026-09-23 ala Sekalipay:
            ① Metode di atas → ② Data minimal (WA + Email) → S&K mobile.
            Rail kanan desktop hanya ringkasan + S&K + CTA.) */}
        <div className="ax-glass-card rounded-[24px] p-5 sm:p-6 space-y-6">
          <div>
            {paymentBlock}
          </div>

          <div className="border-t border-white/10 pt-6">
            <h2 className="text-sm font-semibold text-white">{text("② Data Pembeli", "② Buyer Details")}</h2>
            <p id="checkout-contact-hint" className="mt-1 text-xs leading-5 text-white/45">
              {text("Detail pesanan, hasil aktivasi, dan bantuan dikirim ke kontak ini.", "Order updates, delivery details, and support are sent here.")}
            </p>
            <p className="sr-only" aria-live="polite" aria-atomic="true">{activationErrorAnnouncement}</p>

            <div className="mt-3.5 grid gap-3 sm:grid-cols-2">
              <div data-checkout-field className="scroll-mt-28 scroll-mb-32">
                <label htmlFor="checkout-wa" className="mb-1.5 block text-xs font-medium text-white/70">{text("No WA aktif *", "Active WhatsApp number *")}</label>
                <input
                  id="checkout-wa"
                  name="customer_wa"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  enterKeyHint="next"
                  value={wa}
                  onChange={(e) => { setWa(e.target.value); setFieldErrors((f) => ({ ...f, wa: "" })); }}
                  placeholder={en ? "+60 / +62 / 08…" : "08… atau +62 / +60…"}
                  aria-invalid={!!fieldErrors.wa}
                  aria-describedby={fieldErrors.wa ? "checkout-contact-hint checkout-wa-error" : "checkout-contact-hint"}
                  className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${fieldErrors.wa ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                />
                {fieldErrors.wa && <p id="checkout-wa-error" className="mt-1.5 text-xs text-red-300">{message(fieldErrors.wa)}</p>}
              </div>

              <div data-checkout-field className="scroll-mt-28 scroll-mb-32">
                <label htmlFor="checkout-email" className="mb-1.5 block text-xs font-medium text-white/70">Email *</label>
                <input
                  id="checkout-email"
                  name="customer_email"
                  type="email"
                  autoComplete="email"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint={needsPixelverif || needsMuseCode || needsInviteEmail || needsCustomFields ? "next" : "done"}
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setFieldErrors((f) => ({ ...f, email: "" })); }}
                  placeholder={text("email@contoh.com", "email@example.com")}
                  aria-invalid={!!fieldErrors.email}
                  aria-describedby={fieldErrors.email ? "checkout-contact-hint checkout-email-error" : "checkout-contact-hint"}
                  className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${fieldErrors.email ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                />
                {fieldErrors.email && <p id="checkout-email-error" className="mt-1.5 text-xs text-red-300">{message(fieldErrors.email)}</p>}
              </div>
            </div>

            {needsMuseCode && (
              <div className="mt-6 border-t border-white/10 pt-6" data-testid="checkout-muse-section">
                <h2 className="text-sm font-semibold text-white">{formatStepHeading(museStep, text("Data Aktivasi Muse", "Muse Activation Details"))}</h2>
                <p id="checkout-muse-hint" className="mt-1 text-xs leading-5 text-white/45">
                  {text("6 huruf/angka dari menu Invite friends (huruf besar/kecil berpengaruh; 1–30 = 1–30B token).", "6 letters/numbers from Invite friends (case-sensitive; qty 1–30 = 1–30B tokens).")}
                </p>
                <div className="mt-3">
                  <label htmlFor="checkout-muse-code" className="mb-1.5 block text-xs font-medium text-white/70">{text("Kode Invite Muse *", "Muse invite code *")}</label>
                  <input
                    id="checkout-muse-code"
                    name="muse_invite_code"
                    value={museCode}
                    onChange={(e) => { setQuoteToken(null); setMuseCode(e.target.value); markActivationDirty("muse"); }}
                    onBlur={() => markActivationBlurred("muse")}
                    required
                    maxLength={32}
                    pattern="\s*[A-Za-z0-9]{6}\s*"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="done"
                    placeholder="Ab12cD"
                    aria-invalid={!!museError}
                    aria-describedby={museError ? "checkout-muse-hint checkout-muse-error" : "checkout-muse-hint"}
                    className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 font-mono text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${museError ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                  />
                  {museError && <p id="checkout-muse-error" className="mt-1.5 text-xs text-red-300">{museError}</p>}
                </div>
              </div>
            )}

            {needsInviteEmail && (
              <div className="mt-6 border-t border-white/10 pt-6" data-testid="checkout-invite-email-section">
                <h2 className="text-sm font-semibold text-white">{formatStepHeading(inviteStep, text("Data Invite", "Invitation Details"))}</h2>
                <p id="checkout-invite-email-hint" className="mt-1 text-xs leading-5 text-white/45">
                  {text("Masukkan alamat email akun yang akan menerima undangan paket ini.", "Enter the email address that will receive the package invitation.")}
                </p>
                <div className="mt-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label htmlFor="checkout-invite-email" className="block text-xs font-medium text-white/70">
                      {text("Email yang ingin di-invite *", "Email to invite *")}
                    </label>
                    {contactEmailValid && inviteEmail.trim().toLowerCase() !== email.trim().toLowerCase() && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuoteToken(null);
                          setInviteEmail(email.trim());
                          markActivationDirty("invite_email");
                        }}
                        className="text-xs font-medium text-[#00E5FF] hover:text-[#5CEEFF] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00E5FF]/70 rounded"
                      >
                        {text("Samakan dengan email kontak", "Same as contact email")}
                      </button>
                    )}
                  </div>
                  <input
                    id="checkout-invite-email"
                    name="invite_email"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => { setQuoteToken(null); setInviteEmail(e.target.value); markActivationDirty("invite_email"); }}
                    onBlur={() => markActivationBlurred("invite_email")}
                    required
                    maxLength={254}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint={needsPixelverif || needsCustomFields ? "next" : "done"}
                    placeholder="nama@gmail.com"
                    aria-invalid={!!inviteEmailError}
                    aria-describedby={inviteEmailError ? "checkout-invite-email-hint checkout-invite-email-error" : "checkout-invite-email-hint"}
                    className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${inviteEmailError ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                  />
                  {inviteEmailError && <p id="checkout-invite-email-error" className="mt-1.5 text-xs text-red-300">{inviteEmailError}</p>}
                </div>
              </div>
            )}

            {localizedCustomGroups.map((group, groupIdx) => {
              const hasSecret = group.config.fields.some((f) => f.type === "password");
              return (
                <div
                  key={group.variantId}
                  className="mt-6 border-t border-white/10 pt-6"
                  data-testid="checkout-custom-fields-section"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-sm font-semibold text-white">
                      {formatStepHeading(customStepStart + groupIdx, group.config.title?.trim() || text("Data Tambahan", "Additional Details"))}
                    </h2>
                    {localizedCustomGroups.length > 1 && (
                      <span className="text-xs text-white/45">{group.label}</span>
                    )}
                  </div>
                  {group.config.note?.trim() && (
                    <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-white/45">
                      {hasSecret && <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#00E5FF]/75" />}
                      <span>{group.config.note.trim()}</span>
                    </p>
                  )}
                  <div className="mt-3.5 grid gap-3">
                    {group.config.fields.map((field) => {
                      const stateKey = `${group.variantId}:${field.key}`;
                      const inputId = `checkout-custom-${group.variantId}-${field.key}`;
                      const errId = `${inputId}-error`;
                      const hintId = `${inputId}-hint`;
                      const val = customValues[group.variantId]?.[field.key] ?? "";
                      const fieldErr = getCustomFieldError(group.variantId, field);
                      const isSecret = field.type === "password";
                      const revealed = Boolean(showCustomSecret[stateKey]);
                      const isEmail = field.type === "email";
                      const isTextarea = field.type === "textarea";
                      const reqMark = field.required !== false ? " *" : "";
                      return (
                        <div key={field.key}>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <label htmlFor={inputId} className="block text-xs font-medium text-white/70">
                              {field.label}{reqMark}
                            </label>
                            {isEmail && contactEmailValid && val.trim().toLowerCase() !== email.trim().toLowerCase() && (
                              <button
                                type="button"
                                onClick={() => setCustomValue(group.variantId, field.key, email.trim())}
                                className="rounded text-xs font-medium text-[#00E5FF] hover:text-[#5CEEFF] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00E5FF]/70"
                              >
                                {text("Samakan dengan email kontak", "Same as contact email")}
                              </button>
                            )}
                          </div>
                          {isTextarea ? (
                            <textarea
                              id={inputId}
                              name={`custom_${field.key}`}
                              rows={3}
                              value={val}
                              onChange={(e) => setCustomValue(group.variantId, field.key, e.target.value)}
                              onBlur={() => markCustomBlurred(group.variantId, field.key)}
                              required={field.required !== false}
                              maxLength={500}
                              placeholder={field.placeholder || ""}
                              aria-invalid={!!fieldErr}
                              aria-describedby={[field.helper ? hintId : "", fieldErr ? errId : ""].filter(Boolean).join(" ") || undefined}
                              className={`w-full rounded-xl border bg-white/[0.06] px-3.5 py-2.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${fieldErr ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                            />
                          ) : isSecret ? (
                            <div className="relative">
                              <input
                                id={inputId}
                                name={`custom_${field.key}`}
                                type={revealed ? "text" : "password"}
                                value={val}
                                onChange={(e) => setCustomValue(group.variantId, field.key, e.target.value)}
                                onBlur={() => markCustomBlurred(group.variantId, field.key)}
                                required={field.required !== false}
                                maxLength={500}
                                autoComplete="new-password"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder={field.placeholder || ""}
                                aria-invalid={!!fieldErr}
                                aria-describedby={[field.helper ? hintId : "", fieldErr ? errId : ""].filter(Boolean).join(" ") || undefined}
                                className={`h-11 w-full rounded-xl border bg-white/[0.06] pl-3.5 pr-11 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${fieldErr ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                              />
                              <button
                                type="button"
                                aria-pressed={revealed}
                                aria-label={revealed ? text(`Sembunyikan ${field.label}`, `Hide ${field.label}`) : text(`Tampilkan ${field.label}`, `Show ${field.label}`)}
                                onClick={() => setShowCustomSecret((prev) => ({ ...prev, [stateKey]: !prev[stateKey] }))}
                                className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-white/55 hover:bg-white/[0.08] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#00E5FF]/70"
                              >
                                {revealed ? <EyeOff aria-hidden className="h-4 w-4" /> : <Eye aria-hidden className="h-4 w-4" />}
                              </button>
                            </div>
                          ) : (
                            <input
                              id={inputId}
                              name={`custom_${field.key}`}
                              type={isEmail ? "email" : "text"}
                              value={val}
                              onChange={(e) => setCustomValue(group.variantId, field.key, e.target.value)}
                              onBlur={() => markCustomBlurred(group.variantId, field.key)}
                              required={field.required !== false}
                              maxLength={isEmail ? 254 : 500}
                              autoComplete="off"
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              placeholder={field.placeholder || (isEmail ? "nama@gmail.com" : "")}
                              aria-invalid={!!fieldErr}
                              aria-describedby={[field.helper ? hintId : "", fieldErr ? errId : ""].filter(Boolean).join(" ") || undefined}
                              className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${fieldErr ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                            />
                          )}
                          {field.helper?.trim() && (
                            <p id={hintId} className="mt-1 text-xs leading-5 text-white/45">{field.helper.trim()}</p>
                          )}
                          {fieldErr && <p id={errId} className="mt-1.5 text-xs text-red-300">{fieldErr}</p>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {needsPixelverif && (
              <div className="mt-6 border-t border-white/10 pt-6" data-testid="checkout-activation-section">
                <h2 className="text-sm font-semibold text-white">
                  {formatStepHeading(pixelStep, text("Data Akun Google yang Diaktivasi", "Google Account to Activate"))}
                </h2>
                <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-white/45">
                  <Lock aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#00E5FF]/75" />
                  <span>{text("Terenkripsi, dipakai sekali oleh bot untuk aktivasi, lalu dihapus.", "Encrypted, used once by our bot for activation, then deleted.")}</span>
                </p>

                <div className="mt-3.5 grid gap-3">
                  {multiplePixelverif && (
                    <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs leading-5 text-red-200">
                      {text(
                        "Hanya 1 varian layanan aktivasi Google yang bisa dipesan per checkout. Hapus salah satu varian di keranjang untuk melanjutkan.",
                        "Only 1 Google activation variant can be ordered per checkout. Remove one variant from your cart to continue.",
                      )}
                    </p>
                  )}

                  <div>
                    <label htmlFor="checkout-pv-email" className="mb-1.5 block text-xs font-medium text-white/70">
                      {text("Email Gmail *", "Gmail address *")}
                    </label>
                    <input
                      id="checkout-pv-email"
                      name="pv_email"
                      type="email"
                      value={pvEmail}
                      onChange={(e) => { setQuoteToken(null); setPvEmail(e.target.value); markActivationDirty("email"); }}
                      onBlur={() => markActivationBlurred("email")}
                      required
                      maxLength={254}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="next"
                      placeholder="nama@gmail.com"
                      aria-invalid={!!pvEmailError}
                      aria-describedby={pvEmailError ? "checkout-pv-email-error" : undefined}
                      className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${pvEmailError ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                    />
                    {pvEmailError && <p id="checkout-pv-email-error" className="mt-1.5 text-xs text-red-300">{pvEmailError}</p>}
                  </div>

                  <div>
                    <label htmlFor="checkout-pv-password" className="mb-1.5 block text-xs font-medium text-white/70">
                      {text("Password Gmail *", "Gmail password *")}
                    </label>
                    <div className="relative">
                      <input
                        id="checkout-pv-password"
                        name="pv_password"
                        type={showPvPassword ? "text" : "password"}
                        value={pvPassword}
                        onChange={(e) => { setQuoteToken(null); setPvPassword(e.target.value); markActivationDirty("password"); }}
                        onBlur={() => markActivationBlurred("password")}
                        required
                        maxLength={200}
                        autoComplete="new-password"
                        enterKeyHint="next"
                        aria-invalid={!!pvPasswordError}
                        aria-describedby={pvPasswordError ? "checkout-pv-password-error" : undefined}
                        className={`h-11 w-full rounded-xl border bg-white/[0.06] pl-3.5 pr-11 text-base sm:text-sm text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${pvPasswordError ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPvPassword((v) => !v)}
                        aria-pressed={showPvPassword}
                        aria-label={showPvPassword ? text("Sembunyikan password Gmail", "Hide Gmail password") : text("Tampilkan password Gmail", "Show Gmail password")}
                        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-white/45 transition hover:text-white/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]"
                      >
                        {showPvPassword ? <EyeOff aria-hidden className="h-4 w-4" /> : <Eye aria-hidden className="h-4 w-4" />}
                      </button>
                    </div>
                    {pvPasswordError && <p id="checkout-pv-password-error" className="mt-1.5 text-xs text-red-300">{pvPasswordError}</p>}
                  </div>

                  <div>
                    <label htmlFor="checkout-pv-totp" className="mb-1.5 block text-xs font-medium text-white/70">
                      {text("Kunci Setup 2FA *", "2FA setup key *")}
                    </label>
                    <input
                      id="checkout-pv-totp"
                      name="pv_totp_secret"
                      value={pvTotp}
                      onChange={(e) => { setQuoteToken(null); setPvTotp(e.target.value); markActivationDirty("totp"); }}
                      onBlur={() => markActivationBlurred("totp")}
                      required
                      maxLength={120}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      enterKeyHint="done"
                      placeholder="JBSWY3DPEHPK3PXP"
                      aria-invalid={!!pvTotpError}
                      aria-describedby={pvTotpError ? "checkout-pv-hint checkout-pv-totp-error" : "checkout-pv-hint"}
                      className={`h-11 w-full rounded-xl border bg-white/[0.06] px-3.5 font-mono text-base sm:text-sm tracking-wide text-white placeholder:text-white/30 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#00E5FF]/70 ${pvTotpError ? "border-red-500/50 focus:border-red-400/60" : "border-white/10 focus:border-[#00E5FF]/50"}`}
                    />
                    <p id="checkout-pv-hint" className="mt-1.5 text-[11px] leading-4 text-white/45">
                      {text("Kunci setup dari aplikasi authenticator (bukan kode 6 digit).", "Setup key from your authenticator app (not the 6-digit code).")}
                    </p>
                    {pvTotpError && <p id="checkout-pv-totp-error" className="mt-1.5 text-xs text-red-300">{pvTotpError}</p>}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Ekspektasi waktu SEBELUM bayar. Wajib di sini, bukan hanya di
              halaman pesanan: varian antrean butuh jam-jaman, dan pembeli yang
              baru tahu setelah uangnya masuk berhak merasa dibohongi.
              Copy 2026-09-19 (keputusan owner): framing positif "dibuat
              khusus", tanpa kata antre/ramai/sabar dan tanpa rentang
              6–12 jam — hanya janji plafon 12 jam. */}
          {automaticNames.length > 0 && (
            <div className="rounded-2xl border border-[#FFB800]/25 bg-[#FFB800]/[0.07] p-4">
              <h2 className="text-sm font-semibold text-[#FFD66B]">{text("Diproses otomatis", "Processed automatically")}</h2>
              <p className="mt-1 text-xs leading-5 text-white/60">
                <span className="font-semibold text-white">{automaticNames.length === 1 ? automaticNames[0] : `${automaticNames.length} ${text("produk", "products")}`}</span>
                {". "}{automaticPixelOnly
                  ? text(buyerDeliveryEtaPixel(), "Processed automatically by our bot after payment is confirmed. Estimated 1–5 minutes.")
                  : text(buyerDeliveryEtaJaspay(), "Made by order — created automatically by our bot after payment. Estimated 15 minutes–1 hour.")}
              </p>
            </div>
          )}
          {queuedNames.length > 0 && (
            <div className="rounded-2xl border border-[#FFB800]/25 bg-[#FFB800]/[0.07] p-4">
              <h2 className="text-sm font-semibold text-[#FFD66B]">Made By Order</h2>
              <p className="mt-1 text-xs leading-5 text-white/60">
                {queuedNames.length === 1 ? (
                  <><span className="font-semibold text-white">{queuedNames[0]}</span> {text("dibuat setelah pembayaran terkonfirmasi.", "is prepared after payment is confirmed.")}</>
                ) : (
                  <><span className="font-semibold text-white">{queuedNames.length} {text("produk", "products")}</span> {text("di pesanan ini dibuat setelah pembayaran terkonfirmasi.", "in this order are prepared after payment is confirmed.")}</>
                )}
                {" "}{text("Umumnya terkirim cepat, maksimal 12 jam pada jam layanan.", "Usually delivered quickly, within 12 hours during service hours.")}
              </p>
            </div>
          )}

          {/* S&K mobile — rail S&K desktop-only, jadi mobile butuh salinannya
              di sini. Satu state `agreed`, id berbeda agar tidak duplikat. */}
          <div className="lg:hidden">
            {renderAgreeBlock("checkout-agree-mobile")}
          </div>

          {error && <p role="alert" className="lg:hidden text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-2">{message(error)}</p>}

          {/* Sticky bottom CTA — MOBILE ONLY. Di mobile rail kanan jatuh ke
              bawah; sticky ini menjaga tombol bayar selalu dalam jangkauan.
              Memakai handler + state disabled yang sama (tidak ada logika
              ganda). */}
          <div className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#080C1E]/90 backdrop-blur-xl border-t border-white/10 px-4 py-2.5 pb-[max(10px,env(safe-area-inset-bottom))]">
            {Object.values(fieldErrors).some(Boolean) && <p role="alert" className="mb-2 text-center text-xs text-red-200">{message("Lengkapi data pembeli untuk melanjutkan.")}</p>}
            <button type="submit" disabled={ctaDisabled} className="w-full h-12 rounded-xl bg-[#00E5FF] text-[#080C1E] font-bold text-sm hover:bg-[#00D0E8] disabled:opacity-60 transition inline-flex items-center justify-center gap-2">
              {loading && <span className="w-4 h-4 rounded-full border-2 border-[#080C1E]/20 border-t-[#080C1E] animate-spin" />}
              {ctaLabel}
            </button>
          </div>
          {/* Spacer agar konten tidak tertutup sticky CTA mobile. */}
          <div className="lg:hidden h-[68px]" aria-hidden />
        </div>

        {/* Action rail kanan — DESKTOP ONLY (hidden lg:block). Revamp
            2026-09-23 ala Sekalipay: metode pindah ke kolom kiri; rail hanya
            ringkasan + S&K + CTA. Di mobile rail disembunyikan total agar
            tidak duplikat dengan accordion ringkasan + S&K kiri + sticky CTA
            (anomali screenshot owner: 2x ringkasan + 2x CTA). Mini-blok MBO
            dan trust sebaris Batch C awal DIHAPUS 2026-09-19 (redundan:
            estimasi sudah di kiri, trust sudah di hero). */}
        <aside className="hidden lg:block ax-glass-card rounded-[24px] p-5 h-fit lg:sticky lg:top-[72px] space-y-5" aria-label={text("Ringkasan dan pembayaran", "Summary and payment")}>
          <div>
            <h3 className="font-semibold text-white text-sm">{text("Ringkasan Pesanan", "Order Summary")}</h3>
            {quoteLoading ? (
              <div className="mt-4 flex items-center gap-2 text-sm text-white/50">
                <span className="w-4 h-4 rounded-full border-2 border-white/20 border-t-[#00E5FF] animate-spin" />
                {text("Memuat…", "Loading…")}
              </div>
            ) : (
            <>
            <div className="mt-4 space-y-3">
              {displayItems.map((it) => (
                <div key={rowKeyOf(it)} className="flex gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.image} alt={shownLineName(it)} className="w-14 h-14 rounded-xl object-cover" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-white leading-4 line-clamp-2">{shownLineName(it)}</p>
                    <p className="text-xs text-white/50">
                      Qty {it.qty} × {formatRupiah(it.price)}
                      {it.slug && (
                        <>
                          {" · "}
                          <Link prefetch={false} href={`/produk/${it.slug}`} target="_blank" rel="noreferrer" className="text-[#00E5FF]/80 hover:text-[#00E5FF] hover:underline">
                            {text("Lihat S&K", "View terms")}
                          </Link>
                        </>
                      )}
                    </p>
                    {bulkLineNotes(it)}
                  </div>
                  <span className="text-sm font-semibold text-white">{formatRupiah(it.price * it.qty)}</span>
                </div>
              ))}
            </div>
            {methodExtras && <div className="mt-4">{methodExtras}</div>}
            <div className="mt-4 pt-4 border-t border-white/10 flex justify-between">
              <span className="text-sm text-white/60">{totalLabel}</span>
              <span className="font-display font-bold text-white text-lg">{totalText}</span>
            </div>
            {usdPrefNote && <div className="mt-1">{usdPrefNote}</div>}
            {bulkIncluded}
            </>
            )}
          </div>

          {error && <p role="alert" className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-2">{message(error)}</p>}

          {renderAgreeBlock("checkout-agree")}

          <div>
            <button type="submit" disabled={ctaDisabled} className="w-full h-[52px] rounded-xl bg-[#00E5FF] text-[#080C1E] font-bold hover:bg-[#00D0E8] disabled:opacity-60 transition inline-flex items-center justify-center gap-2">
              {loading && <span className="w-5 h-5 rounded-full border-2 border-[#080C1E]/20 border-t-[#080C1E] animate-spin" />}
              {ctaLabel}
            </button>
            {selectedOption && copyForLocale.railFootnote[selectedOption.kind] && <p className="text-xs text-white/30 mt-3 text-center">{copyForLocale.railFootnote[selectedOption.kind]}</p>}
          </div>
        </aside>
      </form>

      {/* Price-change / stock / minimum-qty issue dialog.
          Dialog memakai panel solid yang sama dengan modal admin
          (bg #0B1025, bukan glass transparan) agar konsisten. */}
      {issueDialogOpen && (
        <div ref={issueDialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm px-4" role="dialog" aria-modal="true" aria-labelledby="quote-change-title">
          <div className="rounded-2xl border border-white/10 bg-[#0B1025] p-6 max-w-md w-full space-y-4 shadow-[0_24px_64px_rgba(0,0,0,0.6)]">
            <h3 id="quote-change-title" className="text-white font-semibold text-base">{belowMinIssues.length > 0 ? text("Sesuaikan Jumlah Pembelian", "Adjust Purchase Quantity") : text("Perubahan Harga / Stok", "Price / Stock Changed")}</h3>
            <p className="text-sm text-white/60">{belowMinIssues.length > 0 ? text("Produk ini punya minimal pembelian — naikkan jumlah ke batasnya untuk lanjut:", "This product has a minimum purchase quantity. Increase it to continue:") : text("Beberapa item berubah sejak kamu menambahkannya:", "Some items changed since you added them:")}</p>
            <ul className="space-y-2">
              {quoteIssues.map((issue) => (
                <li key={`issue-${issue.type}-${issue.slug ?? issue.product_id ?? "?"}-${issue.variant_id ?? 0}`} className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">{issueText(issue)}</li>
              ))}
              {priceChanges.map((change) => (
                <li key={`price-${change.product_id}-${change.variant_id ?? 0}`} className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                  {localLineName(change.name, change)}: {formatRupiah(change.previous_price)} → {formatRupiah(change.current_price)}
                </li>
              ))}
            </ul>
            <div className="flex gap-3">
              {belowMinIssues.length > 0 ? (
                <button onClick={adjustToMinimum} className="flex-1 h-10 rounded-xl bg-[#00E5FF] text-[#080C1E] font-semibold text-sm">{text("Sesuaikan ke minimum", "Adjust to minimum")}</button>
              ) : quoteIssues.length === 0 && priceChanges.length > 0 ? (
                <button onClick={() => { setShowIssueDialog(false); setQuoteAccepted(true); useCart.getState().forgetBulkTiers(priceChanges.filter((c) => c.tier && c.variant_id !== undefined).map((c) => c.variant_id as number)); }} className="flex-1 h-10 rounded-xl bg-[#00E5FF] text-[#080C1E] font-semibold text-sm">{text("Setujui harga baru", "Accept new price")}</button>
              ) : null}
              <button ref={issueCancelRef} type="button" onClick={() => { setShowIssueDialog(false); if (isDirect || belowMinIssues.length === 0) router.push("/#katalog"); }} className="flex-1 min-h-11 rounded-xl border border-white/20 text-white/70 text-sm">{!isDirect && belowMinIssues.length > 0 ? text("Ubah manual", "Adjust manually") : text("Kembali belanja", "Continue shopping")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CheckoutPage() {
  if (isPaymentMaintenanceEnabled()) return <ManualOrderPanel />;
  return (
    <React.Suspense fallback={<CheckoutSkeleton />}>
      <CheckoutInner />
    </React.Suspense>
  );
}
