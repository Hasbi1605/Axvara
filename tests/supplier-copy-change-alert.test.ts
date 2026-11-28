import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBudgetedDatabase, createDatabaseAccess } from "@/lib/db-access";
import { checkCopyReviewChanges } from "@/lib/product-copy/review-alert";
import { supplierFingerprint } from "@/lib/product-copy/text";
import { sendMessage } from "@/lib/telegram/api";
import { createD1Fixture } from "./helpers/d1-fixture";

vi.mock("@/lib/telegram/api", () => ({ sendMessage: vi.fn() }));
const t0 = 1_800_000_000_000;
const windowMs = 30 * 60 * 1000;
let fx: ReturnType<typeof createD1Fixture>;

beforeEach(() => {
  fx = createD1Fixture();
  vi.stubEnv("TELEGRAM_BOT_ENABLED", "true");
  vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", "-1000");
  vi.mocked(sendMessage).mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => { fx.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** Plain SK variant: no admin copy, no fingerprint => reviewKind "raw", never the old "changed" alert. */
function seed(id: number, terms: string, note: string | null = null, extra = "") {
  fx.sql.prepare("INSERT INTO products(id,name,slug,price,stock) VALUES(?,?,?,10000,10)").run(id, `Product ${id}`, `product-${id}`);
  fx.sql.prepare("INSERT INTO product_variants(id,product_id,sku,label,price,stock,sk_variant_id) VALUES(?,?,?,?,10000,10,?)")
    .run(id, id, `sku-${id}`, `Variant ${id}`, `sk-${id}`);
  fx.sql.prepare("INSERT INTO sk_products(sk_variant_id,sk_product_id,sk_product_name,sk_variant_name,sk_price,sk_description,sk_seller_note) VALUES(?,?,?,?,10000,?,?)")
    .run(`sk-${id}`, `sk-p-${id}`, `Product ${id}`, `Variant ${id}`, terms, note);
  if (extra) fx.sql.exec(extra);
}
const setTerms = (id: number, terms: string, note: string | null = null) =>
  fx.sql.prepare("UPDATE sk_products SET sk_description=?, sk_seller_note=? WHERE sk_variant_id=?").run(terms, note, `sk-${id}`);
const seen = (id: number) => fx.sql.prepare("SELECT * FROM supplier_copy_seen WHERE variant_id=?").get(id);
const run = (now = t0) => checkCopyReviewChanges(createDatabaseAccess(fx.db), now);
const lastText = () => String(vi.mocked(sendMessage).mock.calls.at(-1)?.[0].text);

describe("supplier text change alert (diff, curated lost, EN recheck)", () => {
  it("seeds silently on the first run, then does not re-alert while the supplier key is unchanged", async () => {
    seed(1, "Rule A\nRule B");
    seed(2, "Other terms", "Open the app");
    const b = createBudgetedDatabase(5, 0, fx.db);
    expect(await checkCopyReviewChanges(b.access, t0)).toEqual({ checked: true, changed: 0, alerted: 0 });
    expect(b.used).toBe(4); // settings, CAS, joined SELECT, one seed upsert; no dedupe-map write
    expect(sendMessage).not.toHaveBeenCalled();
    expect(seen(1)).toMatchObject({ supplier_key: supplierFingerprint("Rule A\nRule B", null), terms: "Rule A\nRule B", delivery_terms: null, copy_status: "pemasok" });
    expect(seen(2)).toMatchObject({ terms: "Other terms", delivery_terms: "Open the app" });
    // Cosmetic-only edits (case, spacing, punctuation) keep the same key: no alert, no upsert.
    setTerms(1, "  rule a  \nRULE B!");
    const b2 = createBudgetedDatabase(5, 0, fx.db);
    expect(await checkCopyReviewChanges(b2.access, t0 + windowMs)).toEqual({ checked: true, changed: 0, alerted: 0 });
    expect(b2.used).toBe(3);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("alerts a supplier edit with a normalized +/- line diff, then persists the new snapshot only afterwards", async () => {
    seed(1, "Rule A\nRule B\nRule C");
    await run();
    setTerms(1, "rule a\nRule C\nBrand new restriction: " + "x".repeat(200));
    vi.mocked(sendMessage).mockImplementationOnce(async () => {
      expect(seen(1)?.terms).toBe("Rule A\nRule B\nRule C"); // persisted only after send success
      return { ok: true };
    });
    expect(await run(t0 + windowMs)).toEqual({ checked: true, changed: 0, alerted: 1, supplier_changed: 1 });
    const message = vi.mocked(sendMessage).mock.calls[0][0];
    expect(message.parse_mode).toBeUndefined();
    expect(message.text).toContain("Supplier mengubah teks (1 varian)");
    expect(message.text).toContain("• Product 1 — Variant 1 (SK)\n  + Brand new restriction: ");
    expect(message.text).toContain("\n  - Rule B");
    expect(message.text).not.toMatch(/Rule A|Rule C/); // case-only/unchanged lines are not diff noise
    expect(message.text).toContain("https://axvara.tech/admin?section=products");
    const addedLine = message.text.split("\n").find(line => line.startsWith("  + "))!;
    expect(addedLine.length).toBeLessThanOrEqual(4 + 90);
    expect(seen(1)).toMatchObject({ terms: expect.stringContaining("Brand new restriction"), supplier_key: supplierFingerprint(String(seen(1)?.terms), null) });
    // Same key again: nothing new to say.
    expect(await run(t0 + 2 * windowMs)).toEqual({ checked: true, changed: 0, alerted: 0 });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("limits each variant to four diff lines and says how many were dropped", async () => {
    seed(1, "Old 1\nOld 2\nOld 3");
    await run();
    setTerms(1, "New 1\nNew 2\nNew 3\nNew 4\nNew 5");
    await run(t0 + windowMs);
    const lines = lastText().split("\n").filter(line => /^ {2}[+-] /.test(line));
    expect(lines).toHaveLength(4);
    expect(lastText()).toContain("  … +4 baris lain");
  });

  it("tags 'Kurasi lepas' when the previously curated copy falls back to raw supplier text", async () => {
    seed(1, "Supplier rules that are not curated");
    fx.sql.prepare("INSERT INTO supplier_copy_seen(variant_id,supplier_key,terms,delivery_terms,copy_status) VALUES(1,'old-key','Curated source text',NULL,'axvara')").run();
    expect(await run()).toEqual({ checked: true, changed: 0, alerted: 1, supplier_changed: 1 });
    expect(lastText()).toContain("• Product 1 — Variant 1 (SK) [Kurasi lepas]");
    expect(seen(1)).toMatchObject({ copy_status: "pemasok" });
    // A variant that was never curated gets no such tag.
    seed(2, "Plain");
    fx.sql.prepare("INSERT INTO supplier_copy_seen(variant_id,supplier_key,terms,delivery_terms,copy_status) VALUES(2,'old-key','Before',NULL,'pemasok')").run();
    await run(t0 + windowMs);
    expect(lastText()).toContain("• Product 2 — Variant 2 (SK)\n");
    expect(lastText()).not.toContain("Kurasi lepas");
  });

  it("flags admin EN overrides for recheck and shows admin overrides as 'Suntingan admin'", async () => {
    seed(1, "Before change", null, "UPDATE product_variants SET admin_terms_en='English rules', admin_copy_fingerprint='x' WHERE id=1");
    seed(2, "Before change 2", null, "UPDATE product_variants SET admin_terms='Aturan admin', admin_terms_en='English 2', admin_copy_fingerprint='x' WHERE id=2");
    await run();
    sendMessageReset();
    setTerms(1, "After change");
    setTerms(2, "After change 2");
    await run(t0 + windowMs);
    expect(lastText()).toContain("• Product 1 — Variant 1 (SK) [EN perlu dicek]");
    expect(lastText()).toContain("• Product 2 — Variant 2 (SK) [EN perlu dicek · Suntingan admin]");
  });

  it("merges the classic stale-override alert and the diff alert into one message without listing a variant twice", async () => {
    // Variant 1: admin override already stale and seen with an older key; variant 2: stale override on first run (no snapshot yet).
    seed(1, "Rules v1", null, "UPDATE product_variants SET admin_terms='Admin rules', admin_copy_fingerprint='previous' WHERE id=1");
    seed(2, "Rules other", null, "UPDATE product_variants SET admin_terms='Admin rules', admin_copy_fingerprint='previous' WHERE id=2");
    fx.sql.prepare("INSERT INTO supplier_copy_seen(variant_id,supplier_key,terms,delivery_terms,copy_status) VALUES(1,'older','Rules v0',NULL,'pemasok')").run();
    expect(await run()).toEqual({ checked: true, changed: 2, alerted: 2, supplier_changed: 1 });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const text = lastText();
    expect(text).toContain("S&K perlu ditinjau (1 varian)\n• Product 2 — Variant 2 (SK)");
    expect(text).toContain("Supplier mengubah teks (1 varian)\n• Product 1 — Variant 1 (SK) [Suntingan admin]\n  + Rules v1\n  - Rules v0");
    expect(text.match(/Product 1 — Variant 1/g)).toHaveLength(1);
    expect(text.match(/Varian yang sudah kamu sunting/g)).toHaveLength(1);
    expect(text.length).toBeLessThanOrEqual(4096);
  });

  it("stays under Telegram's limit with many variants and counts the rest in '+N lainnya'", async () => {
    for (let id = 1; id <= 20; id++) seed(id, Array.from({ length: 4 }, (_, i) => `Original rule ${id}-${i} ${"o".repeat(120)}`).join("\n"));
    await run();
    for (let id = 1; id <= 20; id++) setTerms(id, Array.from({ length: 4 }, (_, i) => `Changed rule ${id}-${i} ${"n".repeat(120)}`).join("\n"));
    expect(await run(t0 + windowMs)).toMatchObject({ checked: true, alerted: 20, supplier_changed: 20 });
    const text = lastText();
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(text).toContain("Supplier mengubah teks (20 varian)");
    expect(text).toMatch(/\n\+1[2-9] lainnya\n|\n\+20 lainnya\n/);
    // Every changed variant (shown or not) is snapshotted so it is not re-alerted.
    expect(await run(t0 + 2 * windowMs)).toEqual({ checked: true, changed: 0, alerted: 0 });
  });

  it.each(["rejected", "throws"])("Telegram %s leaves the snapshot untouched and retries the diff next window", async failure => {
    seed(1, "Rule A");
    await run();
    setTerms(1, "Rule Z");
    if (failure === "throws") vi.mocked(sendMessage).mockRejectedValueOnce(new Error("outage"));
    else vi.mocked(sendMessage).mockResolvedValueOnce({ ok: false });
    expect(await run(t0 + windowMs)).toEqual({ checked: true, changed: 0, alerted: 0, error: "telegram_failed" });
    expect(seen(1)?.terms).toBe("Rule A");
    expect(await run(t0 + 2 * windowMs)).toEqual({ checked: true, changed: 0, alerted: 1, supplier_changed: 1 });
    expect(lastText()).toContain("  + Rule Z\n  - Rule A");
    expect(seen(1)?.terms).toBe("Rule Z");
  });

  it("uses a single json-driven upsert statement even for a large first-run seed", async () => {
    for (let id = 1; id <= 120; id++) seed(id, `Terms ${id}`);
    const b = createBudgetedDatabase(5, 0, fx.db);
    expect(await checkCopyReviewChanges(b.access, t0)).toEqual({ checked: true, changed: 0, alerted: 0 });
    expect(b.used).toBe(4);
    expect(Number(fx.sql.prepare("SELECT COUNT(*) AS n FROM supplier_copy_seen").get()?.n)).toBe(120);
  });
});

function sendMessageReset() { vi.mocked(sendMessage).mockClear(); }
