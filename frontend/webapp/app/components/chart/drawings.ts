// Drawing tools for the terminal chart. Lightweight Charts has no drawings of its own, so this is a
// series primitive: it paints the user's drawings on the price pane, puts labels on the axes, tells
// the chart which drawing is under the cursor, and handles placing, selecting and dragging them.
//
// Points are stored as (time in ms, price), so drawings survive interval changes and reloads. On
// screen a time maps to a fractional bar index ("logical"), extrapolated past the last bar so
// lines can be drawn into the future.
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  Logical,
  MouseEventParams,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { Candle } from "../../lib/types";
import { CHART_THEME, FONT_FAMILY } from "./chart-theme";

export type DrawingKind =
  | "trend"
  | "ray"
  | "extended"
  | "arrow"
  | "hline"
  | "hray"
  | "vline"
  | "channel"
  | "fib"
  | "rect"
  | "measure";

export interface DrawingPoint {
  /** Unix ms. May lie past the last bar. */
  time: number;
  price: number;
}

export interface Drawing {
  id: string;
  kind: DrawingKind;
  points: DrawingPoint[];
  color: string;
}

export type ToolGroupId = "lines" | "fib" | "shapes" | "measure";

export interface DrawingToolDef {
  id: DrawingKind;
  label: string;
  group: ToolGroupId;
  /** Clicks needed to place it. */
  points: number;
}

export const DRAWING_TOOLS: DrawingToolDef[] = [
  { id: "trend", label: "Trend line", group: "lines", points: 2 },
  { id: "ray", label: "Ray", group: "lines", points: 2 },
  { id: "extended", label: "Extended line", group: "lines", points: 2 },
  { id: "arrow", label: "Arrow", group: "lines", points: 2 },
  { id: "hline", label: "Horizontal line", group: "lines", points: 1 },
  { id: "hray", label: "Horizontal ray", group: "lines", points: 1 },
  { id: "vline", label: "Vertical line", group: "lines", points: 1 },
  { id: "fib", label: "Fib retracement", group: "fib", points: 2 },
  { id: "channel", label: "Parallel channel", group: "fib", points: 3 },
  { id: "rect", label: "Rectangle", group: "shapes", points: 2 },
  { id: "measure", label: "Price & date range", group: "measure", points: 2 },
];

export const TOOL_GROUPS: { id: ToolGroupId; label: string }[] = [
  { id: "lines", label: "Lines" },
  { id: "fib", label: "Fibonacci & channels" },
  { id: "shapes", label: "Shapes" },
  { id: "measure", label: "Measure" },
];

export function toolDef(kind: DrawingKind): DrawingToolDef {
  return DRAWING_TOOLS.find((t) => t.id === kind)!;
}

export const DRAWING_COLORS = ["#2962ff", "#f23645", "#22ab94", "#ff9800", "#e040fb", "#d1d4dc"];

const FIB_LEVELS: { level: number; color: string }[] = [
  { level: 0, color: "#787b86" },
  { level: 0.236, color: "#f23645" },
  { level: 0.382, color: "#ff9800" },
  { level: 0.5, color: "#4caf50" },
  { level: 0.618, color: "#089981" },
  { level: 0.786, color: "#00bcd4" },
  { level: 1, color: "#787b86" },
];

const HIT_TOLERANCE = 6;
const HANDLE_RADIUS = 5;
const FONT = `12px ${FONT_FAMILY}`;

export function isDrawing(value: unknown): value is Drawing {
  if (!value || typeof value !== "object") return false;
  const d = value as Drawing;
  return (
    typeof d.id === "string" &&
    DRAWING_TOOLS.some((t) => t.id === d.kind) &&
    typeof d.color === "string" &&
    Array.isArray(d.points) &&
    d.points.every((p) => Number.isFinite(p?.time) && Number.isFinite(p?.price))
  );
}

