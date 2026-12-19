// A floating panel anchored to an element, drawn in a portal so the table's scroll box can't clip
// it. It opens below the anchor (above when there is no room), and closes on Escape or a click
// outside (useDismiss).
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "../ui/dismiss";

export function Popover({
  anchor,
  onClose,
  children,
  width,
  cover = false,
  align = "start",
  className = "",
  label,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  /** Pixels, or "anchor" to match the anchor's width. */
  width?: number | "anchor";
  /** Sit over the anchor (cell editors) instead of below it. */
  cover?: boolean;
  align?: "start" | "end";
  className?: string;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const [pos, setPos] = useState<{ left: number; top: number; width?: number; maxHeight: number } | null>(null);
  useDismiss(true, onClose, [ref, anchorRef]);

  useLayoutEffect(() => {
    const place = () => {
      const a = anchorRef.current;
      const el = ref.current;
      if (!a || !el) return;
      const r = a.getBoundingClientRect();
      const w = width === "anchor" ? Math.max(r.width, 180) : width;
      const ownW = w ?? el.offsetWidth;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = align === "end" ? r.right - ownW : r.left;
      left = Math.max(8, Math.min(left, vw - ownW - 8));
      const h = el.offsetHeight;
      const top0 = cover ? r.top : r.bottom + 4;
      const below = vh - top0 - 8;
      let top = top0;
      let maxHeight = below;
      if (h > below && r.top > below) {
        // Not enough room below: open upwards.
        maxHeight = (cover ? r.bottom : r.top - 4) - 8;
        top = Math.max(8, (cover ? r.bottom : r.top - 4) - Math.min(h, maxHeight));
      }
      setPos({ left, top, width: w, maxHeight: Math.max(160, maxHeight) });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [width, cover, align]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className={`jr fixed z-(--z-menu) overflow-y-auto rounded-[10px] border border-ex-border bg-ex-panel shadow-[0_12px_40px_-8px_rgb(0_0_0/0.55),0_0_0_1px_rgb(0_0_0/0.15)] ${className}`}
      style={{
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        width: pos?.width,
        maxHeight: pos?.maxHeight,
        // Transparent, not hidden, until placed: a hidden element can't take focus, and editors
        // focus their field as soon as they mount.
        opacity: pos ? 1 : 0,
        pointerEvents: pos ? undefined : "none",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** A row in a popover menu. */
export function PopItem({
  icon,
  label,
  hint,
  onClick,
  danger,
  active,
}: {
  icon?: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  onClick: () => void;
  danger?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-body outline-none transition-colors hover:bg-ex-hover focus-visible:bg-ex-hover ${
        danger ? "text-ex-down" : "text-ex-text"
      } ${active ? "bg-ex-hover" : ""}`}
    >
      {icon && <span className="flex w-4 shrink-0 justify-center text-ex-muted">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 text-micro text-ex-muted">{hint}</span>}
    </button>
  );
}

export function PopSeparator() {
  return <div className="-mx-1 my-1 h-px bg-fg/[0.07]" />;
}
