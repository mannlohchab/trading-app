// Answers the terminal's alert and paper-trading requests from the app: its price alerts
// (lib/alerts.ts) and paper account (lib/trading-store.tsx) instead of the terminal's own server
// routes, so both show and work on the chart. Other requests still go to the server.
import { addAlert, listAlerts, onAlertsChange, removeAlert, updateAlert, type AlertCondition, type AlertOp, type AlertOptions, type PriceAlert } from "../alerts";
import { requestAccountRefresh } from "../account-refresh";
import { humanizeApiError } from "../api/client";
import { editOrder, setProtection, type OrderEdit, type Protection } from "../api/paper-orders";
import { paperTradeRules, triggerPriceOf, type PaperTradeRules } from "../paper-blotter";
import { paperContractSize } from "../paper-sizing";
import { exchangeOf } from "../api/market";
import type { ChartTrade } from "../trade-focus";
import type { ActionResult } from "../trading-store";
import type { Fill, Order, Position } from "../types";
import type { TerminalApp } from "./bridge";
import { toTerminalKey } from "./convert";

export type HostTrading = {
  accountId?: string;
  positions: Position[];
  /** Working orders: limit, market and stop. */
  working: Order[];
  fills: Fill[];
  closePosition(id: string): Promise<ActionResult>;
  cancelOrder(id: string): Promise<ActionResult>;
  /** The one trade to show ("View on chart"); without it, all of them. `covers`: where the page's controls lie over the terminal. */
  focus?: { trade: ChartTrade; hidden: boolean; view: number; covers?: { x: number; y: number; w: number; h: number }[] } | null;
};

