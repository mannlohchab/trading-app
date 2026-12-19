// Flow radar dock panel: large prints from the live trade stream across the top pairs by volume.
// A trade shows when its notional clears the chosen threshold; buys and sells are totalled into a
// pressure bar. History starts when the panel opens — the stream carries no past trades.
import { useEffect, useMemo, useRef, useState } from "react";
import { EXCHANGE, pairTicker } from "../../lib/api/market";
import { subscribeTrades, type TradeEvent } from "../../lib/api/socket";
import { formatCompact, formatPrice, formatTime } from "../../lib/format";
import { useTradingStore } from "../../lib/trading-store";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

const THRESHOLDS = [10_000, 25_000, 50_000, 100_000, 250_000] as const;
const THRESHOLD_KEY = "terminal.flowRadar.min";
/** The stream fans out to at most this many pairs (the socket's per-kind subscription cap). */
const PAIRS = 8;
const MAX_ROWS = 120;

interface Print {
  key: string;
  symbol: string;
  price: number;
  notional: number;
  /** Buyer was the maker → the print hit the bid → aggressive sell. */
  sell: boolean;
  time: number;
}

function savedThreshold(): number {
  const raw = typeof window === "undefined" ? null : Number(window.localStorage.getItem(THRESHOLD_KEY));
  return raw && (THRESHOLDS as readonly number[]).includes(raw) ? raw : 50_000;
}

export function FlowRadarPanel({ onClose }: { onClose: () => void }) {
  const { markets, setSymbol } = useTradingStore();
  const [threshold, setThreshold] = useState(savedThreshold);
  const [prints, setPrints] = useState<Print[]>([]);
  const thresholdRef = useRef(threshold);
  thresholdRef.current = threshold;

  // Top pairs by 24h volume; a stable key list so the subscription doesn't churn on re-sorts.
  const symbols = useMemo(
    () =>
      markets
        // Only crypto prints: the forex / NSE gateway carries no public trade tape.
        .filter((m) => m.exchange === EXCHANGE)
        .sort((a, b) => b.volume24h - a.volume24h)
        .slice(0, PAIRS)
        .map((m) => m.market)
        .sort(),
    [markets],
  );
  const keyList = symbols.join(",");

  useEffect(() => {
    if (!keyList) return;
    const pairs = keyList.split(",");
    return subscribeTrades(
      pairs.map((s) => `${EXCHANGE}:${s}`),
      (event: TradeEvent) => {
        const notional = event.price * event.quantity;
        if (notional < thresholdRef.current) return;
        setPrints((list) =>
          [
            {
              key: `${event.symbol}-${event.id}`,
              symbol: event.symbol,
              price: event.price,
              notional,
              sell: event.isBuyerMaker,
              time: event.time,
            },
            ...list,
          ].slice(0, MAX_ROWS),
        );
      },
    );
  }, [keyList]);

  const pickThreshold = (value: number) => {
    setThreshold(value);
    window.localStorage.setItem(THRESHOLD_KEY, String(value));
    setPrints((list) => list.filter((p) => p.notional >= value));
  };

  const { buys, sells } = useMemo(() => {
    let buys = 0;
    let sells = 0;
    for (const p of prints) (p.sell ? (sells += p.notional) : (buys += p.notional));
    return { buys, sells };
  }, [prints]);
  const total = buys + sells;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Flow radar"
        onClose={onClose}
        actions={
          <select
            aria-label="Minimum trade size"
            value={threshold}
            onChange={(e) => pickThreshold(Number(e.target.value))}
            className="h-6 rounded border border-ex-border-strong bg-ex-panel px-1 text-label text-ex-text focus:border-ex-accent focus:outline-none"
          >
            {THRESHOLDS.map((t) => (
              <option key={t} value={t}>
                ≥ ${formatCompact(t)}
              </option>
            ))}
          </select>
        }
      />
      {total > 0 && (
        <div className="shrink-0 border-b border-ex-border px-3 py-2">
          <div className="flex justify-between font-mono text-micro">
            <span className="text-ex-up">Buys ${formatCompact(buys)}</span>
            <span className="text-ex-down">Sells ${formatCompact(sells)}</span>
          </div>
          <div className="mt-1 flex h-1 overflow-hidden rounded bg-ex-panel-2" aria-hidden>
            <div className="bg-ex-up" style={{ width: `${(buys / total) * 100}%` }} />
            <div className="flex-1 bg-ex-down" />
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {prints.length === 0 ? (
          <EmptyState
            title="Watching the tape"
            description={`Trades of $${formatCompact(threshold)} or more across the ${PAIRS} most traded pairs appear here as they print.`}
          />
        ) : (
          <table className="w-full border-separate border-spacing-0 font-mono text-label">
            <tbody>
              {prints.map((p) => (
                <tr
                  key={p.key}
                  onClick={() => setSymbol(p.symbol)}
                  className="cursor-pointer hover:bg-ex-panel-2"
                  title={`Open ${pairTicker(p.symbol)}`}
                >
                  <td className="px-3 py-1 text-ex-muted">{formatTime(p.time)}</td>
                  <td className="py-1 font-sans font-medium text-ex-text">{pairTicker(p.symbol)}</td>
                  <td className={`py-1 text-right ${p.sell ? "text-ex-down" : "text-ex-up"}`}>{p.sell ? "SELL" : "BUY"}</td>
                  <td className={`px-3 py-1 text-right font-semibold ${p.sell ? "text-ex-down" : "text-ex-up"}`}>
                    ${formatCompact(p.notional)}
                  </td>
                  <td className="hidden pr-3 text-right text-ex-muted min-[360px]:table-cell">{formatPrice(p.price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
