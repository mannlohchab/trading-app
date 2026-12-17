// Dropdown menus and flyouts. The surface positions itself against its `relative` parent; pair it
// with useDismiss (dismiss.ts) for Escape and click-outside. Arrow keys move between items.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

const ITEM_SELECTOR = '[role^="menuitem"]:not([disabled])';

const ALIGN = {
  /** Below the trigger, left edges aligned. */
  "bottom-start": "left-0 top-full mt-1",
  /** Below the trigger, right edges aligned. */
  "bottom-end": "right-0 top-full mt-1",
  /** To the right of the trigger (rail flyouts). */
  "right-start": "left-full top-0 ml-1.5",
  /** Above the trigger, left edges aligned (footer). */
  "top-start": "bottom-full left-0 mb-1",
  /** To the left of the trigger, bottom edges aligned (the chart's right rail). */
  "left-end": "right-full bottom-0 mr-1.5",
} as const;

/** The corner the menu grows from (its anchor), and which way it drifts in from. */
const ORIGIN: Record<keyof typeof ALIGN, React.CSSProperties> = {
  "bottom-start": { "--origin": "top left", "--pop-y": "-4px" } as React.CSSProperties,
  "bottom-end": { "--origin": "top right", "--pop-y": "-4px" } as React.CSSProperties,
  "right-start": { "--origin": "top left", "--pop-y": "0px" } as React.CSSProperties,
  "top-start": { "--origin": "bottom left", "--pop-y": "4px" } as React.CSSProperties,
  "left-end": { "--origin": "bottom right", "--pop-y": "0px" } as React.CSSProperties,
};

export function Menu({
  label,
  align = "bottom-start",
  className = "w-56",
  children,
}: {
  /** Accessible name of the menu. */
  label: string;
  align?: keyof typeof ALIGN;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Focus the checked item (or the first) so the keyboard can carry on from the trigger.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const target =
      el.querySelector<HTMLElement>(`${ITEM_SELECTOR}[aria-checked="true"]`) ?? el.querySelector<HTMLElement>(ITEM_SELECTOR);
    target?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (index + 1) % items.length;
    else if (e.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next === null) return;
    e.preventDefault();
    items[next].focus();
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={ORIGIN[align]}
      className={`pop-in absolute z-(--z-menu) max-h-[70vh] overflow-y-auto lg lg--strong lg-blur lg-rim rounded-[12px] p-1 ${ALIGN[align]} ${className}`}
    >
      {children}
    </div>
  );
}

export function MenuTitle({ children }: { children: ReactNode }) {
  return (
    <div role="presentation" className="px-3 pb-1 pt-1.5 text-micro font-semibold uppercase tracking-wide text-ex-muted">
      {children}
    </div>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="-mx-1 my-1 h-px bg-fg/[0.07]" />;
}

/**
 * One row. With `checked` it is a checkbox item (✓ when on); `icon` replaces the check column.
 * `hint` sits on the right (parameters, shortcut).
 */
export function MenuItem({
  label,
  hint,
  checked,
  icon,
  tone = "default",
  disabled,
  onSelect,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked?: boolean;
  icon?: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
  onSelect: () => void;
}) {
  const checkable = checked !== undefined;
  return (
    <button
      type="button"
      role={checkable ? "menuitemcheckbox" : "menuitem"}
      aria-checked={checkable ? checked : undefined}
      disabled={disabled}
      tabIndex={-1}
      onClick={onSelect}
      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-body outline-none transition-colors duration-100 focus-visible:bg-ex-hover disabled:opacity-40 ${
        checked
          ? "bg-ex-hover text-ex-text"
          : tone === "danger"
            ? "text-ex-down hover:bg-ex-hover"
            : "text-ex-text hover:bg-ex-hover"
      }`}
    >
      {icon ?? (checkable && <span className="w-3 shrink-0 text-ex-accent">{checked ? "✓" : ""}</span>)}
      <span className="flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 font-mono text-micro text-ex-muted">{hint}</span>}
    </button>
  );
}