type Pt = { x: number; y: number };
type Hit = { id: string; handle: number | null };
type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface DragState {
  id: string;
  handle: number | null;
  startLogical: number;
  startPrice: number;
  original: DrawingPoint[];
  moved: boolean;
}

export interface DrawingLayerOptions {
  chart: IChartApi;
  container: HTMLElement;
  bars: () => Candle[];
  /** Bar length in ms, used to place points past the last bar. */
  barSpan: () => number;
  precision: () => number;
  formatTime: (ms: number) => string;
}

export interface DrawingLayerEvents {
  /** The drawings changed (added, moved, recoloured or removed). */
  onChange?: (drawings: Drawing[]) => void;
  onSelect?: (id: string | null) => void;
  /** A drawing was placed or placement was cancelled; the tool is back to the cursor. */
  onToolDone?: () => void;
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  private readonly opts: DrawingLayerOptions;
  private events: DrawingLayerEvents = {};
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;

  private drawings: Drawing[] = [];
  private tool: DrawingKind | null = null;
  private pending: DrawingPoint[] = [];
  private hover: DrawingPoint | null = null;
  private selectedId: string | null = null;
  private visible = true;
  private magnet = false;
  private drag: DragState | null = null;
  /** Where a press started while a tool is active; a release close to it places a point. */
  private placeDown: Pt | null = null;

  private readonly paneView: IPrimitivePaneView;
  private readonly cleanup: (() => void)[] = [];

