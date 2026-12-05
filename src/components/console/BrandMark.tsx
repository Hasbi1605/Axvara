export function PrismMark({
  className = "h-full w-full",
  strokeWidth = 3.6,
}: {
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      viewBox="0 0 120 110"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      aria-hidden
    >
      <path d="M60 4 L6.5 104 L113.5 104 Z" />
      <path d="M60 4 L60 49.5" />
      <path d="M60 49.5 L35.8 78.5 L84.2 78.5 Z" />
      <path d="M35.8 78.5 L84.2 78.5" />
      <path d="M35.8 78.5 L6.5 104" />
      <path d="M84.2 78.5 L113.5 104" />
    </svg>
  );
}

export default function BrandMark({
  compact = false,
  tone = "default",
}: {
  compact?: boolean;
  tone?: "default" | "inverse";
}) {
  const textColor = tone === "inverse" ? "text-[#F5F4F0]" : "text-stone-900";
  return (
    <span className="flex min-w-0 items-center gap-3" aria-label="AXVARA">
      <span aria-hidden className={`flex h-[32px] w-[36px] shrink-0 items-center justify-center ${textColor}`}>
        <PrismMark />
      </span>
      <span className="min-w-0 leading-none">
        <span className={`block truncate font-display font-bold ${textColor} ${compact ? "text-[18px]" : "text-[20px]"}`} style={{ letterSpacing: "0.16em" }}>AXVARA</span>
      </span>
    </span>
  );
}
