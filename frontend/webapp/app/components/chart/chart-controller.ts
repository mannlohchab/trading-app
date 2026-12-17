// Owns one Lightweight Charts instance: the price series in the chosen style, indicator series and
// their panes, order/position price lines and fill markers. The React component feeds it bars and
// trading state; everything imperative about the chart lives here.
import {
  AreaSeries,
  BarSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  TickMarkType,
  createChart,
  createSeriesMarkers,
  createTextWatermark,
  type IChartApi,
  type ITextWatermarkPluginApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Logical,
  type MouseEventParams,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
} from "lightweight-charts";
import type { Candle, Interval, Side } from "../../lib/types";
import { CHART_THEME, FONT_FAMILY, onChartThemeChange } from "./chart-theme";
import { DrawingLayer } from "./drawings";
import {
  computeIndicator,
  indicatorDef,
  paramsLabel,
  type IndicatorConfig,
  type IndicatorDef,
  type IndicatorId,
  type IndicatorPlot,
} from "./indicators";
import { intervalMs, isDailyOrLonger } from "./period";

export type ChartType = "candles" | "hollow" | "bars" | "line" | "area";

export const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: "candles", label: "Candles" },
  { id: "hollow", label: "Hollow candles" },
  { id: "bars", label: "Bars (OHLC)" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
];

export function isChartType(value: unknown): value is ChartType {
  return CHART_TYPES.some((t) => t.id === value);
}

export interface PriceLineSpec {
  price: number;
  color: string;
  title: string;
  dashed: boolean;
}

export type ScaleMode = "normal" | "percent" | "log";

/** One indicator's legend entry at a given bar. */
export interface IndicatorLegend {
  def: IndicatorDef;
  /** Current parameters, e.g. "20" or "12 26 9". */
  params: string;
  visible: boolean;
  values: { color: string; value: number | null; volume: boolean }[];
}

/** Hidden price scale the volume histogram sits on, along the bottom of the price pane. */
const VOLUME_SCALE = "volume";
/** Top margin of that scale: the volume bars use the bottom quarter of the price pane. */
const VOLUME_TOP_MARGIN = 0.76;

export interface FillMarkerSpec {
  /** Fill time, unix ms. Snapped to the bar it landed in. */
  time: number;
  side: Side;
  text: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const toTime = (ms: number) => (ms / 1000) as UTCTimestamp;
const fromTime = (time: Time) => (time as number) * 1000;

interface IndicatorSeries {
  id: IndicatorId;
  plots: { plot: IndicatorPlot; api: ISeriesApi<"Line"> | ISeriesApi<"Histogram"> }[];
}

export class ChartController {
  readonly chart: IChartApi;
  private main: ISeriesApi<SeriesType>;
  private markers: ISeriesMarkersPluginApi<Time>;
  private bars: Candle[] = [];
  private chartType: ChartType;
  private precision = 2;
  private daily = false;
  private seriesVisible = true;
  private indicators: IndicatorSeries[] = [];
  private priceLineSpecs: PriceLineSpec[] = [];
  private priceLines: IPriceLine[] = [];
  private fillSpecs: FillMarkerSpec[] = [];
  private plotCache = new Map<IndicatorId, IndicatorPlot[]>();
  private hiddenIndicators = new Set<IndicatorId>();
  private barSpan = 60_000;
  private indicatorIds: IndicatorId[] = [];
  private indicatorConfig: IndicatorConfig = {};
  private barListeners = new Set<() => void>();
  private readonly container: HTMLElement;
  private watermark: ITextWatermarkPluginApi<Time> | null = null;
  private watermarkText: [string, string] | null = null;
  private readonly stopTheme: () => void;
  /** The user's drawings, painted on the price series. */
  readonly drawings: DrawingLayer;

