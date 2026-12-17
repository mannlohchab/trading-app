// "TradingGurukul AI is doing something to your screen": a tiny event channel from the AI chat (which
// changes pages and charts while a reply streams) to the on-screen cue (components/shell/AiActionCue).
import { useEffect, useState } from "react";

export type AiCue = { id: number; title: string; detail?: string };

const listeners = new Set<(cue: AiCue) => void>();
let counter = 0;

export function announceAiAction(title: string, detail?: string) {
  const cue = { id: ++counter, title, detail };
  listeners.forEach((l) => l(cue));
}

/** The current cue, cleared `ms` after it was announced (a new one restarts the timer). */
export function useAiCue(ms = 2400): AiCue | null {
  const [cue, setCue] = useState<AiCue | null>(null);
  useEffect(() => {
    let timer = 0;
    const onCue = (next: AiCue) => {
      setCue(next);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setCue(null), ms);
    };
    listeners.add(onCue);
    return () => {
      listeners.delete(onCue);
      window.clearTimeout(timer);
    };
  }, [ms]);
  return cue;
}

/**
 * Marks the next page change as made by the AI, so the view transition plays the richer "AI is
 * taking you there" animation (app.css, html[data-nav="ai"]) instead of the plain crossfade.
 */
export function markAiNavigation() {
  const root = document.documentElement;
  root.dataset.nav = "ai";
  window.setTimeout(() => {
    if (root.dataset.nav === "ai") delete root.dataset.nav;
  }, 1000);
}
