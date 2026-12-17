// Answers the terminal's alert and paper-trading requests from the app: its price alerts
// (lib/alerts.ts) and paper account (lib/trading-store.tsx) instead of the terminal's own server
// routes, so both show and work on the chart. Other requests still go to the server.
import { addAlert, listAlerts, onAlertsChange, removeAlert, type AlertCondition, type PriceAlert } from "../alerts";
import { exchangeOf } from "../api/market";
import type { ActionResult } from "../trading-store";
import type { Fill, Order, Position } from "../types";
import type { TerminalApp } from "./bridge";
import { toTerminalKey } from "./convert";

export type HostTrading = {
  positions: Position[];
  /** Working orders: limit, market and stop. */
  working: Order[];
  fills: Fill[];
  closePosition(id: string): Promise<ActionResult>;
  cancelOrder(id: string): Promise<ActionResult>;
};

export type HostDeps = {
  alerts: {
    list(): PriceAlert[];
    add(symbol: string, condition: AlertCondition, price: number, last?: number): PriceAlert;
    remove(id: string): void;
  };
  trading(): HostTrading;
  /** The terminal's key for a pair ("BINANCE:BTCUSDT"). */
  keyOf(symbol: string): string;
  /** The last price on the terminal's chart of that pair. */
  lastPrice(key: string): number | undefined;
};

/** Puts the app's alerts and paper account on the terminal's charts, and keeps them current. */
export function connectHost(t: TerminalApp, trading: () => HostTrading): () => void {
  t.setHostApi(
    createHostApi({
      alerts: { list: listAlerts, add: addAlert, remove: removeAlert },
      trading,
      keyOf: (symbol) => toTerminalKey(symbol, exchangeOf(symbol)),
      lastPrice: (key) => {
        const chart = t.cells.find((c) => c.ins?.key === key)?.chart;
        if (!chart) return undefined;
        const { close } = chart.raw;
        return chart.live?.ltp ?? (close.length ? close[close.length - 1] : undefined);
      },
    }),
  );
  const off = onAlertsChange(() => t.emit("alerts"));
  return () => {
    off();
    t.setHostApi(null);
  };
}

/** Returns undefined for a request that is not the app's to answer. */
export type HostApi = (method: string, path: string, body?: unknown) => unknown;

type AlertBody = { key?: string; kind?: string; status?: string; params?: { op?: string; value?: number } };

const money = (v: number) => `${v < 0 ? "-" : v > 0 ? "+" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;

export function createHostApi({ alerts, trading, keyOf, lastPrice }: HostDeps): HostApi {
  const row = (a: PriceAlert) => ({
    id: a.id,
    key: keyOf(a.symbol),
    symbol: a.symbol,
    kind: "price",
    status: a.active ? "active" : "triggered",
    params: { op: a.condition, value: a.price },
    message: "",
  });

  /** "Crossing" watches the side of the level the price is not on yet. */
  function add(key: string, params: AlertBody["params"]) {
    const price = Number(params?.value);
    if (!key || !(price > 0)) throw new Error("Enter a price above zero");
    const last = lastPrice(key);
    const op = params?.op;
    const condition: AlertCondition = op === "above" || op === "below" ? op : last !== undefined && last > price ? "below" : "above";
    return row(alerts.add(key.slice(key.indexOf(":") + 1), condition, price, last));
  }

  async function act(run: Promise<ActionResult>) {
    const result = await run;
    if (!result.ok) throw new Error(result.error);
    return {};
  }

  return (method, path, body) => {
    const [route = "", query = ""] = path.split("?");
    const request = (body ?? {}) as AlertBody;

    if (route === "/api/alerts") {
      if (method === "GET") return alerts.list().map(row);
      if (request.kind !== "price") throw new Error("Only price alerts can be set here");
      return add(request.key ?? "", request.params);
    }
    const alertId = /^\/api\/alerts\/([a-z0-9-]+)$/.exec(route)?.[1];
    const alert = alertId && alerts.list().find((a) => a.id === alertId);
    if (alert && method === "DELETE") {
      alerts.remove(alert.id);
      return {};
    }
    if (alert && method === "PUT" && request.params) {
      const next = add(keyOf(alert.symbol), request.params);
      alerts.remove(alert.id);
      return next;
    }

    if (route === "/api/paper/chart" && method === "GET") {
      const keys = new Set((new URLSearchParams(query).get("keys") ?? "").split(","));
      const t = trading();
      const on = <T extends { symbol: string }>(list: T[]) => list.map((x) => ({ x, key: keyOf(x.symbol) })).filter(({ key }) => keys.has(key));
      return {
        meta: {},
        positions: on(t.positions).map(({ x, key }) => ({ id: x.id, key, qty: x.side === "long" ? x.size : -x.size, avg: x.entryPrice, mult: 1, fx: 1 })),
        orders: on(t.working)
          .filter(({ x }) => x.price !== null)
          .map(({ x, key }) => ({
            id: x.id,
            key,
            side: x.side.toUpperCase(),
            otype: x.type === "stop" ? "SL-M" : "LIMIT",
            price: x.type === "stop" ? null : x.price,
            trigger: x.type === "stop" ? x.price : null,
            qty: x.size - x.filledSize,
            status: "OPEN",
          })),
        fills: on(t.fills).map(({ x, key }) => ({ key, side: x.side.toUpperCase(), qty: x.size, price: x.price, ts: x.time / 1000 })),
        // Orders cannot be changed after they are placed: the lines show and close, but do not drag.
        fixed: true,
        fmtMoney: money,
      };
    }
    if (route === "/api/paper/close" && method === "POST") {
      const t = trading();
      const position = t.positions.find((p) => keyOf(p.symbol) === request.key);
      if (!position) throw new Error("This position is already closed");
      return act(t.closePosition(position.id));
    }
    const orderId = /^\/api\/paper\/orders\/([^/]+)$/.exec(route)?.[1];
    if (orderId && method === "DELETE") return act(trading().cancelOrder(decodeURIComponent(orderId)));
    return undefined;
  };
}
