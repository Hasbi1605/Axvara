import type { ComponentProps, ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { getClerkPublishableKey } from "@/lib/buyer-account/config";
import type { Locale } from "@/lib/i18n/locale";
import { ClerkRuntimeBridge } from "./ClerkRuntimeContext";

type ClerkLocalization = ComponentProps<typeof ClerkProvider>["localization"];

// Compact inline Indonesian localization (~2 KB) to avoid pulling the full
// @clerk/localizations bundle into the 25 MiB Cloudflare Pages Edge worker.
const CLERK_ID_LOCALIZATION: ClerkLocalization = {
  locale: "id-ID",
  socialButtonsBlockButton: "Lanjutkan dengan {{provider|titleize}}",
  dividerText: "atau",
  formButtonPrimary: "Lanjutkan",
  formButtonPrimary__verify: "Verifikasi",
  backButton: "Kembali",
  formFieldLabel__emailAddress: "Alamat email",
  formFieldLabel__password: "Kata sandi",
  formFieldLabel__currentPassword: "Kata sandi saat ini",
  formFieldLabel__newPassword: "Kata sandi baru",
  formFieldLabel__confirmPassword: "Konfirmasi kata sandi",
  formFieldLabel__firstName: "Nama depan",
  formFieldLabel__lastName: "Nama belakang",
  formFieldInputPlaceholder__emailAddress: "Masukkan alamat email Anda",
  formFieldInputPlaceholder__password: "Masukkan kata sandi Anda",
  formFieldInputPlaceholder__signUpPassword: "Buat kata sandi",
  formFieldInputPlaceholder__firstName: "Nama depan",
  formFieldInputPlaceholder__lastName: "Nama belakang",
  formFieldAction__forgotPassword: "Lupa kata sandi?",
  formFieldAction__showPassword: "Tampilkan kata sandi",
  formFieldAction__hidePassword: "Sembunyikan kata sandi",
  formFieldHintText__optional: "Opsional",
  footerActionLink__useAnotherMethod: "Gunakan metode lain",
  signIn: {
    start: {
      title: "Masuk ke AXVARA",
      subtitle: "Selamat datang kembali! Masuk untuk melanjutkan",
      actionText: "Belum punya akun?",
      actionLink: "Daftar",
    },
    password: {
      title: "Masukkan kata sandi",
      subtitle: "Masukkan kata sandi untuk akun Anda",
      actionLink: "Gunakan metode lain",
    },
    emailCode: {
      title: "Periksa email Anda",
      subtitle: "untuk melanjutkan ke AXVARA",
      formTitle: "Kode verifikasi",
      resendButton: "Kirim ulang kode",
    },
    forgotPassword: {
      title: "Lupa kata sandi?",
      subtitle: "Kami akan mengirim kode verifikasi ke email Anda",
      formTitle: "Kode verifikasi",
      resendButton: "Kirim ulang kode",
    },
    resetPassword: {
      title: "Atur ulang kata sandi",
      formButtonPrimary: "Simpan kata sandi baru",
      successMessage: "Kata sandi berhasil diperbarui. Mengalihkan…",
    },
  },
  signUp: {
    start: {
      title: "Buat akun AXVARA",
      subtitle: "Lengkapi data singkat untuk mulai berbelanja",
      actionText: "Sudah punya akun?",
      actionLink: "Masuk",
    },
    emailCode: {
      title: "Verifikasi email Anda",
      subtitle: "Masukkan kode verifikasi yang dikirim ke email Anda",
      formTitle: "Kode verifikasi",
      formSubtitle: "Masukkan kode 6 digit yang dikirim ke email Anda",
      resendButton: "Kirim ulang kode",
    },
    continue: {
      title: "Lengkapi data akun",
      subtitle: "Satu langkah lagi untuk masuk ke dashboard AXVARA",
      actionText: "Sudah punya akun?",
      actionLink: "Masuk",
    },
  },
  userProfile: {
    formButtonPrimary__continue: "Lanjutkan",
    formButtonPrimary__save: "Simpan",
    formButtonPrimary__finish: "Selesai",
    formButtonPrimary__remove: "Hapus",
    formButtonPrimary__add: "Tambah",
    formButtonReset: "Batal",
    navbar: {
      title: "Akun",
      description: "Kelola profil dan keamanan akun Anda.",
      account: "Profil",
      security: "Keamanan",
    },
  },
  unstable__errors: {
    form_code_incorrect: "Kode verifikasi salah. Periksa email Anda dan coba lagi.",
    form_password_incorrect: "Kata sandi salah. Silakan coba lagi.",
    form_password_or_identifier_incorrect: "Email atau kata sandi tidak cocok.",
    form_identifier_exists: "Email ini sudah terdaftar. Silakan masuk.",
    form_identifier_exists__email_address: "Alamat email ini sudah digunakan. Silakan masuk.",
    form_password_length_too_short: "Kata sandi terlalu pendek. Gunakan minimal 8 karakter.",
    form_password_not_strong_enough: "Kata sandi terlalu lemah. Gunakan kombinasi huruf dan angka.",
    form_param_nil: "Kolom ini wajib diisi.",
    form_param_type_invalid__email_address: "Format alamat email tidak valid.",
    signup_rate_limit_exceeded: "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.",
    something_went_wrong: "Terjadi kesalahan. Silakan coba lagi sebentar.",
  },
};

export default function BuyerClerkProvider({
  children,
  locale = "id",
}: {
  children: ReactNode;
  locale?: Locale;
}) {
  const publishableKey = getClerkPublishableKey();
  if (!publishableKey) {
    return <>{children}</>;
  }
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      localization={locale === "id" ? CLERK_ID_LOCALIZATION : undefined}
      signInUrl="/masuk"
      signUpUrl="/daftar"
      signInFallbackRedirectUrl="/akun"
      signUpFallbackRedirectUrl="/akun"
    >
      <ClerkRuntimeBridge>{children}</ClerkRuntimeBridge>
    </ClerkProvider>
  );
}
