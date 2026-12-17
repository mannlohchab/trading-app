// Recently opened and starred pairs, kept in this browser for the symbol search.
import { useSyncExternalStore } from "react";

const RECENT_KEY = "terminal.recentSymbols";
const FAVORITES_KEY = "terminal.favoriteSymbols";
const MAX_RECENT = 8;

const listeners = new Set<() => void>();
const cache = new Map<string, string[]>();

function read(key: string): string[] {
  const hit = cache.get(key);
  if (hit) return hit;
  let list: string[] = [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (Array.isArray(parsed)) list = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    // Treat unreadable storage as empty.
  }
  cache.set(key, list);
  return list;
}

function write(key: string, list: string[]) {
  cache.set(key, list);
  window.localStorage.setItem(key, JSON.stringify(list));
  listeners.forEach((l) => l());
}

/** Newest first, without duplicates. */
export function pushRecent(list: string[], symbol: string, max = MAX_RECENT): string[] {
  return [symbol, ...list.filter((s) => s !== symbol)].slice(0, max);
}

export function pushRecentSymbol(symbol: string) {
  if (typeof window === "undefined") return;
  write(RECENT_KEY, pushRecent(read(RECENT_KEY), symbol));
}

/** The starred pairs as they are now, for code outside React. */
export const favoriteSymbols = (): string[] => (typeof window === "undefined" ? [] : read(FAVORITES_KEY));

/** Stars or unstars pairs in one go (TradingGurukul AI's watchlist changes). */
export function setFavoriteSymbols(add: string[], remove: string[]) {
  const list = read(FAVORITES_KEY).filter((s) => !remove.includes(s));
  for (const s of add) if (!list.includes(s)) list.push(s);
  write(FAVORITES_KEY, list);
}

export function toggleFavoriteSymbol(symbol: string) {
  const list = read(FAVORITES_KEY);
  write(FAVORITES_KEY, list.includes(symbol) ? list.filter((s) => s !== symbol) : [...list, symbol]);
}

const EMPTY: string[] = [];
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useRecentSymbols(): string[] {
  return useSyncExternalStore(subscribe, () => read(RECENT_KEY), () => EMPTY);
}

export function useFavoriteSymbols(): string[] {
  return useSyncExternalStore(subscribe, () => read(FAVORITES_KEY), () => EMPTY);
}
