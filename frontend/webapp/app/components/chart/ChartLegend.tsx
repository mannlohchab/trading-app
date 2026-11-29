import { useState, type ReactNode } from "react";
import { pairName } from "../../lib/api/market";
import { formatCompact, formatUsd } from "../../lib/format";
import { baseAsset } from "../../lib/marketAssets";
import type { Interval, Side } from "../../lib/types";
import type { IndicatorLegend } from "./chart-controller";
import { intervalLabel } from "./ChartToolbar";
import type { IndicatorId } from "./indicators";

export interface OhlcSnapshot {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ChartLegendProps {
  symbol: string;
  interval: Interval;
  ohlc: OhlcSnapshot | null;
  bid: number;
  ask: number;
  /** Decimals the pair is quoted with. */
  precision: number;
  indicators: IndicatorLegend[];
  seriesVisible: boolean;
  onToggleSeries: () => void;
  onToggleIndicatorVisible: (id: IndicatorId, visible: boolean) => void;
  onRemoveIndicator: (id: IndicatorId) => void;
  onTradeClick: (side: Side) => void;
}

export function ChartLegend({
  symbol,
  interval,
  ohlc,
  bid,
  ask,
  precision,
  indicators,
  seriesVisible,
  onToggleSeries,
  onToggleIndicatorVisible,
  onRemoveIndicator,
  onTradeClick,
}: ChartLegendProps) {
  const [indicatorsOpen, setIndicatorsOpen] = useState(true);
  const up = ohlc ? ohlc.close >= ohlc.open : true;
  const color = up ? "text-chart-up" : "text-chart-down";
  const spread = bid > 0 && ask > 0 ? Math.max(0, ask - bid) : 0;
  const change = ohlc ? ohlc.close - ohlc.open : 0;
  const changePct = ohlc && ohlc.open !== 0 ? (change / ohlc.open) * 100 : 0;

  return (
    <div className="pointer-events-none absolute left-2 top-2 z-10 flex flex-col items-start gap-1.5 text-[12px]">
      <div className="group pointer-events-auto flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="font-semibold text-chart-text">{pairName(symbol)}</span>
        <Dot />
        <span className="text-chart-text">{intervalLabel(interval)}</span>
        <Dot />
        <span className="mr-2 text-chart-text">{baseAsset(symbol)}</span>
        <RowIcon label={seriesVisible ? "Hide price" : "Show price"} onClick={onToggleSeries} hover>
          {seriesVisible ? <EyeIcon /> : <EyeOffIcon />}
        </RowIcon>
        {ohlc && (
          <span className="flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
            <Value letter="O" className={color}>{formatUsd(ohlc.open, precision)}</Value>
            <Value letter="H" className={color}>{formatUsd(ohlc.high, precision)}</Value>
            <Value letter="L" className={color}>{formatUsd(ohlc.low, precision)}</Value>
            <Value letter="C" className={color}>{formatUsd(ohlc.close, precision)}</Value>
            <span className={color}>
              {formatDelta(change, precision)} ({formatDelta(changePct, 2)}%)
            </span>
            <Value letter="V" className={color}>{formatCompact(ohlc.volume)}</Value>
          </span>
        )}
      </div>

      <div className="pointer-events-auto flex items-stretch">
        <TradeBtn side="sell" price={bid} precision={precision} onClick={() => onTradeClick("sell")} />
        <span className="flex min-w-[40px] items-center justify-center border-y border-chart-border bg-chart-bg px-1.5 font-mono text-[11px] text-chart-text">
          {spread > 0 ? formatUsd(spread, precision) : "—"}
        </span>
        <TradeBtn side="buy" price={ask} precision={precision} onClick={() => onTradeClick("buy")} />
      </div>

      {indicators.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setIndicatorsOpen((open) => !open)}
            title={indicatorsOpen ? "Hide indicator legend" : "Show indicator legend"}
            className="pointer-events-auto flex h-5 items-center gap-1 rounded border border-chart-border bg-chart-bg px-1.5 text-[11px] text-chart-text hover:bg-chart-hover"
          >
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              {indicatorsOpen ? <path d="M2.5 7.5 6 4l3.5 3.5" /> : <path d="M2.5 4.5 6 8l3.5-3.5" />}
            </svg>
            {indicators.length}
          </button>

          {indicatorsOpen &&
            indicators.map(({ def, visible, values }) => (
              <div key={def.id} className="group pointer-events-auto flex items-center gap-1.5">
                <span className={visible ? "text-chart-text" : "text-chart-muted"}>
                  {def.short} {def.params.replace(/,/g, "")}
                </span>
                {visible &&
                  values.map((v, i) => (
                    <span
                      key={i}
                      className="font-mono text-[11px]"
                      style={{ color: v.volume ? "var(--color-chart-muted)" : v.color }}
                    >
                      {v.value === null ? "∅" : v.volume ? formatCompact(v.value) : formatUsd(v.value, def.id === "RSI" ? 2 : precision)}
                    </span>
                  ))}
                <RowIcon label={visible ? "Hide" : "Show"} onClick={() => onToggleIndicatorVisible(def.id, !visible)}>
                  {visible ? <EyeIcon /> : <EyeOffIcon />}
                </RowIcon>
                <RowIcon label="Remove" onClick={() => onRemoveIndicator(def.id)}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                  </svg>
                </RowIcon>
              </div>
            ))}
        </>
      )}
    </div>
  );
}

function Dot() {
  return <span className="text-chart-muted">•</span>;
}

function Value({ letter, className, children }: { letter: string; className: string; children: ReactNode }) {
  return (
    <span>
      <span className="text-chart-text">{letter}</span>
      <span className={className}>{children}</span>
    </span>
  );
}

function TradeBtn({
  side,
  price,
  precision,
  onClick,
}: {
  side: Side;
  price: number;
  precision: number;
  onClick: () => void;
}) {
  const buy = side === "buy";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-w-[72px] flex-col items-center justify-center border px-2.5 py-0.5 leading-tight ${
        buy
          ? "rounded-r border-chart-buy text-chart-buy hover:bg-chart-buy/10"
          : "rounded-l border-chart-down text-chart-down hover:bg-chart-down/10"
      }`}
    >
      <span className="font-mono text-[13px] font-semibold">{price > 0 ? formatUsd(price, precision) : "—"}</span>
      <span className="text-[9px] font-semibold tracking-wider">{buy ? "BUY" : "SELL"}</span>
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
  children,
}: {
  label: string;
  onClick: () => void;
  /** Only show while the row is hovered. */
  hover?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`flex size-[18px] items-center justify-center rounded text-chart-muted hover:bg-chart-hover hover:text-chart-text ${
        hover ? "opacity-0 group-hover:opacity-100 focus:opacity-100" : ""
      }`}
    >
      {children}
    </button>
  );
}

function EyeIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M3 3l18 18M10.6 10.6A3 3 0 0012 15a3 3 0 002.4-4.4M6.1 6.1C3.7 7.7 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.4 4.8-1.1M9.9 4.2C10.6 4.1 11.3 4 12 4c6.5 0 10 8 10 8a18 18 0 01-3.2 4.2" />
    </svg>
  );
}
