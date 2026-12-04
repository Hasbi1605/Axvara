-- Buyer account profile, affiliate referral code, and transaction PIN (Clerk-backed identity).
-- Clerk manages OAuth/OTP authentication, passwords, and active sessions; AXVARA stores only
-- store profile, referral attribution, notification preferences, and PBKDF2 transaction PIN.
CREATE TABLE IF NOT EXISTS buyer_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  referral_code TEXT NOT NULL UNIQUE,
  referred_by_code TEXT,
  pin_hash TEXT,
  pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
  pin_locked_until TEXT,
  notif_prefs_json TEXT NOT NULL DEFAULT '{"orders":true,"topup":true,"affiliate":true}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_buyer_users_email ON buyer_users(email);
CREATE INDEX IF NOT EXISTS idx_buyer_users_referral ON buyer_users(referral_code);
CREATE INDEX IF NOT EXISTS idx_buyer_users_referred_by ON buyer_users(referred_by_code);
