// TradingGurukul AI and the trading terminal. Two directions:
//  - applyTerminalCommand: what the assistant asked for (control_terminal, or the account reload
//    after a paper order) is applied to the stores the terminal reads: panels, price alerts, the
//    watchlist, the terminal's chart grid and saved layouts, the theme.
//  - terminalSnapshot: what is on the terminal now, sent with each message so "my alerts", "that
//    line" and "my position" mean what the user sees.
import type { TerminalCommandData, TurnContext } from "./api/ai";
import { requestAccountRefresh } from "./account-refresh";
import { addAlert, listAlerts, removeAlert } from "./alerts";
import { changeTerminalLayout, terminalLayout, toggleSidePanel, type BlotterTab, type DockTool, type TerminalLayout } from "./layout";
import { favoriteSymbols, setFavoriteSymbols } from "./symbol-prefs";
import { applyTerminalLayout, terminalView } from "./terminal-bridge/agent";
import { currentTerminal, withTerminal } from "./terminal-bridge/bridge";
import { setPreference } from "./theme";
import type { Account, Order } from "./types";
import { aiMarkOf } from "../components/chart/chart-control";
import { DRAWING_TOOLS, type Drawing } from "../components/chart/drawings";

type ToolName = NonNullable<NonNullable<TerminalCommandData["panels"]>["tool"]>;
type TabName = NonNullable<NonNullable<TerminalCommandData["panels"]>["blotter"]>;

const DOCK: Record<ToolName, DockTool> = { watchlist: "watchlist", order_book: "book", alerts: "alerts", flow_radar: "flow", objects: "objects", journal: "journal", community: "community" };
const TAB: Record<TabName, BlotterTab> = { positions: "positions", open_orders: "open", stop_orders: "stops", fills: "fills", order_history: "history", screener: "screener" };
const DOCK_LABEL: Record<DockTool, string> = { watchlist: "Watchlist", book: "Order book", alerts: "Price alerts", flow: "Flow radar", objects: "Objects & data", journal: "Trade journal", community: "Community" };
const TAB_LABEL: Record<BlotterTab, string> = { positions: "Positions", open: "Open orders", stops: "Stop orders", fills: "Fills", history: "Order history", screener: "Screener" };

/** The panel changes of a command, applied to a layout. Pure, so the rules can be tested. */
export function layoutAfter(layout: TerminalLayout, panels: NonNullable<TerminalCommandData["panels"]>, wide: boolean): TerminalLayout {
  let next = layout;
  if (panels.orderTicket !== undefined) next = toggleSidePanel(next, "order", panels.orderTicket, wide);
  if (panels.tool !== undefined) {
    const tool = panels.tool === null ? null : (DOCK[panels.tool] ?? null);
    // On a narrow window a tool panel takes the order ticket's place; the assistant's own panel
    // stays, since the user is talking to it.
    next = { ...next, dockTool: tool, ...(tool && !wide ? { orderOpen: false } : {}) };
  }
  if (panels.blotter !== undefined) {
    next = panels.blotter === null ? { ...next, blotterOpen: false } : { ...next, blotterOpen: true, blotterTab: TAB[panels.blotter] ?? next.blotterTab };
  }
  return next;
}

const samePrice = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9;

export type TerminalApplied = {
  /** The chart layout being arranged; `missingLayout` when no saved layout has the name asked for. */
  layout?: Promise<{ missingLayout?: string }>;
  /** A replay is on the chart, so its layout was left alone. */
  layoutRefused?: boolean;
};

/** Applies a terminal_command to the terminal. `lastPrice` tells a new alert whether the price is already past it. */
export function applyTerminalCommand(data: TerminalCommandData, lastPrice: (symbol: string) => number | undefined = () => undefined): TerminalApplied {
  const applied: TerminalApplied = {};
  if (data.theme === "dark" || data.theme === "light") setPreference(data.theme);

  if (data.alerts) {
    for (const a of data.alerts.remove ?? []) {
      for (const alert of listAlerts()) {
        if (alert.symbol === a.symbol && (a.price === undefined || samePrice(alert.price, a.price))) removeAlert(alert.id);
      }
    }
    for (const a of data.alerts.add ?? []) {
      if (!(a.price > 0) || (a.condition !== "above" && a.condition !== "below")) continue;
      // Asking twice for the same alert leaves one.
      if (listAlerts().some((x) => x.active && x.symbol === a.symbol && x.condition === a.condition && samePrice(x.price, a.price))) continue;
      addAlert(a.symbol, a.condition, a.price, lastPrice(a.symbol));
    }
  }

  if (data.watchlist) setFavoriteSymbols(data.watchlist.add ?? [], data.watchlist.remove ?? []);

  if (data.layout) {
    const layout = data.layout;
    const t = currentTerminal();
    if (t?.replay) applied.layoutRefused = true;
    else if (t) applied.layout = applyTerminalLayout(t, layout);
    // Still opening: the layout is applied as soon as the terminal is there.
    else applied.layout = new Promise((resolve, reject) => withTerminal((late) => applyTerminalLayout(late, layout).then(resolve, reject)));
  }

  if (data.panels) changeTerminalLayout((layout, wide) => layoutAfter(layout, data.panels!, wide));
  if (data.refreshAccount) requestAccountRefresh();
  return applied;
}

