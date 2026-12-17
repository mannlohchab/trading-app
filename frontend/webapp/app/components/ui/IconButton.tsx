import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useTooltip, type Placement } from "./Tooltip";

const SIZES = {
  /** 20px: inline row actions (legend). */
  xs: "size-5 rounded",
  /** 28px: toolbars and panel headers. */
  sm: "size-7 rounded",
  /** 32px: the drawing rail. */
  md: "size-8 rounded",
  /** 36px: the right dock. */
  lg: "size-9 rounded",
  /** The right rail's tool buttons. */
  xl: "size-11 rounded-md",
} as const;

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "title"> {
  /** Accessible name and tooltip text. */
  label: string;
  /** Shown in the tooltip, e.g. "Alt+T". */
  shortcut?: string;
  /** Toggle state; sets aria-pressed. Leave undefined for plain actions. */
  active?: boolean;
  size?: keyof typeof SIZES;
  tooltip?: Placement | false;
  /** "danger" turns red on hover (delete actions). */
  tone?: "default" | "danger";
  /** Liquid glass (the chart rails): clear at rest, a glass pane on hover, full glass when active. */
  glass?: boolean;
  children: ReactNode;
}

/** The one icon-only button: toolbar, rail, dock, panel headers and row actions all use it. */
export function IconButton({
  label,
  shortcut,
  active,
  size = "sm",
  tooltip = "bottom",
  tone = "default",
  glass = false,
  className = "",
  children,
  ...rest
}: IconButtonProps) {
  const { triggerProps, tooltip: tip } = useTooltip(label, shortcut, tooltip || undefined);
  const hoverText = tone === "danger" ? "hover:text-ex-down" : "hover:text-ex-text";
  const state = glass
    ? active
      ? "lg text-ex-text"
      : `lg-btn text-ex-muted ${hoverText}`
    : active
      ? "bg-ex-panel-2 text-ex-text"
      : `text-ex-muted hover:bg-ex-panel-2 ${hoverText}`;
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        {...rest}
        {...(tooltip ? triggerProps : {})}
        className={`press icon-nudge relative flex shrink-0 items-center justify-center disabled:pointer-events-none disabled:opacity-30 ${SIZES[size]} ${state} ${className}`}
      >
        {children}
      </button>
      {tooltip ? tip : null}
    </>
  );
}
