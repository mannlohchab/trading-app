import { useEffect, useRef, useState } from "react";

/**
 * "flash-up" / "flash-down" for a moment after `value` rises or falls, else "". Put the class on
 * the element showing the price; the animation lives in app.css. `key` resets it (e.g. the pair),
 * so switching pairs doesn't flash.
 */
export function usePriceFlash(value: number, key?: string): string {
  const prev = useRef<{ value: number; key?: string }>({ value, key });
  const [flash, setFlash] = useState<{ dir: "up" | "down"; n: number } | null>(null);

  useEffect(() => {
    const before = prev.current;
    prev.current = { value, key };
    if (before.key !== key || !(before.value > 0) || !(value > 0) || value === before.value) return;
    setFlash((f) => ({ dir: value > before.value ? "up" : "down", n: (f?.n ?? 0) + 1 }));
  }, [value, key]);

  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(null), 600);
    return () => window.clearTimeout(t);
  }, [flash]);

  // Alternate between two identical animations so a tick during a flash restarts it.
  if (!flash) return "";
  return `flash-${flash.dir}${flash.n % 2 ? "" : "-alt"}`;
}
