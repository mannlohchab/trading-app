// Keyboard shortcuts for the whole terminal, in one place: one window listener, a list the "?"
// cheat sheet reads, and no shortcut fires while typing in a field or while a menu or dialog is
// open (those handle their own keys). The drawing layer keeps Esc / Delete / Enter for drawings.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { hasOpenLayer } from "../components/ui/dismiss";

export interface Shortcut {
  id: string;
  /** As shown to the user, e.g. "Alt+T". */
  keys: string;
  description: string;
  group: "General" | "Chart" | "Drawing" | "Panels";
  /** Defaults to matching `keys` as a key combination. */
  match?: (e: KeyboardEvent) => boolean;
  run: (e: KeyboardEvent) => void;
}

export interface KeyLike {
  key: string;
  code?: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * True when the event is exactly `combo` ("Alt+T", "Mod+Z", "Shift+?", "Escape"). "Mod" is ⌘ on
 * macOS and Ctrl elsewhere. Letters and digits match by physical key, so Alt+T works on macOS
 * (where Option+T types "†"). Shift is ignored for symbols that need it ("?").
 */
export function matchesCombo(combo: string, e: KeyLike, mac = isMac()): boolean {
  const parts = combo.split("+");
  const key = parts.pop()!;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const wantCtrl = mods.has("ctrl") || (mods.has("mod") && !mac);
  const wantMeta = mods.has("meta") || (mods.has("mod") && mac);
  if (e.ctrlKey !== wantCtrl || e.metaKey !== wantMeta || e.altKey !== mods.has("alt")) return false;
  if (/^[a-z0-9]$/i.test(key)) {
    if (e.shiftKey !== mods.has("shift")) return false;
    const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : `Digit${key}`;
    return e.code ? e.code === code : e.key.toLowerCase() === key.toLowerCase();
  }
  return e.key === key;
}

/** The key as shown in tooltips: "Mod" becomes ⌘ or Ctrl. */
export function displayKeys(keys: string): string {
  return keys.replace(/Mod/g, isMac() ? "⌘" : "Ctrl");
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
}

const registry = new Map<string, Shortcut>();
const listeners = new Set<() => void>();
let snapshot: Shortcut[] = [];
let listening = false;

function changed() {
  snapshot = Array.from(registry.values());
  listeners.forEach((l) => l());
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat || isTypingTarget(e.target) || hasOpenLayer()) return;
  for (const shortcut of registry.values()) {
    const hit = shortcut.match ? shortcut.match(e) : matchesCombo(shortcut.keys, e);
    if (!hit) continue;
    e.preventDefault();
    shortcut.run(e);
    return;
  }
}

/** Registers shortcuts while the component is mounted. Handlers always see the latest props. */
export function useShortcuts(list: Shortcut[]) {
  const latest = useRef(list);
  latest.current = list;
  const ids = list.map((s) => s.id).join("|");

  useEffect(() => {
    if (!listening) {
      listening = true;
      window.addEventListener("keydown", onKeyDown);
    }
    for (const s of latest.current) {
      registry.set(s.id, {
        ...s,
        match: (e) => {
          const cur = latest.current.find((x) => x.id === s.id);
          if (!cur) return false;
          return cur.match ? cur.match(e) : matchesCombo(cur.keys, e);
        },
        run: (e) => latest.current.find((x) => x.id === s.id)?.run(e),
      });
    }
    changed();
    return () => {
      for (const id of ids.split("|")) registry.delete(id);
      changed();
    };
  }, [ids]);
}

/** Every registered shortcut, for the cheat sheet. */
export function useShortcutList(): Shortcut[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
    () => snapshot,
  );
}
