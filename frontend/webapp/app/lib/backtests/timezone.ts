import { useEffect, useState } from "react";
import { apiFetch } from "../api/client";

// The terminal charts show times in the zone the trader picked in chart settings (saved in their
// terminal prefs, Kolkata until they change it). The Replay pages show the same zone, so a trade's
// time in the journal is the time on the chart.
export const DEFAULT_CHART_TIMEZONE = "Asia/Kolkata";

const valid = (tz: unknown): tz is string => {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string, withYear: boolean) {
  const key = `${tz}|${withYear}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", ...(withYear ? { year: "2-digit" as const } : {}), hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(key, f);
  }
  return f;
}

/** "29 Dec, 14:05" (or "29 Dec 26, 14:05" with the year) in the given zone. */
export function formatWhen(ms: number, tz: string = DEFAULT_CHART_TIMEZONE, withYear = false): string {
  return formatter(valid(tz) ? tz : DEFAULT_CHART_TIMEZONE, withYear).format(new Date(ms));
}

/** Short zone name at a moment: "EST", "GMT+5:30", "UTC". */
export function zoneName(tz: string = DEFAULT_CHART_TIMEZONE, at: number = Date.now()): string {
  const zone = valid(tz) ? tz : DEFAULT_CHART_TIMEZONE;
  if (zone === "UTC" || zone === "Etc/UTC") return "UTC";
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "short" }).formatToParts(new Date(at)).find((p) => p.type === "timeZoneName")?.value ?? zone;
}

/** The zone in a terminal prefs document, or the default when there is none. */
export function timezoneFromPrefs(prefs: unknown): string {
  const tz = (prefs as { tz?: unknown } | null | undefined)?.tz;
  return valid(tz) ? tz : DEFAULT_CHART_TIMEZONE;
}

let loaded: Promise<string> | null = null;
/** Reads the saved chart zone once per page load. Falls back to the default when it cannot be read. */
export function loadChartTimezone(): Promise<string> {
  loaded ??= apiFetch<{ id: number; name: string; data?: unknown }[]>("/api/v1/terminal/docs/settings?include=data")
    .then((docs) => timezoneFromPrefs(docs.find((d) => d.name === "prefs")?.data))
    .catch(() => {
      loaded = null; // try again on the next screen
      return DEFAULT_CHART_TIMEZONE;
    });
  return loaded;
}

/** The chart's time zone for formatting times on Replay pages. */
export function useChartTimezone(): string {
  const [tz, setTz] = useState(DEFAULT_CHART_TIMEZONE);
  useEffect(() => {
    let active = true;
    void loadChartTimezone().then((z) => active && setTz(z));
    return () => { active = false; };
  }, []);
  return tz;
}
