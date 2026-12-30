// The Mono composer's mode picker: a button showing the current mode, opening a list with a picture,
// a line about each mode and today's usage.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { AiMode, ModeUsage } from "../../lib/api/ai";

const ART: Record<AiMode, { from: string; mid: string; to: string }> = {
  fast: { from: "#ffd45c", mid: "#ff7a45", to: "#e0367c" },
  normal: { from: "#5fd4ff", mid: "#5b6bff", to: "#b44cf0" },
  lite: { from: "#d8ee6a", mid: "#47bd6b", to: "#0f8a8a" },
};

/** A small picture per mode: a bolt on its way, a pair of sparks, a leaf. */
function ModeArt({ mode, className }: { mode: AiMode; className: string }) {
  const id = useId();
  const { from, mid, to } = ART[mode];
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={`shrink-0 ${className}`}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset=".55" stopColor={mid} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="16" fill={`url(#${id})`} />
      <ellipse cx="12" cy="8" rx="9" ry="5" fill="#fff" opacity=".22" />
      {mode === "fast" && (
        <>
          <path d="M19.5 5 10 18h6l-2.5 9L23 14h-6Z" fill="#fff" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M5 13h5M4 17h4M7 21h3" stroke="#fff" strokeOpacity=".75" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {mode === "normal" && (
        <path
          fill="#fff"
          d="M14 7c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9ZM23.5 5c.4 2.6 1.4 3.6 4 4-2.6.4-3.6 1.4-4 4-.4-2.6-1.4-3.6-4-4 2.6-.4 3.6-1.4 4-4Z"
        />
      )}
      {mode === "lite" && (
        <>
          <path d="M25 6c.6 11-4 18.5-12 18.5-3.4 0-5.6-2.4-5.6-5.6C7.4 11 15 6.6 25 6Z" fill="#fff" />
          <path d="M7 27c3-7 7-11.5 13-15" fill="none" stroke={to} strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

const WIDTH = 288;
/** Roughly the panel's height, to decide whether it opens below the button or above it. */
const HEIGHT = 300;

export function ModeMenu({
  modes,
  current,
  labels,
  hints,
  meter,
  onPick,
}: {
  modes: ModeUsage[];
  current: ModeUsage;
  labels: Record<AiMode, string>;
  hints: Record<AiMode, string>;
  /** Today's usage of a mode as short text. */
  meter: (m: ModeUsage) => string;
  onPick: (mode: AiMode) => void;
}) {
  // On the page itself, because the composer box clips whatever would leave it.
  const [at, setAt] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = at !== null;

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    const close = () => setAt(null);
    const away = (e: PointerEvent) => !button.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && close();
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      button.current?.focus();
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = () => {
    const box = button.current!.getBoundingClientRect();
    const right = Math.max(8, Math.min(window.innerWidth - box.right, window.innerWidth - WIDTH - 8));
    const below = window.innerHeight - box.bottom > HEIGHT + 8;
    setAt(open ? null : below ? { right, top: box.bottom + 6 } : { right, bottom: window.innerHeight - box.top + 6 });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") return setAt(null);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const rows = [...(panel.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    rows[(rows.indexOf(document.activeElement as HTMLElement) + step + rows.length) % rows.length]?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`AI mode: ${labels[current.id]}`}
        onClick={toggle}
        className="press flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-label font-medium text-ex-text-2 hover:bg-fg/[0.06] hover:text-ex-text"
      >
        <ModeArt mode={current.id} className="size-4" />
        {labels[current.id]}
        <svg viewBox="0 0 16 16" className="size-3 text-ex-muted" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {at && createPortal(
        <div
          ref={panel}
          role="dialog"
          aria-label="AI mode"
          onKeyDown={onKeyDown}
          style={{ ...at, width: WIDTH }}
          className="mono-ui pop-in fixed z-[80] overflow-hidden rounded-xl border border-ex-border bg-ex-panel-2 shadow-[0_16px_40px_-16px_rgba(0,0,0,0.5)]"
        >
          <div className="border-b border-ex-border px-4 py-3">
            <p className="text-label font-semibold text-ex-text">Mode</p>
            <p className="mt-1 text-label text-ex-muted">Pick how the assistant answers. Each mode has its own daily limit.</p>
          </div>
          <div role="radiogroup" aria-label="AI mode" className="p-1.5">
            {modes.map((m) => {
              const on = m.id === current.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    onPick(m.id);
                    setAt(null);
                    button.current?.focus();
                  }}
                  className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-fg/[0.06] focus-visible:bg-fg/[0.06]"
                >
                  <span className={`grid size-4 shrink-0 place-items-center rounded-full border ${on ? "border-ex-text bg-ex-text text-ex-bg" : "border-ex-muted/60"}`}>
                    {on && (
                      <svg viewBox="0 0 16 16" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="m3.5 8.5 3 3 6-7" />
                      </svg>
                    )}
                  </span>
                  <ModeArt mode={m.id} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-label font-medium text-ex-text">{labels[m.id]}</span>
                    <span className={`block text-label ${m.allowed ? "text-ex-muted" : "text-ex-down"}`}>{m.allowed ? hints[m.id] : "Daily limit reached"}</span>
                  </span>
                  {m.limit !== null && <span className="shrink-0 text-tiny tabular-nums text-ex-muted">{meter(m)}</span>}
                </button>
              );
            })}
          </div>
          <p className="border-t border-ex-border px-4 py-2.5 text-label text-ex-muted">Limits reset at 00:00 UTC.</p>
        </div>,
        document.body,
      )}
    </>
  );
}
