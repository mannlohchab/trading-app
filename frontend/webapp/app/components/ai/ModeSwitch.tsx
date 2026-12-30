// The composer's mode switch (Fast, Normal, Lite) and the small circle showing how much of today's
// allowance the current mode has used.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AiMode, ModeUsage } from "../../lib/api/ai";
import { pickAiMode, refreshAiUsage, useAiMode } from "../../lib/ai-mode";
import { useStyle } from "../../lib/theme";
import { ModeMenu } from "./ModeMenu";

const LABEL: Record<AiMode, string> = { fast: "Fast", normal: "Normal", lite: "Lite" };
const HINT: Record<AiMode, string> = { fast: "Quickest answers", normal: "The standard model", lite: "Free model, no daily limit" };

/** 800,000 → "800K", 3,000,000 → "3M". */
const tokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
const share = (m: ModeUsage) => (m.limit ? Math.min(1, m.used / m.limit) : 0);
const percent = (m: ModeUsage) => (m.limit && m.used > 0 ? Math.max(1, Math.round(share(m) * 100)) : 0);
const tone = (m: ModeUsage) => (!m.allowed ? "var(--color-ex-down)" : share(m) >= 0.8 ? "#ffc46b" : "var(--color-aurora-teal)");
const summary = (m: ModeUsage) => (m.limit === null ? "Unlimited" : `${tokens(m.used)} of ${tokens(m.limit)} tokens used (${percent(m)}%)`);

const RADIUS = 7;
const AROUND = 2 * Math.PI * RADIUS;

export function ModeSwitch({ busy, ring = true }: { busy: boolean; /** The usage circle. */ ring?: boolean }) {
  const { picked, usage } = useAiMode();
  const mono = useStyle() === "mono";
  // Where the usage panel goes while open: above the circle, on the page itself, because the
  // composer box clips whatever would leave it.
  const [at, setAt] = useState<{ right: number; bottom: number } | null>(null);
  const open = at !== null;
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // On arrival, and again after each reply.
  useEffect(() => {
    if (!busy) refreshAiUsage();
  }, [busy]);

  useEffect(() => {
    if (!open) return;
    refreshAiUsage();
    const close = () => setAt(null);
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node) && close();
    const escape = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const modes = usage?.modes ?? [];
  const current = modes.find((m) => m.id === picked) ?? modes.find((m) => m.id === usage?.defaultMode);
  if (!current) return null;
  const label = `${LABEL[current.id]}: ${summary(current)}`;

  return (
    <div ref={root} className="flex shrink-0 items-center gap-1">
      {ring && (
        <button
          type="button"
          title={label}
          aria-label={`AI usage today. ${label}`}
          aria-expanded={open}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            // Kept on screen when the circle sits near the left edge.
            setAt(open ? null : { right: Math.max(8, Math.min(window.innerWidth - box.right - 96, window.innerWidth - 272)), bottom: window.innerHeight - box.top + 8 });
          }}
          className="press grid size-8 shrink-0 place-items-center rounded-full text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text"
        >
          <svg viewBox="0 0 20 20" className="size-5" fill="none" aria-hidden>
            <circle cx="10" cy="10" r={RADIUS} stroke="currentColor" strokeOpacity=".28" strokeWidth="2.5" />
            {current.limit === null ? (
              <circle cx="10" cy="10" r="2" fill="var(--color-aurora-teal)" />
            ) : (
              <circle
                cx="10"
                cy="10"
                r={RADIUS}
                stroke={tone(current)}
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={`${(percent(current) / 100) * AROUND} ${AROUND}`}
                opacity={current.used > 0 ? 1 : 0}
                transform="rotate(-90 10 10)"
              />
            )}
          </svg>
        </button>
      )}
      {modes.length > 1 && mono && (
        <ModeMenu modes={modes} current={current} labels={LABEL} hints={HINT} meter={(m) => (m.limit === null ? "Unlimited" : `${tokens(m.used)} / ${tokens(m.limit)}`)} onPick={pickAiMode} />
      )}
      {modes.length > 1 && !mono && (
        <div role="radiogroup" aria-label="AI mode" className="flex items-center rounded-full bg-fg/[0.05] p-0.5">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={m.id === current.id}
              title={`${HINT[m.id]}. ${summary(m)}`}
              onClick={() => pickAiMode(m.id)}
              className={`press h-7 rounded-full px-2 text-label font-medium ${
                m.id === current.id ? "bg-fg/[0.12] text-ex-text" : "text-ex-muted hover:text-ex-text"
              } ${m.allowed ? "" : "line-through decoration-ex-down"}`}
            >
              {LABEL[m.id]}
            </button>
          ))}
        </div>
      )}
      {at && createPortal(
        <div ref={panel} role="dialog" aria-label="AI usage today" style={at} className="pop-in fixed z-[80] w-64 rounded-xl bg-ex-panel-2 p-3 shadow-[inset_0_0_0_1px_var(--color-ex-line),0_10px_30px_-10px_rgba(0,0,0,0.5)]">
          <ul className="space-y-1.5">
            {modes.map((m) => (
              <li key={m.id} className="flex items-center gap-2 text-label">
                <span className="w-12 shrink-0 font-medium text-ex-text">{LABEL[m.id]}</span>
                <span className="h-1 min-w-6 flex-1 overflow-hidden rounded-full bg-fg/[0.08]">
                  <span className="block h-full rounded-full" style={{ width: `${percent(m)}%`, background: tone(m) }} />
                </span>
                <span className="shrink-0 tabular-nums text-ex-muted">{m.limit === null ? "Unlimited" : `${tokens(m.used)} / ${tokens(m.limit)}`}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-label text-ex-muted">Daily limits reset at 00:00 UTC.</p>
        </div>,
        document.body,
      )}
    </div>
  );
}
