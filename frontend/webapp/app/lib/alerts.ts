// Price alerts, kept in this browser. The engine (one per terminal) watches live quotes for the
// symbols that have active alerts and fires each alert once when its level is reached.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { marketKey, pairName } from "./api/market";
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

export function addAlert(symbol: string, condition: AlertCondition, price: number): PriceAlert {
  const alert: PriceAlert = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    symbol,
    condition,
    price,
    createdAt: Date.now(),
    triggeredAt: null,
    active: true,
  };
  write([alert, ...read()].slice(0, MAX));
  return alert;
}

export function removeAlert(id: string) {
  write(read().filter((a) => a.id !== id));
}

/** Re-arms a triggered alert or pauses an active one. */
export function setAlertActive(id: string, active: boolean) {
  write(read().map((a) => (a.id === id ? { ...a, active, ...(active ? { triggeredAt: null } : {}) } : a)));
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
        if (!hit || !trigger(alert.id)) continue;
        const title = `${pairName(alert.symbol)} ${alert.condition} ${formatPrice(alert.price)}`;
        const body = `${alert.symbol} traded at ${formatPrice(last, quote.ticker.pricePrecision)}`;
        pushNotification({ kind: "alert", title, body });
        toast({ tone: "info", title: `Alert: ${title}`, description: body, duration: 8000 });
      }
    });
  }, [key, toast]);
}