  constructor(
    container: HTMLElement,
    options: { chartType: ChartType; indicators: IndicatorId[]; indicatorConfig?: IndicatorConfig },
  ) {
    this.container = container;
    this.chartType = options.chartType;
    this.indicatorConfig = options.indicatorConfig ?? {};
    const theme = this.themeOptions();
    this.chart = createChart(container, {
      autoSize: true,
      ...theme,
      // Leave room at the bottom of the price pane for the volume overlay.
      rightPriceScale: { ...theme.rightPriceScale, scaleMargins: { top: 0.08, bottom: 0.2 } },
      crosshair: { ...theme.crosshair, mode: CrosshairMode.Normal },
      timeScale: {
        ...theme.timeScale,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
        barSpacing: 8,
        minBarSpacing: 0.5,
        tickMarkFormatter: (time: Time, type: TickMarkType) => this.formatTick(time, type),
      },
      localization: { timeFormatter: (time: Time) => this.formatCrosshairTime(time) },
    });
    this.stopTheme = onChartThemeChange(() => this.applyTheme());
    this.main = this.createMainSeries();
    this.markers = createSeriesMarkers(this.main, []);
    this.drawings = new DrawingLayer({
      chart: this.chart,
      container,
      bars: () => this.bars,
      barSpan: () => this.barSpan,
      precision: () => this.precision,
      formatTime: (ms) => this.formatCrosshairTime(toTime(ms)),
    });
    this.drawings.attachTo(this.main);
    this.setIndicators(options.indicators);
  }

  destroy() {
    this.stopTheme();
    this.barListeners.clear();
    this.drawings.destroy();
    this.chart.remove();
  }

  // ---- Data -------------------------------------------------------------------------------

  /**
   * Replaces all bars (new pair or interval) and jumps to the latest. With `keepView` the visible
   * range stays where it is (bar replay stepping back a candle).
   */
  setBars(bars: Candle[], options: { keepView?: boolean } = {}) {
    this.bars = bars.slice();
    this.applyAllData();
    this.applyTradeVolumeData();
    if (!options.keepView) this.chart.timeScale().scrollToRealTime();
    this.emitBars();
  }

  /** Adds older history in front. Bars that overlap what's loaded are dropped. */
  prependBars(older: Candle[]) {
    const first = this.bars[0]?.time ?? Infinity;
    const fresh = older.filter((b) => b.time < first);
    if (!fresh.length) return;
    this.bars = [...fresh, ...this.bars];
    this.applyAllData();
    this.emitBars();
  }

  /** Live update of the forming bar, or a new bar after it. Older bars are ignored. */
  updateBar(bar: Candle) {
    const last = this.bars.at(-1);
    if (!last || bar.time < last.time) return;
    const appended = bar.time > last.time;
    if (appended) this.bars.push(bar);
    else this.bars[this.bars.length - 1] = bar;

    this.updateMainPoint(bar);
    const index = this.bars.length - 1;
    for (const indicator of this.indicators) {
      const plots = computeIndicator(indicator.id, this.bars, this.indicatorConfig[indicator.id]);
      this.plotCache.set(indicator.id, plots);
      indicator.plots.forEach(({ api }, i) => {
        api.update(this.plotPoint(plots[i], index) as never);
      });
    }
    if (appended) this.applyMarkers();
    // The forming bar's volume grew, so its buy/sell split bars track it.
    const point = this.tradeVolumePoint(bar);
    if (point && this.sellVolSeries && this.buyVolSeries) {
      this.sellVolSeries.update(point.sell);
      this.buyVolSeries.update(point.buy);
    }
    this.emitBars();
  }

  lastBar(): Candle | null {
    return this.bars.at(-1) ?? null;
  }

  oldestTime(): number | null {
    return this.bars[0]?.time ?? null;
  }

  hasBars(): boolean {
    return this.bars.length > 0;
  }

  /** A copy of every loaded bar (bar replay snapshots the full set before truncating). */
  allBars(): Candle[] {
    return this.bars.slice();
  }

  /** The bars inside the visible range (the volume profile is computed over these). */
  visibleBars(): Candle[] {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range) return [];
    const from = Math.max(0, Math.ceil(range.from));
    const to = Math.min(this.bars.length - 1, Math.floor(range.to));
    return from > to ? [] : this.bars.slice(from, to + 1);
  }

  // ---- Compare series -----------------------------------------------------------------------

