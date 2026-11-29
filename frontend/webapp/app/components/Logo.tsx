import { useId } from "react";

/**
 * The brand mark: a disc split by a horizontal slit with a four-point star cut out of it. The star
 * and slit are real cut-outs (an SVG mask), so the background shows through on any surface.
 */
export function Logo({ className = "size-8", title = "ZRS" }: { className?: string; title?: string }) {
  const maskId = `logo-cut-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 240 240" className={className} role="img" aria-label={title}>
      <title>{title}</title>
      <defs>
        <mask id={maskId}>
          <circle cx="120" cy="120" r="120" fill="#fff" />
          <path
            fill="#000"
            d="M82 52 C85 88 100 108 145 115.5 C185 117 215 117.3 240 117.2 L240 122.8 C215 122.7 185 123 145 124.5 C100 132 85 152 82 188 C79 152 66 130 30 122.8 L0 122.8 L0 117.2 L30 117.2 C66 110 79 88 82 52 Z"
          />
        </mask>
      </defs>
      <rect width="240" height="240" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}
