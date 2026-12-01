import type { ButtonHTMLAttributes } from "react";

const VARIANTS = {
  primary: "bg-ex-accent text-white hover:bg-ex-accent-hover",
  outline: "border border-ex-border-strong text-ex-text hover:bg-ex-panel-2",
  ghost: "text-ex-text hover:bg-ex-panel-2",
  danger: "bg-ex-down-strong text-white hover:brightness-110",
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
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded font-medium disabled:pointer-events-none disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    />
  );
}
