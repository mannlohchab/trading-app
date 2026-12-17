import { useState } from "react";
import { mediaSrc } from "../../lib/api/community";

const SIZES = { sm: "size-7 text-label", md: "size-9 text-body", lg: "size-16 text-title" } as const;

/** A person's picture, or their initial when they have none (or it fails to load). */
export function Avatar({ name, url, size = "md" }: { name: string; url: string | null; size?: keyof typeof SIZES }) {
  const [failed, setFailed] = useState(false);
  if (url && !failed) {
    return (
      <img
        src={mediaSrc(url) ?? url}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${SIZES[size]} shrink-0 rounded-full border border-fg/[0.08] bg-ex-panel-2 object-cover`}
      />
    );
  }
  return (
    <span aria-hidden className={`${SIZES[size]} flex shrink-0 items-center justify-center rounded-full bg-fg/[0.08] font-semibold text-ex-text`}>
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/** The check next to tradinggurukul.ai. */
export function VerifiedBadge({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Verified" className="shrink-0 text-ex-accent-soft">
      <path
        fill="currentColor"
        d="m12 1.8 2.5 2 3.2-.3 1.1 3 2.9 1.4-.7 3.1 1.6 2.8-2.3 2.2-.2 3.2-3.1.7-1.9 2.6-3.1-1.2-3.1 1.2-1.9-2.6-3.1-.7-.2-3.2L1.400 13.800 3 11l-.7-3.100 2.900-1.400 1.100-3 3.200.300Z"
      />
      <path d="m8.200 12.300 2.600 2.600 5-5.400" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
