// Bar chart for the history pages, in plain elements so it follows the theme and resizes itself.
// One series: `value` (may be negative); `minus` adds the losing part of the same category below
// zero. Each bar shows its figures on hover or focus, and a hidden table carries them too.

export interface Bar {
  label: string;
  value: number;
  /** Zero or below: drawn on the other side of the baseline in the loss colour. */
  minus?: number;
  /** Overrides the hover text. */
  detail?: string;
}

/** Round axis steps that cover [lo, hi]. */
export function ticks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo || 1;
  const raw = span / count;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step - 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

export function BarChart({
  data,
  label,
  format = String,
  horizontal = false,
  signed = false,
  height = 210,
  max,
}: {
  data: Bar[];
  /** Accessible name. */
  label: string;
  format?: (v: number) => string;
  horizontal?: boolean;
  /** Colour by sign (profit and loss) instead of the single accent. */
  signed?: boolean;
  height?: number;
  /** Fixes the top of the axis (100 for percentages). */
  max?: number;
}) {
  if (!data.length) return <p className="flex items-center justify-center text-body text-ex-muted" style={{ height }}>No data yet.</p>;
  const lo = Math.min(0, ...data.flatMap((d) => [d.value, d.minus ?? 0]));
  const hi = max ?? Math.max(0, ...data.map((d) => d.value));
  const marks = ticks(lo, hi || 1);
  const from = marks[0]!;
  const to = max ?? marks[marks.length - 1]!;
  const at = (v: number) => ((v - from) / (to - from || 1)) * 100;
  const zero = at(0);
  const colour = (v: number) => (signed || v < 0 ? (v >= 0 ? "var(--color-ex-up)" : "var(--color-ex-down)") : "var(--color-ex-accent-soft)");
  const text = (d: Bar) => d.detail ?? `${d.label}: ${format(d.value)}${d.minus ? ` / ${format(d.minus)}` : ""}`;

  /** The filled part of one category, from the baseline to `v`. */
  const segment = (v: number, key: string) => {
    const a = Math.min(zero, at(v));
    const size = Math.abs(at(v) - zero);
    const round = horizontal ? (v >= 0 ? "rounded-r" : "rounded-l") : v >= 0 ? "rounded-t" : "rounded-b";
    return (
      <span
        key={key}
        className={`absolute ${round}`}
        style={{
          background: `linear-gradient(${horizontal ? "90deg" : "180deg"}, ${colour(v)}, color-mix(in srgb, ${colour(v)} 45%, transparent))`,
          ...(horizontal ? { left: `${a}%`, width: `${size}%`, top: "15%", bottom: "15%" } : { bottom: `${a}%`, height: `${size}%`, left: "18%", right: "18%" }),
        }}
      />
    );
  };
  const tip = "pointer-events-none absolute z-10 hidden whitespace-nowrap rounded-md border border-ex-border bg-ex-panel-2 px-2 py-1 text-micro text-ex-text shadow-lg group-hover:block group-focus-visible:block";
  const table = (
    <table className="sr-only">
      <caption>{label}</caption>
      <tbody>
        {data.map((d) => (
          <tr key={d.label}>
            <th>{d.label}</th>
            <td>{text(d)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  if (horizontal) {
    return (
      <div role="group" aria-label={label}>
        <div className="flex flex-col justify-center gap-1.5 overflow-y-auto" style={{ minHeight: height - 24, maxHeight: height + 60 }}>
          {data.map((d) => (
            <div key={d.label} className="flex items-center gap-3">
              <span className="w-20 shrink-0 truncate text-right text-micro text-ex-muted">{d.label}</span>
              <div tabIndex={0} aria-label={text(d)} className="group relative h-7 flex-1 outline-none">
                <span aria-hidden className="absolute inset-y-0 w-px bg-ex-border-strong" style={{ left: `${zero}%` }} />
                {segment(d.value, "v")}
                {!!d.minus && segment(d.minus, "m")}
                <span className={`${tip} bottom-full left-1/2 -translate-x-1/2`}>{text(d)}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="relative ml-[92px] mt-1 h-4 text-micro text-ex-muted">
          {marks.filter((m) => m <= to).map((m) => (
            <span key={m} className="absolute -translate-x-1/2" style={{ left: `${at(m)}%` }}>{format(m)}</span>
          ))}
        </div>
        {table}
      </div>
    );
  }

  // Label every nth category so long series stay readable.
  const every = Math.ceil(data.length / 12);
  return (
    <div role="group" aria-label={label}>
      <div className="flex gap-2">
        <div className="relative w-14 shrink-0 text-right text-micro text-ex-muted" style={{ height }}>
          {marks.filter((m) => m <= to).map((m) => (
            <span key={m} className="absolute right-0 translate-y-1/2" style={{ bottom: `${at(m)}%` }}>{format(m)}</span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          {marks.filter((m) => m <= to).map((m) => (
            <span key={m} aria-hidden className={`absolute inset-x-0 border-t ${m === 0 ? "border-ex-border-strong" : "border-dashed border-ex-border"}`} style={{ bottom: `${at(m)}%` }} />
          ))}
          <div className="absolute inset-0 flex">
            {data.map((d) => (
              <div key={d.label} tabIndex={0} aria-label={text(d)} className="group relative h-full min-w-0 max-w-24 flex-1 outline-none hover:bg-fg/[0.04] focus-visible:bg-fg/[0.06]">
                {segment(d.value, "v")}
                {!!d.minus && segment(d.minus, "m")}
                <span className={`${tip} left-1/2 top-0 -translate-x-1/2`}>{text(d)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="ml-16 flex text-micro text-ex-muted">
        {data.map((d, i) => (
          <span key={d.label} className="mt-1 min-w-0 max-w-24 flex-1 whitespace-nowrap text-center">{i % every === 0 ? d.label : ""}</span>
        ))}
      </div>
      {table}
    </div>
  );
}