  private compareSeries: ISeriesApi<"Line"> | null = null;
  private compareBars: Candle[] = [];

  /** Shows another pair as a line on the price pane (use the percent scale to compare them). */
  setCompareBars(bars: Candle[]) {
    this.compareSeries ??= this.chart.addSeries(
      LineSeries,
      {
        color: CHART_THEME.compare,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
        priceFormat: this.priceFormat(),
      },
      0,
    );
    this.compareBars = bars.slice();
    this.compareSeries.setData(bars.map((b) => ({ time: toTime(b.time), value: b.close })));
  }

  updateCompareBar(bar: Candle) {
    const last = this.compareBars.at(-1);
    if (!this.compareSeries || !last || bar.time < last.time) return;
    if (bar.time > last.time) this.compareBars.push(bar);
    else this.compareBars[this.compareBars.length - 1] = bar;
    this.compareSeries.update({ time: toTime(bar.time), value: bar.close });
  }

  clearCompare() {
    if (!this.compareSeries) return;
    this.chart.removeSeries(this.compareSeries);
    this.compareSeries = null;
    this.compareBars = [];
  }

  // ---- Navigation helpers ---------------------------------------------------------------------

  /** Centers the view on the bar at `ms`, keeping the current zoom. */
  scrollToTime(ms: number) {
    const bar = this.barAt(ms);
    if (!bar) return;
    const index = this.bars.indexOf(bar);
    const timeScale = this.chart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    const half = range ? Math.max(10, (range.to - range.from) / 2) : 60;
    timeScale.setVisibleLogicalRange({ from: index - half, to: index + half });
  }

  /** Index of the leftmost visible bar (where bar replay starts). */
  visibleFromIndex(): number | null {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    if (!range || !this.bars.length) return null;
    return Math.min(this.bars.length - 1, Math.max(0, Math.floor(range.from)));
  }

  // ---- Overlay coordinates (liquidity heatmap) ------------------------------------------------

  /**
   * X of a unix-ms moment, interpolated inside its bar (null while off scale).
   * logicalToCoordinate only takes whole bar indexes, so the fraction is added as bar spacing.
   */
  msToX(ms: number): number | null {
    const bar = this.barAt(ms);
    if (!bar) return null;
    const index = this.bars.indexOf(bar);
    const timeScale = this.chart.timeScale();
    const base = timeScale.logicalToCoordinate(index as Logical);
    if (base === null) return null;
    return base + ((ms - bar.time) / this.barSpan) * timeScale.options().barSpacing;
  }

  /** Y of a price on the main pane (null while off scale). */
  priceToY(price: number): number | null {
    return this.main.priceToCoordinate(price);
  }

  /** The price at a Y of the main pane (null while the scale is empty). */
  yToPrice(y: number): number | null {
    return this.main.coordinateToPrice(y);
  }

  /** Width of the price axis on the right, so overlays can stop short of it. */
  priceAxisWidth(): number {
    return this.chart.priceScale("right").width();
  }

  /** Width and height of the price pane (excludes the price axis). */
  paneMetrics(): { width: number; height: number } {
    const size = this.chart.paneSize(0);
    return { width: size.width, height: size.height };
  }

  // ---- Appearance -------------------------------------------------------------------------

  setInterval(interval: Interval) {
    this.daily = isDailyOrLonger(interval);
    this.barSpan = intervalMs(interval) ?? 7 * 86_400_000;
    this.chart.applyOptions({ timeScale: { timeVisible: !this.daily } });
  }

  setPrecision(precision: number) {
    if (precision === this.precision) return;
    this.precision = precision;
    this.main.applyOptions({ priceFormat: this.priceFormat() });
    for (const indicator of this.indicators) {
      for (const { plot, api } of indicator.plots) {
        if (!plot.volume && indicator.id !== "RSI") api.applyOptions({ priceFormat: this.priceFormat() });
      }
    }
  }

  setChartType(type: ChartType) {
    if (type === this.chartType) return;
    this.chartType = type;
    this.rebuildMainSeries();
  }

