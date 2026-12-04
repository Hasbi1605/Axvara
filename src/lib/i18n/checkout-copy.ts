import type { Locale } from "@/lib/i18n/locale";
import type { CustomBuyerFieldsConfig } from "@/lib/buyer-fields";

const english: Record<string, string> = {
  "Produk tidak ditemukan atau sedang nonaktif.": "Product not found or inactive.",
  "Pilih varian dari halaman detail produk terlebih dahulu.": "Choose a variant on the product page first.",
  "Pilihan varian gagal dimuat.": "Could not load variants.",
  "Varian tidak cocok dengan produk. Pilih ulang dari halaman produk.": "This variant does not match the product. Choose again on the product page.",
  "Varian tidak tersedia. Pilih ulang dari halaman produk.": "Variant unavailable. Choose again on the product page.",
  "Gagal memuat produk.": "Could not load product.",
  "Gagal memuat harga": "Could not load prices",
  "No WA wajib diisi.": "WhatsApp number is required.",
  "No WA harus format 08… atau +62… (10–15 digit).": "Use a WhatsApp number in 08… or +62… format (10–15 digits).",
  "No WA tidak valid. Gunakan format internasional (+62 / +60 / kode negara) atau 08…": "Invalid WhatsApp number. Use international format (+62 / +60 / country code) or 08…",
  "Tulis email aktif — detail pesanan & produk dikirim ke email ini.": "Enter an active email address for order and product details.",
  "Format email tidak valid.": "Invalid email address.",
  "Lengkapi data pembeli untuk melanjutkan.": "Complete your contact details to continue.",
  "Pilih metode pembayaran terlebih dahulu": "Choose a payment method first",
  "Tunggu harga selesai dimuat.": "Wait for prices to load.",
  "Harga atau stok belum tervalidasi. Muat ulang checkout dan konfirmasi perubahan.": "Price or stock has not been verified. Reload checkout and confirm changes.",
  "Centang persetujuan ketentuan third-party & garansi terlebih dahulu.": "Agree to the third-party and warranty terms first.",
  "Harga produk berubah. Periksa harga terbaru lalu lanjutkan.": "The price changed. Check the updated price before continuing.",
  "Koneksi terputus saat membuat pesanan. Tekan Bayar lagi — pesanan yang sama dilanjutkan, tidak dibuat dobel.": "Connection lost while creating the order. Press Pay again to resume the same order without creating a duplicate.",
  "Gagal buat pesanan": "Could not create order",
  // --- Server messages shown raw by checkout/pesanan/lacak (server responses stay Indonesian). ---
  "Terlalu banyak percobaan, coba lagi 1 menit.": "Too many attempts. Try again in 1 minute.",
  "Terlalu sering, coba lagi 1 menit.": "Too many requests. Try again in 1 minute.",
  "Produk ini dikirim via email invite — tulis email aktif yang benar sebelum bayar.": "This product is delivered via email invite. Enter a valid active email address before paying.",
  "Paket ini tidak lagi tersedia. Pilih paket otomatis terbaru.": "This package is no longer available. Choose the latest automatic package.",
  "Harga produk berubah sejak halaman checkout dibuka. Muat ulang agar kamu membayar harga terbaru.": "The price changed since the checkout page was opened. Reload to pay the latest price.",
  "Validasi gagal": "Validation failed",
  "Checkout sementara tidak tersedia.": "Checkout is temporarily unavailable.",
  "Metode pembayaran berubah atau sudah tidak aktif. Muat ulang checkout.": "The payment method changed or is no longer active. Reload checkout.",
  "E-Wallet & Transfer Bank sedang maintenance. Silakan bayar via QRIS.": "E-Wallet & Bank Transfer is under maintenance. Please pay via QRIS.",
  "Upload bukti sedang dinonaktifkan. Silakan bayar via QRIS.": "Proof upload is currently disabled. Please pay via QRIS.",
  "URL bukti tidak valid": "Invalid proof URL",
  "Quote checkout tidak valid atau sudah kedaluwarsa. Muat ulang checkout.": "The checkout quote is invalid or has expired. Reload checkout.",
  "Isi keranjang berubah.": "The cart contents changed.",
  "Isi keranjang berubah setelah harga dikunci. Muat ulang checkout.": "The cart contents changed after prices were locked. Reload checkout.",
  "Input pembeli berubah. Muat ulang checkout.": "Buyer input changed. Reload checkout.",
  "Hanya 1 varian layanan aktivasi Google per pesanan. Pisahkan pesanan jika ingin membeli varian lain.": "Only 1 Google activation service variant is allowed per order. Place separate orders to buy other variants.",
  "Gmail ini sebelumnya dinyatakan tidak memenuhi syarat untuk penawaran Google AI Pro 3 bulan dan tidak bisa dipesan ulang. Gunakan Gmail lain.": "This Gmail was previously found ineligible for the 3-month Google AI Pro offer and can't be ordered again. Use another Gmail.",
  "No WA harus 08... atau +62... (10-15 digit)": "Use a WhatsApp number in 08... or +62... format (10-15 digits).",
  "Tulis email aktif yang benar sebelum bayar.": "Enter a valid active email address before paying.",
  "Quote checkout wajib disertakan": "The checkout quote is required.",
  "Pembayaran crypto sedang tidak tersedia. Muat ulang checkout.": "Crypto payment is currently unavailable. Reload checkout.",
  "Harga berubah sejak checkout. Muat ulang checkout.": "The price changed since checkout. Reload checkout.",
  "Metode pembayaran berubah.": "The payment method changed.",
  "Metode pembayaran tidak tersedia.": "The payment method is unavailable.",
  "Data pembeli tidak valid.": "Invalid buyer details.",
  "E-Wallet & Transfer Bank sedang maintenance. Muat ulang checkout dan bayar via QRIS.": "E-Wallet & Bank Transfer is under maintenance. Reload checkout and pay via QRIS.",
  "Checkout sementara tidak tersedia. Coba lagi dengan data yang sama.": "Checkout is temporarily unavailable. Try again with the same details.",
  "Terlalu banyak pesanan baru dari koneksi/nomor ini. Tunggu hingga 15 menit, lalu coba lagi. Pesanan yang sudah dibuat tetap bisa dilacak.": "Too many new orders from this connection/number. Wait up to 15 minutes, then try again. Orders already created can still be tracked.",
  "Stok atau status produk berubah. Muat ulang checkout.": "Stock or product status changed. Reload checkout.",
  "Kode pesanan bentrok, coba lagi.": "Order code conflict. Try again.",
  "Terjadi kesalahan pada server. Coba lagi.": "A server error occurred. Try again.",
  "Tagihan sedang disiapkan. Tunggu sebentar lalu coba lagi dengan checkout yang sama.": "The invoice is being prepared. Wait a moment, then try again with the same checkout.",
  "QRIS dinamis sedang tidak tersedia. Coba lagi sebentar.": "Dynamic QRIS is currently unavailable. Try again shortly.",
  "Metode pembayaran ini sedang gangguan. Silakan coba metode pembayaran lain.": "This payment method is having problems. Please try another payment method.",
  "Pesanan ini sudah ditutup. Ambil harga terbaru untuk lanjut.": "This order is closed. Get a new quote to continue.",
  "Konfigurasi kolom khusus berubah. Muat ulang checkout.": "The custom field configuration changed. Reload checkout.",
  "Konfigurasi input berubah. Muat ulang checkout.": "The input configuration changed. Reload checkout.",
  "Kode Invite Muse wajib diisi (6 huruf/angka ASCII).": "Muse invite code is required (6 ASCII letters/numbers).",
  "Kode Invite Muse harus 6 huruf/angka ASCII.": "Muse invite code must be 6 ASCII letters/numbers.",
  "Email yang ingin di-invite wajib diisi.": "Invitation email is required.",
  "Format email yang ingin di-invite tidak valid.": "Enter a valid invitation email address.",
  "Konfigurasi kolom khusus tidak valid. Hubungi admin.": "The custom field configuration is invalid. Contact the admin.",
  "Konfigurasi input tidak dikenali. Muat ulang checkout.": "The input configuration was not recognized. Reload checkout.",
  "Gunakan satu Kode Invite Muse per checkout. Buat checkout terpisah untuk kode lain.": "Use one Muse invite code per checkout. Create a separate checkout for other codes.",
  "Gunakan satu email invite per checkout. Buat checkout terpisah untuk email lain.": "Use one invitation email per checkout. Create a separate checkout for other emails.",
  "Data khusus untuk varian yang sama tidak boleh berbeda dalam satu checkout.": "Custom details for the same variant must not differ within one checkout.",
  "Email harus alamat @gmail.com yang valid.": "Enter a valid @gmail.com address.",
  "Password Gmail wajib diisi.": "Gmail password is required.",
  "Kunci setup 2FA (TOTP secret) tidak valid.": "The 2FA setup key (TOTP secret) is invalid.",
  "Data akun Google tidak valid.": "Invalid Google account details.",
  "Pesanan ini sudah tidak bisa diperpanjang. Buat pesanan baru ya.": "This order can no longer be extended. Please place a new order.",
  "QRIS kamu masih berlaku. Pakai QR yang sedang tampil.": "Your QRIS is still valid. Use the QR currently shown.",
  "Batas perpanjangan QRIS untuk pesanan ini sudah habis. Buat pesanan baru ya.": "The QRIS reissue limit for this order has been reached. Please place a new order.",
  "Nominal unik sedang penuh. Coba lagi beberapa saat.": "Unique amounts are currently full. Try again in a moment.",
  "Tidak bisa menerbitkan QRIS baru.": "Could not issue a new QRIS.",
  "Kode pesanan tidak valid": "Invalid order code",
  "QRIS sedang tidak tersedia": "QRIS is currently unavailable",
  "Gagal menerbitkan QRIS baru. Coba lagi.": "Could not issue a new QRIS. Try again.",
  "Sesi admin berakhir. Masuk ke panel admin lalu buka kembali tautan ini.": "Admin session expired. Sign in to the admin panel and open this link again.",
  "Kode pesanan dan No. WA atau email wajib diisi.": "Order code and WhatsApp number or email are required.",
  "Format kode tidak valid. Contoh: AXV-20260917-AB12CD34.": "Invalid code format. Example: AXV-20260917-AB12CD34.",
  "Format email tidak valid. Contoh: nama@gmail.com.": "Invalid email format. Example: name@gmail.com.",
  "Nomor WA tidak valid. Gunakan format 08... atau +62..., atau isi email checkout.": "Invalid WhatsApp number. Use 08... or +62... format, or enter the checkout email.",
  "Nomor WA tidak valid. Gunakan format internasional (+62 / +60 / kode negara) atau 08…, atau isi email checkout.": "Invalid WhatsApp number. Use international format (+62 / +60 / country code) or 08…, or enter the checkout email.",
  "Isi No. WA atau email checkout untuk melihat pesanan ini.": "Enter the checkout WhatsApp number or email to view this order.",
  "QRIS belum tersedia. Tunggu sebentar lalu coba lagi; pesanan yang sama tetap digunakan.": "QRIS is not available yet. Wait a moment and try again; the same order is still used.",
  "Status terbaru gagal dimuat": "Could not load the latest status",
  "Gagal memuat pesanan": "Could not load the order",
  "Pesanan belum dapat dimuat. Coba lagi.": "The order could not be loaded yet. Try again.",
  "Isi No. WA atau email checkout yang dipakai saat memesan.": "Enter the checkout WhatsApp number or email used for the order.",
  "Gagal menerbitkan QRIS baru.": "Could not issue a new QRIS.",
  "Gagal melacak pesanan.": "Could not track the order.",
  "Status belum dapat dimuat.": "Could not load the status yet.",
  "Status belum dapat dimuat. Coba lagi.": "Could not load the status yet. Try again.",
  "Isi No. WA atau email checkout untuk melihat status.": "Enter the checkout WhatsApp number or email to view the status.",
  "Gagal memuat produk": "Could not load product",
  "Pesanan tidak ditemukan atau kode akses/kontak tidak cocok.": "Order not found, or the access code/contact does not match.",
};

