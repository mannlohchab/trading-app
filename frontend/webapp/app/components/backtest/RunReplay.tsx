// Replay of a finished backtest: the run's historical candles appear one at a time with the date
// and time the replay has reached, each entry and exit as it happened, and the account's equity
// growing underneath. Play, pause, step, change speed, jump to a trade or to a date, or drag the
// timeline. TradingGurukul AI can start it and move it, and knows which moment is on screen.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  BaselineSeries,
  CandlestickSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from "lightweight-charts";
import { getTrades, type BacktestAnalysis, type BacktestRun, type RunTrade } from "../../lib/api/backtest";
import { fetchCandles, registerExchange } from "../../lib/api/market";
import { formatPct, formatPrice, formatUsd } from "../../lib/format";
import { REPLAY_INTERVALS, spanOf } from "../../lib/replay/feed";
import {
  MAX_EXACT_BARS,
  RUN_REPLAY_SPEEDS,
  advance,
  barIndexAt,
  buildTimeline,
  commandBar,
  fromUtcInput,
  nextEventBar,
  onReplayCommand,
  previousEventBar,
  replayContext,
  setRunReplayContext,
  stateAt,
  takeReplayCommand,
  toUtcInput,
  utcDate,
  utcTime,
  type ReplayBar,
  type ReplayCommand,
  type ReplayEvent,
  type RunTimeline,
} from "../../lib/run-replay";
import type { Interval } from "../../lib/types";
import { CHART_THEME, onChartThemeChange } from "../chart/chart-theme";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Skeleton } from "../ui/Skeleton";
import { baseOptions, sec, withAlpha } from "./charts";

const TRADE_PAGE = 500;
/** Trades read for the replay; a run with more replays its first ones. */
const MAX_TRADES = 5000;
/** Candles shown when the replay opens, so it never starts on an empty chart. */
const LEAD_IN = 50;
/** How often the replay moves while playing. */
const TICK_MS = 50;

const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${formatUsd(Math.abs(v), 2)}`;
const tone = (v: number) => (Number(v.toFixed(2)) === 0 ? "text-ex-text" : v > 0 ? "text-ex-up" : "text-ex-down");

async function loadTrades(runId: string, signal: AbortSignal): Promise<{ trades: RunTrade[]; total: number }> {
  const trades: RunTrade[] = [];
  let total = 0;
  for (let offset = 0; offset < MAX_TRADES; offset += TRADE_PAGE) {
    const page = await getTrades(runId, TRADE_PAGE, offset, signal);
    total = page.total;
    trades.push(...page.trades);
    if (!page.trades.length || trades.length >= page.total) break;
  }
  return { trades, total };
}

type LoadedBars = { bars: ReplayBar[]; span: number; precision?: number; candlesPerBar: number };

/** The run's own candles when it is small enough to load them all; otherwise the analysis's merged ones. */
async function loadBars(run: BacktestRun, analysis: BacktestAnalysis, signal: AbortSignal): Promise<LoadedBars | null> {
  const timeframe = run.market.timeframe as Interval;
  const span = REPLAY_INTERVALS.includes(timeframe) ? spanOf(timeframe) : 0;
  const symbol = run.market.symbol;
  const expected = run.dataset?.candles ?? (span ? Math.ceil((run.range.end - run.range.start) / span) : Infinity);
  if (symbol && span && expected <= MAX_EXACT_BARS) {
    try {
      if (run.market.exchange) registerExchange(symbol, run.market.exchange);
      const byTime = new Map<number, ReplayBar>();
      let end = run.range.end;
      let precision: number | undefined;
      for (let page = 0; page < Math.ceil(MAX_EXACT_BARS / 1000) + 1; page++) {
        const loaded = await fetchCandles(symbol, timeframe, 1000, end, signal);
        precision ??= loaded.pricePrecision;
        if (!loaded.candles.length) break;
        for (const c of loaded.candles) byTime.set(c.time, { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close });
        const oldest = loaded.candles[0]!.time;
        if (oldest <= run.range.start || oldest >= end || loaded.candles.length < 1000) break;
        end = oldest;
      }
      // The candles the engine scored: the asked-for range can end inside a candle that had not closed yet.
      const from = run.dataset?.firstOpenTime ?? run.range.start;
      const until = run.dataset?.lastCloseTime ?? run.range.end;
      const bars = [...byTime.values()].filter((b) => b.time >= from && b.time < until).sort((a, b) => a.time - b.time);
      if (bars.length >= 2) return { bars, span, precision, candlesPerBar: 1 };
    } catch (error) {
      if (signal.aborted) throw error;
      // The market history could not be read just now: the candles stored with the analysis still replay.
    }
  }
  const merged = analysis.price?.candles ?? [];
  if (merged.length < 2) return null;
  const bars = merged.map(([time, open, high, low, close]) => ({ time, open, high, low, close }));
  const step = bars[1]!.time - bars[0]!.time;
  return { bars, span: step, candlesPerBar: span ? Math.max(1, Math.round(step / span)) : 1 };
}

function precisionOf(run: BacktestRun, loaded?: number): number | undefined {
  const tick = run.symbol?.tickSize;
  if (tick && Number(tick) > 0) return Math.min(8, Math.max(0, (tick.replace(/0+$/, "").split(".")[1] ?? "").length));
  return loaded;
}

function markersFor(events: ReplayEvent[], upTo: number, bars: ReplayBar[]): SeriesMarker<Time>[] {
  const t = CHART_THEME;
  const out: SeriesMarker<Time>[] = [];
  for (const e of events) {
    if (e.bar > upTo) break;
    const short = e.trade.side === "SHORT";
    const time = sec(bars[e.bar]!.time);
    if (e.kind === "entry") out.push({ time, position: short ? "aboveBar" : "belowBar", shape: short ? "arrowDown" : "arrowUp", color: t.accent, size: 0.9, text: `#${e.trade.number}` });
    else out.push({ time, position: short ? "belowBar" : "aboveBar", shape: "circle", color: (e.trade.profit ?? 0) >= 0 ? t.up : t.down, size: 0.7 });
  }
  return out;
}

