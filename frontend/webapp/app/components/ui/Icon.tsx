import type { ReactNode } from "react";

/** A 24×24 stroked icon. Pass the paths as children. */
export function Icon({
  size = 16,
  strokeWidth = 1.6,
  className,
  children,
}: {
  size?: number;
  strokeWidth?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  );
}

/** Small filled caret pointing down (menus) or right (flyouts). */
export function Caret({ direction = "down", size = 9 }: { direction?: "down" | "right"; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="currentColor" aria-hidden>
      {direction === "down" ? <path d="M1 3h8L5 8z" /> : <path d="M3 1v8l5-4z" />}
    </svg>
  );
}

export const CloseIcon = ({ size = 14 }: { size?: number }) => (
  <Icon size={size} strokeWidth={1.8}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);

/** An eye, struck through when `off` (the thing it controls is hidden). */
export const EyeIcon = ({ off = false, size = 14 }: { off?: boolean; size?: number }) => (
  <Icon size={size}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
    {off && <path d="M4 4l16 16" />}
  </Icon>
);

/** Keyboard key, as shown in tooltips and the shortcut list. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-5 items-center justify-center rounded border border-ex-border-strong bg-ex-bg px-1 font-sans text-micro text-ex-muted">
      {children}
    </kbd>
  );
}
