// Price alerts, kept in this browser. The engine (one per terminal) watches live quotes for the
// symbols that have active alerts and fires each alert once when its level is reached.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { marketKey, pairTicker } from "./api/market";
import { subscribeQuotes } from "./api/socket";
import { formatPrice } from "./format";
import { pushNotification } from "./notifications";
import { currentTerminal } from "./terminal-bridge/bridge";
import { useToast } from "../components/ui/Toast";

export type AlertCondition = "above" | "below";

/** The condition chosen in the chart's alert dialog. */
export type AlertOp = "cross" | "cross_up" | "cross_down" | "above" | "below";

/** What the alert dialog sets beyond the level. Alerts from the panel or the AI have none of it. */
export interface AlertOptions {
  op?: AlertOp;
  repeat?: "once" | "every";
  /** Seconds between two firings of a repeating alert. */
  cooldown?: number;
  /** Unix ms; null or absent = open-ended. */
  expires?: number | null;
  /** Only when the user wrote their own. */
  name?: string;
  message?: string;
  channels?: string[];
  sound?: { name?: string; volume?: number; duration?: number };
}

export interface PriceAlert extends AlertOptions {
  id: string;
  symbol: string;
  condition: AlertCondition;
  price: number;
  createdAt: number;
  /** Unix ms when it fired; null while armed. */
  triggeredAt: number | null;
  active: boolean;
  /**
   * False while the price has been beyond the level ever since the alert was set: it then waits for
   * the price to come back and cross it, rather than firing at once. Missing on older alerts (armed).
   */
  armed?: boolean;
  lastFiredAt?: number;
}

const KEY = "terminal.alerts";
const MAX = 100;

const listeners = new Set<() => void>();
let cache: PriceAlert[] | null = null;

function read(): PriceAlert[] {
  if (cache) return cache;
  let list: PriceAlert[] = [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(parsed)) {
      list = parsed.filter(
        (a): a is PriceAlert =>
          !!a && typeof a === "object" && typeof a.id === "string" && typeof a.symbol === "string" &&
          (a.condition === "above" || a.condition === "below") && Number.isFinite(a.price),
      );
    }
  } catch {
    // Unreadable storage: start empty.
  }
  cache = list;
  return list;
}

function write(list: PriceAlert[]) {
  cache = list;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Full or blocked storage: alerts still work for this session.
  }
  listeners.forEach((l) => l());
}

/** The alerts as they are now, for code outside React (TradingGurukul AI's view of the terminal). */
export const listAlerts = (): PriceAlert[] => (typeof window === "undefined" ? [] : read());

/**
 * Which side of the level to watch for a condition. "Greater/Less than" fires as soon as it is true;
 * the crossing ones wait for the price to reach the level from the other side.
 */
function watchFor(op: AlertOp, price: number, last?: number): { condition: AlertCondition; armed: boolean } {
  const known = last !== undefined && last > 0;
  if (op === "above" || op === "below") return { condition: op, armed: true };
  const condition: AlertCondition = op === "cross_up" ? "above" : op === "cross_down" ? "below" : known && last > price ? "below" : "above";
  return { condition, armed: !(known && (condition === "above" ? last >= price : last <= price)) };
}

/** `last` is the pair's current price when known, to tell an alert that is already past its level. */
export function addAlert(symbol: string, condition: AlertCondition, price: number, last?: number, options: AlertOptions = {}): PriceAlert {
  const watch = options.op
    ? watchFor(options.op, price, last)
    : { condition, armed: watchFor(condition === "above" ? "cross_up" : "cross_down", price, last).armed };
  const alert: PriceAlert = {
    ...options,
    ...watch,
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    symbol,
    price,
    createdAt: Date.now(),
    triggeredAt: null,
    active: true,
  };
  write([alert, ...read()].slice(0, MAX));
  return alert;
}

