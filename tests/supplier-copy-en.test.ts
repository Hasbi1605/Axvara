import { afterEach, describe, expect, it } from "vitest";
import { resolveVariantCopyDetailed } from "@/lib/product-copy/resolve";
import { isEnglishCopyMissing } from "@/lib/product-copy/en-missing";
import { parseAdminVariantCopy, serializeVariantCopy } from "@/lib/product-copy/format";
import { SUPPLIER_COPY_EN } from "@/lib/product-copy/supplier-en";
import { copyTextKey } from "@/lib/product-copy/text";

const TERMS = "Garansi 30 hari\nTidak bisa refund";
const DELIVERY = "Login lalu pakai";
const EN = { terms: "Warranty:\n- 30-day warranty\n\nUsage rules:\n- Refunds are not possible", activation: "1. Log in, then use it" };

function idKey(terms: string, delivery: string, admin?: Parameters<typeof resolveVariantCopyDetailed>[2]) {
  const id = resolveVariantCopyDetailed(terms, delivery, admin, "id").copy;
  const s = serializeVariantCopy(id);
  return copyTextKey(s.terms, s.activation);
}

const added: string[] = [];
function register(key: string) {
  SUPPLIER_COPY_EN[key] = EN;
  added.push(key);
}
afterEach(() => { for (const key of added.splice(0)) delete SUPPLIER_COPY_EN[key]; });

describe("copyTextKey", () => {
  it("is stable and sensitive to every character and to the terms/activation split", () => {
    expect(copyTextKey("a", "b")).toBe(copyTextKey("a", "b"));
    expect(copyTextKey("a", "b")).toMatch(/^[0-9a-z]+$/);
    expect(copyTextKey("a", "b")).not.toBe(copyTextKey("a", "c"));
    expect(copyTextKey("a", "b")).not.toBe(copyTextKey("ab", ""));
    expect(copyTextKey("Garansi 30 hari", "x")).not.toBe(copyTextKey("Garansi 30 Hari", "x"));
  });
});

describe("approved supplier EN translations", () => {
  it("ships 57 well-formed entries that parse into sections", () => {
    const entries = Object.entries(SUPPLIER_COPY_EN);
    expect(entries).toHaveLength(57);
    for (const [key, entry] of entries) {
      expect(key).toMatch(/^[0-9a-z]+$/);
      expect(parseAdminVariantCopy(entry.terms, entry.activation)).not.toBeNull();
    }
  });

  it("shows the translation to EN buyers only when the ID text matches the approved source", () => {
    register(idKey(TERMS, DELIVERY));
    const en = resolveVariantCopyDetailed(TERMS, DELIVERY, null, "en");
    const id = resolveVariantCopyDetailed(TERMS, DELIVERY, null, "id");
    expect(en.copy).not.toEqual(id.copy);
    expect(en.copy?.sections.map((section) => [section.kind, section.items])).toEqual([
      ["aturan", ["Refunds are not possible"]],
      ["garansi", ["30-day warranty"]],
    ]);
    expect(en.copy?.activation).toEqual([{ title: null, steps: ["Log in, then use it"] }]);
    // Translations are not admin overrides and keep the ID copy's source.
    expect(en.status).toBe("pemasok");
    expect(en.copy?.source).toBe(id.copy?.source);
    expect(en.reviewKind).toBe(id.reviewKind);
    expect(isEnglishCopyMissing(TERMS, DELIVERY, null)).toBe(false);
  });

  it("stops applying when the Indonesian text changes by one character", () => {
    register(idKey(TERMS, DELIVERY));
    const changed = resolveVariantCopyDetailed(TERMS.replace("30", "31"), DELIVERY, null, "en");
    expect(changed.copy).toEqual(resolveVariantCopyDetailed(TERMS.replace("30", "31"), DELIVERY, null, "id").copy);
    expect(isEnglishCopyMissing(TERMS.replace("30", "31"), DELIVERY, null)).toBe(true);
    // An admin ID edit also changes the text ID buyers see -> no stale EN.
    const admin = { terms: "Aturan pakai:\n- Garansi 30 hari!", activation: null, fingerprint: "" };
    const edited = resolveVariantCopyDetailed(TERMS, DELIVERY, admin, "en");
    expect(serializeVariantCopy(edited.copy).terms).not.toContain("30-day warranty");
    expect(edited.copy).toEqual(resolveVariantCopyDetailed(TERMS, DELIVERY, null, "en").auto);
  });

  it("applies to the admin-edited ID text when the approved source was that text", () => {
    const admin = { terms: "Aturan pakai:\n- Hanya satu perangkat", activation: "1. Masuk lalu pakai", fingerprint: "" };
    register(idKey(TERMS, DELIVERY, admin));
    const en = resolveVariantCopyDetailed(TERMS, DELIVERY, admin, "en");
    expect(serializeVariantCopy(en.copy).terms).toContain("30-day warranty");
    expect(en.copy?.source).toBe("admin");
    expect(isEnglishCopyMissing(TERMS, DELIVERY, admin)).toBe(false);
  });

  it("lets an admin EN override win over the approved translation", () => {
    register(idKey(TERMS, DELIVERY));
    const admin = { terms: null, activation: null, fingerprint: "", termsEn: "Usage rules:\n- Admin English rule", activationEn: null };
    const en = resolveVariantCopyDetailed(TERMS, DELIVERY, admin, "en");
    expect(en.copy?.sections).toEqual([{ kind: "aturan", items: ["Admin English rule"] }]);
    expect(en.status).toBe("admin");
  });

  it("never changes the Indonesian output", () => {
    const before = resolveVariantCopyDetailed(TERMS, DELIVERY, null, "id");
    register(idKey(TERMS, DELIVERY));
    expect(resolveVariantCopyDetailed(TERMS, DELIVERY, null, "id")).toEqual(before);
  });
});
