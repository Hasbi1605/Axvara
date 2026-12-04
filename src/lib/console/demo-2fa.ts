/** Client-side TOTP helper aligned with 2fa.axvara.tech (RFC 6238 SHA-1). */
export const LOCAL_2FA_URL = "https://2fa.axvara.tech/";
const STORAGE_KEY = "axvara-console-local-totp-key";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateLocal2faSeed(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let bits = 0, value = 0, result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += ALPHABET[(value >>> bits) & 31];
    }
  }
  return result;
}

export function buildOtpAuthUri(email: string, seed: string): string {
  const account = encodeURIComponent(email.trim() || "akun@axvara.tech");
  return `otpauth://totp/AXVARA:${account}?secret=${seed}&issuer=AXVARA&algorithm=SHA1&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 6): string[] {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    let part = "";
    for (let j = 0; j < 8; j++) {
      part += chars[bytes[j] % chars.length];
      if (j === 3) part += "-";
    }
    codes.push(part);
  }
  return codes;
}

export function readLocal2fa(): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveLocal2fa(seed: string): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, seed);
    return true;
  } catch {
    return false;
  }
}

export function clearLocal2fa(): boolean {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export async function verifyLocal2fa(seed: string, code: string, now = Date.now()): Promise<boolean> {
  if (!/^\d{6}$/.test(code) || !/^[A-Z2-7]{16,64}$/.test(seed)) return false;
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const c of seed) {
    value = (value << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  const key = await crypto.subtle.importKey("raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(now / 30000);
  for (const offset of [-1, 0, 1]) {
    const buffer = new ArrayBuffer(8);
    const view = new DataView(buffer);
    const count = counter + offset;
    if (count < 0) continue;
    view.setUint32(0, Math.floor(count / 0x100000000));
    view.setUint32(4, count >>> 0);
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, buffer));
    const pos = digest[digest.length - 1] & 15;
    const number =
      ((digest[pos] & 127) * 0x1000000 +
        (digest[pos + 1] << 16) +
        (digest[pos + 2] << 8) +
        digest[pos + 3]) %
      1000000;
    if (String(number).padStart(6, "0") === code) return true;
  }
  return false;
}
