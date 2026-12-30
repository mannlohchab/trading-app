import type { ButtonHTMLAttributes } from "react";

// Motion (press, sheen) comes from app.css; see "Motion and finish" there.
const VARIANTS = {
  /* Lit from above: a top highlight, a soft blue glow on hover and a light sweep. White on the
     base accent keeps 4.8:1; the gradient only lightens the top edge. */
  primary:
    "sheen bg-ex-accent bg-gradient-to-b from-white/[0.12] to-transparent text-ex-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_1px_2px_color-mix(in_srgb,var(--color-ex-shade)_45%,transparent)] hover:bg-ex-accent-hover hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_8px_24px_-8px_rgba(0,113,227,0.75)] mono:bg-none mono:shadow-none mono:hover:shadow-none",
  outline:
    "border border-ex-border-strong bg-fg/[0.02] text-ex-text shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:border-ex-field hover:bg-ex-panel-2",
  ghost: "text-ex-text hover:bg-ex-panel-2",
  danger:
    "sheen bg-ex-down-strong text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_color-mix(in_srgb,var(--color-ex-shade)_45%,transparent)] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_8px_24px_-8px_rgba(215,0,21,0.7)]",
} as const;

const SIZES = {
  sm: "h-7 px-2.5 text-label",
  md: "h-8 px-3 text-body",
  lg: "h-10 px-4 text-control",
} as const;

/** Text button. Icon-only controls use IconButton. */
export function Button({
  variant = "outline",
  size = "md",
  className = "",
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES }) {
  return (
    <button
      type={type}
      {...rest}
      className={`press inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[7px] font-medium disabled:pointer-events-none disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    />
  );
}
