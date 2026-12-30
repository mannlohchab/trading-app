// The assistant's mark in the Mono style: a cream bloom on a blurred meadow, in a rounded square.
import { useId } from "react";

const PETALS = [0, 72, 144, 216, 288];

export function AiMark({ className = "size-6" }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 64 64" aria-hidden className={`inline-block shrink-0 ${className}`}>
      <defs>
        <clipPath id={`${id}c`}>
          <rect x="1" y="1" width="62" height="62" rx="16" />
        </clipPath>
        <linearGradient id={`${id}g`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#1f3d12" />
          <stop offset=".55" stopColor="#4f7a1f" />
          <stop offset="1" stopColor="#c9c25a" />
        </linearGradient>
        {/* Blurred far more across than down, like grass seen from a moving window. */}
        <filter id={`${id}b`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="7 1.6" />
        </filter>
      </defs>
      <g clipPath={`url(#${id}c)`}>
        <rect width="64" height="64" fill={`url(#${id}g)`} />
        <g filter={`url(#${id}b)`}>
          <ellipse cx="14" cy="14" rx="24" ry="4" fill="#2e5517" />
          <ellipse cx="54" cy="9" rx="16" ry="7" fill="#e3d473" opacity=".8" />
          <ellipse cx="40" cy="27" rx="26" ry="3" fill="#83a834" opacity=".8" />
          <ellipse cx="12" cy="39" rx="22" ry="4" fill="#6d9428" opacity=".9" />
          <ellipse cx="52" cy="47" rx="20" ry="4" fill="#24440f" opacity=".85" />
          <ellipse cx="24" cy="57" rx="28" ry="3.5" fill="#7a9b30" opacity=".75" />
        </g>
      </g>
      <g fill="#f6f1dc">
        {PETALS.map((turn) => (
          <circle key={turn} cx="32" cy="17.5" r="6.4" transform={`rotate(${turn} 32 25)`} />
        ))}
        <circle cx="32" cy="25" r="6" />
        <path d="M30.8 35h2.4v18h-2.4z" />
        <path d="M31 50c-7.5.8-12-2.6-13.2-8.6 7-1.2 12.4 1.8 13.2 8.6ZM33 50c7.5.8 12-2.6 13.2-8.6-7-1.2-12.4 1.8-13.2 8.6Z" />
      </g>
      <path d="M32 21.2 36 28h-8Z" fill="#35561a" stroke="#35561a" strokeWidth="1.4" strokeLinejoin="round" />
      <rect x="1" y="1" width="62" height="62" rx="16" fill="none" stroke="#eef0b8" strokeWidth="1.5" />
    </svg>
  );
}