/** Changes an alert in place (edited, or its line dragged) and sets it watching again. */
export function updateAlert(id: string, price: number, options: AlertOptions, last?: number): PriceAlert | null {
  const old = read().find((a) => a.id === id);
  if (!old) return null;
  const op = options.op ?? old.op ?? (old.condition === "above" ? "cross_up" : "cross_down");
  const next: PriceAlert = { ...old, ...options, ...watchFor(op, price, last), op, price, triggeredAt: null, active: true, lastFiredAt: undefined };
  write(read().map((a) => (a.id === id ? next : a)));
  return next;
}

export function removeAlert(id: string) {
  write(read().filter((a) => a.id !== id));
}

/** Re-arms a triggered alert or pauses an active one. */
export function setAlertActive(id: string, active: boolean) {
  // Re-armed alerts wait for a fresh cross too: the price is usually still beyond the level.
  write(read().map((a) => (a.id === id
    ? { ...a, active, ...(active ? { triggeredAt: null, armed: false, expires: a.expires && a.expires <= Date.now() ? null : a.expires } : {}) }
    : a)));
}

/** What one price does to an active alert: the alert as it is afterwards, and whether it goes off. */
export function onPrice(alert: PriceAlert, last: number, now: number): { alert: PriceAlert; fired: boolean } {
  if (alert.expires && now >= alert.expires) return { alert: { ...alert, active: false }, fired: false };
  const hit = alert.condition === "above" ? last >= alert.price : last <= alert.price;
  if (!hit) return { alert: alert.armed === false ? { ...alert, armed: true } : alert, fired: false };
  if (alert.armed === false) return { alert, fired: false };
  if (alert.repeat !== "every") return { alert: { ...alert, active: false, triggeredAt: now }, fired: true };
  if (alert.lastFiredAt && now - alert.lastFiredAt < (alert.cooldown ?? 60) * 1000) return { alert, fired: false };
  const next = { ...alert, triggeredAt: now, lastFiredAt: now };
  // "Greater/Less than" repeats while true; a crossing has to happen again, "Crossing" from either side.
  if (alert.op !== "above" && alert.op !== "below") next.armed = false;
  if (alert.op === "cross") next.condition = alert.condition === "above" ? "below" : "above";
  return { alert: next, fired: true };
}

const EMPTY: PriceAlert[] = [];
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Fires whenever an alert is set, removed or goes off. */
export const onAlertsChange = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useAlerts(): PriceAlert[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

/**
 * Watches live quotes for every symbol with an armed alert and fires them. Mount once in the
 * terminal (not per panel), so alerts fire with the alerts panel closed too.
 */
export function useAlertEngine() {
  const alerts = useAlerts();
  const { toast } = useToast();
  const symbols = useMemo(
    () => [...new Set(alerts.filter((a) => a.active).map((a) => a.symbol))].sort(),
    [alerts],
  );
  const key = symbols.join(",");

  useEffect(() => {
    if (!key) return;
    const watched = key.split(",");
    return subscribeQuotes(watched.map(marketKey), (quote) => {
      const last = quote.ticker.last;
      if (!(last > 0)) return;
      for (const current of read()) {
        if (!current.active || current.symbol !== quote.symbol) continue;
        const { alert, fired } = onPrice(current, last, Date.now());
        if (alert !== current) write(read().map((a) => (a.id === alert.id ? alert : a)));
        if (!fired) continue;
        const title = `${pairTicker(alert.symbol)} ${alert.name || `${alert.op === "cross" ? "crossing" : alert.condition} ${formatPrice(alert.price)}`}`;
        const body = alert.message || `${alert.symbol} traded at ${formatPrice(last, quote.ticker.pricePrecision)}`;
        pushNotification({ kind: "alert", title, body });
        // Alerts set in the dialog ring and pop up on the chart, as chosen there.
        const chart = alert.channels ? currentTerminal() : null;
        if (chart) chart.onAlert({ symbol: pairTicker(alert.symbol), message: alert.message || title, price: last, sound: alert.sound, browser: alert.channels!.includes("browser") });
        else toast({ tone: "info", title: `Alert: ${title}`, description: body, duration: 8000 });
      }
    });
  }, [key, toast]);
}
