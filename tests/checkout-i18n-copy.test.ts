import { describe, expect, it } from "vitest";
import { checkoutMessage, localizeCustomFieldsConfig } from "@/lib/i18n/checkout-copy";
import { CUSTOM_FIELD_TEMPLATES, customBuyerFieldsConfigSchema, parseCustomBuyerFieldsConfig, serializeCustomBuyerFieldsConfig } from "@/lib/buyer-fields";
import { PIXELVERIF_BLOCKED_EMAIL_MESSAGE } from "@/lib/pixelverif/blocklist";
import { paymentMethodProblem } from "@/lib/orders/checkout/response";

describe("checkoutMessage server-string dictionary", () => {
  it("keeps Indonesian byte-identical", () => {
    for (const m of ["Isi keranjang berubah.", "Format Email akun tidak valid.", "Gagal melacak (500)"]) expect(checkoutMessage(m, "id")).toBe(m);
  });
  it("maps exact server strings and leaves unknown provider text untouched", () => {
    expect(checkoutMessage("Quote checkout tidak valid atau sudah kedaluwarsa. Muat ulang checkout.", "en")).toBe("The checkout quote is invalid or has expired. Reload checkout.");
    expect(checkoutMessage(PIXELVERIF_BLOCKED_EMAIL_MESSAGE, "en")).toMatch(/^This Gmail was previously found ineligible/);
    expect(checkoutMessage(paymentMethodProblem("id"), "en")).toBe(paymentMethodProblem("en"));
    expect(checkoutMessage("Pesan provider asing", "en")).toBe("Pesan provider asing");
  });
  it("maps variable-part patterns with the same numbers", () => {
    expect(checkoutMessage("GSuite minimal pembelian 50 (kamu pilih 3). Tambah jumlahnya lalu checkout ulang.", "en")).toBe("GSuite: minimum purchase is 50 (you selected 3). Increase the quantity and check out again.");
    expect(checkoutMessage("GSuite maksimal pembelian 5 (kamu pilih 9). Kurangi jumlahnya lalu checkout ulang.", "en")).toContain("maximum purchase is 5 (you selected 9)");
    expect(checkoutMessage("Format Email akun tidak valid.", "en")).toBe("Invalid Email akun format.");
    expect(checkoutMessage("Maksimal 100 unit per varian.", "en")).toBe("Maximum 100 units per variant.");
    expect(checkoutMessage("Gagal melacak (404)", "en")).toBe("Could not track the order (404)");
  });
  it("maps lookup and reissue errors", () => {
    expect(checkoutMessage("Kode pesanan dan No. WA atau email wajib diisi.", "en")).toBe("Order code and WhatsApp number or email are required.");
    expect(checkoutMessage("Batas perpanjangan QRIS untuk pesanan ini sudah habis. Buat pesanan baru ya.", "en")).toMatch(/reissue limit/);
  });
});

describe("custom buyer-field EN fields", () => {
  it("every template has EN title/note/label", () => {
    for (const { config } of CUSTOM_FIELD_TEMPLATES) {
      expect(config.title_en && config.note_en).toBeTruthy();
      expect(config.fields.every(f => f.label_en)).toBe(true);
      expect(customBuyerFieldsConfigSchema.safeParse(config).success).toBe(true);
    }
  });
  it("round-trips *_en through serialize/parse", () => {
    const tpl = CUSTOM_FIELD_TEMPLATES.find(t => t.id === "account_login")!.config;
    const parsed = parseCustomBuyerFieldsConfig(serializeCustomBuyerFieldsConfig(tpl))!;
    expect(parsed.title_en).toBe("Account Details for Activation");
    expect(parsed.fields[1].label_en).toBe("Account password");
  });
  it("localizes saved ID-only presets by known strings and prefers admin *_en", () => {
    const saved = parseCustomBuyerFieldsConfig({ title: "Data Akun untuk Aktivasi", note: "Data hanya dipakai oleh admin untuk memproses aktivasi akun kamu.", fields: [
      { key: "account_email", label: "Email akun", type: "email" }, { key: "x", label: "Kolom bebas", label_en: "Free field", type: "text" }, { key: "y", label: "Kolom lain", type: "text" }] })!;
    expect(localizeCustomFieldsConfig(saved, "id")).toBe(saved);
    const en = localizeCustomFieldsConfig(saved, "en");
    expect(en.title).toBe("Account Details for Activation");
    expect(en.fields.map(f => f.label)).toEqual(["Account email", "Free field", "Kolom lain"]);
    expect(en.fields.map(f => f.key)).toEqual(["account_email", "x", "y"]);
  });
});
