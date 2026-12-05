# AXVARA Telegram userbot

Service kecil di VPS (sebelah `wr-proxy`) untuk satu tugas: meneruskan pesan promo
yang berisi custom/animated emoji dari supergroup **staging** privat ke **channel**
publik dengan `drop_author` (Hide Sender Name). Bot biasa tidak bisa memposting
custom emoji di channel; akun Premium yang meneruskan dengan `drop_author` bisa.
Op tambahan (`group_forward`, `group_check`) membagikan promo ke grup publik yang
diikuti akun dan memeriksa apakah pesan hasil forward masih ada.

Tidak ada secret di folder ini. Session, API hash dan state hanya ada di VPS/Mac owner.

## Batas keamanan

- Allowlist method Telegram: `messages.ForwardMessages` (channel: `dropAuthor: true`; `group_forward`: sesuai kontrak di bawah), `messages.forwardMessages` lewat mtcute (HANYA `group_forward` berbayar `allowPaidStars`, aktif bila `TG_GROUP_MAX_PAID_STARS` > 0; raw call tanpa update loop, storage memori), `messages.getDialogs`/`contacts.resolveUsername`/`users.getUsers` baca-saja pada klien mtcute sesi kedua (resolusi peer & ping pre-flight/keepalive jalur berbayar), `channels.GetMessages` (HANYA `group_check`, baca satu id, tanpa state), `getDialogs` dan `Ping`. Selain itu tidak ada. `Ping` berkala (`TG_KEEPALIVE_MS` default 2 menit) + pre-flight ping (`TG_PING_TIMEOUT_MS` default 3 detik) sebelum menulis `pending`/meneruskan agar soket MTProto yang idle berjam-jam tidak menjadi half-open (gagal ping → `503 userbot_not_ready` + auto-reconnect proaktif sehingga worker aman fallback ke bot tanpa `outcome_unknown`), dan `getDialogs` saat start/reconnect untuk cache access hash (grup tujuan yang belum ada di cache memicu refresh paling sering 1x / 10 menit). Tidak membaca chat dan tidak ada event handler. `invoke(ForwardMessages)` dibatasi 15 detik (`invokeTimeoutMs < TGU_TIMEOUT_MS 20 dtk < Worker 25 dtk`).
- Op channel (tanpa `op`): hanya dari `TG_ALLOW_FROM_CHAT` ke `TG_ALLOW_TO_CHAT` (string persis); selain itu `403 forbidden_chat`.
- Op grup: sumber hanya `TG_ALLOW_FROM_CHAT` (staging, wajib `dropAuthor:true`) atau `TG_ALLOW_TO_CHAT` (channel, `dropAuthor` bebas). Tujuan harus `-100…`, bukan staging/channel, tidak ada di `TG_GROUP_DENY`, dan berupa supergroup (megagroup) yang diikuti akun menurut cache dialog; selain itu `403 forbidden_chat`. Pacing global `TG_GROUP_MIN_GAP_MS` (default 30000) antar percobaan `group_forward` yang benar-benar memanggil Telegram (`429 rate_limited` + `retryAfter` detik, tanpa `pending`). `PEER_FLOOD` menjeda semua `group_forward` 24 jam; `FLOOD_WAIT` > 300 detik menjeda selama nilainya (`429 group_paused` + `retryAfter`). Jeda disimpan di memori (hilang saat restart) dan tidak pernah memengaruhi op channel maupun `group_check`. Chat id/body tidak dicatat di log.
- HTTP hanya `127.0.0.1` (cek alamat socket + header `Host`), body maks 4 KB.
  Akses dari luar lewat `POST /tgu/forward` di `wr-proxy` (butuh `x-proxy-token`).
- Idempotensi durable (`TG_STATE_FILE`, mode 0600, entri dipangkas setelah 7 hari).
  `pending` ditulis SEBELUM memanggil Telegram; bila proses mati di tengah jalan,
  percobaan ulang dengan kunci sama dijawab `502 outcome_unknown` dan TIDAK PERNAH
  meneruskan dua kali. Cek manual channel, lalu pakai `idempotencyKey` baru bila perlu.

## Kontrak

Semua op lewat satu endpoint `POST /forward` (proxy VPS hanya meneruskan `/forward`);
op dibedakan field `op`. Tanpa `op` = forward channel (perilaku lama, tidak berubah).

### Forward channel (tanpa `op`)

`POST /forward` `{ fromChatId, messageId, toChatId, idempotencyKey }`
(`-100...` string, int positif, kunci `[A-Za-z0-9:_-]{8,128}`):

