// Answers the terminal's alert and paper-trading requests from the app: its price alerts
// (lib/alerts.ts) and paper account (lib/trading-store.tsx) instead of the terminal's own server
// routes, so both show and work on the chart. Other requests still go to the server.
import { addAlert, listAlerts, onAlertsChange, removeAlert, type AlertCondition, type PriceAlert } from "../alerts";
import { requestAccountRefresh } from "../account-refresh";
import { humanizeApiError } from "../api/client";
import { editOrder, paperTradeRules, setProtection, type OrderEdit, type PaperTradeRules, type Protection } from "../api/paper-orders";
import { contractSizeFor, orderKind, triggerPriceOf, type BlotterOrder, type BlotterPosition } from "../paper-blotter";
import { exchangeOf } from "../api/market";
import type { ActionResult } from "../trading-store";
import type { Fill } from "../types";
import type { TerminalApp } from "./bridge";
import { toTerminalKey } from "./convert";

export type HostTrading = {
  accountId?: string;
  positions: BlotterPosition[];
  /** Working orders: limit, market and stop. */
  working: BlotterOrder[];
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

const money = (v: number | null) => v == null ? "—" : `${v < 0 ? "-" : v > 0 ? "+" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;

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

  async function save(run: Promise<unknown>) {
    try {
      await run;
      return {};
    } catch (error) {
      throw new Error(humanizeApiError(error));
    } finally {
      requestAccountRefresh();
    }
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
      const on = <T extends { symbol: string; exchange?: string }>(list: T[]) => list
        .map((x) => ({ x, key: x.exchange ? toTerminalKey(x.symbol, x.exchange) : keyOf(x.symbol) }))
        .filter(({ key }) => keys.has(key));
      const positions = on(t.positions);
      const orders = on(t.working);
      const build = async () => {
        const active = new Map([...positions, ...orders].map(({ x, key }) => [key, x]));
        const meta: Record<string, Partial<PaperTradeRules>> = Object.fromEntries(await Promise.all([...active].map(async ([key, x]) => {
          const exchange = x.exchange ?? (key.startsWith("FX:") ? "FOREX" : exchangeOf(x.symbol));
          const rules = t.accountId ? await paperTradeRules(t.accountId, exchange, x.symbol).catch(() => null) : null;
          return [key, rules ?? { contractSize: contractSizeFor(x.symbol, exchange) }];
        })));
        return {
          meta,
          positions: positions.map(({ x, key }) => {
            const trailing = orders.find((o) => o.key === key && o.x.source === "PROTECTIVE" &&
              o.x.side !== (x.side === "long" ? "buy" : "sell") && o.x.trailingDistance != null);
            const usdQuote = x.quoteAsset ? ["USD", "USDT"].includes(x.quoteAsset) : !meta[key]?.contractSize || x.symbol.endsWith("USD");
            const fx = x.conversionRate ?? meta[key]?.conversionRate ?? (usdQuote ? 1 : null);
            return {
              id: x.id, key, qty: x.side === "long" ? x.size : -x.size, avg: x.entryPrice,
              mark: x.markPrice, fx,
              sl: x.stopLoss, tp: x.takeProfit, trailingDistance: x.trailingDistance,
              trail: trailing ? triggerPriceOf(trailing.x) : null,
            };
          }),
          orders: orders.filter(({ x }) => !x.parentOrderId && x.source !== "PROTECTIVE")
            .map(({ x, key }) => ({
              id: x.id, key, side: x.side.toUpperCase(), kind: orderKind(x),
              otype: { limit: "LIMIT", stop: "SL-M", "stop-limit": "SL", market: "MARKET" }[orderKind(x)],
              price: orderKind(x) === "stop" ? null : x.price,
              trigger: triggerPriceOf(x), sl: x.stopLoss, tp: x.takeProfit, reduceOnly: x.reduceOnly,
              triggered: !!x.triggeredAt || x.filledSize > 0, editable: !x.source || x.source === "USER",
              qty: x.size - x.filledSize, status: x.rawStatus ?? "OPEN",
            })),
          fills: on(t.fills).map(({ x, key }) => ({ key, side: x.side.toUpperCase(), qty: x.size, price: x.price, ts: x.time / 1000 })),
          hosted: true,
          fmtMoney: money,
        };
      };
      return build();
    }
    if (route === "/api/paper/close" && method === "POST") {
      const t = trading();
      const { id } = (body ?? {}) as { id?: string };
      const position = t.positions.find((p) => id ? p.id === id : keyOf(p.symbol) === request.key);
      if (!position) throw new Error("This position is already closed");
      return act(t.closePosition(position.id));
    }
    const orderId = /^\/api\/paper\/orders\/([^/]+)$/.exec(route)?.[1];
    if (orderId && method === "DELETE") return act(trading().cancelOrder(decodeURIComponent(orderId)));
    if (orderId && method === "PATCH") return save(editOrder(decodeURIComponent(orderId), body as OrderEdit));
    const protectionId = /^\/api\/paper\/positions\/([^/]+)\/protection$/.exec(route)?.[1];
    if (protectionId && method === "PUT") {
      const position = trading().positions.find((p) => p.id === decodeURIComponent(protectionId));
      if (!position) throw new Error("This position is already closed");
      const decimal = (v: number | null | undefined) => v == null ? null : String(v);
      return save(setProtection(position.id, {
        stopLoss: decimal(position.stopLoss),
        takeProfit: decimal(position.takeProfit),
        trailingDistance: decimal(position.trailingDistance),
        ...body as Partial<Protection>,
      }));
    }
    return undefined;
  };
}
