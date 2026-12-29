// Cards under an assistant reply. Their numbers come from the backend's tool results, so they show
// real observed values; the buttons act on the terminal (open a pair, draw levels on the chart).
import { useState } from "react";
import { replayCommandOf, requestRunReplay } from "../../lib/run-replay";
import { useLocation } from "react-router";
import type { AiBlock, AnalysisData, AppPage, BacktestAnalysisData, ChartCommandData, NavigateData, TerminalCommandData, TickerData } from "../../lib/api/ai";
import { LESSON_KIND_LABEL } from "../../lib/api/ai";
import { CustomizeAiDialog } from "./CustomizeAi";
import { DisclaimerInfo } from "./DisclaimerInfo";
import { formatCompact, formatPct, formatPrice } from "../../lib/format";
import { ChartBlockChart, ChartCommandChart } from "./ChatChart";
import { Markdown } from "./Markdown";
import { Button } from "../ui/Button";

export interface BlockActions {
  /** Shows a pair (and optionally a timeframe) on the chart. */
  openPair: (symbol: string, timeframe?: string) => void;
  /** Draws support/resistance lines on the pair's chart. */
  drawLevels: (symbol: string, levels: { price: number; kind: "support" | "resistance" }[]) => void;
  ask: (prompt: string) => void;
  saveDraft: (draftId: string) => Promise<string | null>;
  /** Applies (again) a chart change the assistant made: indicators, drawings, style. */
  applyChart?: (data: ChartCommandData) => void;
  /** Opens an app page, optionally with a pair on the chart. */
  openPage?: (page: AppPage, symbol?: string) => void;
  /** Opens a saved backtest's full analysis in the Backtest space. */
  openBacktest?: (id: string) => void;
}

const PAGE_LABEL: Record<AppPage, string> = {
  home: "AI home",
  market: "Market",
  chart: "Chart",
  backtest: "Backtest",
  portfolio: "Portfolio",
  news: "News",
  calendar: "Calendar",
  community: "Community",
};

/**
 * The assistant changed the user's chart. Beside the chart (the Chart page's AI panel) a short
 * summary is enough; anywhere else the result is drawn right in the chat with an Open chart
 * button. Erase-only changes have nothing new to draw, so they stay a summary too.
 */
function ChartCommandBlock({ data, actions }: { data: ChartCommandData; actions: BlockActions }) {
  const { pathname } = useLocation();
  const drawsSomething = !!(data.drawings?.length || data.indicators?.add?.length || !(data.removeDrawings || data.indicators?.remove?.length));
  if (pathname.startsWith("/chart") || !drawsSomething) return <ChartCommandCard data={data} actions={actions} />;
  return <ChartCommandChart data={data} actions={actions} />;
}

