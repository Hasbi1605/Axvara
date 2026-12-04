"use client";
import { useEffect, useState } from "react";

export function QrCodeBox({
  value,
  alt,
  size = 176,
}: {
  value: string;
  alt: string;
  size?: number;
}) {
  const [qr, setQr] = useState<{ value: string; src: string } | null>(null);

  useEffect(() => {
    if (!value) return;
    let cancelled = false;
    void import("qrcode")
      .then((mod) => mod.toString(value, { type: "svg", margin: 1, errorCorrectionLevel: "M" }))
      .then((svg) => {
        if (!cancelled) {
          setQr({ value, src: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` });
        }
      })
      .catch(() => {
        if (!cancelled) setQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [value]);

  const src = qr && qr.value === value ? qr.src : null;

  return (
    <div
      className="cx-qr-plate inline-grid place-items-center rounded-xl border border-stone-200 p-2.5 shadow-sm"
      style={{ width: size, height: size }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={alt}
          width={size - 20}
          height={size - 20}
          className="h-full w-full rounded-md object-contain"
          draggable={false}
        />
      ) : (
        <div
          aria-hidden
          className="h-full w-full animate-pulse rounded-md bg-stone-200"
        />
      )}
    </div>
  );
}
