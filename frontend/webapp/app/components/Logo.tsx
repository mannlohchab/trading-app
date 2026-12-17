import { useId } from "react";

/**
 * The TradingGurukul mark: a pyramid with a gradient face (as on the app icon). Drawn inline so it
 * follows the theme: the pyramid is the text colour (white on dark, graphite on light). Square, so
 * size it by height.
 */
export function Logo({ className = "h-7 w-auto", title = "TradingGurukul" }: { className?: string; title?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 100 100" className={`select-none ${className}`} role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title || undefined}>
      <defs>
        <linearGradient id={`${id}-face`} x1="0.3" y1="0" x2="0.5" y2="1">
          <stop offset="0" stopColor="#f6d27a" />
          <stop offset="0.38" stopColor="#5b8cff" />
          <stop offset="1" stopColor="#1aa3ee" />
        </linearGradient>
      </defs>
      <path d="M55 8 L13 80 L52 94 L90 74 Z" fill="var(--color-ex-text)" stroke="var(--color-ex-text)" strokeWidth="10" strokeLinejoin="round" />
      <path d="M50 25 L22 77 L47 86 Z" fill={`url(#${id}-face)`} stroke={`url(#${id}-face)`} strokeWidth="4" strokeLinejoin="round" />
    </svg>
  );
}

/** Logo and wordmark together. */
export function Wordmark({ className = "", size = "md" }: { className?: string; size?: "md" | "lg" }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <Logo className={size === "lg" ? "h-9 w-auto" : "h-6 w-auto"} title="" />
      <span className={`font-display font-semibold tracking-[-0.02em] text-ex-text ${size === "lg" ? "text-[24px]" : "text-[17px]"}`}>TradingGurukul</span>
    </span>
  );
}
