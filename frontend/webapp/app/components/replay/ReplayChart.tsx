// The replay's chart: the same Lightweight Charts controller as the Chart page (styles, indicators,
// drawing tools), fed by the replay store instead of the live market. On top of it sit the trade
// lines (entry, stop loss, take profit, resting orders) with handles that can be dragged, and the
// entry and exit markers of every trade taken.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { pairName } from "../../lib/api/market";
import { formatCompact, formatUsd } from "../../lib/format";
import { unrealizedPnl, pnlOf } from "../../lib/replay/engine";
import { money } from "../../lib/replay/format";
import { formatSize } from "../../lib/replay/instrument";
import type { ReplaySessionStore, ReplaySnapshot } from "../../lib/replay/session-store";
import type { Candle } from "../../lib/types";
import { ChartController, type ChartType, type FillMarkerSpec, type PriceLineSpec } from "../chart/chart-controller";
import { DrawingRail, DrawingToolbar } from "../chart/ChartChrome";
import { intervalLabel } from "../chart/ChartToolbar";
import { CHART_THEME } from "../chart/chart-theme";
import { DrawingHistory } from "../chart/drawing-history";
import { loadDrawings, saveDrawings } from "../chart/drawing-store";
import { toolDef, type Drawing, type DrawingKind } from "../chart/drawings";
import type { IndicatorConfig, IndicatorId } from "../chart/indicators";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/Toast";

const PREFS_KEY = "replay.chartPrefs";

function savedPrefs(): { magnet: boolean; drawingsVisible: boolean } {
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? "null") as { magnet?: unknown; drawingsVisible?: unknown } | null;
    return { magnet: saved?.magnet === true, drawingsVisible: saved?.drawingsVisible !== false };
  } catch {
    return { magnet: false, drawingsVisible: true };
  }
}

/** Where a session's drawings are kept in the drawing store (each session has its own). */
const drawingsKey = (sessionId: string) => `replay.${sessionId}`;

