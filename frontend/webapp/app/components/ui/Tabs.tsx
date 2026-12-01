import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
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

  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={onKeyDown} className={`flex items-stretch ${className}`}>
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
            className={`relative flex shrink-0 items-center whitespace-nowrap ${
              size === "sm" ? "px-2.5 text-body" : "px-0.5 pb-2 text-control [&:not(:first-child)]:ml-4"
            } ${
              selected
                ? "font-medium text-ex-text after:absolute after:bottom-0 after:h-0.5 after:bg-ex-accent " +
                  (size === "sm" ? "after:inset-x-2" : "after:inset-x-0")
                : "text-ex-muted hover:text-ex-text"
            }`}
          >
            {t.label}
            {typeof t.count === "number" && t.count > 0 && (
              <span className="ml-1.5 rounded bg-ex-panel-2 px-1.5 font-mono text-micro text-ex-text">{t.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