  constructor(opts: DrawingLayerOptions) {
    this.opts = opts;
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.paneView = { zOrder: () => "top", renderer: () => renderer };

    const onMove = (param: MouseEventParams<Time>) => this.handleCrosshair(param);
    opts.chart.subscribeCrosshairMove(onMove);
    this.cleanup.push(() => opts.chart.unsubscribeCrosshairMove(onMove));

    // Our own press/release handling rather than the chart's click event: the chart swallows a
    // second click that comes within its double-click window, which drops quickly placed points.
    // It also pans on these events, so grabbing a drawing has to stop them first.
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0) this.handlePress(e.clientX, e.clientY, e);
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) this.handleRelease(e.clientX, e.clientY);
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) this.handlePress(e.touches[0].clientX, e.touches[0].clientY, e);
    };
    const onTouchEnd = (e: TouchEvent) => {
      const touch = e.changedTouches[0];
      if (touch) this.handleRelease(touch.clientX, touch.clientY);
    };
    const onKey = (e: KeyboardEvent) => this.handleKey(e);
    opts.container.addEventListener("mousedown", onMouseDown, true);
    opts.container.addEventListener("mouseup", onMouseUp, true);
    opts.container.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    opts.container.addEventListener("touchend", onTouchEnd, true);
    window.addEventListener("keydown", onKey);
    this.cleanup.push(() => opts.container.removeEventListener("mousedown", onMouseDown, true));
    this.cleanup.push(() => opts.container.removeEventListener("mouseup", onMouseUp, true));
    this.cleanup.push(() => opts.container.removeEventListener("touchstart", onTouchStart, true));
    this.cleanup.push(() => opts.container.removeEventListener("touchend", onTouchEnd, true));
    this.cleanup.push(() => window.removeEventListener("keydown", onKey));
  }

  destroy() {
    this.endDrag();
    this.cleanup.forEach((fn) => fn());
    this.series?.detachPrimitive(this);
    this.series = null;
  }

  setEvents(events: DrawingLayerEvents) {
    this.events = events;
  }

  /** Takes the layer off its series, before that series is removed. */
  detach() {
    this.series?.detachPrimitive(this);
    this.series = null;
  }

  /** Moves the layer onto a new price series (the chart style changed). */
  attachTo(series: ISeriesApi<SeriesType>) {
    if (this.series === series) return;
    this.series?.detachPrimitive(this);
    this.series = series;
    series.attachPrimitive(this);
  }

  // ---- ISeriesPrimitive ---------------------------------------------------------------------

  attached(param: SeriesAttachedParameter<Time>) {
    this.requestUpdate = param.requestUpdate;
  }

  detached() {
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.paneView];
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    if (!this.visible || !this.series) return [];
    const series = this.series;
    return this.drawings
      .filter((d) => d.kind === "hline" || d.kind === "hray")
      .map((d) => {
        const price = d.points[0].price;
        return {
          coordinate: () => series.priceToCoordinate(price) ?? -1000,
          text: () => price.toFixed(this.opts.precision()),
          textColor: () => "#ffffff",
          backColor: () => d.color,
        };
      });
  }

  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    if (!this.visible) return [];
    return this.drawings
      .filter((d) => d.kind === "vline")
      .map((d) => {
        const time = d.points[0].time;
        return {
          coordinate: () => this.timeToX(time) ?? -1000,
          text: () => this.opts.formatTime(time),
          textColor: () => "#ffffff",
          backColor: () => d.color,
        };
      });
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (this.tool || !this.visible) return null;
    const hit = this.hit(x, y);
    if (!hit) return null;
    return { externalId: hit.id, cursorStyle: hit.handle === null ? "move" : "pointer", zOrder: "top" };
  }

  // ---- State --------------------------------------------------------------------------------

  setDrawings(drawings: Drawing[]) {
    this.drawings = drawings.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) }));
    this.pending = [];
    this.select(null);
    this.update();
  }

  getDrawings(): Drawing[] {
    return this.drawings;
  }

  /** Appends drawings made elsewhere (e.g. levels from the AI assistant) and saves them. */
  add(drawings: Drawing[]) {
    if (!drawings.length) return;
    this.drawings = [...this.drawings, ...drawings.map((d) => ({ ...d, points: d.points.map((p) => ({ ...p })) }))];
    this.changed();
  }

  setTool(tool: DrawingKind | null) {
    this.tool = tool;
    this.pending = [];
    this.hover = null;
    if (tool) this.select(null);
    this.update();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (!visible) this.select(null);
    this.update();
  }

  setMagnet(on: boolean) {
    this.magnet = on;
  }

  /** Placement progress, for the hint under the chart. */
  pendingCount(): number {
    return this.pending.length;
  }

  selected(): Drawing | null {
    return this.drawings.find((d) => d.id === this.selectedId) ?? null;
  }

  setColor(id: string, color: string) {
    const drawing = this.drawings.find((d) => d.id === id);
    if (!drawing) return;
    drawing.color = color;
    this.changed();
  }

  remove(id: string) {
    this.drawings = this.drawings.filter((d) => d.id !== id);
    if (this.selectedId === id) this.select(null);
    this.changed();
  }

  clear() {
    this.drawings = [];
    this.select(null);
    this.changed();
  }

  // ---- Coordinates --------------------------------------------------------------------------

  private span(): number {
    return this.opts.barSpan();
  }

  /** Fractional bar index of a time, extrapolated before the first and after the last bar. */
  private timeToLogical(time: number): number | null {
    const bars = this.opts.bars();
    if (!bars.length) return null;
    const last = bars.length - 1;
    if (time >= bars[last].time) return last + (time - bars[last].time) / this.span();
    if (time <= bars[0].time) return (time - bars[0].time) / this.span();
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= time) lo = mid;
      else hi = mid;
    }
    return lo + (time - bars[lo].time) / (bars[hi].time - bars[lo].time);
  }

  private logicalToTime(logical: number): number | null {
    const bars = this.opts.bars();
    if (!bars.length) return null;
    const last = bars.length - 1;
    if (logical >= last) return bars[last].time + (logical - last) * this.span();
    if (logical <= 0) return bars[0].time + logical * this.span();
    const i = Math.floor(logical);
    return bars[i].time + (logical - i) * (bars[i + 1].time - bars[i].time);
  }

  private timeToX(time: number): number | null {
    const logical = this.timeToLogical(time);
    return logical === null ? null : this.opts.chart.timeScale().logicalToCoordinate(logical as Logical);
  }

  private toScreen(p: DrawingPoint): Pt | null {
    const x = this.timeToX(p.time);
    const y = this.series?.priceToCoordinate(p.price) ?? null;
    return x === null || y === null ? null : { x, y };
  }

  /** The chart point under (x, y), snapped to a bar and, with the magnet on, to its O/H/L/C. */
  private fromScreen(x: number, y: number): DrawingPoint | null {
    const rawLogical = this.opts.chart.timeScale().coordinateToLogical(x);
    let price: number | null = this.series?.coordinateToPrice(y) ?? null;
    if (rawLogical === null || price === null) return null;
    const logical = Math.round(rawLogical);
    const time = this.logicalToTime(logical);
    if (time === null) return null;
    if (this.magnet) {
      const bar = this.opts.bars()[logical];
      if (bar) {
        const target = price;
        price = [bar.open, bar.high, bar.low, bar.close].reduce((best, v) =>
          Math.abs(v - target) < Math.abs(best - target) ? v : best,
        );
      }
    }
    return { time, price };
  }

  /** Pane-relative coordinates of a client point, or null outside the price pane. */
  private local(clientX: number, clientY: number): Pt | null {
    const rect = this.opts.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const pane = this.opts.chart.paneSize(0);
    if (x < 0 || y < 0 || x > pane.width || y > pane.height) return null;
    return { x, y };
  }

  // ---- Interaction --------------------------------------------------------------------------

  /** A press and release in about the same spot places the next point of the active tool. */
  private handleRelease(clientX: number, clientY: number) {
    const down = this.placeDown;
    this.placeDown = null;
    if (!this.tool || !down) return;
    const p = this.local(clientX, clientY);
    if (!p || Math.hypot(p.x - down.x, p.y - down.y) > 5) return;
    this.place(p.x, p.y);
  }

  private place(x: number, y: number) {
    if (!this.tool) return;
    const point = this.fromScreen(x, y);
    if (!point) return;
    this.pending.push(point);
    const def = toolDef(this.tool);
    if (this.pending.length < def.points) {
      this.update();
      return;
    }
    const drawing: Drawing = {
      id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      kind: this.tool,
      points: this.pending,
      color: DRAWING_COLORS[0],
    };
    this.drawings = [...this.drawings, drawing];
    this.tool = null;
    this.pending = [];
    this.hover = null;
    this.visible = true;
    this.select(drawing.id);
    this.changed();
    this.events.onToolDone?.();
  }

  private handleCrosshair(param: MouseEventParams<Time>) {
    if (!this.tool || this.pending.length === 0) return;
    this.hover = param.point && (param.paneIndex ?? 0) === 0 ? this.fromScreen(param.point.x, param.point.y) : null;
    this.update();
  }

  private handlePress(clientX: number, clientY: number, event: Event) {
    if (this.tool) {
      this.placeDown = this.local(clientX, clientY);
      return;
    }
    if (!this.visible) return;
    const p = this.local(clientX, clientY);
    const hit = p ? this.hit(p.x, p.y) : null;
    if (!hit || !p) {
      if (this.selectedId) this.select(null);
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    this.select(hit.id);
    const drawing = this.drawings.find((d) => d.id === hit.id)!;
    const startLogical = this.opts.chart.timeScale().coordinateToLogical(p.x);
    const startPrice = this.series?.coordinateToPrice(p.y);
    if (startLogical === null || startPrice == null) return;
    this.drag = {
      id: hit.id,
      handle: hit.handle,
      startLogical,
      startPrice,
      original: drawing.points.map((pt) => ({ ...pt })),
      moved: false,
    };
    this.opts.chart.applyOptions({ handleScroll: false, handleScale: false });

    const move = (x: number, y: number) => this.dragTo(x, y);
    const onMouseMove = (e: MouseEvent) => move(e.clientX, e.clientY);
    const onTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      move(e.touches[0].clientX, e.touches[0].clientY);
    };
    const end = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", end);
      this.endDrag();
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", end);
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", end);
  }

  private dragTo(clientX: number, clientY: number) {
    const drag = this.drag;
    const drawing = drag && this.drawings.find((d) => d.id === drag.id);
    if (!drag || !drawing) return;
    const rect = this.opts.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    if (drag.handle !== null) {
      const point = this.fromScreen(x, y);
      if (!point) return;
      drawing.points[drag.handle] = point;
    } else {
      const logical = this.opts.chart.timeScale().coordinateToLogical(x);
      const price = this.series?.coordinateToPrice(y);
      if (logical === null || price == null) return;
      const dLogical = Math.round(logical - drag.startLogical);
      const dPrice = price - drag.startPrice;
      drawing.points = drag.original.map((pt) => {
        const start = this.timeToLogical(pt.time);
        const time = start === null ? pt.time : (this.logicalToTime(start + dLogical) ?? pt.time);
        return { time, price: pt.price + dPrice };
      });
    }
    drag.moved = true;
    this.update();
  }

  private endDrag() {
    if (!this.drag) return;
    const moved = this.drag.moved;
    this.drag = null;
    this.opts.chart.applyOptions({ handleScroll: true, handleScale: true });
    if (moved) this.changed();
  }

  private handleKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (e.key === "Escape") {
      if (this.tool) {
        this.setTool(null);
        this.events.onToolDone?.();
      } else if (this.selectedId) {
        this.select(null);
      }
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && this.selectedId) {
      e.preventDefault();
      this.remove(this.selectedId);
    }
  }

  private select(id: string | null) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.update();
    this.events.onSelect?.(id);
  }

  private changed() {
    this.update();
    this.events.onChange?.(this.drawings);
  }

  private update() {
    this.requestUpdate?.();
  }

  // ---- Hit testing --------------------------------------------------------------------------

  private hit(x: number, y: number): Hit | null {
    const pane = this.opts.chart.paneSize(0);
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      const d = this.drawings[i];
      const pts = this.screenPoints(d);
      if (!pts) continue;
      const handle = pts.findIndex((p) => Math.hypot(p.x - x, p.y - y) <= HANDLE_RADIUS + 3);
      if (handle >= 0 && d.kind !== "hline" && d.kind !== "vline") return { id: d.id, handle };
      if (this.hitsBody(d, pts, x, y, pane.width, pane.height)) return { id: d.id, handle: null };
    }
    return null;
  }

  private hitsBody(d: Drawing, pts: Pt[], x: number, y: number, width: number, height: number): boolean {
    const near = (a: Pt, b: Pt) => distToSegment({ x, y }, a, b) <= HIT_TOLERANCE;
    const [a, b, c] = pts;
    switch (d.kind) {
      case "trend":
      case "arrow":
        return near(a, b);
      case "ray":
        return near(a, extend(a, b, width + height));
      case "extended":
        return near(extend(b, a, width + height), extend(a, b, width + height));
      case "hline":
        return Math.abs(y - a.y) <= HIT_TOLERANCE;
      case "hray":
        return x >= a.x - HIT_TOLERANCE && Math.abs(y - a.y) <= HIT_TOLERANCE;
      case "vline":
        return Math.abs(x - a.x) <= HIT_TOLERANCE;
      case "rect":
      case "measure":
      case "fib":
        return (
          x >= Math.min(a.x, b.x) - HIT_TOLERANCE &&
          x <= Math.max(a.x, b.x) + HIT_TOLERANCE &&
          y >= Math.min(a.y, b.y) - HIT_TOLERANCE &&
          y <= Math.max(a.y, b.y) + HIT_TOLERANCE
        );
      case "channel": {
        if (!c) return near(a, b);
        const dy = channelOffset(a, b, c);
        const poly = [a, b, { x: b.x, y: b.y + dy }, { x: a.x, y: a.y + dy }];
        return near(a, b) || near(poly[3], poly[2]) || pointInPolygon({ x, y }, poly);
      }
    }
  }

  private screenPoints(d: Drawing): Pt[] | null {
    const pts: Pt[] = [];
    for (const p of d.points) {
      const s = this.toScreen(p);
      if (!s) return null;
      pts.push(s);
    }
    return pts;
  }

  // ---- Rendering ----------------------------------------------------------------------------

  private draw(target: DrawTarget) {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const { width, height } = mediaSize;
      ctx.save();
      ctx.font = FONT;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (this.visible) {
        for (const d of this.drawings) {
          const pts = this.screenPoints(d);
          if (pts) this.drawOne(ctx, d, pts, width, height, d.id === this.selectedId);
        }
      }
      // The drawing being placed: the clicked points plus the one under the cursor.
      if (this.tool && this.pending.length > 0) {
        const points = this.hover ? [...this.pending, this.hover] : this.pending;
        const preview: Drawing = { id: "preview", kind: this.tool, points, color: DRAWING_COLORS[0] };
        const pts = this.screenPoints(preview);
        if (pts) this.drawOne(ctx, preview, pts, width, height, true);
      }
      ctx.restore();
    });
  }

  private drawOne(
    ctx: CanvasRenderingContext2D,
    d: Drawing,
    pts: Pt[],
    width: number,
    height: number,
    selected: boolean,
  ) {
    const [a, b, c] = pts;
    const far = width + height;
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);

    switch (d.kind) {
      case "trend":
        if (b) line(ctx, a, b);
        break;
      case "arrow":
        if (b) {
          line(ctx, a, b);
          arrowHead(ctx, a, b);
        }
        break;
      case "ray":
        if (b) line(ctx, a, extend(a, b, far));
        break;
      case "extended":
        if (b) line(ctx, extend(b, a, far), extend(a, b, far));
        break;
      case "hline":
        ctx.lineWidth = 1;
        line(ctx, { x: 0, y: a.y }, { x: width, y: a.y });
        break;
      case "hray":
        ctx.lineWidth = 1;
        line(ctx, a, { x: width, y: a.y });
        break;
      case "vline":
        ctx.lineWidth = 1;
        line(ctx, { x: a.x, y: 0 }, { x: a.x, y: height });
        break;
      case "rect":
        if (b) {
          ctx.lineWidth = 1;
          ctx.globalAlpha = 0.15;
          ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
          ctx.globalAlpha = 1;
          ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
        }
        break;
      case "channel":
        if (b) {
          line(ctx, a, b);
          if (c) {
            const dy = channelOffset(a, b, c);
            const a2 = { x: a.x, y: a.y + dy };
            const b2 = { x: b.x, y: b.y + dy };
            line(ctx, a2, b2);
            ctx.globalAlpha = 0.1;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.lineTo(b2.x, b2.y);
            ctx.lineTo(a2.x, a2.y);
            ctx.closePath();
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            line(ctx, { x: a.x, y: a.y + dy / 2 }, { x: b.x, y: b.y + dy / 2 });
            ctx.setLineDash([]);
          }
        }
        break;
      case "fib":
        if (b) this.drawFib(ctx, d, a, b);
        break;
      case "measure":
        if (b) this.drawMeasure(ctx, d, a, b);
        break;
    }

    if (selected) {
      ctx.setLineDash([]);
      ctx.lineWidth = 1.5;
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, HANDLE_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = CHART_THEME.bg;
        ctx.fill();
        ctx.strokeStyle = d.color;
        ctx.stroke();
      }
    }
  }

  private drawFib(ctx: CanvasRenderingContext2D, d: Drawing, a: Pt, b: Pt) {
    const [p0, p1] = d.points;
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const precision = this.opts.precision();
    const levels = FIB_LEVELS.map((l) => {
      const price = p1.price - (p1.price - p0.price) * l.level;
      return { ...l, price, y: this.series?.priceToCoordinate(price) ?? null };
    });
    // Shaded bands between neighbouring levels, then the level lines and their labels.
    for (let i = 0; i < levels.length - 1; i++) {
      const top = levels[i].y;
      const bottom = levels[i + 1].y;
      if (top === null || bottom === null) continue;
      ctx.globalAlpha = 0.08;
      ctx.fillStyle = levels[i + 1].color;
      ctx.fillRect(left, top, right - left, bottom - top);
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const l of levels) {
      if (l.y === null) continue;
      ctx.strokeStyle = l.color;
      line(ctx, { x: left, y: l.y }, { x: right, y: l.y });
      ctx.fillStyle = l.color;
      ctx.fillText(`${l.level} (${l.price.toFixed(precision)})`, left - 6, l.y);
    }
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = d.color;
    line(ctx, a, b);
    ctx.setLineDash([]);
  }

  private drawMeasure(ctx: CanvasRenderingContext2D, d: Drawing, a: Pt, b: Pt) {
    const [p0, p1] = d.points;
    const up = p1.price >= p0.price;
    const tint = up ? CHART_THEME.accent : CHART_THEME.down;
    ctx.globalAlpha = 0.15;
    ctx.fillStyle = tint;
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    line(ctx, { x: midX, y: a.y }, { x: midX, y: b.y });
    arrowHead(ctx, { x: midX, y: a.y }, { x: midX, y: b.y });
    line(ctx, { x: a.x, y: midY }, { x: b.x, y: midY });
    arrowHead(ctx, { x: a.x, y: midY }, { x: b.x, y: midY });

    const change = p1.price - p0.price;
    const pct = p0.price !== 0 ? (change / p0.price) * 100 : 0;
    const l0 = this.timeToLogical(p0.time) ?? 0;
    const l1 = this.timeToLogical(p1.time) ?? 0;
    const bars = Math.round(l1 - l0);
    const sign = change >= 0 ? "+" : "";
    const lines = [
      `${sign}${change.toFixed(this.opts.precision())} (${sign}${pct.toFixed(2)}%)`,
      `${bars} bars, ${formatDuration(Math.abs(p1.time - p0.time))}`,
    ];
    const padX = 8;
    const lineH = 16;
    const w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + padX * 2;
    const h = lines.length * lineH + 8;
    const below = b.y >= a.y;
    const boxX = midX - w / 2;
    const boxY = below ? Math.max(a.y, b.y) + 8 : Math.min(a.y, b.y) - 8 - h;
    ctx.fillStyle = tint;
    roundRect(ctx, boxX, boxY, w, h, 4);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((t, i) => ctx.fillText(t, midX, boxY + 4 + lineH * i + lineH / 2));
  }
}

// ---- Geometry helpers -----------------------------------------------------------------------

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

function arrowHead(ctx: CanvasRenderingContext2D, from: Pt, to: Pt) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const size = 10;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(angle - Math.PI / 7), to.y - size * Math.sin(angle - Math.PI / 7));
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(angle + Math.PI / 7), to.y - size * Math.sin(angle + Math.PI / 7));
  ctx.stroke();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The point `distance` px beyond `to` on the line from `from` through `to`. */
function extend(from: Pt, to: Pt, distance: number): Pt {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: to.x + (dx / len) * distance, y: to.y + (dy / len) * distance };
}

/** Vertical offset from the line a–b to the point c, which sets a channel's width. */
function channelOffset(a: Pt, b: Pt, c: Pt): number {
  const t = b.x === a.x ? 0 : (c.x - a.x) / (b.x - a.x);
  return c.y - (a.y + (b.y - a.y) * t);
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}