// ---- What is on the terminal ----------------------------------------------------------------------

const TOOL_NAME = new Map<string, string>(DRAWING_TOOLS.map((t) => [t.id, t.label.toLowerCase()]));
const round = (value: number) => Number(value.toPrecision(8));

/** A drawing as the assistant is told about it: the tool, its prices and its text. */
export function describeDrawing(d: Drawing): NonNullable<NonNullable<TurnContext["terminal"]>["drawings"]>[number] {
  const prices = [...new Set(d.points.map((p) => round(p.price)).filter((p) => p > 0))].slice(0, 3);
  const text = d.text?.replace(/[\r\n\t"`]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return { tool: (TOOL_NAME.get(d.kind) ?? "drawing").replace(/[^a-z ]/g, "").slice(0, 30), prices, ...(text ? { text } : {}), ...(aiMarkOf(d) ? { byAi: true } : {}) };
}

/** A drawing made with one of the terminal's tools the assistant has no name of its own for. */
const describeOther = (tool: string, pts: { p?: number }[]) => ({
  tool: tool.toLowerCase().replace(/[^a-z]+/g, " ").trim().slice(0, 30) || "drawing",
  prices: [...new Set(pts.map((p) => round(p.p ?? 0)).filter((p) => p > 0))].slice(0, 3),
});

/**
 * The terminal as it is now, for the assistant: open panels, the charts on screen, alerts, the
 * watchlist, saved layouts, the drawings on this pair and the paper account. Bounded, so a busy
 * terminal cannot crowd the message out.
 */
export function terminalSnapshot(input: { symbol: string; price?: number; account: Account | null; workingOrders: Order[] }): NonNullable<TurnContext["terminal"]> {
  const layout = terminalLayout();
  const panels = [
    layout.aiOpen ? "TradingGurukul AI" : "",
    layout.orderOpen ? "Order ticket" : "",
    layout.dockTool ? DOCK_LABEL[layout.dockTool] : "",
    layout.blotterOpen ? `Paper trading (${TAB_LABEL[layout.blotterTab]})` : "",
  ].filter(Boolean);
  const t = currentTerminal();
  const view = t ? terminalView(t, input.symbol) : null;
  if (view) panels.push(...view.panels);
  const charts = (view?.charts ?? []).filter((c) => /^[A-Z0-9]{2,30} [0-9a-zA-Z]{1,4}$/.test(c)).slice(0, 8);
  const ok = (symbol: string) => /^[A-Z0-9]{2,30}$/.test(symbol);
  // This pair's alerts first, then the others.
  const alerts = [...listAlerts()]
    .filter((a) => ok(a.symbol) && a.price > 0)
    .sort((a, b) => Number(b.symbol === input.symbol) - Number(a.symbol === input.symbol))
    .slice(0, 12)
    .map((a) => ({ symbol: a.symbol, condition: a.condition, price: a.price, active: a.active && a.triggeredAt === null }));
  const account = input.account;
  return {
    ...(input.price && input.price > 0 ? { price: input.price } : {}),
    panels,
    ...(charts.length ? { charts } : {}),
    alerts,
    watchlist: favoriteSymbols().filter(ok).slice(0, 20),
    layouts: (view?.layouts ?? []).map((name) => name.trim().slice(0, 40)).filter(Boolean).slice(0, 10),
    drawings: (view?.drawings ?? []).slice(-15).map((d) => (d.drawing ? describeDrawing(d.drawing) : describeOther(d.tool, d.raw.pts))),
    ...(account && account.equity !== null
      ? {
          account: {
            equity: round(account.equity),
            available: round(account.available),
            positions: account.positions.filter((p) => ok(p.symbol) && p.size > 0 && p.entryPrice > 0).slice(0, 8).map((p) => ({
              symbol: p.symbol,
              quantity: p.size,
              entry: p.entryPrice,
              ...(p.unrealizedPnl !== null ? { unrealized: Number(p.unrealizedPnl.toFixed(2)) } : {}),
            })),
            orders: input.workingOrders.filter((o) => ok(o.symbol) && o.size > 0).slice(0, 8).map((o) => ({
              symbol: o.symbol,
              side: o.side,
              type: o.type === "stop-limit" ? "stop" : o.type,
              ...(o.type === "stop-limit" && o.stopPrice ? { price: o.stopPrice }
                : o.price !== null && o.price > 0 ? { price: o.price } : {}),
              quantity: o.size,
            })),
          },
        }
      : {}),
  };
}
