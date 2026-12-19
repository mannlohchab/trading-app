// Price alerts, kept in this browser. The engine (one per terminal) watches live quotes for the
// symbols that have active alerts and fires each alert once when its level is reached.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { marketKey, pairTicker } from "./api/market";
import { subscribeQuotes } from "./api/socket";
import { formatPrice } from "./format";
import { pushNotification } from "./notifications";
import { useToast } from "../components/ui/Toast";

export type AlertCondition = "above" | "below";

export interface PriceAlert {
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

/** `last` is the pair's current price when known, to tell an alert that is already past its level. */
export function addAlert(symbol: string, condition: AlertCondition, price: number, last?: number): PriceAlert {
  const beyond = last !== undefined && last > 0 && (condition === "above" ? last >= price : last <= price);
  const alert: PriceAlert = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    symbol,
    condition,
    price,
    createdAt: Date.now(),
    triggeredAt: null,
    active: true,
    armed: !beyond,
  };
  write([alert, ...read()].slice(0, MAX));
  return alert;
}

export function removeAlert(id: string) {
  write(read().filter((a) => a.id !== id));
}

/** Re-arms a triggered alert or pauses an active one. */
export function setAlertActive(id: string, active: boolean) {
  // Re-armed alerts wait for a fresh cross too: the price is usually still beyond the level.
  write(read().map((a) => (a.id === id ? { ...a, active, ...(active ? { triggeredAt: null, armed: false } : {}) } : a)));
}

function arm(id: string) {
  write(read().map((a) => (a.id === id ? { ...a, armed: true } : a)));
}

/** Marks the alert fired; returns false when another tick got there first. */
function trigger(id: string): boolean {
  const list = read();
  const alert = list.find((a) => a.id === id);
  if (!alert || !alert.active) return false;
  write(list.map((a) => (a.id === id ? { ...a, active: false, triggeredAt: Date.now() } : a)));
  return true;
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
      for (const alert of read()) {
        if (!alert.active || alert.symbol !== quote.symbol) continue;
        const hit = alert.condition === "above" ? last >= alert.price : last <= alert.price;
        if (!hit) {
          // The price is on the near side of the level: from here, reaching it is a cross.
          if (alert.armed === false) arm(alert.id);
          continue;
        }
        if (alert.armed === false || !trigger(alert.id)) continue;
        const title = `${pairTicker(alert.symbol)} ${alert.condition} ${formatPrice(alert.price)}`;
        const body = `${alert.symbol} traded at ${formatPrice(last, quote.ticker.pricePrecision)}`;
        pushNotification({ kind: "alert", title, body });
        toast({ tone: "info", title: `Alert: ${title}`, description: body, duration: 8000 });
      }
    });
  }, [key, toast]);
}