  /**
   * A faint symbol and timeframe in the middle of the price pane, like a pro terminal's watermark.
   * Pass null to remove it.
   */
  setWatermark(title: string | null, subtitle = "") {
    this.watermarkText = title ? [title, subtitle] : null;
    const options = {
      visible: !!title,
      horzAlign: "center" as const,
      vertAlign: "center" as const,
      lines: title
        ? [
            { text: title, color: CHART_THEME.watermark, fontSize: 72, fontStyle: "600", fontFamily: FONT_FAMILY, lineHeight: 80 },
            { text: subtitle, color: CHART_THEME.watermark, fontSize: 20, fontStyle: "500", fontFamily: FONT_FAMILY },
          ]
        : [],
    };
    if (this.watermark) this.watermark.applyOptions(options);
    else if (title) this.watermark = createTextWatermark(this.chart.panes()[0], options);
  }

  private rebuildMainSeries() {
    this.markers.detach();
    this.drawings.detach();
    this.chart.removeSeries(this.main);
    this.priceLines = [];
    this.main = this.createMainSeries();
    this.markers = createSeriesMarkers(this.main, []);
    this.drawings.attachTo(this.main);
    this.setMainData();
    this.applyPriceLines();
    this.applyMarkers();
  }

  /** Colours and finish of the canvas, from CHART_THEME (re-applied when the theme changes). */
  private themeOptions() {
    const t = CHART_THEME;
    const line = { color: t.crosshair, width: 1 as const, style: LineStyle.LargeDashed, labelBackgroundColor: t.labelBg };
    return {
      layout: {
        background: { type: ColorType.VerticalGradient, topColor: t.bgTop, bottomColor: t.bg } as const,
        textColor: t.text,
        fontFamily: FONT_FAMILY,
        fontSize: 11,
        panes: { separatorColor: t.border, separatorHoverColor: t.accentSoft },
      },
      grid: {
        vertLines: { color: t.gridVert },
        horzLines: { color: t.grid },
      },
      // No axis border lines: the scales sit flush, as in modern terminals.
      rightPriceScale: { borderVisible: false, textColor: t.text, entireTextOnly: true },
      crosshair: { vertLine: line, horzLine: line },
      timeScale: { borderVisible: false },
    };
  }

  /** Repaints everything with the current CHART_THEME after a light/dark switch. */
  private applyTheme() {
    this.chart.applyOptions(this.themeOptions());
    this.rebuildMainSeries();
    // Indicator colours (volume up/down etc.) are computed from the theme, so recompute them.
    this.setIndicators(this.indicatorIds);
    this.compareSeries?.applyOptions({ color: CHART_THEME.compare });
    if (this.watermarkText) this.setWatermark(...this.watermarkText);
  }

  setSeriesVisible(visible: boolean) {
    this.seriesVisible = visible;
    this.main.applyOptions({ visible });
  }

  /** New periods / colours: rebuilds the indicator series with them. */
  setIndicatorConfig(config: IndicatorConfig) {
    this.indicatorConfig = config;
    this.setIndicators(this.indicatorIds);
  }

  /** Rebuilds every indicator series; sub-pane indicators get one pane each, in order. */
  setIndicators(ids: IndicatorId[]) {
    this.indicatorIds = ids.slice();
    for (const indicator of this.indicators) {
      for (const { api } of indicator.plots) this.chart.removeSeries(api);
    }
    this.indicators = [];
    this.plotCache.clear();

    for (const id of ids) {
      const def = indicatorDef(id);
      // Empty panes are removed with their last series, so a new sub pane goes at the end.
      const paneIndex = def.pane === "main" ? 0 : this.chart.panes().length;
      const plots = computeIndicator(id, this.bars, this.indicatorConfig[id]).map((plot) => {
        const common = {
          color: plot.color,
          visible: !this.hiddenIndicators.has(id),
          priceLineVisible: false,
          lastValueVisible: !def.bottomOverlay && (plot.type === "histogram" || def.pane === "sub"),
          ...(def.bottomOverlay ? { priceScaleId: VOLUME_SCALE } : {}),
          priceFormat: plot.volume
            ? ({ type: "volume" } as const)
            : id === "RSI"
              ? ({ type: "price", precision: 2, minMove: 0.01 } as const)
              : this.priceFormat(),
        };
        const api =
          plot.type === "histogram"
            ? this.chart.addSeries(HistogramSeries, common, paneIndex)
            : this.chart.addSeries(
                LineSeries,
                { ...common, lineWidth: 1, crosshairMarkerVisible: false },
                paneIndex,
              );
        for (const level of plot.levels ?? []) {
          api.createPriceLine({
            price: level,
            color: CHART_THEME.text,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: false,
            title: "",
          });
        }
        if (def.bottomOverlay) api.priceScale().applyOptions({ scaleMargins: { top: VOLUME_TOP_MARGIN, bottom: 0 } });
        return { plot, api };
      });
      this.indicators.push({ id, plots });
    }

    this.indicators.forEach((indicator) => this.setIndicatorData(indicator));
    this.rebuildTradeVolume();
    const panes = this.chart.panes();
    panes.forEach((pane, i) => pane.setStretchFactor(i === 0 ? 3 : 1));
  }

