import { describe, expect, it, vi, afterEach } from "vitest";
import { webcrypto, createHmac } from "node:crypto";
import {
  buildOtpAuthUri,
  clearLocal2fa,
  generateLocal2faSeed,
  generateRecoveryCodes,
  LOCAL_2FA_URL,
  readLocal2fa,
  saveLocal2fa,
  verifyLocal2fa,
} from "../src/lib/console/demo-2fa";

vi.stubGlobal("crypto", webcrypto);
afterEach(() => vi.unstubAllGlobals());

function codeAt(time: number, key: Buffer) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const hash = createHmac("sha1", key).update(counter).digest();
  const offset = hash[19] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, "0");
}

describe("local authenticator", () => {
  it("generates distinct random keys, otpauth URI, recovery codes, and verifies TOTP", async () => {
    const seed = generateLocal2faSeed();
    expect(seed).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateLocal2faSeed()).not.toBe(seed);
    expect(buildOtpAuthUri("terry@example.com", seed)).toBe(
      `otpauth://totp/AXVARA:terry%40example.com?secret=${seed}&issuer=AXVARA&algorithm=SHA1&digits=6&period=30`,
    );
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(6);
    expect(codes.every((c) => /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(c))).toBe(true);

    const now = 1700000000000;
    const known = "JBSWY3DPEHPK3PXP";
    const key = Buffer.from("48656c6c6f21deadbeef", "hex");
    expect(await verifyLocal2fa(known, codeAt(now, key), now)).toBe(true);
    expect(await verifyLocal2fa(known, codeAt(now - 30000, key), now)).toBe(true);
    expect(await verifyLocal2fa(known, codeAt(now - 60000, key), now)).toBe(false);
    expect(await verifyLocal2fa(known, "abc", now)).toBe(false);
  });

  it("keeps an explicitly saved key locally and removes it", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => data.set(k, v),
        removeItem: (k: string) => data.delete(k),
      },
    });
    expect(readLocal2fa()).toBeNull();
    expect(saveLocal2fa("JBSWY3DPEHPK3PXP")).toBe(true);
    expect(readLocal2fa()).toBe("JBSWY3DPEHPK3PXP");
    expect(clearLocal2fa()).toBe(true);
    expect(readLocal2fa()).toBeNull();
    expect(LOCAL_2FA_URL).toBe("https://2fa.axvara.tech/");
  });
});