export function RunReplay({ run, analysis, onAsk }: { run: BacktestRun; analysis: BacktestAnalysis; onAsk?: (question: string) => void }) {
  const [loaded, setLoaded] = useState<{ timeline: RunTimeline; precision?: number; candlesPerBar: number; tradesLeftOut: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [bar, setBar] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(5);
  const [pauseOnTrade, setPauseOnTrade] = useState(false);
  const [theme, setTheme] = useState(0);

  const timeline = loaded?.timeline ?? null;
  const last = timeline ? timeline.bars.length - 1 : 0;
  const barRef = useRef(0);
  barRef.current = bar;
  // The page may hand over a new object for the same run; the replay only restarts for another run.
  const runRef = useRef(run);
  runRef.current = run;

  /** Where "restart" goes: a little history on screen, but never past the first trade. */
  const startBar = useMemo(() => {
    if (!timeline) return 0;
    const first = timeline.events[0]?.bar ?? LEAD_IN;
    return Math.max(0, Math.min(last, LEAD_IN, first - 1));
  }, [timeline, last]);

  const apply = useCallback(
    (command: ReplayCommand, on: RunTimeline) => {
      const target = commandBar(on, command);
      if (target !== null) setBar(target);
      if (command.speed !== undefined) setSpeed(RUN_REPLAY_SPEEDS.reduce((best, s) => (Math.abs(s - command.speed!) < Math.abs(best - command.speed!) ? s : best), RUN_REPLAY_SPEEDS[0]));
      if (command.play !== undefined) setPlaying(command.play && (target ?? barRef.current) < on.bars.length - 1);
    },
    [],
  );

  // Load the trades and the candles of this run.
  useEffect(() => {
    const abort = new AbortController();
    setLoaded(null);
    setFailed(null);
    setPlaying(false);
    (async () => {
      const run = runRef.current;
      const [{ trades, total }, bars] = await Promise.all([loadTrades(run.id, abort.signal), loadBars(run, analysis, abort.signal)]);
      if (abort.signal.aborted) return;
      if (!bars) return setFailed("The price history for this run isn't available, so it can't be replayed.");
      const built = buildTimeline({ bars: bars.bars, span: bars.span, trades, equity: analysis.equity, capital: analysis.performance.initialCapital });
      const first = built.events[0]?.bar ?? LEAD_IN;
      const start = Math.max(0, Math.min(built.bars.length - 1, LEAD_IN, first - 1));
      barRef.current = start;
      setBar(start);
      setLoaded({ timeline: built, precision: precisionOf(run, bars.precision), candlesPerBar: bars.candlesPerBar, tradesLeftOut: Math.max(0, total - trades.length) });
      const waiting = takeReplayCommand(run.id);
      if (waiting) apply(waiting, built);
    })().catch((error) => {
      if (!abort.signal.aborted) setFailed(error instanceof Error ? error.message : "The replay could not be loaded.");
    });
    return () => abort.abort();
  }, [run.id, analysis, apply]);

  // Commands from TradingGurukul AI while the replay is open.
  useEffect(() => {
    if (!timeline) return;
    return onReplayCommand((command) => {
      if (command.runId !== run.id) return;
      takeReplayCommand(run.id);
      apply(command, timeline);
    });
  }, [timeline, run.id, apply]);

  // Playing: move forward by the candles the elapsed time is worth.
  useEffect(() => {
    if (!playing || !timeline) return;
    let carry = 0;
    let before = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const step = advance(now - before, speed, carry);
      before = now;
      carry = step.carry;
      if (!step.bars) return;
      const from = barRef.current;
      let to = Math.min(last, from + step.bars);
      let stop = to >= last;
      if (pauseOnTrade) {
        const event = nextEventBar(timeline, from);
        if (event !== null && event <= to) {
          to = event;
          stop = true;
        }
      }
      barRef.current = to;
      setBar(to);
      if (stop) setPlaying(false);
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing, speed, pauseOnTrade, timeline, last]);

  const state = useMemo(() => (timeline ? stateAt(timeline, bar) : null), [timeline, bar]);

  // What TradingGurukul AI is told is on screen.
  useEffect(() => {
    if (!timeline || !state) return;
    setRunReplayContext(replayContext(run.id, timeline, state, playing));
  }, [timeline, state, playing, run.id]);
  useEffect(() => () => setRunReplayContext(null), []);

  // ---- The chart ----------------------------------------------------------------------------------
  const holder = useRef<HTMLDivElement>(null);
  const chart = useRef<{
    api: IChartApi;
    candles: ISeriesApi<"Candlestick">;
    equity: ISeriesApi<"Baseline">;
    markers: ISeriesMarkersPluginApi<Time>;
    lines: IPriceLine[];
    shown: number;
    marked: number;
    open: string;
  } | null>(null);
  useEffect(() => onChartThemeChange(() => setTheme((n) => n + 1)), []);

  /** Equity when each candle closed (the last reading before the next one opens). */
  const equityByBar = useMemo(() => {
    if (!timeline) return [];
    const out: number[] = [];
    let i = 0;
    let value = timeline.capital;
    timeline.bars.forEach((b, index) => {
      const nextOpen = timeline.bars[index + 1]?.time ?? b.time + timeline.span;
      while (i < timeline.equity.length && timeline.equity[i]!.time < nextOpen) value = timeline.equity[i++]!.equity;
      out.push(value);
    });
    return out;
  }, [timeline]);

  useEffect(() => {
    const el = holder.current;
    if (!el || !timeline) return;
    const t = CHART_THEME;
    const api = createChart(el, { ...baseOptions(), timeScale: { ...baseOptions().timeScale, rightOffset: 6 } });
    const candles = api.addSeries(CandlestickSeries, {
      upColor: t.up,
      downColor: t.down,
      wickUpColor: t.up,
      wickDownColor: t.down,
      borderVisible: false,
      priceLineColor: t.crosshair,
      ...(loaded?.precision !== undefined && { priceFormat: { type: "price" as const, precision: loaded.precision, minMove: 1 / 10 ** loaded.precision } }),
    });
    const equity = api.addSeries(
      BaselineSeries,
      {
        baseValue: { type: "price", price: timeline.capital },
        topLineColor: t.up,
        topFillColor1: withAlpha(t.up, 0.28),
        topFillColor2: withAlpha(t.up, 0.02),
        bottomLineColor: t.down,
        bottomFillColor1: withAlpha(t.down, 0.02),
        bottomFillColor2: withAlpha(t.down, 0.28),
        lineWidth: 2,
        priceLineVisible: false,
        title: "Equity",
      },
      1,
    );
    equity.createPriceLine({ price: timeline.capital, color: t.crosshair, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "start" });
    api.panes()[1]?.setHeight(104);
    chart.current = { api, candles, equity, markers: createSeriesMarkers(candles, []), lines: [], shown: -1, marked: -1, open: "" };
    draw(barRef.current, true);
    return () => {
      chart.current = null;
      api.remove();
    };
    // `draw` reads the latest values through refs; the chart is rebuilt for a new run or theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, theme, loaded?.precision]);

  /** Shows the candles, marks and equity up to `to`, keeping the newest candle in view at the user's zoom. */
  const draw = (to: number, fresh = false) => {
    const c = chart.current;
    if (!c || !timeline) return;
    const { bars } = timeline;
    const candle = (i: number) => ({ time: sec(bars[i]!.time), open: bars[i]!.open, high: bars[i]!.high, low: bars[i]!.low, close: bars[i]!.close });
    const point = (i: number) => ({ time: sec(bars[i]!.time), value: equityByBar[i] ?? timeline.capital });
    const width = fresh ? 140 : Math.max(20, (c.api.timeScale().getVisibleLogicalRange()?.to ?? 140) - (c.api.timeScale().getVisibleLogicalRange()?.from ?? 0));

    if (c.shown >= 0 && to > c.shown && to - c.shown <= 400) {
      for (let i = c.shown + 1; i <= to; i++) {
        c.candles.update(candle(i));
        c.equity.update(point(i));
      }
    } else if (to !== c.shown) {
      const indexes = Array.from({ length: to + 1 }, (_, i) => i);
      c.candles.setData(indexes.map(candle));
      c.equity.setData(indexes.map(point));
    }
    c.shown = to;

    const events = timeline.events.filter((e) => e.bar <= to).length;
    if (events !== c.marked) {
      c.markers.setMarkers(markersFor(timeline.events, to, bars));
      c.marked = events;
    }
    // The entry price of each trade that is open at this candle.
    const open = timeline.trades.filter((tr) => tr.entryBar <= to && (tr.exitBar === null || tr.exitBar > to));
    const key = open.map((tr) => tr.number).join(",");
    if (key !== c.open) {
      c.lines.forEach((line) => c.candles.removePriceLine(line));
      c.lines = open.map((tr) =>
        c.candles.createPriceLine({ price: tr.entryPrice, color: CHART_THEME.accent, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: `${tr.side === "LONG" ? "Long" : "Short"} #${tr.number}` }),
      );
      c.open = key;
    }
    c.api.timeScale().setVisibleLogicalRange({ from: to - width + 8, to: to + 8 });
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => drawRef.current(bar), [bar]);

  // ---- Controls -----------------------------------------------------------------------------------
  const go = (to: number, keepPlaying = false) => {
    const next = Math.max(0, Math.min(last, to));
    barRef.current = next;
    setBar(next);
    if (!keepPlaying) setPlaying(false);
  };
  const atEnd = bar >= last;
  const toggle = () => {
    if (atEnd) go(startBar, true);
    setPlaying((p) => !p);
  };
  const next = timeline ? nextEventBar(timeline, bar) : null;
  const previous = timeline ? previousEventBar(timeline, bar) : null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("input,select,textarea,button")) return;
    if (e.key === " ") toggle();
    else if (e.key === "ArrowRight") go(bar + 1);
    else if (e.key === "ArrowLeft") go(bar - 1);
    else return;
    e.preventDefault();
  };

  if (failed) return <p className="py-16 text-center text-body text-ex-muted">{failed}</p>;
  if (!timeline || !state || !loaded) return <Skeleton className="h-[460px] w-full rounded-xl" />;

  const price = (v: number) => formatPrice(v, loaded.precision);
  const position = state.open[0];
  const unrealized = state.open.reduce((sum, o) => sum + o.unrealized, 0);
  const event = state.lastEvent;
  const quote = run.symbol?.quoteAsset ?? "";
  const intraday = timeline.span < 86_400_000;

  return (
    <div className="space-y-3" role="group" aria-label="Replay of this backtest" tabIndex={0} onKeyDown={onKeyDown}>
      {/* The moment the replay has reached */}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div aria-live="off">
          <div className="text-micro uppercase tracking-wide text-ex-muted">Replay date and time</div>
          <div className="flex items-baseline gap-2 font-mono text-ex-text" data-testid="replay-moment">
            <span className="text-[20px] font-semibold tracking-tight">{utcDate(state.time)}</span>
            {intraday && <span className="text-[20px] font-semibold tracking-tight">{utcTime(state.time)}</span>}
            <span className="text-label text-ex-muted">UTC</span>
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-label">
          <Stat label="Close" value={price(state.candle.close)} />
          <Stat label="Equity" value={`${formatUsd(state.equity, 2)}${quote ? ` ${quote}` : ""}`} />
          <Stat label="Return" value={formatPct(state.returnPercent)} className={tone(state.returnPercent)} />
          <Stat label="Drawdown" value={`${Math.abs(state.drawdownPercent).toFixed(2)}%`} />
          <Stat label="Trades closed" value={`${state.closed} · ${state.wins} won`} />
          <Stat
            label="Position"
            value={position ? `${position.trade.side === "LONG" ? "Long" : "Short"} from ${price(position.trade.entryPrice)} · ${signed(unrealized)}` : "Flat"}
            className={position ? tone(unrealized) : "text-ex-muted"}
          />
        </dl>
      </div>

      <div ref={holder} className="h-[400px] w-full" role="img" aria-label={`Price and equity up to ${utcDate(state.time)} ${utcTime(state.time)} UTC`} />

      {/* Transport */}
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton label="Back to the start" tooltip="top" onClick={() => go(startBar)}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4" />
          </Icon>
        </IconButton>
        <IconButton label="Previous trade" tooltip="top" disabled={previous === null} onClick={() => previous !== null && go(previous)}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M12 6l-7 6 7 6V6zM20 6l-7 6 7 6V6z" />
          </Icon>
        </IconButton>
        <IconButton label="Back one candle" shortcut="←" tooltip="top" disabled={bar <= 0} onClick={() => go(bar - 1)}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M19 5l-9 7 9 7V5zM5 5v14" />
          </Icon>
        </IconButton>
        <button
          type="button"
          aria-label={playing ? "Pause replay" : atEnd ? "Replay again from the start" : "Play replay"}
          title={playing ? "Pause (Space)" : atEnd ? "Replay again from the start" : "Play (Space)"}
          onClick={toggle}
          className="press sheen grid size-9 place-items-center rounded-full bg-ex-accent text-ex-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] hover:bg-ex-accent-hover"
        >
          <Icon size={16} strokeWidth={2}>{playing ? <path d="M9 5v14M15 5v14" /> : <path d="M8 5l11 7-11 7V5z" fill="currentColor" />}</Icon>
        </button>
        <IconButton label="Forward one candle" shortcut="→" tooltip="top" disabled={atEnd} onClick={() => go(bar + 1)}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M5 5l9 7-9 7V5zM19 5v14" />
          </Icon>
        </IconButton>
        <IconButton label="Next trade" tooltip="top" disabled={next === null} onClick={() => next !== null && go(next)}>
          <Icon size={15} strokeWidth={1.8}>
            <path d="M12 6l7 6-7 6V6zM4 6l7 6-7 6V6z" />
          </Icon>
        </IconButton>

        <label className="ml-2 flex items-center gap-1.5 text-label text-ex-muted">
          Speed
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Replay speed, candles a second"
            className="h-7 rounded-full border border-ex-border-strong bg-transparent px-2 font-mono text-label text-ex-text focus:border-ex-accent focus:outline-none"
          >
            {RUN_REPLAY_SPEEDS.map((s) => (
              <option key={s} value={s} className="bg-ex-panel">
                {s}×
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-label text-ex-muted">
          Go to (UTC)
          <input
            type="datetime-local"
            aria-label="Jump to a date and time (UTC)"
            value={toUtcInput(state.time)}
            min={toUtcInput(timeline.bars[0]!.time)}
            max={toUtcInput(timeline.bars[last]!.time)}
            onChange={(e) => {
              const ms = fromUtcInput(e.target.value);
              if (Number.isFinite(ms)) go(barIndexAt(timeline.bars, ms));
            }}
            className="h-7 rounded-full border border-ex-border-strong bg-transparent px-2 font-mono text-label text-ex-text [color-scheme:dark] focus:border-ex-accent focus:outline-none light:[color-scheme:light]"
          />
        </label>
        <label className="flex cursor-pointer items-center gap-1.5 text-label text-ex-muted">
          <input type="checkbox" checked={pauseOnTrade} onChange={(e) => setPauseOnTrade(e.target.checked)} className="accent-[var(--color-ex-accent)]" />
          Pause at each trade
        </label>
        {onAsk && (
          <button
            type="button"
            onClick={() => onAsk("Look at the moment my backtest replay is at. What is the strategy doing here and why, and what should I notice?")}
            className="press ml-auto h-7 rounded-full border border-ex-border-strong px-3 text-label font-medium text-ex-text hover:bg-fg/[0.06]"
          >
            Ask TradingGurukul AI about this moment
          </button>
        )}
      </div>

      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={last}
          step={1}
          value={bar}
          onChange={(e) => go(Number(e.target.value))}
          aria-label="Replay position"
          aria-valuetext={`${utcDate(state.time)} ${utcTime(state.time)} UTC, candle ${bar + 1} of ${last + 1}`}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--color-ex-accent)]"
        />
        <span className="shrink-0 font-mono text-micro text-ex-muted">
          {bar + 1} / {last + 1}
        </span>
      </div>

      <p className="min-h-5 text-label text-ex-text-2" data-testid="replay-event">
        {event ? (
          <>
            <span className="text-ex-muted">
              {utcDate(event.kind === "entry" ? event.trade.entryTime : event.trade.exitTime!)} {utcTime(event.kind === "entry" ? event.trade.entryTime : event.trade.exitTime!)} ·{" "}
            </span>
            {event.kind === "entry" ? (
              <>
                Trade #{event.trade.number} opened {event.trade.side === "LONG" ? "long" : "short"} at {price(event.trade.entryPrice)}
              </>
            ) : (
              <>
                Trade #{event.trade.number} closed at {price(event.trade.exitPrice!)} ·{" "}
                <span className={tone(event.trade.profit ?? 0)}>{signed(event.trade.profit ?? 0)}</span>
                {event.trade.exitReason ? ` (${event.trade.exitReason.replace(/_/g, " ").toLowerCase()})` : ""}
              </>
            )}
          </>
        ) : (
          <span className="text-ex-muted">No trades yet at this point of the run.</span>
        )}
      </p>

      <p className="text-micro text-ex-muted">
        {loaded.candlesPerBar > 1
          ? `This run is long, so each bar here is ${loaded.candlesPerBar} of its ${run.market.timeframe} candles; trades are shown in the bar they happened in.`
          : `Every ${run.market.timeframe} candle of the run, from the market's history.`}{" "}
        Arrows are entries, dots are exits (green for a win, red for a loss), the dashed line is the open trade's entry price, and the lower pane is the account's equity.
        {loaded.tradesLeftOut > 0 ? ` The first ${timeline.trades.length.toLocaleString()} trades are replayed.` : ""}
      </p>
    </div>
  );
}

function Stat({ label, value, className = "text-ex-text" }: { label: string; value: string; className?: string }) {
  return (
    <div>
      <dt className="text-micro text-ex-muted">{label}</dt>
      <dd className={`font-mono ${className}`}>{value}</dd>
    </div>
  );
}
