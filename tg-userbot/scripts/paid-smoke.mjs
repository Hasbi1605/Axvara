// scripts/paid-smoke.mjs — uji baca-saja jalur berbayar (mtcute): konversi sesi gramjs,
// connect, users.getUsers(self). TIDAK mengirim apa pun. Output hanya `ok <nama depan>`.
//
// Pakai di VPS (env sama dengan service; dimuat dari .env):
//   set -a; . ./.env; set +a; node scripts/paid-smoke.mjs
// PERINGATAN: auth key yang sama dipakai bersamaan oleh gramjs (service) dan mtcute
// berisiko AUTH_KEY_DUPLICATED. Jalankan dengan TG_PAID_SESSION_FILE ke sesi KEDUA
// (login terpisah) ATAU hentikan service dulu (`sudo systemctl stop axvara-tg-userbot`).
import { createPaidClient, readSessionFile } from "../src/paid.mjs";

const apiId = Number(process.env.TG_PAID_API_ID || process.env.TG_API_ID);
const apiHash = process.env.TG_PAID_API_HASH || process.env.TG_API_HASH;
const file = process.env.TG_PAID_SESSION_FILE;
if (!file) { console.log("TG_PAID_SESSION_FILE wajib (sesi kedua)"); process.exit(1); }
if (!Number.isInteger(apiId) || apiId <= 0 || !apiHash || !file) {
  console.error("env TG_API_ID, TG_API_HASH, TG_SESSION_FILE (atau TG_PAID_SESSION_FILE) wajib");
  process.exit(1);
}

const paid = createPaidClient({ apiId, apiHash, sessionString: readSessionFile(file), invokeTimeoutMs: 15_000 });
try {
  await paid.start();
  const users = await paid.client.call({ _: "users.getUsers", id: [{ _: "inputUserSelf" }] }, { timeout: 15_000 });
  const me = users?.[0];
  console.log(me && me._ === "user" ? `ok ${me.firstName ?? ""}` : "fail unexpected_result");
  await paid.destroy();
  process.exit(me && me._ === "user" ? 0 : 1);
} catch (e) {
  console.error(`fail ${String(e?.text ?? e?.errorMessage ?? e?.name ?? "error").slice(0, 60)}`);
  await paid.destroy();
  process.exit(1);
}