  // ---- Buy / sell split of the volume bars ----------------------------------------------------
  // Live aggressor volume per bar (from the trade stream): the bar is repainted in full colour,
  // red for the whole bar and green for the bought share, stacked over the indicator's own bar.

  private tradeVol = new Map<number, { buy: number; sell: number }>();
  private sellVolSeries: ISeriesApi<"Histogram"> | null = null;
  private buyVolSeries: ISeriesApi<"Histogram"> | null = null;

  /** Records a bar's aggressor totals and repaints its split. */
  setTradeVolume(time: number, buy: number, sell: number) {
    this.tradeVol.set(time, { buy, sell });
    const bar = this.barAt(time);
    if (!bar || !this.sellVolSeries || !this.buyVolSeries) return;
    const point = this.tradeVolumePoint(bar);
    if (!point) return;
    this.sellVolSeries.update(point.sell);
    this.buyVolSeries.update(point.buy);
  }

  clearTradeVolume() {
    this.tradeVol.clear();
    this.sellVolSeries?.setData([]);
    this.buyVolSeries?.setData([]);
  }

  /** Split bar heights on the volume scale: total in red, the bought share in green on top. */
  private tradeVolumePoint(bar: Candle) {
    const split = this.tradeVol.get(bar.time);
    if (!split || !(split.buy + split.sell > 0)) return null;
    const time = toTime(bar.time);
    return {
      sell: { time, value: bar.volume },
      buy: { time, value: (bar.volume * split.buy) / (split.buy + split.sell) },
    };
  }

  private applyTradeVolumeData() {
    if (!this.sellVolSeries || !this.buyVolSeries) return;
    const points = this.bars.map((bar) => this.tradeVolumePoint(bar)).filter((p) => p !== null);
    this.sellVolSeries.setData(points.map((p) => p.sell));
    this.buyVolSeries.setData(points.map((p) => p.buy));
  }

  /** (Re)creates the split series; they exist only while the volume indicator is active. */
  private rebuildTradeVolume() {
    for (const series of [this.sellVolSeries, this.buyVolSeries]) {
      if (series) this.chart.removeSeries(series);
    }
    this.sellVolSeries = null;
    this.buyVolSeries = null;
    if (!this.indicatorIds.includes("VOL")) return;
    const make = (color: string) => {
      const api = this.chart.addSeries(
        HistogramSeries,
        {
          color,
          priceScaleId: VOLUME_SCALE,
          priceLineVisible: false,
          lastValueVisible: false,
          visible: !this.hiddenIndicators.has("VOL"),
          priceFormat: { type: "volume" },
        },
        0,
      );
      api.priceScale().applyOptions({ scaleMargins: { top: VOLUME_TOP_MARGIN, bottom: 0 } });
      return api;
    };
    this.sellVolSeries = make(CHART_THEME.down);
    this.buyVolSeries = make(CHART_THEME.up);
    this.applyTradeVolumeData();
  }

