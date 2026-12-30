// Frame for the data pages (Market, Portfolio, News, Calendar, Community): calm graphite with a
// faint aurora only behind the header, a large title, and Apple-style grouped cards.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Aurora } from "../ui/Aurora";
import { useSelectedRect } from "../ui/Tabs";

export function Page({
  title,
  subtitle,
  actions,
  children,
  width = "max-w-[1240px]",
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  width?: string;
}) {
  return (
    <div className="relative h-full overflow-y-auto">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[300px]">
        <Aurora intensity="soft" />
      </div>
      <div className={`relative z-10 mx-auto ${width} px-8 pb-28 pt-9 max-md:px-4`}>
        <header className="relative z-20 mb-7 flex flex-wrap items-end gap-4">
          <div className="min-w-0">
            <h1 className="reveal text-shine font-display text-title font-semibold tracking-[-0.018em]">{title}</h1>
            {subtitle && (
              <p className="reveal mt-1 text-body text-ex-muted" style={{ "--i": 1 } as React.CSSProperties}>
                {subtitle}
              </p>
            )}
          </div>
          {actions && (
            <div className="reveal ml-auto flex flex-wrap items-center justify-end gap-2" style={{ "--i": 2 } as React.CSSProperties}>
              {actions}
            </div>
          )}
        </header>
        <div className="stagger" style={{ "--reveal-delay": "110ms" } as React.CSSProperties}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** The same frame without the standard header, for pages that draw their own (breadcrumbs, badges). */
export function Frame({ children, width = "max-w-[1240px]" }: { children: ReactNode; width?: string }) {
  return (
    <div className="relative h-full overflow-y-auto">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[300px]">
        <Aurora intensity="soft" />
      </div>
      <div className={`relative z-10 mx-auto ${width} px-8 pb-28 pt-9 max-md:px-4`}>{children}</div>
    </div>
  );
}

/** A grouped card. */
export function Panel({
  title,
  action,
  children,
  className = "",
  padded = true,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={`surface spotlight spotlight--edge rounded-2xl ${className}`}>
      {(title || action) && (
        <header className="flex min-h-12 items-center gap-3 px-5 pt-3">
          {title && <h2 className="text-control font-semibold text-ex-text">{title}</h2>}
          {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={padded ? "p-5 pt-3" : ""}>{children}</div>
    </section>
  );
}

/** A big number with a caption (balance, P&L, counts). */
export function Stat({ label, value, tone, hint }: { label: ReactNode; value: ReactNode; tone?: "up" | "down"; hint?: ReactNode }) {
  return (
    <div className="surface spotlight rounded-2xl px-5 py-4">
      <div className="text-label text-ex-muted">{label}</div>
      <div className={`mt-1 font-mono text-[22px] font-semibold tracking-tight ${tone === "up" ? "text-ex-up" : tone === "down" ? "text-ex-down" : "text-ex-text"}`}>
        {value}
      </div>
      {hint && <div className="mt-0.5 text-micro text-ex-muted">{hint}</div>}
    </div>
  );
}

/** Pill-style segmented control (Apple's segmented picker) with a thumb that slides between options. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (id: T) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rect = useSelectedRect(ref, '[role="tab"][aria-selected="true"]', `${value}|${options.length}`);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (rect && !ready) requestAnimationFrame(() => setReady(true));
  }, [rect, ready]);

  return (
    <div ref={ref} role="tablist" aria-label={label} className="relative inline-flex rounded-[10px] bg-fg/[0.06] p-0.5 shadow-[inset_0_1px_2px_color-mix(in_srgb,var(--color-ex-shade)_35%,transparent)]">
      {rect && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0.5 left-0 rounded-lg bg-ex-raised shadow-[0_1px_3px_color-mix(in_srgb,var(--color-ex-shade)_45%,transparent),inset_0_1px_0_rgba(255,255,255,0.08)]"
          style={{
            width: rect.width,
            transform: `translateX(${rect.left}px)`,
            transition: ready ? "transform 460ms var(--ease-spring-soft), width 460ms var(--ease-spring-soft)" : "none",
          }}
        />
      )}
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="tab"
          aria-selected={value === o.id}
          onClick={() => onChange(o.id)}
          className={`press relative rounded-lg px-3 py-1 text-label font-medium ${
            value === o.id ? "text-ex-text" : "text-ex-muted hover:text-ex-text"
          } ${rect ? "" : value === o.id ? "bg-ex-raised" : ""}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="reveal-fade py-10 text-center text-body text-ex-muted">{children}</p>;
}