| Status | Body |
|---|---|
| 200 | `{ ok:true, messageId, replay }` (`messageId` bisa `null` bila Telegram sukses tapi id tak terbaca) |
| 400 | `invalid_request` |
| 403 | `forbidden_chat` |
| 409 | `telegram_rejected` + `rpc` (nama error Telegram) + `retryAfter` (detik, bila FLOOD_WAIT) |
| 502 | `outcome_unknown` |
| 503 | `userbot_not_ready` |

### `op:"group_forward"`

`{ op, fromChatId, messageId, toChatId, idempotencyKey, dropAuthor, allowPaidStars? }` (`dropAuthor` boolean wajib).
Semantik idempotensi/state sama dengan forward channel (fingerprint memuat `op` + `dropAuthor`
+ `allowPaidStars` bila ada: kunci yang sama dengan parameter berbeda → `400`).

`allowPaidStars` (opsional, integer positif aman): untuk grup yang mewajibkan Telegram Stars per
pesan (`ALLOW_PAYMENT_REQUIRED`). Nilai = batas Stars yang boleh dipotong per forward. Hanya diterima
bila `allowPaidStars <= TG_GROUP_MAX_PAID_STARS`; selain itu (termasuk `TG_GROUP_MAX_PAID_STARS=0`,
default) → `400 invalid_request` (detail `paid_stars_not_allowed` hanya di log/exception, bukan body).
Forward berbayar dijalankan klien mtcute (gramjs 2.26.x = layer 198 belum punya field ini); validasi,
pacing, jeda `PEER_FLOOD`/`FLOOD_WAIT`, idempotensi `pending` dan klasifikasi error identik dengan
forward biasa (error RPC mis. `BALANCE_TOO_LOW`/`ALLOW_PAYMENT_REQUIRED` → `409 telegram_rejected` + `rpc`;
non-RPC/timeout → `502 outcome_unknown`, `pending` tetap). Bila klien mtcute gagal init
(`paid_client_unavailable`) → `503 userbot_not_ready` tanpa `pending`/pacing. Klien dimuat malas pada
request berbayar pertama (timeout init 8 dtk, cooldown 60 dtk setelah gagal) sehingga kegagalannya tidak
memengaruhi jalur gramjs.

| Status | Body |
|---|---|
| 200 | `{ ok:true, messageId, replay }` |
| 400 | `invalid_request` (termasuk `fromChatId` staging dengan `dropAuthor:false`) |
| 403 | `forbidden_chat` (sumber di luar allowlist; tujuan = staging/channel, di `TG_GROUP_DENY`, bukan megagroup yang diikuti, atau tak dikenal) |
| 409 | `telegram_rejected` + `rpc` + `retryAfter?` |
| 429 | `rate_limited` atau `group_paused` + `retryAfter` (detik) |
| 502 | `outcome_unknown` |
| 503 | `userbot_not_ready` (termasuk pre-flight ping gagal) |

### `op:"group_check"`

`{ op, chatId, messageId }` -> validasi grup sama seperti di atas (tanpa pacing/jeda) lalu
`channels.GetMessages` untuk satu id. Baca-saja, tanpa state.

| Status | Body |
|---|---|
| 200 | `{ ok:true, exists }` (`exists:false` bila hasil `MessageEmpty`) |
| 400 / 403 | `invalid_request` / `forbidden_chat` |
| 409 | `telegram_rejected` + `rpc` |
| 503 | `userbot_not_ready` (termasuk kegagalan jaringan; aman dicoba ulang) |

Env opsional: `TG_GROUP_DENY` (daftar chat id dipisah koma yang tidak boleh jadi tujuan),
`TG_GROUP_MIN_GAP_MS` (default `30000`), `TG_GROUP_MAX_PAID_STARS` (default `0` = forward berbayar
mati; nilai tak valid → proses berhenti saat start) dan `TG_PAID_SESSION_FILE` (WAJIB bila `TG_GROUP_MAX_PAID_STARS > 0`: file sesi login KEDUA
yang berbeda dari `TG_SESSION_FILE`; kosong/sama → proses berhenti saat start).