  /** Indicator values at the bar under the crosshair, or at the latest bar when `time` is null. */
  indicatorLegend(time: number | null): IndicatorLegend[] {
    const bar = time === null ? this.lastBar() : this.barAt(time);
    const index = bar ? this.bars.indexOf(bar) : -1;
    return this.indicators.map(({ id }) => {
      const plots = this.plotCache.get(id) ?? [];
      return {
        def: indicatorDef(id),
        params: paramsLabel(id, this.indicatorConfig[id]),
        visible: !this.hiddenIndicators.has(id),
        values: plots
          .filter((plot) => plot.legend !== false)
          .map((plot) => ({
            color: plot.colors?.[index] ?? plot.color,
            value: index < 0 ? null : (plot.values[index] ?? null),
            volume: plot.volume === true,
          })),
      };
    });
  }

  setIndicatorVisible(id: IndicatorId, visible: boolean) {
    if (visible) this.hiddenIndicators.delete(id);
    else this.hiddenIndicators.add(id);
    const indicator = this.indicators.find((item) => item.id === id);
    for (const { api } of indicator?.plots ?? []) api.applyOptions({ visible });
    if (id === "VOL") {
      this.sellVolSeries?.applyOptions({ visible });
      this.buyVolSeries?.applyOptions({ visible });
    }
  }

  // ---- Drawing tools and scale ------------------------------------------------------------

  /** Magnet snaps the crosshair to the bar's open, high, low or close. */
  setMagnet(on: boolean) {
    this.chart.applyOptions({ crosshair: { mode: on ? CrosshairMode.MagnetOHLC : CrosshairMode.Normal } });
    this.drawings.setMagnet(on);
  }

  setScaleMode(mode: ScaleMode) {
    const value =
      mode === "percent" ? PriceScaleMode.Percentage : mode === "log" ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal;
    this.chart.priceScale("right").applyOptions({ mode: value });
  }

  setAutoScale(on: boolean) {
    this.chart.priceScale("right").applyOptions({ autoScale: on });
  }

  /** Shows the last `spanMs` of history, or everything loaded when null. */
  showSpan(spanMs: number | null) {
    const last = this.bars.at(-1);
    const first = this.bars[0];
    if (!last || !first) return;
    if (spanMs === null) {
      this.chart.timeScale().fitContent();
      return;
    }
    // A logical range keeps the usual gap to the right of the latest bar.
    const start = this.barAt(Math.max(first.time, last.time - spanMs)) ?? first;
    const lastIndex = this.bars.length - 1;
    this.chart.timeScale().setVisibleLogicalRange({ from: this.bars.indexOf(start), to: lastIndex + 8 });
  }

  /** Where the last price sits on the price axis, for the bar-close countdown under its label. */
  lastPriceLabel(): { y: number; width: number; up: boolean } | null {
    const bar = this.bars.at(-1);
    if (!bar || !this.seriesVisible) return null;
    const y = this.main.priceToCoordinate(bar.close);
    const height = this.chart.paneSize(0).height;
    if (y === null || y < 0 || y > height - 20) return null;
    return { y, width: this.chart.priceScale("right").width(), up: bar.close >= bar.open };
  }

  // ---- Trading overlays -------------------------------------------------------------------

  /** Updates lines in place when only their text or price moved (live P&L), else rebuilds them. */
  setPriceLines(specs: PriceLineSpec[]) {
    const sameShape =
      specs.length === this.priceLines.length &&
      specs.every((spec, i) => {
        const old = this.priceLineSpecs[i];
        return old && old.color === spec.color && old.dashed === spec.dashed;
      });
    this.priceLineSpecs = specs;
    if (sameShape) {
      specs.forEach((spec, i) => this.priceLines[i].applyOptions({ price: spec.price, title: spec.title }));
      return;
    }
    for (const line of this.priceLines) this.main.removePriceLine(line);
    this.priceLines = [];
    this.applyPriceLines();
  }

  setFills(specs: FillMarkerSpec[]) {
    this.fillSpecs = specs;
    this.applyMarkers();
  }

  // ---- Events -----------------------------------------------------------------------------

