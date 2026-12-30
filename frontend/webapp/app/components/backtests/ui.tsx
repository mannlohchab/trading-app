// Shared pieces of the replay history pages: the glass card and pills, phase badge, filter pill
// with its panel, pager and empty state.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ReplayPhase } from "../../lib/backtests/stats";
import { useDismiss } from "../ui/dismiss";
import { Caret } from "../ui/Icon";

export const card = "lg lg-rim relative rounded-2xl";
export const field = "w-full rounded-xl border border-ex-border bg-ex-panel-2 px-3 py-2 text-body text-ex-text outline-none focus:border-ex-accent";
export const primary = "press inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-ex-accent px-4 text-body font-medium text-ex-on-accent hover:bg-ex-accent-hover disabled:opacity-50";
export const glassButton = "press lg lg-hover lg-rim relative inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-body text-ex-text disabled:pointer-events-none disabled:opacity-50";
export const roundButton = "press lg lg-hover relative inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ex-muted hover:text-ex-text disabled:opacity-50";

export const PHASE: Record<ReplayPhase, { label: string; dot: string; action: string }> = {
  ready: { label: "Not started", dot: "bg-ex-muted", action: "Start" },
  running: { label: "In progress", dot: "bg-ex-star", action: "Continue" },
  finished: { label: "Finished", dot: "bg-ex-up", action: "Replay" },
};

export const toneOf = (v: number | null | undefined) => (!v ? "text-ex-muted" : v > 0 ? "text-ex-up" : "text-ex-down");

export const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });

export function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-control font-semibold text-ex-text">{children}</h2>;
}

export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "up" | "down" | "accent" }) {
  const tones = { muted: "bg-fg/[0.08] text-ex-text", up: "bg-ex-up-dim text-ex-up", down: "bg-ex-down-dim text-ex-down", accent: "bg-ex-accent/15 text-ex-accent-soft" };
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-label font-medium ${tones[tone]}`}>{children}</span>;
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <p role="alert" className="text-body text-ex-down">
      {message}{" "}
      {onRetry && (
        <button type="button" onClick={onRetry} className="underline">
          Retry
        </button>
      )}
    </p>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={`${card} px-6 py-14 text-center`}>
      <p className="text-[18px] font-semibold text-ex-text">{title}</p>
      {children && <div className="mx-auto mt-2 max-w-md text-body text-ex-muted">{children}</div>}
    </div>
  );
}

/** A pill that opens a glass panel; Escape and a click outside close it. */
export function FilterPill({ label, count, align = "left", width = "w-56", children }: { label: ReactNode; count?: number; align?: "left" | "right"; width?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false), [panel, trigger]);
  // A panel near the edge of a narrow screen is nudged back inside it.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const { offsetWidth: w } = el;
    const box = el.parentElement!.getBoundingClientRect();
    const left = align === "right" ? box.right - w : box.left;
    // Inside the scrolling page, not just the window: the app's side bar would cover it.
    const page = el.parentElement!.parentElement!.closest(".overflow-y-auto")?.getBoundingClientRect();
    const min = (page?.left ?? 0) + 8;
    const max = (page?.right ?? window.innerWidth) - 8;
    el.style.marginLeft = `${Math.max(min - left, Math.min(0, max - (left + w)))}px`;
    el.style.marginRight = align === "right" ? `${-parseFloat(el.style.marginLeft)}px` : "";
  }, [open, align]);
  return (
    <div className="relative">
      <button ref={trigger} type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={glassButton}>
        {label}
        {!!count && <span className="rounded-full bg-fg/[0.12] px-1.5 text-micro">{count}</span>}
        <Caret />
      </button>
      {open && (
        <div ref={panel} style={{ "--origin": `top ${align}` } as React.CSSProperties} className={`pop-in lg lg--strong lg-blur lg-rim absolute top-full z-(--z-menu) mt-1.5 max-h-80 overflow-y-auto rounded-xl p-2 ${align === "right" ? "right-0" : "left-0"} ${width}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** Checkbox list for a filter panel. */
export function Checks({ options, value, onChange, empty = "Nothing to choose yet." }: { options: { id: string; label: string }[]; value: string[]; onChange: (next: string[]) => void; empty?: string }) {
  if (!options.length) return <p className="px-2 py-1.5 text-label text-ex-muted">{empty}</p>;
  return (
    <>
      {options.map((o) => (
        <label key={o.id} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-body text-ex-text hover:bg-ex-hover">
          <input type="checkbox" checked={value.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id))} className="size-3.5 accent-[var(--color-ex-accent)]" />
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
        </label>
      ))}
    </>
  );
}

export function Pager({ page, pages, size, sizes = [10, 25, 50, 100], onPage, onSize }: { page: number; pages: number; size: number; sizes?: number[]; onPage: (p: number) => void; onSize: (s: number) => void }) {
  const first = Math.max(1, Math.min(page - 2, pages - 4));
  const numbers = Array.from({ length: Math.min(5, pages) }, (_, i) => first + i);
  const step = "size-8 rounded-full text-body text-ex-muted hover:bg-ex-hover hover:text-ex-text disabled:opacity-30 disabled:hover:bg-transparent";
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-1.5 py-3">
      <button type="button" aria-label="First page" disabled={page <= 1} onClick={() => onPage(1)} className={step}>«</button>
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} className={step}>‹</button>
      {numbers.map((n) => (
        <button key={n} type="button" aria-current={n === page ? "page" : undefined} onClick={() => onPage(n)} className={n === page ? "lg relative size-8 rounded-full text-body font-medium text-ex-text" : step}>
          {n}
        </button>
      ))}
      <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)} className={step}>›</button>
      <button type="button" aria-label="Last page" disabled={page >= pages} onClick={() => onPage(pages)} className={step}>»</button>
      <select aria-label="Rows per page" value={size} onChange={(e) => onSize(Number(e.target.value))} className="ml-2 h-8 rounded-full border border-ex-border bg-ex-panel px-2.5 text-body text-ex-text">
        {sizes.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
    </nav>
  );
}

const PATHS = {
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />,
  trash: <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 10.5v5M13.5 10.5v5" />,
  edit: <path d="M5 19h3.5L19 8.500 15.500 5 5 15.500zM13.500 7l3.500 3.500" />,
  chart: <path d="M6 20v-7M12 20V4M18 20v-11" />,
  copy: <path d="M9 9h10v11H9zM15 9V4H5v11h4" />,
  search: <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.500 4.500" />,
  down: <path d="m6 9 6 6 6-6" />,
  up: <path d="m6 15 6-6 6 6" />,
  journal: <path d="M6 4h12v16H6zM9 4v16M12 9h3" />,
  download: <path d="M12 4v11m0 0 4-4m-4 4-4-4M5 20h14" />,
  refresh: <path d="M19 12a7 7 0 1 1-2.100-5M19 4v4h-4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  trophy: <path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.500 20h7" />,
  flask: <path d="M10 4h4M11 4v5l-5.500 9a1.500 1.500 0 0 0 1.300 2h10.400a1.500 1.500 0 0 0 1.300-2L13 9V4M8 15h8" />,
} as const;

export function Glyph({ name, size = 15 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}