export type HostDeps = {
  alerts: {
    list(): PriceAlert[];
    add(symbol: string, condition: AlertCondition, price: number, last?: number, options?: AlertOptions): PriceAlert;
    update(id: string, price: number, options: AlertOptions, last?: number): PriceAlert | null;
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
      alerts: { list: listAlerts, add: addAlert, update: updateAlert, remove: removeAlert },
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

type AlertBody = {
  key?: string; kind?: string; status?: string;
  params?: { op?: AlertOp; value?: number; sound?: AlertOptions["sound"] };
  repeat?: "once" | "every"; cooldown?: number; expires?: number | null; name?: string; message?: string; channels?: string[];
};

/** The dialog's settings in a request; only what it sent, so a dragged line keeps the rest. Times there are seconds. */
function optionsOf(r: AlertBody): AlertOptions {
  const sent: AlertOptions = {
    op: r.params?.op, sound: r.params?.sound, repeat: r.repeat, cooldown: r.cooldown, name: r.name, message: r.message, channels: r.channels,
    expires: r.expires === undefined ? undefined : r.expires && r.expires * 1000,
  };
  return Object.fromEntries(Object.entries(sent).filter(([, v]) => v !== undefined));
}

const money = (v: number | null) => v == null ? "—" : `${v < 0 ? "-" : v > 0 ? "+" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`;

export function createHostApi({ alerts, trading, keyOf, lastPrice }: HostDeps): HostApi {
  const row = (a: PriceAlert) => ({
    id: a.id,
    key: keyOf(a.symbol),
    symbol: a.symbol,
    kind: "price",
    status: a.active ? "active" : "triggered",
    // An alert from the panel or the AI fires on reaching the level from the other side: a crossing.
    params: { op: a.op ?? (a.condition === "above" ? "cross_up" : "cross_down"), value: a.price, sound: a.sound },
    name: a.name ?? "",
    message: a.message ?? "",
    repeat: a.repeat ?? "once",
    cooldown: a.cooldown ?? 60,
    expires: a.expires ? a.expires / 1000 : null,
    channels: a.channels,
  });

  const priceOf = (params: AlertBody["params"]) => {
    const price = Number(params?.value);
    if (!(price > 0)) throw new Error("Enter a price above zero");
    return price;
  };

  function add(key: string, request: AlertBody) {
    const price = priceOf(request.params);
    if (!key) throw new Error("Choose a pair first");
    const last = lastPrice(key);
    const op = request.params?.op ?? "cross";
    const condition: AlertCondition = op === "above" || op === "cross_up" ? "above" : op === "below" || op === "cross_down" ? "below" : last !== undefined && last > price ? "below" : "above";
    return row(alerts.add(key.slice(key.indexOf(":") + 1), condition, price, last, { ...optionsOf(request), op }));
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

    // Watched in this browser: there is nothing on the server to send mail or messages from.
    if (route === "/api/alerts/channels") return Promise.resolve({ app: true, browser: true, email: false, telegram: false, webhook: false });
    if (route === "/api/alerts") {
      if (method === "GET") return alerts.list().map(row);
      if (request.kind !== "price") throw new Error("Only price alerts can be set here");
      return add(request.key ?? "", request);
    }
    const alertId = /^\/api\/alerts\/([a-z0-9-]+)$/.exec(route)?.[1];
    const alert = alertId && alerts.list().find((a) => a.id === alertId);
    if (alert && method === "DELETE") {
      alerts.remove(alert.id);
      return {};
    }
    if (alert && method === "PUT" && request.params) {
      const next = alerts.update(alert.id, priceOf(request.params), optionsOf(request), lastPrice(keyOf(alert.symbol)));
      return next ? row(next) : {};
    }

    if (route === "/api/paper/chart" && method === "GET") {
      const keys = new Set((new URLSearchParams(query).get("keys") ?? "").split(","));
      const t = trading();
      const on = <T extends { symbol: string; exchange?: string }>(list: T[]) => list
        .map((x) => ({ x, key: x.exchange ? toTerminalKey(x.symbol, x.exchange) : keyOf(x.symbol) }))
        .filter(({ key }) => keys.has(key));
      const positions = on(t.positions);
      const orders = on(t.working);
      const focus = t.focus ? on([t.focus.trade])[0] : undefined;
      const build = async () => {
        const active = new Map([...positions, ...orders, ...(focus ? [focus] : [])].map(({ x, key }) => [key, x]));
        const meta: Record<string, Partial<PaperTradeRules>> = Object.fromEntries(await Promise.all([...active].map(async ([key, x]) => {
          const exchange = x.exchange ?? (key.startsWith("FX:") ? "FOREX" : exchangeOf(x.symbol));
          const rules = t.accountId ? await paperTradeRules(t.accountId, exchange, x.symbol).catch(() => null) : null;
          return [key, rules ?? { contractSize: paperContractSize(x.symbol, exchange) }];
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
              id: x.id, key, side: x.side.toUpperCase(), kind: x.type,
              otype: { limit: "LIMIT", stop: "SL-M", "stop-limit": "SL", market: "MARKET" }[x.type],
              price: x.type === "stop" ? null : x.price,
              trigger: triggerPriceOf(x), sl: x.stopLoss, tp: x.takeProfit, reduceOnly: x.reduceOnly,
              triggered: !!x.triggeredAt || x.filledSize > 0, editable: !x.source || x.source === "USER",
              qty: x.size - x.filledSize, status: x.rawStatus ?? "OPEN",
            })),
          fills: on(t.fills).map(({ x, key }) => ({ key, side: x.side.toUpperCase(), qty: x.size, price: x.price, ts: x.time / 1000 })),
          focus: focus && {
            key: focus.key, id: focus.x.key, hidden: t.focus!.hidden, view: t.focus!.view, covers: t.focus!.covers ?? [],
            // In seconds, as the chart's candles are.
            at: focus.x.at == null ? null : focus.x.at / 1000, exitAt: focus.x.exit ? focus.x.exit.time / 1000 : null,
            // A trade from the history is no longer among the account's orders, so its levels go along.
            past: focus.x.past ? {
              side: focus.x.side.toUpperCase(), name: focus.x.name, qty: focus.x.size, price: focus.x.entry,
              sl: focus.x.stopLoss, tp: focus.x.takeProfit, status: focus.x.status,
            } : null,
          },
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