  /** Calls back with the bar under the crosshair, or null when the crosshair leaves the bars. */
  onCrosshair(callback: (bar: Candle | null) => void): () => void {
    const handler = (param: MouseEventParams<Time>) => {
      callback(param.time === undefined ? null : this.barAt(fromTime(param.time)));
    };
    this.chart.subscribeCrosshairMove(handler);
    return () => this.chart.unsubscribeCrosshairMove(handler);
  }

  /** Calls back when bars are loaded or the forming bar changes. */
  onBarsChange(callback: () => void): () => void {
    this.barListeners.add(callback);
    return () => this.barListeners.delete(callback);
  }

  /** True when the latest bar has been scrolled out of view to the right. */
  isScrolledBack(): boolean {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    return range !== null && this.bars.length > 0 && range.to < this.bars.length - 1;
  }

  /** Back to the latest bar, keeping the zoom. */
  scrollToLatest() {
    this.chart.timeScale().scrollToRealTime();
  }

  /** Calls back whenever the visible range scrolls or zooms. */
  onViewChange(callback: () => void): () => void {
    const timeScale = this.chart.timeScale();
    timeScale.subscribeVisibleLogicalRangeChange(callback);
    return () => timeScale.unsubscribeVisibleLogicalRangeChange(callback);
  }

  /** Calls back when the user scrolls close to the oldest loaded bar. */
  onNearOldest(callback: () => void, threshold = 30): () => void {
    const timeScale = this.chart.timeScale();
    const handler = (range: { from: number } | null) => {
      if (range && this.bars.length > 0 && range.from < threshold) callback();
    };
    timeScale.subscribeVisibleLogicalRangeChange(handler);
    return () => timeScale.unsubscribeVisibleLogicalRangeChange(handler);
  }

  /**
   * The chart as a PNG data URL, with a header (pair, interval, OHLC) drawn on top, since the
   * legend is HTML and isn't part of the canvas.
   */
  screenshot(header?: { title: string; detail: string }): string {
    const canvas = this.chart.takeScreenshot();
    const ctx = canvas.getContext("2d");
    if (header && ctx) {
      const scale = canvas.width / Math.max(1, this.container.clientWidth || canvas.width);
      ctx.save();
      ctx.scale(scale, scale);
      ctx.fillStyle = CHART_THEME.bg;
      ctx.globalAlpha = 0.75;
      ctx.fillRect(0, 0, Math.max(ctx.measureText(header.detail).width * 1.3, 320), 46);
      ctx.globalAlpha = 1;
      ctx.textBaseline = "top";
      ctx.fillStyle = CHART_THEME.strong;
      ctx.font = `600 14px ${FONT_FAMILY}`;
      ctx.fillText(header.title, 10, 8);
      ctx.fillStyle = CHART_THEME.text;
      ctx.font = `12px ${FONT_FAMILY}`;
      ctx.fillText(header.detail, 10, 27);
      ctx.restore();
    }
    return canvas.toDataURL("image/png");
  }

  // ---- Internals --------------------------------------------------------------------------

  private priceFormat() {
    return { type: "price" as const, precision: this.precision, minMove: 1 / 10 ** this.precision };
  }

  private createMainSeries(): ISeriesApi<SeriesType> {
    const base = {
      priceFormat: this.priceFormat(),
      visible: this.seriesVisible,
      priceLineStyle: LineStyle.Dashed,
      priceLineWidth: 1 as const,
    };
    const { up, down, accent } = CHART_THEME;
    switch (this.chartType) {
      case "candles":
      case "hollow":
        return this.chart.addSeries(CandlestickSeries, {
          ...base,
          upColor: this.chartType === "hollow" ? "rgba(0, 0, 0, 0)" : up,
          downColor: down,
          borderUpColor: up,
          borderDownColor: down,
          wickUpColor: up,
          wickDownColor: down,
        });
      case "bars":
        return this.chart.addSeries(BarSeries, { ...base, upColor: up, downColor: down });
      case "line":
        return this.chart.addSeries(LineSeries, { ...base, color: accent, lineWidth: 2 });
      case "area":
        return this.chart.addSeries(AreaSeries, {
          ...base,
          lineColor: accent,
          lineWidth: 2,
          topColor: CHART_THEME.areaTop,
          bottomColor: CHART_THEME.areaBottom,
        });
    }
  }

