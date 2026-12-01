// Menus, flyouts and dialogs that close on Escape or a click outside. They form a stack: Escape
// closes only the top one and stops there, so it doesn't also cancel a drawing tool or deselect a
// drawing on the chart underneath (the drawing layer listens for Escape on the window too).
import { useEffect, useRef, type RefObject } from "react";

interface Layer {
  onClose: () => void;
  /** Elements that count as "inside"; a pointerdown elsewhere closes the layer. */
  refs: RefObject<HTMLElement | null>[];
}

const stack: Layer[] = [];
let listening = false;

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || stack.length === 0 || e.isComposing) return;
  const top = stack[stack.length - 1];
  e.preventDefault();
  e.stopImmediatePropagation();
  top.onClose();
}

function onPointerDown(e: PointerEvent) {
  const top = stack[stack.length - 1];
  if (!top) return;
  const target = e.target as Node | null;
  if (top.refs.some((ref) => ref.current?.contains(target))) return;
  top.onClose();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  // Capture phase, so this runs before the drawing layer's and the shortcut registry's listeners.
  window.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
}

/** True while any menu or dialog is open, for shortcuts that should wait. */
export function hasOpenLayer(): boolean {
  return stack.length > 0;
}

/**
 * While `open`, closes on Escape (if this is the top layer) and on a pointerdown outside `refs`.
 * Pass the trigger button in `refs` too, so clicking it toggles rather than closes and reopens.
 */
export function useDismiss(open: boolean, onClose: () => void, refs: RefObject<HTMLElement | null>[]) {
  const latest = useRef({ onClose, refs });
  latest.current = { onClose, refs };

  useEffect(() => {
    if (!open) return;
    listen();
    const layer: Layer = {
      onClose: () => latest.current.onClose(),
      get refs() {
        return latest.current.refs;
      },
    };
    stack.push(layer);
    return () => {
      const i = stack.indexOf(layer);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [open]);
}
