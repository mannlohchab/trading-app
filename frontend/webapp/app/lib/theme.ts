// Light, dark or follow the system. The choice is remembered in this browser; the resolved theme
// is written to <html data-theme="…"> (an inline script in root.tsx does it before first paint, so
// there's no flash), and every colour in app.css follows it. The chart canvas listens via
// onThemeChange and repaints with the new palette.
import { useSyncExternalStore } from "react";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_KEY = "app.theme";
/** The standalone terminal (public/terminal, where replay sessions run) reads this key; it is kept in step. */
const TERMINAL_THEME_KEY = "terminal.theme";
const META_COLOR: Record<ResolvedTheme, string> = { dark: "#0b0b0d", light: "#f5f5f7" };

const listeners = new Set<() => void>();
const themeListeners = new Set<(theme: ResolvedTheme) => void>();

function systemTheme(): ResolvedTheme {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function getPreference(): ThemePreference {
  if (typeof window === "undefined") return "dark";
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
    // A choice made before this setting existed (or in the terminal) still counts.
    const t = window.localStorage.getItem(TERMINAL_THEME_KEY);
    if (t === "light" || t === "dark") return t;
  } catch {}
  return "dark";
}

export function resolveTheme(pref: ThemePreference = getPreference()): ResolvedTheme {
  if (typeof window === "undefined") return "dark";
  return pref === "system" ? systemTheme() : pref;
}

export function currentTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function apply(theme: ResolvedTheme) {
  try {
    window.localStorage.setItem(TERMINAL_THEME_KEY, theme);
  } catch {}
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", META_COLOR[theme]);
  themeListeners.forEach((fn) => fn(theme));
}

/**
 * Switch theme. With an origin point (the click), the new theme spreads from there as a growing
 * circle (View Transitions); without one, or with reduced motion, it changes at once.
 */
export function setPreference(pref: ThemePreference, origin?: { x: number; y: number }) {
  try {
    window.localStorage.setItem(THEME_KEY, pref);
  } catch {}
  const next = resolveTheme(pref);
  listeners.forEach((fn) => fn());
  if (next === currentTheme()) return;

  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!origin || reduced || !doc.startViewTransition) {
    apply(next);
    return;
  }
  const root = document.documentElement;
  const radius = Math.hypot(Math.max(origin.x, innerWidth - origin.x), Math.max(origin.y, innerHeight - origin.y));
  root.style.setProperty("--theme-x", `${origin.x}px`);
  root.style.setProperty("--theme-y", `${origin.y}px`);
  root.style.setProperty("--theme-r", `${Math.ceil(radius)}px`);
  root.dataset.nav = "theme";
  const transition = doc.startViewTransition(() => apply(next));
  transition.finished.finally(() => {
    if (root.dataset.nav === "theme") delete root.dataset.nav;
  });
}

/** Called once at start-up: keeps "system" in step with the OS setting. */
export function watchSystemTheme(): () => void {
  const mql = window.matchMedia("(prefers-color-scheme: light)");
  const onChange = () => {
    if (getPreference() === "system") apply(systemTheme());
  };
  mql.addEventListener("change", onChange);
  apply(resolveTheme());
  return () => mql.removeEventListener("change", onChange);
}

/** The resolved theme whenever it changes (the chart canvas uses this). */
export function onThemeChange(fn: (theme: ResolvedTheme) => void): () => void {
  themeListeners.add(fn);
  return () => themeListeners.delete(fn);
}

/** The saved preference, re-rendering when it changes. */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getPreference,
    () => "dark",
  );
}

/**
 * Runs in <head> before the page paints (stringified into root.tsx), so the first frame already
 * has the right theme. Keep in sync with getPreference/resolveTheme above.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(p!=="light"&&p!=="dark"&&p!=="system")p=localStorage.getItem(${JSON.stringify(TERMINAL_THEME_KEY)});if(p!=="light"&&p!=="dark"&&p!=="system")p="dark";var t=p==="system"?(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"):p;var r=document.documentElement;r.dataset.theme=t;r.style.colorScheme=t;var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",t==="light"?"${META_COLOR.light}":"${META_COLOR.dark}")}catch(e){document.documentElement.dataset.theme="dark"}})();`;

/** The theme actually showing ("system" resolved), re-rendering when it changes. */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(
    (cb) => onThemeChange(cb),
    currentTheme,
    () => "dark",
  );
}
