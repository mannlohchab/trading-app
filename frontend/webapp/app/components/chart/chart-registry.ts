// The mounted main chart's controller, for panels that live outside the chart (the objects and
// data-window panel): they read the bar under the cursor and manage drawings through it.
import { useSyncExternalStore } from "react";
import type { ChartController } from "./chart-controller";

let current: ChartController | null = null;
const listeners = new Set<() => void>();

export function registerChartController(controller: ChartController | null) {
  current = controller;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useActiveChartController(): ChartController | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}
