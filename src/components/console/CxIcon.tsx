// src/components/console/CxIcon.tsx — satu-satunya jalur ikon fungsional console.
// Premium di sini berarti disiplin: geometri Lucide yang bersih dirender kecil
// (16px), stroke tipis 1.5, warna mengikuti teks, tanpa tile/kotak dekoratif.
// Ikon hanya untuk navigasi, kontrol, dan aksi — bukan ornamen isi.

import type { LucideIcon } from "lucide-react";
import { cx } from "./ui";

export function CxIcon({
  icon: Icon,
  className,
  size = 16,
  strokeWidth = 1.5,
}: {
  icon: LucideIcon;
  className?: string;
  size?: 14 | 16 | 18;
  strokeWidth?: number;
}) {
  return <Icon aria-hidden strokeWidth={strokeWidth} className={cx("shrink-0", className)} style={{ width: size, height: size }} />;
}
