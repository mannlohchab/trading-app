import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
}

/**
 * Where the selected child of `container` sits, re-measured when the selection or the container's
 * size changes. Drives the sliding underline here and the sliding thumb in `Segmented`.
 */
export function useSelectedRect(container: React.RefObject<HTMLElement | null>, selector: string, key: unknown) {
  const [rect, setRect] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const measure = () => {
      const tab = el.querySelector<HTMLElement>(selector);
      setRect(tab ? { left: tab.offsetLeft, width: tab.offsetWidth } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [container, selector, key]);
  return rect;
}

/** Underlined tabs with arrow-key movement (WAI-ARIA tabs, automatic activation). */
export function Tabs<T extends string>({
  label,
  items,
  value,
  onChange,
  size = "md",
  className = "",
}: {
  /** Accessible name of the tab list. */
  label: string;
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  /** "sm" for the blotter header, "md" for forms. */
  size?: "sm" | "md";
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rect = useSelectedRect(ref, '[role="tab"][aria-selected="true"]', `${value}|${items.length}`);
  // The underline moves only after the first measurement, so it doesn't slide in from the left.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (rect && !ready) requestAnimationFrame(() => setReady(true));
  }, [rect, ready]);

  const onKeyDown = (e: KeyboardEvent) => {
    const index = items.findIndex((t) => t.id === value);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (index + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next === null) return;
    e.preventDefault();
    onChange(items[next].id);
    ref.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  const inset = size === "sm" ? 8 : 0;

  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={`relative flex items-stretch ${className}`}>
      {items.map((t) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={`relative flex shrink-0 items-center whitespace-nowrap transition-colors duration-200 ${
              size === "sm" ? "px-2.5 text-body" : "px-0.5 pb-2 text-control [&:not(:first-child)]:ml-4"
            } ${selected ? "font-medium text-ex-text" : "text-ex-muted hover:text-ex-text"}`}
          >
            {t.label}
            {typeof t.count === "number" && t.count > 0 && (
              <span className="ml-1.5 rounded bg-ex-panel-2 px-1.5 font-mono text-micro text-ex-text">{t.count}</span>
            )}
          </button>
        );
      })}
      {rect && rect.width > inset * 2 && (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left rounded-full bg-ex-accent shadow-[0_0_10px_rgba(41,151,255,0.6)] mono:shadow-none"
          style={{
            transform: `translateX(${rect.left + inset}px) scaleX(${rect.width - inset * 2})`,
            transition: ready ? "transform 420ms var(--ease-spring-soft)" : "none",
          }}
        />
      )}
    </div>
  );
}
