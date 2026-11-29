// Cards under an assistant reply. Their numbers come from the backend's tool results, so they show
// real observed values; the buttons act on the terminal (open a pair, draw levels on the chart).
import { useState } from "react";
import type { AiBlock, AnalysisData, ChartData, TickerData } from "../../lib/api/ai";
import { formatCompact, formatPct, formatPrice } from "../../lib/format";
import { Markdown } from "./Markdown";

export interface BlockActions {
  /** Shows a pair (and optionally a timeframe) on the chart. */
  openPair: (symbol: string, timeframe?: string) => void;
  /** Draws support/resistance lines on the pair's chart. */
  drawLevels: (symbol: string, levels: { price: number; kind: "support" | "resistance" }[]) => void;
  ask: (prompt: string) => void;
  saveDraft: (draftId: string) => Promise<string | null>;
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN);
const tone = (n: number) => (n > 0 ? "text-ex-up" : n < 0 ? "text-ex-down" : "text-ex-muted");

function Card({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-ex-border bg-ex-panel-2/60 p-3">{children}</div>;
}

function SmallButton({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-md border border-ex-border-strong px-2.5 py-1 text-label font-medium text-ex-text hover:bg-ex-panel-2 disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function TickerCard({ t, actions }: { t: TickerData; actions: BlockActions }) {
  const change = num(t.priceChangePercent);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={() => actions.openPair(t.symbol)} className="font-semibold text-ex-text hover:underline" title="Show on chart">
          {t.symbol}
        </button>
        <span className={`font-mono text-label ${tone(change)}`}>{formatPct(change)}</span>
      </div>
      <div className="mt-1 font-mono text-control text-ex-text">{formatPrice(num(t.lastPrice))}</div>
      {t.highPrice && t.lowPrice && (
        <div className="mt-1 flex gap-3 font-mono text-label text-ex-muted">
          <span>H {formatPrice(num(t.highPrice))}</span>
          <span>L {formatPrice(num(t.lowPrice))}</span>
          {t.quoteVolume && <span>Vol {formatCompact(num(t.quoteVolume))}</span>}
        </div>
      )}
    </Card>
  );
}

function MarketList({ title, rows, actions }: { title: string; rows: TickerData[]; actions: BlockActions }) {
  return (
    <Card>
      <div className="mb-2 text-label font-medium text-ex-muted">{title}</div>
      <div className="space-y-0.5">
        {rows.map((t) => (
          <button
            key={t.symbol}
            type="button"
            onClick={() => actions.openPair(t.symbol)}
            title="Show on chart"
            className="flex w-full items-center justify-between rounded px-1.5 py-1 font-mono text-label hover:bg-ex-panel-2"
          >
            <span className="font-sans font-medium text-ex-text">{t.symbol}</span>
            <span className="flex gap-3">
              <span className="text-ex-text">{formatPrice(num(t.lastPrice))}</span>
              <span className={`w-16 text-right ${tone(num(t.priceChangePercent))}`}>{formatPct(num(t.priceChangePercent))}</span>
            </span>
          </button>
        ))}
      </div>
    </Card>
  );
}

const TREND: Record<AnalysisData["trend"], string> = { UP: "Uptrend", DOWN: "Downtrend", SIDEWAYS: "Sideways", UNKNOWN: "Unclear" };

function AnalysisCard({ a, actions }: { a: AnalysisData; actions: BlockActions }) {
  const stats: [string, string, string?][] = [
    ["Trend", TREND[a.trend], a.trend === "UP" ? "text-ex-up" : a.trend === "DOWN" ? "text-ex-down" : undefined],
    ["RSI 14", a.rsi14 == null ? "—" : `${a.rsi14.toFixed(1)}${a.rsiState && a.rsiState !== "NEUTRAL" ? ` · ${a.rsiState.toLowerCase()}` : ""}`],
    ["MACD hist", a.macd ? formatPrice(a.macd.histogram) : "—", a.macd ? tone(a.macd.histogram) : undefined],
    ["ATR 14", a.atr14Percent == null ? "—" : `${a.atr14Percent.toFixed(2)}%`],
    ["EMA 20", formatPrice(a.ema20)],
    ["SMA 50", formatPrice(a.sma50)],
    ["Support", formatPrice(a.support), "text-ex-up"],
    ["Resistance", formatPrice(a.resistance), "text-ex-down"],
  ];
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <span className="font-semibold text-ex-text">
          {a.symbol} <span className="font-normal text-ex-muted">· {a.timeframe}</span>
        </span>
        <span className={`font-mono text-label ${tone(a.changePercent ?? 0)}`}>{formatPct(a.changePercent)}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {stats.map(([label, value, cls]) => (
          <div key={label} className="flex items-baseline justify-between gap-2">
            <dt className="text-label text-ex-muted">{label}</dt>
            <dd className={`font-mono text-label ${cls ?? "text-ex-text"}`}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        <SmallButton
          onClick={() =>
            actions.drawLevels(a.symbol, [
              { price: a.support, kind: "support" },
              { price: a.resistance, kind: "resistance" },
            ])
          }
        >
          Draw levels on chart
        </SmallButton>
        <SmallButton onClick={() => actions.openPair(a.symbol, a.timeframe)}>Open {a.timeframe} chart</SmallButton>
      </div>
    </Card>
  );
}

const W = 320;
const H = 150;

function MiniChart({ c, actions }: { c: ChartData; actions: BlockActions }) {
  const candles = c.candles;
  if (candles.length < 2) return null;
  const prices = [
    ...candles.flatMap((k) => [k[2], k[3]]),
    ...c.levels.map((l) => l.price),
    ...c.lines.flatMap((l) => l.values.filter((v): v is number => v != null)),
  ];
  const max = Math.max(...prices);
  const min = Math.min(...prices);
  const pad = (max - min) * 0.06 || 1;
  const y = (p: number) => ((max + pad - p) / (max - min + 2 * pad)) * H;
  const step = W / candles.length;
  const x = (i: number) => i * step + step / 2;
  const body = Math.max(1, step * 0.65);
  const lineColors = ["#2962ff", "#ff9800", "#ab47bc"];
  const linePath = (values: (number | null)[]) =>
    values.map((v, i) => (v == null ? "" : `${values[i - 1] == null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)).join("");

  return (
    <Card>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="font-semibold text-ex-text">
          {c.symbol} <span className="font-normal text-ex-muted">· {c.timeframe}</span>
        </span>
        <span className="font-mono text-label">
          <span className="text-ex-text">{formatPrice(c.lastClose, c.pricePrecision)}</span>{" "}
          <span className={tone(c.changePercent)}>{formatPct(c.changePercent)}</span>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[150px] w-full" preserveAspectRatio="none" role="img" aria-label={`${c.symbol} ${c.timeframe} chart`}>
        {c.levels.map((l, i) => (
          <line key={`lv${i}`} x1={0} x2={W} y1={y(l.price)} y2={y(l.price)} stroke={l.kind === "support" ? "#22ab94" : "#f23645"} strokeDasharray="4 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {c.chartType === "line" ? (
          <path d={linePath(candles.map((k) => k[4]))} fill="none" stroke="#d1d4dc" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        ) : (
          candles.map(([, o, h, l, cl], i) => {
            const color = cl >= o ? "#22ab94" : "#f23645";
            return (
              <g key={i}>
                <line x1={x(i)} x2={x(i)} y1={y(h)} y2={y(l)} stroke={color} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                <rect x={x(i) - body / 2} width={body} y={y(Math.max(o, cl))} height={Math.max(0.8, Math.abs(y(o) - y(cl)))} fill={color} />
              </g>
            );
          })
        )}
        {c.lines.map((l, i) => (
          <path key={l.id} d={linePath(l.values)} fill="none" stroke={lineColors[i % lineColors.length]} strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {(c.lines.length > 0 || c.levels.length > 0) && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-micro text-ex-muted">
          {c.lines.map((l, i) => (
            <span key={l.id} className="flex items-center gap-1">
              <span className="h-0.5 w-3 rounded" style={{ background: lineColors[i % lineColors.length] }} />
              {l.label}
            </span>
          ))}
          {c.levels.map((l, i) => (
            <span key={i} className={`font-mono ${l.kind === "support" ? "text-ex-up" : "text-ex-down"}`}>
              {l.kind === "support" ? "S" : "R"} {formatPrice(l.price, c.pricePrecision)}
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {c.levels.length > 0 && (
          <SmallButton onClick={() => actions.drawLevels(c.symbol, c.levels)}>Draw levels on chart</SmallButton>
        )}
        <SmallButton onClick={() => actions.openPair(c.symbol, c.timeframe)}>Open {c.timeframe} chart</SmallButton>
      </div>
    </Card>
  );
}

function DraftCard({ block, actions }: { block: Extract<AiBlock, { type: "strategy_draft" }>; actions: BlockActions }) {
  const [saved, setSaved] = useState(!!block.savedStrategyId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = typeof block.draft.name === "string" ? block.draft.name : "Strategy draft";
  return (
    <Card>
      <div className="mb-1.5 text-label font-medium text-ex-muted">Strategy draft</div>
      <div className="font-semibold text-ex-text">{name}</div>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-label marker:text-ex-muted">
        {block.summary.map((s, i) => <li key={i}>{s}</li>)}
      </ul>
      <div className="mt-3 flex items-center gap-2">
        <SmallButton
          disabled={saved || busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const problem = await actions.saveDraft(block.draftId);
            setBusy(false);
            if (problem) setError(problem);
            else setSaved(true);
          }}
        >
          {saved ? "Saved to your strategies" : busy ? "Saving…" : "Save strategy"}
        </SmallButton>
        {error && <span className="text-label text-ex-down">{error}</span>}
      </div>
    </Card>
  );
}

const METRICS: [string, string, "pct" | "num"][] = [
  ["totalReturnPercent", "Return", "pct"],
  ["maxDrawdownPercent", "Max drawdown", "pct"],
  ["winRatePercent", "Win rate", "pct"],
  ["totalTrades", "Trades", "num"],
  ["profitFactor", "Profit factor", "num"],
];

function BacktestCard({ data }: { data: Extract<AiBlock, { type: "backtest_result" }>["data"] }) {
  const shown = METRICS.filter(([key]) => Number.isFinite(num(data.metrics[key])));
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-label font-medium text-ex-muted">Backtest</span>
        <span className="text-label text-ex-muted">
          {data.market.symbol} · {data.market.timeframe}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5">
        {shown.map(([key, label, kind]) => {
          const v = num(data.metrics[key]);
          return (
            <div key={key} className="flex items-baseline justify-between gap-2">
              <dt className="text-label text-ex-muted">{label}</dt>
              <dd className={`font-mono text-label ${key === "totalReturnPercent" ? tone(v) : "text-ex-text"}`}>
                {key === "totalReturnPercent" ? formatPct(v) : kind === "pct" ? `${v.toFixed(2)}%` : Number.isInteger(v) ? v : v.toFixed(2)}
              </dd>
            </div>
          );
        })}
      </dl>
      {data.warnings.length > 0 && <p className="mt-2 text-micro text-ex-muted">{data.warnings[0]!.message}</p>}
    </Card>
  );
}

/** Screens of the mobile app that the terminal can show: a pair's chart. */
const PAIR_SCREENS = new Set(["market", "instrument"]);

export function AiBlocks({ blocks, actions, skipMarkdown }: { blocks: AiBlock[]; actions: BlockActions; skipMarkdown?: boolean }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          case "markdown":
            return skipMarkdown ? null : <Markdown key={i} text={b.text} />;
          case "ticker":
            return <TickerCard key={i} t={b.data} actions={actions} />;
          case "market_list":
            return <MarketList key={i} title={b.title} rows={b.data} actions={actions} />;
          case "market_analysis":
            return <AnalysisCard key={i} a={b.data} actions={actions} />;
          case "chart":
            return <MiniChart key={i} c={b.data} actions={actions} />;
          case "strategy_draft":
            return <DraftCard key={`${i}-${b.draftId}`} block={b} actions={actions} />;
          case "backtest_result":
            return <BacktestCard key={i} data={b.data} />;
          case "research_run":
            return (
              <Card key={i}>
                <div className="text-label text-ex-muted">{b.data.kind === "paper" ? "Live forward test" : "Research run"}</div>
                <div className="font-semibold text-ex-text">{b.data.title}</div>
                <div className="text-label text-ex-muted">{b.data.message ?? b.data.status.toLowerCase()}</div>
              </Card>
            );
          case "actions": {
            const items = b.items.filter((a) => a.kind === "ask" || (PAIR_SCREENS.has(a.target.screen) && a.target.symbol));
            if (!items.length) return null;
            return (
              <div key={i} className="flex flex-wrap gap-1.5">
                {items.map((a, k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => (a.kind === "ask" ? actions.ask(a.prompt) : actions.openPair(a.target.symbol!, a.target.timeframe))}
                    className="rounded-full border border-ex-border-strong px-3 py-1 text-label text-ex-text hover:border-[#2962ff] hover:bg-[#2962ff]/10"
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            );
          }
          case "disclaimer":
            return (
              <p key={i} className="text-micro text-ex-muted">
                {b.text}
              </p>
            );
          default:
            return null;
        }
      })}
    </>
  );
}