Jalur berbayar (`src/paid.mjs`): StringSession gramjs dari `TG_PAID_SESSION_FILE` (sesi kedua) dikonversi dengan `@mtcute/convert`
(`convertFromGramjsSession`) ke sesi mtcute dengan storage MEMORI (tidak ada sqlite/file sesi baru, tanpa
update loop/`getDifference`). Karena `access_hash` channel di MTProto terikat ke `auth_key` sesi, peer sumber & tujuan jalur berbayar di-resolve langsung pada sesi kedua lewat `messages.getDialogs` (terbatas 3 halaman × 100, refresh ter-throttle 10 menit, fallback baca-saja `contacts.resolveUsername` untuk `@username`) dan klien berbayar di-ping (`users.getUsers`) sebelum state `pending` ditulis serta pada `keepaliveTimer` — tidak pernah menyalin `accessHash` dari cache gramjs sesi pertama. Timeout invoke sama (15 dtk), tanpa tidur FLOOD_WAIT, tanpa retry internal.
**Sesi kedua wajib:** auth key yang sama dari dua koneksi sekaligus (gramjs service + mtcute) berisiko
`AUTH_KEY_DUPLICATED` yang mematikan sesi utama (dan forward channel). Owner login sekali lagi dengan
`scripts/login.mjs --out ~/.axvara-tg-userbot-paid.session` (akun yang sama, perangkat baru), salin ke VPS
sebagai `session-paid.string` (chmod 600) dan isi `TG_PAID_SESSION_FILE`. Bila login kedua memakai aplikasi lain,
isi juga `TG_PAID_API_ID`/`TG_PAID_API_HASH` (default sama dengan `TG_API_ID`/`TG_API_HASH`).

`GET /health` -> `{ ok, ready }`.

## Login (sekali, dijalankan OWNER sendiri di Terminal)

```bash
cd tg-userbot && npm ci
node scripts/login.mjs --out ~/.axvara-tg-userbot.session
```

Skrip meminta API ID + API hash (dari https://my.telegram.org), nomor telepon, kode
login, dan password 2FA bila ada. Kode/password/session tidak pernah dicetak. Output
hanya `Session saved to <path>` dan nama depan akun. File session sama berharganya dengan
password akun: jangan commit, jangan kirim lewat chat.

## Deploy ke VPS

```bash
# di VPS (ec2-user)
mkdir -p ~/axvara-tg-userbot && cd ~/axvara-tg-userbot
# salin isi tg-userbot/ (tanpa node_modules) ke sini, lalu:
npm ci --omit=dev --ignore-scripts   # utf-8-validate opsional gagal compile di t4g.nano; tidak dibutuhkan
# Jalur berbayar: @mtcute/node mendeklarasikan better-sqlite3 sebagai dependency, tetapi dengan
# --ignore-scripts binding native TIDAK dibangun dan memang tidak dipakai (storage memori; addon
# baru dimuat saat `new Database`). Jangan jalankan `npm rebuild better-sqlite3` di VPS.
cp .env.example .env && chmod 600 .env     # isi TG_API_ID, TG_API_HASH, TG_ALLOW_*
scp ~/.axvara-tg-userbot.session ec2-user@<vps>:~/axvara-tg-userbot/session.string
chmod 600 session.string
which node   # sesuaikan ExecStart di unit bila bukan /usr/bin/node
sudo cp deploy/axvara-tg-userbot.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now axvara-tg-userbot
curl -s http://127.0.0.1:8791/health       # {"ok":true,"ready":true}
# Opsional, forward berbayar: isi TG_GROUP_MAX_PAID_STARS=<batas Stars> di .env lalu restart service.
# Uji baca-saja (tanpa kirim; hentikan service dulu atau pakai TG_PAID_SESSION_FILE kedua, lihat peringatan):
#   set -a; . ./.env; set +a; node scripts/paid-smoke.mjs   # -> "ok <nama depan>"
```

Setelah itu deploy `wr-proxy` (route `/tgu/forward`, lihat `axvara-wr-proxy/AGENTS.md`).

## Cabut akses

Telegram -> Settings -> Devices -> pilih sesi userbot -> Terminate. Lalu
`sudo systemctl disable --now axvara-tg-userbot` dan hapus `session.string`.

## Test

```bash
npm test   # node:test, tanpa jaringan/Telegram (termasuk muat modul mtcute + konversi sesi offline)
```

## Status rilis VPS

- **3 Desember 2026:** modul `src/{forward,paid,server}.mjs` (termasuk perbaikan `H-22` resolusi peer + ping Session #2 `mtcute`) disinkronkan dan dideploy ke VPS (`/home/ec2-user/axvara-tg-userbot/src/`, backup `src.backup-20261203`, `@mtcute` terpasang); `sha256sum` cocok lokal, service `active`, dan `GET http://127.0.0.1:8791/health` mengembalikan `{"ok":true,"ready":true}`.
- **5 Desember 2026:** modul `src/{forward,paid}.mjs` disinkronkan ke `axvara-vps` (`~/axvara-tg-userbot/src/`, backup `src.backup-20261205`) untuk menerapkan perbaikan `H-15` (`ping()` timeout non-destruktif tanpa `client.destroy()` dan `getDialogs` `excludePinned: false` + paginasi penuh); `sha256sum` terverifikasi identik (`a2484466...` / `3e16b96c...`), `node --check` lulus, service `axvara-tg-userbot` berstatus `active`, dan `GET http://127.0.0.1:8791/health` mengembalikan `{"ok":true,"ready":true}`.