export function ReplayChart({
  store,
  snapshot,
  chartType,
  indicators,
  indicatorConfig,
  onRemoveIndicator,
  onEditIndicator,
}: {
  store: ReplaySessionStore;
  snapshot: ReplaySnapshot;
  chartType: ChartType;
  indicators: IndicatorId[];
  indicatorConfig: IndicatorConfig;
  onRemoveIndicator: (id: IndicatorId) => void;
  onEditIndicator: (id: IndicatorId) => void;
}) {
  const { toast } = useToast();
  const session = snapshot.session!;
  const containerRef = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ChartController | null>(null);
  const [indicatorsVersion, bumpIndicators] = useReducer((n: number) => n + 1, 0);
  const [prefs, setPrefs] = useState(savedPrefs);
  const [tool, setTool] = useState<DrawingKind | null>(null);
  const [drawingCount, setDrawingCount] = useState(0);
  const [selectedDrawing, setSelectedDrawing] = useState<Drawing | null>(null);
  const [undoState, setUndoState] = useState({ canUndo: false, canRedo: false });
  const [scrolledBack, setScrolledBack] = useState(false);
  /** A trade line being dragged: its key and the price under the pointer. */
  const [drag, setDrag] = useState<{ key: string; price: number } | null>(null);

  const historyRef = useRef(new DrawingHistory());
  const applyingRef = useRef(false);
  const lastCountRef = useRef(0);
  const sessionKey = drawingsKey(session.id);

  const updatePrefs = useCallback((patch: Partial<ReturnType<typeof savedPrefs>>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // Not remembered; still applies.
      }
      return next;
    });
  }, []);

  // One controller for the life of the chart; style and indicator changes are applied below.
  const initialRef = useRef({ chartType, indicators, indicatorConfig });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = new ChartController(el, initialRef.current);
    setController(chart);
    return () => {
      chart.destroy();
      setController(null);
    };
  }, []);

  // Candles come from the replay store: the whole set, one more candle, or older history.
  useEffect(() => {
    if (!controller) return;
    const stopBars = store.onBars((event) => {
      if (event.type === "reset") {
        controller.setPrecision(event.precision);
        controller.setBars(event.bars, { keepView: event.keepView });
      } else if (event.type === "update") {
        controller.updateBar(event.bar);
      } else {
        controller.prependBars(event.bars);
      }
    });
    const stopOldest = controller.onNearOldest(() => void store.loadOlder());
    const stopView = controller.onViewChange(() => setScrolledBack(controller.isScrolledBack()));
    return () => {
      stopBars();
      stopOldest();
      stopView();
    };
  }, [controller, store]);

  useEffect(() => {
    if (!controller) return;
    controller.setInterval(snapshot.timeframe);
    controller.setWatermark(session.symbol, `${pairName(session.symbol)} · ${intervalLabel(snapshot.timeframe)} · Replay`);
  }, [controller, session.symbol, snapshot.timeframe]);

  useEffect(() => {
    controller?.setChartType(chartType);
  }, [controller, chartType]);

  useEffect(() => {
    controller?.setIndicators(indicators);
    bumpIndicators();
  }, [controller, indicators]);

  const appliedConfigRef = useRef(indicatorConfig);
  useEffect(() => {
    if (!controller || appliedConfigRef.current === indicatorConfig) return;
    appliedConfigRef.current = indicatorConfig;
    controller.setIndicatorConfig(indicatorConfig);
    bumpIndicators();
  }, [controller, indicatorConfig]);

  useEffect(() => {
    controller?.setMagnet(prefs.magnet);
  }, [controller, prefs.magnet]);

  // ---- Drawings (kept per session in this browser) ---------------------------------------------

  const syncUndo = useCallback(() => {
    const h = historyRef.current;
    setUndoState({ canUndo: h.canUndo(), canRedo: h.canRedo() });
  }, []);

  const applyHistory = useCallback(
    (list: Drawing[] | null) => {
      if (!controller || !list) return;
      applyingRef.current = true;
      controller.drawings.setDrawings(list);
      applyingRef.current = false;
      saveDrawings(sessionKey, list);
      setDrawingCount(list.length);
      lastCountRef.current = list.length;
      setSelectedDrawing(null);
      syncUndo();
    },
    [controller, sessionKey, syncUndo],
  );
  const undo = useCallback(() => applyHistory(historyRef.current.undo()), [applyHistory]);
  const redo = useCallback(() => applyHistory(historyRef.current.redo()), [applyHistory]);

  useEffect(() => {
    if (!controller) return;
    const layer = controller.drawings;
    const list = loadDrawings(sessionKey);
    layer.setDrawings(list);
    setDrawingCount(list.length);
    lastCountRef.current = list.length;
    historyRef.current.reset(list);
    syncUndo();
    const snapshotSelection = () => {
      const selected = layer.selected();
      setSelectedDrawing(selected ? { ...selected } : null);
    };
    layer.setEvents({
      onChange: (drawings) => {
        setDrawingCount(drawings.length);
        snapshotSelection();
        saveDrawings(sessionKey, drawings);
        if (applyingRef.current) return;
        historyRef.current.record(drawings);
        const removed = lastCountRef.current - drawings.length;
        lastCountRef.current = drawings.length;
        syncUndo();
        if (removed > 0) {
          historyRef.current.settle();
          toast({ id: "drawing-removed", title: removed === 1 ? "Drawing deleted" : `${removed} drawings removed`, action: { label: "Undo", onClick: undo } });
        }
      },
      onSelect: snapshotSelection,
      onToolDone: () => setTool(null),
    });
    return () => layer.setEvents({});
  }, [controller, sessionKey, syncUndo, toast, undo]);

  useEffect(() => {
    controller?.drawings.setTool(tool);
  }, [controller, tool]);

  useEffect(() => {
    controller?.drawings.setVisible(prefs.drawingsVisible);
  }, [controller, prefs.drawingsVisible]);

  // ---- Trades on the chart ---------------------------------------------------------------------

  const { engine, price, precision, spec, trades, cursor } = snapshot;
  const rate = useCallback((at: number) => store.rate(at), [store, cursor]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Every trade line on the chart: where it is, how it is drawn, and the label chip that sits on it.
   * Labels are HTML (TradeLines), so they can be dragged and never collide with the axis.
   */
  const lines = useMemo<TradeLine[]>(() => {
    if (!spec) return [];
    const list: TradeLine[] = [];
    const outcome = (side: "long" | "short", quantity: number, entry: number, level: number) => {
      const value = pnlOf(side, quantity, entry, level, rate(level));
      return Number.isFinite(value) ? ` ${money(value, true)}` : "";
    };
    const level = (key: string, label: "SL" | "TP", value: number | null, side: "long" | "short", quantity: number, entry: number, tone: TradeLine["tone"]): TradeLine | null => {
      const dragging = drag?.key === key;
      if (value === null && !dragging) return null;
      const at = dragging ? drag.price : value!;
      return { key, price: at, tone, dashed: true, label: `${label}${outcome(side, quantity, entry, at)}`, dragKey: key };
    };
    for (const p of engine.positions) {
      const open = price === null ? null : unrealizedPnl(p, price, rate);
      list.push({
        key: `pos:${p.id}`,
        price: p.entryPrice,
        tone: "accent",
        dashed: false,
        label: `${p.side === "long" ? "LONG" : "SHORT"} ${formatSize(p.quantity, spec)}${open !== null && Number.isFinite(open) ? ` ${money(open, true)}` : ""}`,
        add: [...(p.stopLoss === null ? [{ dragKey: `pos:${p.id}:sl`, label: "+ SL", tone: "down" as const }] : []), ...(p.takeProfit === null ? [{ dragKey: `pos:${p.id}:tp`, label: "+ TP", tone: "up" as const }] : [])],
        close: { label: "Close the position at the current price", run: () => store.closePosition(p.id) },
      });
      for (const line of [level(`pos:${p.id}:sl`, "SL", p.stopLoss, p.side, p.quantity, p.entryPrice, "down"), level(`pos:${p.id}:tp`, "TP", p.takeProfit, p.side, p.quantity, p.entryPrice, "up")]) {
        if (line) list.push(line);
      }
    }
    for (const o of engine.orders) {
      const key = `ord:${o.id}:price`;
      const entry = drag?.key === key ? drag.price : o.price;
      list.push({
        key,
        price: entry,
        tone: o.side === "long" ? "up" : "down",
        dashed: true,
        label: `${o.side === "long" ? "BUY" : "SELL"} ${o.type.toUpperCase()} ${formatSize(o.quantity, spec)}`,
        dragKey: key,
        add: [...(o.stopLoss === null ? [{ dragKey: `ord:${o.id}:sl`, label: "+ SL", tone: "down" as const }] : []), ...(o.takeProfit === null ? [{ dragKey: `ord:${o.id}:tp`, label: "+ TP", tone: "up" as const }] : [])],
        close: { label: "Cancel the order", run: () => (store.cancelOrder(o.id), null) },
      });
      for (const line of [level(`ord:${o.id}:sl`, "SL", o.stopLoss, o.side, o.quantity, entry, "muted"), level(`ord:${o.id}:tp`, "TP", o.takeProfit, o.side, o.quantity, entry, "muted")]) {
        if (line) list.push(line);
      }
    }
    return list;
  }, [engine, price, spec, rate, drag, store]);

  const priceLinesKey = useMemo(() => {
    const color = { accent: CHART_THEME.accent, up: CHART_THEME.up, down: CHART_THEME.down, muted: CHART_THEME.crosshair };
    return JSON.stringify(lines.map((l): PriceLineSpec => ({ price: l.price, color: color[l.tone], title: "", dashed: l.dashed })));
  }, [lines]);

  useEffect(() => {
    controller?.setPriceLines(JSON.parse(priceLinesKey) as PriceLineSpec[]);
  }, [controller, priceLinesKey]);

  // Entry and exit markers. Each event is stamped with the close of its candle, so one millisecond
  // earlier lands the marker on the candle it happened in, on any timeframe.
  const markersKey = useMemo(() => {
    const specs: FillMarkerSpec[] = [];
    for (const t of trades.slice(-300)) {
      specs.push({ time: t.entryTime - 1, side: t.side === "long" ? "buy" : "sell", text: t.side === "long" ? "Buy" : "Sell" });
      specs.push({ time: t.exitTime - 1, side: t.side === "long" ? "sell" : "buy", text: money(t.pnl, true) });
    }
    for (const p of engine.positions) specs.push({ time: p.entryTime - 1, side: p.side === "long" ? "buy" : "sell", text: p.side === "long" ? "Buy" : "Sell" });
    return JSON.stringify(specs);
  }, [trades, engine.positions]);

  useEffect(() => {
    controller?.setFills(JSON.parse(markersKey) as FillMarkerSpec[]);
    // Candles replaced by a timeframe change re-place the markers through the controller itself.
  }, [controller, markersKey]);

  const commitDrag = useCallback(
    (key: string, to: number) => {
      const [kind, id, field] = key.split(":") as ["pos" | "ord", string, "sl" | "tp" | "price"];
      const level = Number(to.toFixed(precision));
      const problem =
        kind === "pos"
          ? store.setProtection(id, field === "sl" ? { stopLoss: level } : { takeProfit: level })
          : store.modifyOrder(id, field === "price" ? { price: level } : field === "sl" ? { stopLoss: level } : { takeProfit: level });
      if (problem) toast({ id: "replay-line", tone: "error", title: "Couldn't move it there", description: problem });
    },
    [precision, store, toast],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <DrawingRail
        tool={tool}
        onToolChange={setTool}
        magnet={prefs.magnet}
        onToggleMagnet={() => updatePrefs({ magnet: !prefs.magnet })}
        drawingsVisible={prefs.drawingsVisible}
        onToggleDrawingsVisible={() => updatePrefs({ drawingsVisible: !prefs.drawingsVisible })}
        drawingCount={drawingCount}
        onClearDrawings={() => {
          historyRef.current.settle();
          controller?.drawings.clear();
        }}
        canUndo={undoState.canUndo}
        canRedo={undoState.canRedo}
        onUndo={undo}
        onRedo={redo}
      />
      <div className="relative min-h-0 min-w-0 flex-1 bg-ex-panel">
        <div ref={containerRef} className="absolute inset-0 bg-ex-panel" />
        <TradeLines
          controller={controller}
          lines={lines}
          drag={drag}
          onDrag={setDrag}
          onCommit={commitDrag}
          onProblem={(problem) => toast({ id: "replay-line", tone: "error", title: "Couldn't do that", description: problem })}
          precision={precision}
        />
        <ReplayLegend
          controller={controller}
          title={pairName(session.symbol)}
          symbol={session.symbol}
          timeframe={intervalLabel(snapshot.timeframe)}
          precision={precision}
          indicatorsVersion={indicatorsVersion}
          onToggleVisible={(id, visible) => {
            controller?.setIndicatorVisible(id, visible);
            bumpIndicators();
          }}
          onRemove={onRemoveIndicator}
          onEdit={onEditIndicator}
        />
        {tool && (
          <div className="pointer-events-none absolute bottom-24 left-1/2 z-(--z-overlay) -translate-x-1/2 whitespace-nowrap rounded-md bg-ex-hover px-3 py-1.5 text-body text-ex-text shadow-lg">
            {toolDef(tool).label}: {toolDef(tool).hint} · Esc to cancel
          </div>
        )}
        {selectedDrawing && !tool && (
          <DrawingToolbar
            drawing={selectedDrawing}
            onColor={(color) => controller?.drawings.setColor(selectedDrawing.id, color)}
            onText={(text) => controller?.drawings.setText(selectedDrawing.id, text)}
            onDelete={() => controller?.drawings.remove(selectedDrawing.id)}
          />
        )}
        {scrolledBack && !snapshot.busy && (
          <button
            type="button"
            onClick={() => controller?.scrollToLatest()}
            aria-label="Scroll to the replay's latest candle"
            title="Scroll to the replay's latest candle"
            className="absolute bottom-9 right-20 z-(--z-overlay) grid size-7 place-items-center rounded border border-ex-border-strong bg-ex-panel-2 text-ex-text shadow-lg hover:bg-ex-hover"
          >
            <Icon size={14} strokeWidth={2}>
              <path d="m6 6 6 6-6 6M13 6l6 6-6 6" />
            </Icon>
          </button>
        )}
        {snapshot.busy && (
          <div className="pointer-events-none absolute inset-0 z-(--z-overlay) flex items-center justify-center">
            <div role="status" className="lg lg--strong reveal-fade flex items-center gap-2 rounded-full px-3.5 py-2 text-body text-ex-muted">
              <span aria-hidden className="size-3.5 animate-spin rounded-full border-2 border-ex-border-strong border-t-ex-accent" />
              Loading candles…
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Trade lines ---------------------------------------------------------------------------------

interface TradeLine {
  key: string;
  price: number;
  tone: "accent" | "up" | "down" | "muted";
  dashed: boolean;
  label: string;
  /** Set when the line itself can be dragged to a new price. */
  dragKey?: string;
  /** Levels that do not exist yet: chips on this line that are dragged off it to create them. */
  add?: { dragKey: string; label: string; tone: "up" | "down" }[];
  /** The × on the line: closes the position or cancels the order. Returns why it could not. */
  close?: { label: string; run: () => string | null };
}

const CHIP_TONE: Record<TradeLine["tone"], string> = {
  accent: "border-ex-accent-soft/70 text-ex-accent-soft",
  up: "border-ex-up/60 text-ex-up",
  down: "border-ex-down/60 text-ex-down",
  muted: "border-ex-border-strong text-ex-muted",
};

const Grip = () => (
  <svg width="6" height="10" viewBox="0 0 6 10" fill="currentColor" aria-hidden className="shrink-0 opacity-70">
    <circle cx="1" cy="2" r="1" />
    <circle cx="5" cy="2" r="1" />
    <circle cx="1" cy="5" r="1" />
    <circle cx="5" cy="5" r="1" />
    <circle cx="1" cy="8" r="1" />
    <circle cx="5" cy="8" r="1" />
  </svg>
);

/**
 * The label on each trade line, at the right edge of the chart: the position with its live profit
 * (and × to close it), the stop loss and take profit with what they would pay, resting orders. Stops,
 * targets and orders are dragged by their label; "+ SL" / "+ TP" are dragged off the entry line to
 * add one. The labels follow the price scale every frame without re-rendering.
 */
function TradeLines({
  controller,
  lines,
  drag,
  onDrag,
  onCommit,
  onProblem,
  precision,
}: {
  controller: ChartController | null;
  lines: TradeLine[];
  drag: { key: string; price: number } | null;
  onDrag: (drag: { key: string; price: number } | null) => void;
  onCommit: (key: string, price: number) => void;
  onProblem: (problem: string) => void;
  precision: number;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const state = useRef({ lines, drag });
  state.current = { lines, drag };
  /** Where the drag began, and whether the pointer has left it: a plain click places nothing. */
  const origin = useRef<{ price: number; moved: boolean } | null>(null);

  useEffect(() => {
    if (!controller || !lines.length) return;
    let frame = 0;
    const place = () => {
      frame = requestAnimationFrame(place);
      const { height } = controller.paneMetrics();
      const axis = controller.priceAxisWidth();
      for (const line of state.current.lines) {
        const el = refs.current.get(line.key);
        if (!el) continue;
        const y = controller.priceToY(line.price);
        if (y === null || y < 10 || y > height - 10) {
          el.style.visibility = "hidden";
          continue;
        }
        el.style.visibility = "visible";
        el.style.transform = `translate(${-(axis + 6)}px, ${Math.round(y) - 10}px)`;
      }
    };
    frame = requestAnimationFrame(place);
    return () => cancelAnimationFrame(frame);
  }, [controller, lines.length]);

  const priceAt = (clientY: number): number | null => {
    const layer = layerRef.current;
    if (!controller || !layer) return null;
    return controller.yToPrice(clientY - layer.getBoundingClientRect().top);
  };

  const dragProps = (dragKey: string, from: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      origin.current = { price: from, moved: false };
      onDrag({ key: dragKey, price: from });
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      if (state.current.drag?.key !== dragKey || !origin.current) return;
      const at = priceAt(e.clientY);
      if (at === null || !(at > 0)) return;
      origin.current.moved = true;
      onDrag({ key: dragKey, price: at });
    },
    onPointerUp: () => {
      const current = state.current.drag;
      const began = origin.current;
      origin.current = null;
      if (current?.key !== dragKey) return;
      onDrag(null);
      if (began?.moved && current.price !== began.price) onCommit(dragKey, current.price);
    },
    onPointerCancel: () => {
      origin.current = null;
      onDrag(null);
    },
    style: { touchAction: "none" } as CSSProperties,
  });

  if (!lines.length) return null;
  const chip = "pointer-events-auto flex h-5 select-none items-center gap-1 whitespace-nowrap rounded border bg-ex-panel px-1.5 font-mono text-micro font-medium shadow-md";
  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-(--z-overlay) overflow-hidden">
      {lines.map((line) => {
        const dragging = line.dragKey !== undefined && drag?.key === line.dragKey;
        return (
          <div
            key={line.key}
            ref={(el) => {
              if (el) refs.current.set(line.key, el);
              else refs.current.delete(line.key);
            }}
            style={{ visibility: "hidden" }}
            className="absolute right-0 top-0 flex items-center gap-1"
          >
            {line.add?.map((extra) => (
              <button
                key={extra.dragKey}
                type="button"
                {...dragProps(extra.dragKey, line.price)}
                aria-label={`Drag to add a ${extra.label.includes("SL") ? "stop loss" : "take profit"}`}
                title="Drag up or down to place it"
                className={`${chip} cursor-ns-resize opacity-75 hover:opacity-100 ${CHIP_TONE[extra.tone]}`}
              >
                <Grip />
                {extra.label}
              </button>
            ))}
            {line.dragKey ? (
              <button
                type="button"
                {...dragProps(line.dragKey, line.price)}
                aria-label={`${line.label}. Drag to move`}
                title="Drag to move"
                className={`${chip} cursor-ns-resize hover:bg-ex-panel-2 ${CHIP_TONE[line.tone]} ${dragging ? "ring-1 ring-current" : ""}`}
              >
                <Grip />
                {line.label}
                {dragging && <span className="text-ex-text">@ {formatUsd(line.price, precision)}</span>}
              </button>
            ) : (
              <span className={`${chip} ${CHIP_TONE[line.tone]}`}>{line.label}</span>
            )}
            {line.close && (
              <button
                type="button"
                aria-label={line.close.label}
                title={line.close.label}
                onClick={() => {
                  const problem = line.close!.run();
                  if (problem) onProblem(problem);
                }}
                className={`${chip} !px-1 hover:bg-ex-panel-2 hover:text-ex-text ${CHIP_TONE[line.tone]}`}
              >
                <Icon size={11} strokeWidth={2}>
                  <path d="M6 6l12 12M18 6 6 18" />
                </Icon>
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---- Legend ------------------------------------------------------------------------------------

function ReplayLegend({
  controller,
  title,
  symbol,
  timeframe,
  precision,
  indicatorsVersion,
  onToggleVisible,
  onRemove,
  onEdit,
}: {
  controller: ChartController | null;
  title: string;
  symbol: string;
  timeframe: string;
  precision: number;
  indicatorsVersion: number;
  onToggleVisible: (id: IndicatorId, visible: boolean) => void;
  onRemove: (id: IndicatorId) => void;
  onEdit: (id: IndicatorId) => void;
}) {
  const [hovered, setHovered] = useState<Candle | null>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!controller) return;
    const stopCrosshair = controller.onCrosshair(setHovered);
    const stopBars = controller.onBarsChange(bump);
    return () => {
      stopCrosshair();
      stopBars();
    };
  }, [controller]);
  void indicatorsVersion;
  const bar = hovered ?? controller?.lastBar() ?? null;
  const indicators = controller?.indicatorLegend(bar?.time ?? null) ?? [];
  const up = bar ? bar.close >= bar.open : true;
  const color = up ? "text-ex-up" : "text-ex-down";
  const changePct = bar && bar.open !== 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;

  return (
    <div className="pointer-events-none absolute left-2 top-2 z-(--z-overlay) flex max-w-[calc(100%-96px)] flex-col items-start gap-1 text-label">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="font-semibold text-ex-text">{title}</span>
        <span className="text-ex-muted">· {symbol} · {timeframe}</span>
        {bar && (
          <span className={`flex flex-wrap items-center gap-x-2 font-mono ${color}`}>
            <span><span className="text-ex-muted">O</span> {formatUsd(bar.open, precision)}</span>
            <span><span className="text-ex-muted">H</span> {formatUsd(bar.high, precision)}</span>
            <span><span className="text-ex-muted">L</span> {formatUsd(bar.low, precision)}</span>
            <span><span className="text-ex-muted">C</span> {formatUsd(bar.close, precision)}</span>
            <span>{`${changePct >= 0 ? "+" : "−"}${Math.abs(changePct).toFixed(2)}%`}</span>
          </span>
        )}
      </div>
      {indicators.map((item) => (
        <div key={item.def.id} className="group pointer-events-auto flex items-center gap-1.5 rounded px-1 hover:bg-ex-panel-2/80">
          <span className={item.visible ? "text-ex-text" : "text-ex-muted line-through"}>
            {item.def.short} <span className="font-mono text-ex-muted">{item.params}</span>
          </span>
          {item.visible &&
            item.values.map((v, i) => (
              <span key={i} className="font-mono" style={{ color: v.color }}>
                {v.value === null ? "—" : v.volume ? formatCompact(v.value) : formatUsd(v.value, item.def.pane === "sub" ? 2 : precision)}
              </span>
            ))}
          <span className="flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            <LegendButton label={item.visible ? `Hide ${item.def.label}` : `Show ${item.def.label}`} onClick={() => onToggleVisible(item.def.id, !item.visible)}>
              {item.visible ? <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" /> : <path d="M3 3l18 18M10.6 5.2A9.7 9.7 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6C3.6 8.5 2 12 2 12s3.5 7 10 7a9.9 9.9 0 0 0 4-.8" />}
            </LegendButton>
            <LegendButton label={`${item.def.label} settings`} onClick={() => onEdit(item.def.id)}>
              <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
            </LegendButton>
            <LegendButton label={`Remove ${item.def.label}`} onClick={() => onRemove(item.def.id)}>
              <path d="M6 6l12 12M18 6 6 18" />
            </LegendButton>
          </span>
        </div>
      ))}
    </div>
  );
}

function LegendButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="grid size-5 place-items-center rounded text-ex-muted hover:bg-ex-hover hover:text-ex-text">
      <Icon size={12} strokeWidth={1.8}>
        {children}
      </Icon>
    </button>
  );
}
