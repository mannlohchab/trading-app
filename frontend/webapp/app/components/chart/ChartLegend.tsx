// The overlay at the top-left of the chart: pair, OHLC of the bar under the crosshair (or the
// latest), Sell/Buy at bid/ask with the spread, and the indicator rows. It follows the chart and
// the quote itself, so live updates re-render only the legend, not the whole chart.
import { useEffect, useReducer, useState, type ReactNode } from "react";
import { pairName } from "../../lib/api/market";
import { formatCompact, formatUsd } from "../../lib/format";
import { baseAsset } from "../../lib/marketAssets";
import { useQuote, useTradingStore } from "../../lib/trading-store";
import type { Candle, Interval, Side } from "../../lib/types";
import { usePriceFlash } from "../../lib/use-price-flash";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import type { ChartController } from "./chart-controller";
import { intervalLabel } from "./ChartToolbar";
import type { IndicatorId } from "./indicators";

interface ChartLegendProps {
  controller: ChartController | null;
  interval: Interval;
  /** Bumped when indicator series are rebuilt or shown/hidden, so their values are re-read. */
  indicatorsVersion: number;
  seriesVisible: boolean;
  onToggleSeries: () => void;
  onToggleIndicatorVisible: (id: IndicatorId, visible: boolean) => void;
  onRemoveIndicator: (id: IndicatorId) => void;
  onEditIndicator: (id: IndicatorId) => void;
  onTradeClick: (side: Side) => void;
}

/** The bar under the crosshair, or the latest. Re-renders on crosshair moves and bar updates. */
function useLegendBar(controller: ChartController | null): Candle | null {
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
  return hovered ?? controller?.lastBar() ?? null;
}

export function ChartLegend({
  controller,
  interval,
  indicatorsVersion,
  seriesVisible,
  onToggleSeries,
  onToggleIndicatorVisible,
  onRemoveIndicator,
  onEditIndicator,
  onTradeClick,
}: ChartLegendProps) {
  const { symbol, pricePrecision: precision } = useTradingStore();
  const [indicatorsOpen, setIndicatorsOpen] = useState(true);
  const bar = useLegendBar(controller);
  // indicatorsVersion is a prop so a rebuild re-renders this; the values come from the controller.
  void indicatorsVersion;
  const indicators = controller?.indicatorLegend(bar?.time ?? null) ?? [];

  const up = bar ? bar.close >= bar.open : true;
  const color = up ? "text-ex-up" : "text-ex-down";
  const change = bar ? bar.close - bar.open : 0;
  const changePct = bar && bar.open !== 0 ? (change / bar.open) * 100 : 0;

  return (
    <div className="pointer-events-none absolute left-2 top-2 z-(--z-overlay) flex max-w-[calc(100%-8px)] flex-col items-start gap-1.5 text-label">
      <div className="group pointer-events-auto flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="font-semibold text-ex-text">{pairName(symbol)}</span>
        <Dot />
        <span className="text-ex-muted">{intervalLabel(interval)}</span>
        <Dot />
        <span className="mr-1 text-ex-muted">{baseAsset(symbol)}</span>
        <RowIcon label={seriesVisible ? "Hide price" : "Show price"} onClick={onToggleSeries} hover={seriesVisible}>
          {seriesVisible ? <EyeIcon /> : <EyeOffIcon />}
        </RowIcon>
        {bar && (
          <span className="flex flex-wrap items-center gap-x-2 font-mono">
            <Value letter="O" className={color}>{formatUsd(bar.open, precision)}</Value>
            <Value letter="H" className={color}>{formatUsd(bar.high, precision)}</Value>
            <Value letter="L" className={color}>{formatUsd(bar.low, precision)}</Value>
            <Value letter="C" className={color}>{formatUsd(bar.close, precision)}</Value>
            <span className={color}>
              {formatDelta(change, precision)} ({formatDelta(changePct, 2)}%)
            </span>
            <Value letter="V" className={color}>{formatCompact(bar.volume)}</Value>
          </span>
        )}
      </div>

      <TradeButtons onTradeClick={onTradeClick} />

      {indicators.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setIndicatorsOpen((open) => !open)}
            aria-expanded={indicatorsOpen}
            aria-label={indicatorsOpen ? "Hide indicator legend" : "Show indicator legend"}
            className="press lg lg-hover pointer-events-auto flex h-6 items-center gap-1 rounded-md px-2 text-label text-ex-text"
          >
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              {indicatorsOpen ? <path d="M2.5 7.5 6 4l3.5 3.5" /> : <path d="M2.5 4.5 6 8l3.5-3.5" />}
            </svg>
            <span className="font-mono">{indicators.length}</span>
          </button>

          {indicatorsOpen &&
            indicators.map(({ def, params, visible, values }) => (
              <div key={def.id} className="group pointer-events-auto flex items-center gap-2">
                <span className={visible ? "text-ex-text" : "text-ex-muted"}>
                  {def.short} <span className="font-mono">{params}</span>
                </span>
                {visible &&
                  values.map((v, i) => (
                    <span key={i} className={`font-mono text-body ${v.volume ? "text-ex-muted" : ""}`} style={v.volume ? undefined : { color: v.color }}>
                      {v.value === null ? "∅" : v.volume ? formatCompact(v.value) : formatUsd(v.value, def.id === "RSI" ? 2 : precision)}
                    </span>
                  ))}
                <span className="flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                  <RowIcon label={visible ? `Hide ${def.label}` : `Show ${def.label}`} onClick={() => onToggleIndicatorVisible(def.id, !visible)}>
                    {visible ? <EyeIcon /> : <EyeOffIcon />}
                  </RowIcon>
                  <RowIcon label={`${def.label} settings`} onClick={() => onEditIndicator(def.id)}>
                    <Icon size={13} strokeWidth={1.8}>
                      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
                      <circle cx="16" cy="6" r="2" />
                      <circle cx="10" cy="12" r="2" />
                      <circle cx="18" cy="18" r="2" />
                    </Icon>
                  </RowIcon>
                  <RowIcon label={`Remove ${def.label}`} onClick={() => onRemoveIndicator(def.id)} danger>
                    <Icon size={12} strokeWidth={2}>
                      <path d="M6 6l12 12M18 6 6 18" />
                    </Icon>
                  </RowIcon>
                </span>
              </div>
            ))}
        </>
      )}
    </div>
  );
}

