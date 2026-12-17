// In-app notification center: alert triggers, order fills and system messages, kept in this
// browser and shown by the toolbar bell. Same external-store pattern as symbol-prefs.
import { useSyncExternalStore } from "react";

export type NotificationKind = "alert" | "fill" | "system";

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body?: string;
  /** Unix ms. */
  time: number;
  read: boolean;
}

const KEY = "terminal.notifications";
const MAX = 50;

const listeners = new Set<() => void>();
let cache: AppNotification[] | null = null;

function read(): AppNotification[] {
  if (cache) return cache;
  let list: AppNotification[] = [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(parsed)) {
      list = parsed.filter(
        (n): n is AppNotification =>
          !!n && typeof n === "object" && typeof n.id === "string" && typeof n.title === "string" && typeof n.time === "number",
      );
    }
  } catch {
    // Unreadable storage: start empty.
  }
  cache = list;
  return list;
}

function write(list: AppNotification[]) {
  cache = list;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Full or blocked storage: the in-memory list still works for this session.
  }
  listeners.forEach((l) => l());
}

export function pushNotification(input: { kind: NotificationKind; title: string; body?: string }) {
  if (typeof window === "undefined") return;
  const item: AppNotification = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    time: Date.now(),
    read: false,
    ...input,
  };
  write([item, ...read()].slice(0, MAX));
}

export function markAllNotificationsRead() {
  if (read().every((n) => n.read)) return;
  write(read().map((n) => (n.read ? n : { ...n, read: true })));
}

export function clearNotifications() {
  write([]);
}

const EMPTY: AppNotification[] = [];
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useNotifications(): AppNotification[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
