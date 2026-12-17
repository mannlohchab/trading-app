// Motion helpers shared by the whole app (the CSS lives in app.css under "Motion and finish").
import { useEffect, useRef, useState } from "react";

/**
 * Feeds `.spotlight` elements the pointer position as --mx/--my (px from their top-left corner).
 * One delegated listener for the whole document, at most one style write per frame, mouse only.
 */
export function useSpotlightTracking() {
  useEffect(() => {
    let frame = 0;
    let last: PointerEvent | null = null;
    const apply = () => {
      frame = 0;
      const e = last;
      if (!e || !(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>(".spotlight");
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
      el.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      last = e;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      document.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
    };
  }, []);
}

/**
 * Keeps something mounted for `ms` after `open` turns false, so it can play an exit animation.
 * `closing` is true during that time.
 */
export function usePresence(open: boolean, ms = 160): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (open) setMounted(true);
    else if (mounted) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      timer.current = window.setTimeout(() => setMounted(false), reduced ? 0 : ms);
    }
    return () => window.clearTimeout(timer.current);
  }, [open, ms, mounted]);
  return { mounted: open || mounted, closing: !open && mounted };
}