/** Sell at bid, the spread, Buy at ask; each price flashes as it ticks. */
function TradeButtons({ onTradeClick }: { onTradeClick: (side: Side) => void }) {
  const { symbol, pricePrecision } = useTradingStore();
  const { ticker } = useQuote();
  const current = ticker.symbol === symbol;
  const bid = current ? ticker.bid : 0;
  const ask = current ? ticker.ask : 0;
  const spread = bid > 0 && ask > 0 ? ask - bid : null;
  return (
    <div className="pointer-events-auto flex items-center gap-1">
      <TradeBtn side="sell" price={bid} precision={pricePrecision} symbol={symbol} onClick={() => onTradeClick("sell")} />
      <span className="min-w-8 px-0.5 text-center font-mono text-micro text-ex-muted" aria-label="Spread">
        {spread === null ? "" : formatUsd(spread, pricePrecision)}
      </span>
      <TradeBtn side="buy" price={ask} precision={pricePrecision} symbol={symbol} onClick={() => onTradeClick("buy")} />
    </div>
  );
}

function Dot() {
  return <span className="text-ex-muted">•</span>;
}

function Value({ letter, className, children }: { letter: string; className: string; children: ReactNode }) {
  return (
    <span>
      <span className="text-ex-text">{letter}</span>
      <span className={className}>{children}</span>
    </span>
  );
}

function TradeBtn({
  side,
  price,
  precision,
  symbol,
  onClick,
}: {
  side: Side;
  price: number;
  precision: number;
  symbol: string;
  onClick: () => void;
}) {
  const buy = side === "buy";
  const flash = usePriceFlash(price, symbol);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${buy ? "Buy" : "Sell"} at ${price > 0 ? formatUsd(price, precision) : "market"}`}
      // A glass chip tinted with its side's colour (blue buy, red sell), like a pro terminal's quick
      // trade box; it deepens on hover and squeezes on click.
      className={`press lg flex min-w-[84px] flex-col items-center justify-center rounded-lg px-2.5 py-1 leading-tight ${flash} ${
        buy
          ? "text-ex-accent-soft [--lg-tint:color-mix(in_srgb,var(--color-ex-buy)_14%,transparent)] hover:[--lg-tint:color-mix(in_srgb,var(--color-ex-buy)_26%,transparent)]"
          : "text-ex-down [--lg-tint:color-mix(in_srgb,var(--color-ex-down)_13%,transparent)] hover:[--lg-tint:color-mix(in_srgb,var(--color-ex-down)_24%,transparent)]"
      }`}
    >
      <span className="font-mono text-body font-semibold">{price > 0 ? formatUsd(price, precision) : "—"}</span>
      <span className="text-tiny font-semibold tracking-wide">{buy ? "BUY" : "SELL"}</span>
    </button>
  );
}

function formatDelta(n: number, digits = 1): string {
  const body = formatUsd(Math.abs(n), digits);
  if (n > 0) return `+${body}`;
  if (n < 0) return `-${body}`;
  return body;
}

function RowIcon({
  label,
  onClick,
  hover = false,
  danger = false,
  children,
}: {
  label: string;
  onClick: () => void;
  /** Only show while the row is hovered or focused (always on touch screens). */
  hover?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <IconButton
      label={label}
      size="xs"
      tone={danger ? "danger" : "default"}
      onClick={onClick}
      className={hover ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" : ""}
    >
      {children}
    </IconButton>
  );
}

function EyeIcon() {
  return (
    <Icon size={13} strokeWidth={1.8}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

function EyeOffIcon() {
  return (
    <Icon size={13} strokeWidth={1.8}>
      <path d="M3 3l18 18M10.6 10.6A3 3 0 0012 15a3 3 0 002.4-4.4M6.1 6.1C3.7 7.7 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.4 4.8-1.1M9.9 4.2C10.6 4.1 11.3 4 12 4c6.5 0 10 8 10 8a18 18 0 01-3.2 4.2" />
    </Icon>
  );
}