/** Messages with variable parts (product/field names, counts). */
const patterns: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^(.+) minimal pembelian (\d+) \(kamu pilih (\d+)\)\. Tambah jumlahnya lalu checkout ulang\.$/, m => `${m[1]}: minimum purchase is ${m[2]} (you selected ${m[3]}). Increase the quantity and check out again.`],
  [/^(.+) maksimal pembelian (\d+) \(kamu pilih (\d+)\)\. Kurangi jumlahnya lalu checkout ulang\.$/, m => `${m[1]}: maximum purchase is ${m[2]} (you selected ${m[3]}). Reduce the quantity and check out again.`],
  [/^(.+) sedang tidak tersedia\.$/, m => `${m[1]} is currently unavailable.`],
  [/^Maksimal (\d+) unit per varian\.$/, m => `Maximum ${m[1]} units per variant.`],
  [/^Maksimal (\d+) akun stok unik per pesanan, termasuk varian lainnya\.$/, m => `Maximum ${m[1]} unique-stock accounts per order, including other variants.`],
  [/^Format (.+) tidak valid\.$/, m => `Invalid ${m[1]} format.`],
  [/^(.+) terlalu panjang \(maks (\d+) karakter\)\.$/, m => `${m[1]} is too long (max ${m[2]} characters).`],
  [/^(.+) wajib diisi\.$/, m => `${m[1]} is required.`],
];