  private isOhlc() {
    return this.chartType === "candles" || this.chartType === "hollow" || this.chartType === "bars";
  }

  private mainPoint(bar: Candle) {
    const time = toTime(bar.time);
    return this.isOhlc()
      ? { time, open: bar.open, high: bar.high, low: bar.low, close: bar.close }
      : { time, value: bar.close };
  }

  private setMainData() {
    // The series type changes with the chart style; its data shape follows `mainPoint`.
    this.main.setData(this.bars.map((b) => this.mainPoint(b)) as never);
  }

  private updateMainPoint(bar: Candle) {
    this.main.update(this.mainPoint(bar) as never);
  }

  private plotPoint(plot: IndicatorPlot, index: number) {
    const time = toTime(this.bars[index].time);
    const value = plot.values[index];
    if (value === null || value === undefined) return { time } satisfies WhitespaceData<Time>;
    return plot.colors ? { time, value, color: plot.colors[index] } : { time, value };
  }

  private emitBars() {
    this.barListeners.forEach((listener) => listener());
  }

  private setIndicatorData(indicator: IndicatorSeries) {
    const plots = computeIndicator(indicator.id, this.bars, this.indicatorConfig[indicator.id]);
    this.plotCache.set(indicator.id, plots);
    indicator.plots.forEach(({ api }, i) => {
      api.setData(this.bars.map((_, index) => this.plotPoint(plots[i], index)) as never);
    });
  }

  private applyAllData() {
    this.setMainData();
    this.indicators.forEach((indicator) => this.setIndicatorData(indicator));
    this.applyMarkers();
  }

  private applyPriceLines() {
    this.priceLines = this.priceLineSpecs.map((spec) =>
      this.main.createPriceLine({
        price: spec.price,
        color: spec.color,
        lineWidth: 1,
        lineStyle: spec.dashed ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: true,
        title: spec.title,
      }),
    );
  }

  /** Markers must sit on a bar's time, so each fill snaps to the bar it landed in. */
  private applyMarkers() {
    const markers: SeriesMarker<Time>[] = [];
    for (const fill of this.fillSpecs) {
      const bar = this.barAt(fill.time);
      if (!bar) continue;
      const buy = fill.side === "buy";
      markers.push({
        time: toTime(bar.time),
        position: buy ? "belowBar" : "aboveBar",
        shape: buy ? "arrowUp" : "arrowDown",
        color: buy ? CHART_THEME.up : CHART_THEME.down,
        text: fill.text,
      });
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    this.markers.setMarkers(markers);
  }

  /** The bar whose open time is the latest at or before `ms`. */
  private barAt(ms: number): Candle | null {
    const bars = this.bars;
    if (!bars.length || ms < bars[0].time) return null;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= ms) lo = mid;
      else hi = mid - 1;
    }
    return bars[lo];
  }

  private dateParts(time: Time) {
    const d = new Date(fromTime(time));
    return this.daily
      ? { y: d.getUTCFullYear(), mo: d.getUTCMonth(), day: d.getUTCDate(), h: 0, mi: 0, s: 0 }
      : { y: d.getFullYear(), mo: d.getMonth(), day: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
  }

  /** Axis labels in local time (UTC dates for daily and weekly bars). */
  private formatTick(time: Time, type: TickMarkType): string {
    const p = this.dateParts(time);
    switch (type) {
      case TickMarkType.Year:
        return String(p.y);
      case TickMarkType.Month:
        return MONTHS[p.mo];
      case TickMarkType.DayOfMonth:
        return String(p.day);
      case TickMarkType.Time:
        return `${pad(p.h)}:${pad(p.mi)}`;
      case TickMarkType.TimeWithSeconds:
        return `${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`;
    }
  }

  private formatCrosshairTime(time: Time): string {
    const p = this.dateParts(time);
    const date = `${p.day} ${MONTHS[p.mo]} '${String(p.y).slice(2)}`;
    return this.daily ? date : `${date}  ${pad(p.h)}:${pad(p.mi)}`;
  }
}
