// The Chart page: our own charting terminal (public/terminal, served at /terminal/) inside the app
// shell, so the sidebar stays beside it. The pair picked elsewhere in the app (Market, Portfolio,
// News, the AI) opens in the terminal, and a pair picked in the terminal becomes the app's pair.
// The team's React chart this replaced is in git history (routes/chart.tsx before this change).
import { useEffect, useRef, useState } from "react";
import type { Route } from "./+types/chart";
import { exchangeOf, registerExchange } from "../lib/api/market";
import { useTradingStore } from "../lib/trading-store";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Chart — TradingGurukul" },
    { name: "description", content: "Charting terminal with live forex, crypto and NSE prices" },
  ];
}

/** The terminal names exchanges a little differently: our FOREX is its FX. */
const toTerminalKey = (symbol: string) => {
  const exchange = exchangeOf(symbol);
  return `${exchange === "FOREX" ? "FX" : exchange}:${symbol}`;
};
const fromTerminalExchange = (exch: string) => (exch.toUpperCase() === "FX" ? "FOREX" : exch.toUpperCase());

/** The parts of the terminal (window.terminal inside the frame) this page uses. */
type TerminalCell = { ins?: { exch?: string; symbol?: string } };
type TerminalApp = {
  activeCell?: TerminalCell;
  openSymbol: (key: string) => void;
  on: (event: "symbol", handler: (cell: TerminalCell) => void) => void;
};

export default function ChartPage() {
  const { symbol, setSymbol } = useTradingStore();
  const frame = useRef<HTMLIFrameElement>(null);
  // The pair the terminal shows (as far as this page knows), so neither side echoes the other's change.
  const shown = useRef(symbol);
  // The first pair goes in the address; later ones are switched in place, without reloading the terminal.
  const [src] = useState(() => `/terminal/?symbol=${encodeURIComponent(toTerminalKey(symbol))}`);
  const terminal = useRef<TerminalApp | null>(null);

  // The terminal boots asynchronously inside the frame: wait for it, then follow its pair.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const attach = () => {
      if (stopped) return;
      const t = (frame.current?.contentWindow as (Window & { terminal?: TerminalApp }) | null)?.terminal;
      if (!t?.activeCell) {
        timer = setTimeout(attach, 300);
        return;
      }
      terminal.current = t;
      t.on("symbol", (cell) => {
        if (cell !== t.activeCell || !cell.ins?.symbol) return;
        const next = cell.ins.symbol;
        if (cell.ins.exch) registerExchange(next, fromTerminalExchange(cell.ins.exch));
        if (next === shown.current) return;
        shown.current = next;
        setSymbol(next);
      });
    };
    attach();
    return () => {
      stopped = true;
      clearTimeout(timer);
      terminal.current = null;
    };
  }, [setSymbol]);

  // A pair chosen in the app while the Chart is open (the AI, a link): show it in the terminal.
  useEffect(() => {
    if (symbol === shown.current) return;
    shown.current = symbol;
    terminal.current?.openSymbol(toTerminalKey(symbol));
  }, [symbol]);

  return <iframe ref={frame} src={src} title="Chart" className="block h-full w-full border-0 bg-ex-bg" />;
}
