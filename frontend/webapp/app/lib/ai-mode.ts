// The chat mode picked in the composer (Fast, Normal or Lite) and today's usage of each. Shared by
// every composer, so they always agree.
import { useSyncExternalStore } from "react";
import { getAiUsage, type AiMode, type AiUsage } from "./api/ai";

const KEY = "tg.ai.mode";

/** `picked` is null until the user chooses: the server then answers in its default mode. */
export type AiModeState = { picked: AiMode | null; usage: AiUsage | null };

const SERVER_STATE: AiModeState = { picked: null, usage: null };
let state: AiModeState = SERVER_STATE;
let loaded = false;
const listeners = new Set<() => void>();

function stored(): AiMode | null {
  const value = window.localStorage.getItem(KEY);
  return value === "fast" || value === "normal" || value === "lite" ? value : null;
}

function snapshot(): AiModeState {
  if (!loaded) {
    loaded = true;
    state = { ...state, picked: stored() };
  }
  return state;
}

function patch(next: Partial<AiModeState>) {
  state = { ...snapshot(), ...next };
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useAiMode = () => useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);

export function pickAiMode(mode: AiMode) {
  window.localStorage.setItem(KEY, mode);
  patch({ picked: mode });
}

/** The mode to send with a message. */
export const chosenAiMode = () => snapshot().picked ?? undefined;

/** A failed read keeps the last numbers: the meter is information, the server enforces the limit. */
export function refreshAiUsage() {
  getAiUsage().then(
    (usage) => patch({ usage }),
    () => undefined,
  );
}
