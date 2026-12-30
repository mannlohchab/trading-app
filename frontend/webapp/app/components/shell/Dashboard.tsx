// Pieces of an account dashboard, shared by the prop firm challenge and a backtest session.
import type { ReactNode } from "react";
import { Panel } from "./Page";

export function Bar({ label, share, color, size = "h-2" }: { label: string; share: number; color: string; size?: string }) {
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} className={`mt-2 ${size} overflow-hidden rounded-full bg-fg/[0.08]`}>
      <div className={`h-full rounded-full ${color}`} style={{ width: `${share * 100}%` }} />
    </div>
  );
}

/** A figure now, as a bar against the highest it has been. */
export function Level({ label, value, highest, money }: { label: string; value: number | null; highest: number | undefined; money: (n: number | null) => string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-label text-ex-muted">{label}</span>
        <span className="font-mono text-[22px] font-semibold tracking-tight text-ex-text">{money(value)}</span>
      </div>
      <Bar label={`${label} against its highest`} share={value != null && highest ? Math.max(0, value / highest) : 0} color="bg-ex-accent" />
      {highest !== undefined && <p className="mt-1 text-right text-micro text-ex-muted">Highest <span className="font-mono text-ex-text">{money(highest)}</span></p>}
    </div>
  );
}

/** One headline figure in its own card; with `share` and `bar`, a progress bar under it. */
export function Objective({ title, badge, label, value, tone = "text-ex-text", share, used, bar }: {
  title: string; badge?: ReactNode; label: string; value: string; tone?: string; share?: number; used?: string; bar?: string;
}) {
  return (
    <Panel className="h-full">
      <div className="pt-2">
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
          <h4 className="text-control font-semibold text-ex-text">{title}</h4>
          {badge}
        </div>
        <p className="mt-3">
          <span className="block text-label text-ex-muted">{label}</span>
          <span className={`block font-mono text-[22px] font-semibold leading-tight tracking-tight ${tone}`}>{value}</span>
        </p>
        {share !== undefined && bar && <Bar label={title} share={share} color={bar} size="h-3" />}
        <p className="mt-1 min-h-5 text-label text-ex-muted">{used}</p>
      </div>
    </Panel>
  );
}

/** Four figures in boxes with what each means, then the plain ones in a list. */
export function Figures({ main, more }: { main: [term: string, detail: string, hint: string][]; more: [term: string, detail: string][] }) {
  return (
    <>
      <dl className="grid grid-cols-2 gap-3">
        {main.map(([term, detail, hint]) => (
          <div key={term} className="rounded-xl border border-fg/[0.07] px-3 py-2">
            <dt className="text-label text-ex-muted">{term}</dt>
            <dd className="font-mono text-[20px] font-semibold text-ex-text">{detail}</dd>
            <dd className="text-micro text-ex-muted">{hint}</dd>
          </div>
        ))}
      </dl>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-label">
        {more.map(([term, detail]) => (
          <div key={term} className="flex justify-between gap-2">
            <dt className="text-ex-muted">{term}</dt>
            <dd className="whitespace-nowrap font-mono text-ex-text">{detail}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