/** Only translate known local strings; unknown provider messages remain untouched. */
export function checkoutMessage(message: string, locale: Locale): string {
  if (locale !== "en") return message;
  const quoteStatus = message.match(/^Quote gagal \((\d{3})\)$/);
  const orderStatus = message.match(/^Gagal buat pesanan \((\d{3})\)$/);
  const trackStatus = message.match(/^Gagal melacak \((\d{3})\)$/);
  if (quoteStatus) return `Could not load quote (${quoteStatus[1]})`;
  if (orderStatus) return `Could not create order (${orderStatus[1]})`;
  if (trackStatus) return `Could not track the order (${trackStatus[1]})`;
  if (Object.prototype.hasOwnProperty.call(english, message)) return english[message];
  for (const [pattern, build] of patterns) {
    const match = message.match(pattern);
    if (match) return build(match);
  }
  return message;
}

/** Known Indonesian defaults of the admin custom-field templates -> English (existing saved configs have no *_en). */
const customTextEn: Record<string, string> = {
  "Data Invite": "Invite Details",
  "Masukkan email akun yang akan menerima undangan paket ini.": "Enter the account email that will receive this plan's invitation.",
  "Email yang ingin di-invite": "Email to invite",
  "Data Akun untuk Aktivasi": "Account Details for Activation",
  "Data hanya dipakai oleh admin untuk memproses aktivasi akun kamu.": "This data is only used by the admin to activate your account.",
  "Email akun": "Account email",
  "Password akun": "Account password",
  "Password login akun": "Account login password",
  "Data Akun yang Diaktivasi": "Account Details to Activate",
  "Dipakai sekali oleh admin untuk proses aktivasi paket di akun kamu.": "Used once by the admin to activate the plan on your account.",
  "Email Gmail": "Gmail address",
  "Password Gmail": "Gmail password",
  "Password login akun Google": "Google account login password",
  "Kunci Setup 2FA / Backup Code": "2FA Setup Key / Backup Code",
  "Data Tambahan": "Additional Details",
};

/**
 * Returns the custom buyer-field config for the display locale: admin-provided
 * *_en text wins, then the known template strings above; anything else stays as saved.
 * Keys/types/required never change (validation and stored values are untouched).
 */
export function localizeCustomFieldsConfig(config: CustomBuyerFieldsConfig, locale: Locale): CustomBuyerFieldsConfig {
  if (locale !== "en") return config;
  const pick = (idText: string | undefined, enText: string | undefined): string | undefined => {
    const admin = enText?.trim();
    if (admin) return admin;
    const trimmed = idText?.trim();
    return trimmed && Object.prototype.hasOwnProperty.call(customTextEn, trimmed) ? customTextEn[trimmed] : idText;
  };
  return {
    ...config,
    title: pick(config.title, config.title_en),
    note: pick(config.note, config.note_en),
    fields: config.fields.map(field => ({
      ...field,
      label: pick(field.label, field.label_en) ?? field.label,
      placeholder: pick(field.placeholder, field.placeholder_en),
      helper: pick(field.helper, field.helper_en),
    })),
  };
}
