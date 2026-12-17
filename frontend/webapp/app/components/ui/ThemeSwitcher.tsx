// Light / System / Dark picker: a glass segmented control whose thumb slides to the choice. Picking
// one spreads the new theme from the click (lib/theme.ts). Works inside a Menu (menuitemradio rows,
// so the menu's arrow keys reach it) or on its own.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { setPreference, useThemePreference, type ThemePreference } from "../../lib/theme";
import { useSelectedRect } from "./Tabs";

const glyph = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="size-[15px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

const OPTIONS: { id: ThemePreference; label: string; icon: ReactNode }[] = [
  {
    id: "light",
    label: "Light",
    icon: glyph(
      <>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
      </>,
    ),
  },
  {
    id: "system",
    label: "Auto",
    icon: glyph(
      <>
        <rect x="3" y="4.5" width="18" height="12" rx="2" />
        <path d="M9 20h6M12 16.5V20" />
      </>,
    ),
  },
  {
    id: "dark",
    label: "Dark",
    icon: glyph(<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />),
  },
];

export function ThemeSwitcher({ inMenu = false, className = "" }: { inMenu?: boolean; className?: string }) {
  const pref = useThemePreference();
  const ref = useRef<HTMLDivElement>(null);
  const rect = useSelectedRect(ref, '[aria-checked="true"]', pref);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (rect && !ready) requestAnimationFrame(() => setReady(true));
  }, [rect, ready]);

  return (
    <div
      ref={ref}
      role={inMenu ? "group" : "radiogroup"}
      aria-label="Appearance"
      className={`relative grid grid-cols-3 rounded-[11px] bg-fg/[0.06] p-[3px] shadow-[inset_0_1px_2px_color-mix(in_srgb,var(--color-ex-shade)_30%,transparent)] ${className}`}
    >
      {rect && (
        <span
          aria-hidden
          className="lg pointer-events-none absolute inset-y-[3px] left-0 rounded-[8px]"
          style={
            {
              width: rect.width,
              transform: `translateX(${rect.left}px)`,
              transition: ready ? "transform 520ms var(--ease-spring-soft), width 520ms var(--ease-spring-soft)" : "none",
              "--lg-tint": "var(--color-ex-raised)",
            } as CSSProperties
          }
        />
      )}
      {OPTIONS.map((o) => {
        const selected = pref === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role={inMenu ? "menuitemradio" : "radio"}
            aria-checked={selected}
            tabIndex={inMenu ? -1 : selected ? 0 : -1}
            title={o.id === "system" ? "Match your device" : `${o.label} appearance`}
            onClick={(e) => {
              // Keyboard activation has no pointer position: spread from the button's centre.
              const r = e.currentTarget.getBoundingClientRect();
              const x = e.clientX || r.left + r.width / 2;
              const y = e.clientY || r.top + r.height / 2;
              setPreference(o.id, { x, y });
            }}
            className={`press icon-nudge relative z-10 flex h-8 items-center justify-center gap-1.5 rounded-[8px] text-label font-medium outline-none focus-visible:ring-2 focus-visible:ring-ex-accent-soft ${
              selected ? "text-ex-text" : "text-ex-muted hover:text-ex-text"
            }`}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