/** The assistant changed the live chart; the summary says what, the button re-applies it. */
function ChartCommandCard({ data, actions }: { data: ChartCommandData; actions: BlockActions }) {
  return (
    <div className="aurora-ring rounded-xl bg-ex-panel-2/70 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span aria-hidden className="size-1.5 rounded-full bg-[#ffc46b] shadow-[0_0_8px_#ffc46b]" />
        <span className="text-label font-medium text-ex-text">
          Applied to {data.symbol}
          {data.timeframe ? ` · ${data.timeframe}` : ""}
        </span>
        {actions.applyChart && (
          <button
            type="button"
            onClick={() => actions.applyChart?.(data)}
            className="ml-auto rounded-full px-2.5 py-0.5 text-micro text-ex-accent-soft hover:bg-ex-accent/10"
          >
            Apply again
          </button>
        )}
      </div>
      {data.summary.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 pl-3.5 text-label text-ex-muted">
          {data.summary.slice(0, 6).map((line, i) => (
            <li key={i} className="list-disc">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the assistant did on the trading terminal: one line per change, with a way back to the terminal. */
function TerminalNote({ data, actions }: { data: TerminalCommandData; actions: BlockActions }) {
  const { pathname } = useLocation();
  if (!data.summary?.length) return null;
  return (
    <div className="block-in rounded-xl border border-ex-border px-3 py-2">
      <div className="flex items-center gap-2">
        <svg viewBox="0 0 24 24" className="size-3.5 text-[var(--color-aurora-teal)]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
        <span className="text-label font-medium text-ex-text">On your terminal</span>
        {!pathname.startsWith("/chart") && (
          <button type="button" onClick={() => actions.openPage?.("chart")} className="ml-auto text-micro text-ex-accent-soft hover:underline">
            Open the terminal
          </button>
        )}
      </div>
      <ul className="mt-1 space-y-0.5 text-label text-ex-text-2">
        {data.summary.slice(0, 8).map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

const LESSON_VERB = { learned: "Learned", updated: "Updated", forgotten: "Forgot" } as const;

/** The AI saved, changed or dropped one of the user's lessons; Edit opens What I've learned. For
 *  "used" lessons several in one reply sit inline rather than stacking. */
function LessonNote({ data }: { data: Extract<AiBlock, { type: "lesson" }>["data"] }) {
  const [open, setOpen] = useState(false);
  if (data.action === "used") {
    return (
      <>
        <span className="inline-flex items-center gap-1 text-micro text-ex-muted">
          <svg viewBox="0 0 24 24" className="size-3 shrink-0 text-[var(--color-aurora-teal)]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="M12 3l2.6 5.6L20 9.3l-4 4 1 5.7-5-2.8-5 2.8 1-5.7-4-4 5.4-.7z" />
          </svg>
          Used:{" "}
          <button type="button" onClick={() => setOpen(true)} className="text-ex-accent-soft hover:underline">
            {data.title}
          </button>
        </span>
        <CustomizeAiDialog open={open} onClose={() => setOpen(false)} initialTab="learned" />
      </>
    );
  }
  return (
    <div className="block-in flex items-center gap-2 rounded-xl border border-ex-border px-3 py-2">
      <svg viewBox="0 0 24 24" className="size-3.5 shrink-0 text-[var(--color-aurora-teal)]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="M12 3l2.6 5.6L20 9.3l-4 4 1 5.7-5-2.8-5 2.8 1-5.7-4-4 5.4-.7z" />
      </svg>
      <span className="min-w-0 truncate text-label text-ex-text">
        <span className="font-medium">{LESSON_VERB[data.action]}</span>
        <span className="text-ex-muted"> · {LESSON_KIND_LABEL[data.kind]} · </span>
        {data.title}
      </span>
      <button type="button" onClick={() => setOpen(true)} className="ml-auto shrink-0 text-micro text-ex-accent-soft hover:underline">
        {data.action === "forgotten" ? "See all" : "Edit"}
      </button>
      <CustomizeAiDialog open={open} onClose={() => setOpen(false)} initialTab="learned" />
    </div>
  );
}

function NavigateNote({ data, actions }: { data: NavigateData; actions: BlockActions }) {
  // A replay the assistant started: the note starts it again, from the same moment.
  const replay = data.page === "backtest" && data.backtestId && data.replay ? { id: data.backtestId, command: data.replay } : null;
  return (
    <button
      type="button"
      onClick={() => {
        if (replay && actions.openBacktest) {
          requestRunReplay(replayCommandOf(replay.id, replay.command));
          actions.openBacktest(replay.id);
        } else actions.openPage?.(data.page, data.symbol);
      }}
      className="inline-flex items-center gap-1.5 rounded-full border border-ex-border px-2.5 py-1 text-micro text-ex-muted hover:border-ex-border-strong hover:text-ex-text"
    >
      <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <path d="M7 17 17 7M8 7h9v9" />
      </svg>
      {replay ? "Replay of the backtest" : `Opened ${PAGE_LABEL[data.page] ?? data.page}`}
      {data.symbol ? ` · ${data.symbol}` : ""}
    </button>
  );
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN);
const tone = (n: number) => (n > 0 ? "text-ex-up" : n < 0 ? "text-ex-down" : "text-ex-muted");

function Card({ children }: { children: React.ReactNode }) {
  return <div className="block-in rounded-xl border border-ex-border bg-ex-panel-2/60 p-3">{children}</div>;
}

function SmallButton({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <Button size="sm" variant="outline" onClick={onClick} disabled={disabled}>
      {children}
    </Button>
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

const VERDICT_TONE: Record<BacktestAnalysisData["verdict"], { label: string; color: string }> = {
  robust: { label: "Robust", color: "var(--color-ex-up)" },
  promising: { label: "Promising", color: "var(--color-aurora-teal)" },
  fragile: { label: "Fragile", color: "var(--color-ex-star)" },
  unprofitable: { label: "Unprofitable", color: "var(--color-ex-down)" },
  insufficient_data: { label: "Not enough trades", color: "var(--color-ex-muted)" },
};

const CHECK_DOT = { pass: "bg-ex-up", warn: "bg-ex-star", fail: "bg-ex-down" } as const;

/** The full testing analysis, summarized: score, verdict, key numbers and the checks behind it. */
function BacktestAnalysisCard({ data, actions }: { data: BacktestAnalysisData; actions: BlockActions }) {
  const { pathname, search } = useLocation();
  const v = VERDICT_TONE[data.verdict] ?? VERDICT_TONE.fragile;
  const s = data.stats;
  const showing = pathname.startsWith("/backtest") && new URLSearchParams(search).get("run") === data.backtestId;
  const r = 15, c = 2 * Math.PI * r;
  const cell = (label: string, value: number | null | undefined, kind: "pct" | "signed" | "num" | "int") => (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-label text-ex-muted">{label}</dt>
      <dd className={`font-mono text-label ${kind === "signed" ? tone(value ?? 0) : "text-ex-text"}`}>
        {value == null || !Number.isFinite(value) ? "—" : kind === "signed" ? formatPct(value) : kind === "pct" ? `${value.toFixed(1)}%` : kind === "int" ? value : value.toFixed(2)}
      </dd>
    </div>
  );
  return (
    <Card>
      <div className="flex items-center gap-3">
        <div className="relative size-11 shrink-0">
          <svg viewBox="0 0 36 36" className="size-full -rotate-90" aria-hidden>
            <circle cx="18" cy="18" r={r} fill="none" stroke="var(--color-ex-border-strong)" strokeWidth="3.5" />
            <circle cx="18" cy="18" r={r} fill="none" stroke={v.color} strokeWidth="3.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - data.score / 100)} />
          </svg>
          <span className="absolute inset-0 grid place-items-center font-mono text-label font-semibold text-ex-text">{data.score}</span>
        </div>
        <div className="min-w-0">
          <div className="text-label text-ex-muted">
            Backtest analysis · {[data.market.symbol, data.market.timeframe].filter(Boolean).join(" · ")}
          </div>
          <div className="truncate font-semibold text-ex-text">
            <span style={{ color: v.color }}>{v.label}</span> · {data.title}
          </div>
        </div>
      </div>
      <p className="mt-2 text-label text-ex-text-2">{data.headline}</p>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
        {cell("Return", s.totalReturnPercent, "signed")}
        {cell("Buy & hold", s.buyAndHoldReturnPercent, "signed")}
        {cell("Max drawdown", s.maxDrawdownPercent, "pct")}
        {cell("Sharpe", s.sharpe, "num")}
        {cell("Profit factor", s.profitFactor, "num")}
        {cell("Win rate", s.winRatePercent, "pct")}
        {cell("Trades", s.trades, "int")}
        {cell("Monte Carlo loss odds", s.probabilityOfLossPercent, "pct")}
      </dl>
      {data.checks.length > 0 && (
        <ul className="mt-2.5 flex flex-wrap gap-1.5">
          {data.checks.map((ch) => (
            <li key={ch.label} className="flex items-center gap-1.5 rounded-full bg-fg/[0.05] px-2 py-0.5 text-micro text-ex-text-2">
              <span className={`size-1.5 rounded-full ${CHECK_DOT[ch.status]}`} aria-hidden />
              {ch.label}
              <span className="sr-only">: {ch.status}</span>
            </li>
          ))}
        </ul>
      )}
      {actions.openBacktest && !showing && (
        <div className="mt-3">
          <SmallButton onClick={() => actions.openBacktest!(data.backtestId)}>Open full analysis</SmallButton>
        </div>
      )}
    </Card>
  );
}

/** Screens of the mobile app that the terminal can show: a pair's chart. */
const PAIR_SCREENS = new Set(["market", "instrument"]);

/**
 * Keys by type and occurrence (the 2nd chart is "chart-1"), not by position: when a streamed reply
 * is saved its answer text moves in front of the cards, and positional keys would remount (and
 * re-animate, re-fetch) every card.
 */
function blockKeys(blocks: AiBlock[]): string[] {
  const seen: Record<string, number> = {};
  return blocks.map((b) => {
    const n = seen[b.type] ?? 0;
    seen[b.type] = n + 1;
    return `${b.type}-${n}`;
  });
}

export function AiBlocks({ blocks, actions, skipMarkdown }: { blocks: AiBlock[]; actions: BlockActions; skipMarkdown?: boolean }) {
  const keys = blockKeys(blocks);

  // Group consecutive "lesson" blocks with action="used" into a single inline row.
  type Group = { kind: "used"; items: { key: string; data: Extract<AiBlock, { type: "lesson" }>["data"] }[] } | { kind: "other"; key: string; block: AiBlock };
  const groups: Group[] = [];
  for (let idx = 0; idx < blocks.length; idx++) {
    const b = blocks[idx]!;
    const k = keys[idx]!;
    if (b.type === "lesson" && b.data.action === "used") {
      const last = groups[groups.length - 1];
      if (last && last.kind === "used") {
        last.items.push({ key: k, data: b.data });
      } else {
        groups.push({ kind: "used", items: [{ key: k, data: b.data }] });
      }
    } else {
      groups.push({ kind: "other", key: k, block: b });
    }
  }

  return (
    <>
      {groups.map((g) => {
        if (g.kind === "used") {
          return (
            <div key={g.items[0]!.key} className="flex flex-wrap gap-x-3 gap-y-0.5">
              {g.items.map(({ key, data }) => (
                <LessonNote key={key} data={data} />
              ))}
            </div>
          );
        }
        const { key: i, block: b } = g;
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
            return (
              <div key={i} className="block-in">
                <ChartBlockChart c={b.data} actions={actions} />
              </div>
            );
          case "strategy_draft":
            return <DraftCard key={`${i}-${b.draftId}`} block={b} actions={actions} />;
          case "backtest_result":
            return <BacktestCard key={i} data={b.data} />;
          case "research_run":
            return (
              <Card key={i}>
                <div className="text-label text-ex-muted">
                  {b.data.kind === "paper" ? "Live forward test" : b.data.kind === "backtest" ? "Historical backtest" : "Research run"}
                  {b.data.market?.symbol ? ` · ${[b.data.market.symbol, b.data.market.timeframe].filter(Boolean).join(" · ")}` : ""}
                </div>
                <div className="font-semibold text-ex-text">{b.data.title}</div>
                <div className="text-label text-ex-muted">{b.data.message ?? b.data.status.toLowerCase()}</div>
                {b.data.kind === "backtest" && actions.openBacktest && (
                  <div className="mt-2.5">
                    <SmallButton onClick={() => actions.openBacktest!(b.data.id)}>Open in Backtest</SmallButton>
                  </div>
                )}
              </Card>
            );
          case "backtest_analysis":
            return <BacktestAnalysisCard key={i} data={b.data} actions={actions} />;
          case "actions": {
            const opensBacktest = (a: (typeof b.items)[number]) =>
              a.kind === "open" && !!actions.openBacktest && a.target.screen === "backtest_result" && !!a.target.id;
            const items = b.items.filter((a) => a.kind === "ask" || opensBacktest(a) || (PAIR_SCREENS.has(a.target.screen) && a.target.symbol));
            if (!items.length) return null;
            return (
              <div key={i} className="flex flex-wrap gap-1.5">
                {items.map((a, k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() =>
                      a.kind === "ask" ? actions.ask(a.prompt) : opensBacktest(a) ? actions.openBacktest!(a.target.id!) : actions.openPair(a.target.symbol!, a.target.timeframe)
                    }
                    className="rounded-full border border-ex-border-strong px-3 py-1 text-label text-ex-text hover:border-ex-accent hover:bg-ex-accent/10"
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            );
          }
          case "chart_command":
            return (
              <div key={i} className="block-in">
                <ChartCommandBlock data={b.data} actions={actions} />
              </div>
            );
          case "terminal_command":
            return <TerminalNote key={i} data={b.data} actions={actions} />;
          case "navigate":
            return <NavigateNote key={i} data={b.data} actions={actions} />;
          case "lesson":
            return <LessonNote key={i} data={b.data} />;
          case "disclaimer":
            return <DisclaimerInfo key={i} text={b.text} />;
          default:
            return null;
        }
      })}
    </>
  );
}
