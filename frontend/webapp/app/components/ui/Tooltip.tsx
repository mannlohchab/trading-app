// Styled tooltips for icon-only controls. They render in a portal so overflow-hidden panels and
// the chart's stacking contexts can't clip them, and they show the control's keyboard shortcut.
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Kbd } from "./Icon";

export type Placement = "top" | "bottom" | "left" | "right";

const DELAY_MS = 350;
const ORIGIN: Record<Placement, string> = { top: "bottom center", bottom: "top center", left: "center right", right: "center left" };
const GAP = 6;
const MARGIN = 4;

/** Props to spread on the trigger, plus the tooltip node to render next to it. */
export function useTooltip(text: string, shortcut?: string, placement: Placement = "bottom") {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const triggerRef = useRef<HTMLElement | null>(null);

  const show = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (triggerRef.current?.isConnected) setRect(triggerRef.current.getBoundingClientRect());
    }, DELAY_MS);
  }, []);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setRect(null);
  }, []);

  const triggerProps = {
    ref: (el: HTMLElement | null) => {
      triggerRef.current = el;
    },
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") show();
    },
    onPointerLeave: hide,
    onPointerDown: hide,
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      // Keyboard focus only; a click focuses too and shouldn't pop a tooltip.
      if (e.currentTarget.matches(":focus-visible")) show();
    },
    onBlur: hide,
  };

  const node = rect ? <TooltipBubble rect={rect} placement={placement} text={text} shortcut={shortcut} /> : null;
  return { triggerProps, tooltip: node };
}

function TooltipBubble({
  rect,
  placement,
  text,
  shortcut,
}: {
  rect: DOMRect;
  placement: Placement;
  text: string;
  shortcut?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // Place next to the trigger, then nudge back inside the viewport.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let left = 0;
    let top = 0;
    let side = placement;
    if (side === "bottom" && rect.bottom + GAP + height > window.innerHeight) side = "top";
    if (side === "right" && rect.right + GAP + width > window.innerWidth) side = "left";
    if (side === "left" && rect.left - GAP - width < 0) side = "right";
    switch (side) {
      case "bottom":
        left = rect.left + rect.width / 2 - width / 2;
        top = rect.bottom + GAP;
        break;
      case "top":
        left = rect.left + rect.width / 2 - width / 2;
        top = rect.top - GAP - height;
        break;
      case "right":
        left = rect.right + GAP;
        top = rect.top + rect.height / 2 - height / 2;
        break;
      case "left":
        left = rect.left - GAP - width;
        top = rect.top + rect.height / 2 - height / 2;
        break;
    }
    left = Math.min(Math.max(MARGIN, left), window.innerWidth - width - MARGIN);
    top = Math.min(Math.max(MARGIN, top), window.innerHeight - height - MARGIN);
    setPos({ left, top });
  }, [rect, placement]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      // h-fit beats the global `body > div { height: 100% }` rule, which would stretch this
      // portaled bubble into a full-height sheet.
      className={`pointer-events-none fixed z-(--z-tooltip) flex h-fit w-fit items-center gap-2 whitespace-nowrap lg lg--strong lg-blur rounded-lg px-2 py-1 text-label text-ex-text ${pos ? "pop-in" : ""}`}
      style={
        pos
          ? ({ left: pos.left, top: pos.top, "--origin": ORIGIN[placement], "--pop-y": "0px" } as React.CSSProperties)
          : { left: -9999, top: -9999, visibility: "hidden" }
      }
    >
      {text}
      {shortcut && <Kbd>{shortcut}</Kbd>}
    </div>,
    document.body,
  );
}
