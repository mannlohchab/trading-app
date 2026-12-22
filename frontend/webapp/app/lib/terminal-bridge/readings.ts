// What the assistant is told about the indicators on the active chart: each one's values as the
// terminal computed them (with the user's settings), the session boxes, the volume profile's levels
// and the latest signal markers. Sent with each Chart-page message; the backend validates it and
// turns it into prompt lines (elysia-backend .../ai/domain/indicator-readings.ts).
import type { TerminalApp, TerminalIndicator } from "./bridge";

export type IndicatorReading = {
  kind?: string;
  name: string;
  overlay?: boolean;
  values?: { name: string; recent: (number | null)[] }[];
  levels?: { name: string; price: number }[];
  boxes?: { name: string; colour?: string; from: number; to: number; high: number; low: number; open?: number; close?: number; running?: boolean }[];
  markers?: { kind: string; time: number; price: number }[];
  note?: string;
};

type Box = { name: string; color?: string; i0: number; i1: number; hi: number; lo: number; open?: number; close?: number; live?: boolean; openAt?: number; closeAt?: number };
type Marker = { i: number; price: number; kind: string; confirmedAt?: number; provisional?: boolean };
type Profile = { poc?: number; vah?: number; val?: number };
type Result = { plots?: Record<string, ArrayLike<number>>; boxes?: Box[]; markers?: Marker[]; profile?: Profile | null; error?: string };

/** Bars of history per line: enough to see direction, short enough for the prompt. */
const RECENT = 6;
const MAX_READINGS = 16;

/** Only characters the backend accepts in a name (one line, no quotes). */
const clean = (s: unknown, max = 40) => String(s ?? "").replace(/[^A-Za-z0-9 .,%+#/():·−-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Number(v.toPrecision(8)) : null);

/** A plain colour word for a box's hex colour, so "the blue box" can be matched. */
export function colourName(hex: string | undefined): string | undefined {
  const m = /^#?([0-9a-f]{6})/i.exec(hex ?? "");
  if (!m) return undefined;
  const n = parseInt(m[1]!, 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 0.12) return max > 0.8 ? "white" : max < 0.25 ? "black" : "grey";
  const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  return h < 15 ? "red" : h < 45 ? "orange" : h < 65 ? "yellow" : h < 160 ? "green" : h < 190 ? "teal" : h < 250 ? "blue" : h < 290 ? "purple" : h < 335 ? "pink" : "red";
}

function readingOf(inst: TerminalIndicator, n: number, time: ArrayLike<number>): IndicatorReading | null {
  const def = inst.def as TerminalIndicator["def"] & { id: string };
  const result = inst.result as Result | null;
  const inputs = (def.inputs as { key: string; type?: string; legend?: boolean }[] | undefined ?? []).filter((x) => x.type !== "color" && x.type !== "bool" && x.type !== "string" && x.legend !== false).map((x) => inst.inputs[x.key]).filter((v) => typeof v === "number" || (typeof v === "string" && v !== "" && v.length < 12));
  const name = clean(`${def.short ?? def.name}${inputs.length ? ` ${inputs.join(" ")}` : ""}`);
  if (!name) return null;
  const reading: IndicatorReading = { kind: def.id.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24) || undefined, name, overlay: inst.pane === "main" };
  if (!result) return { ...reading, note: "not calculated yet" };

  const values = (def.plots ?? [])
    .filter((p) => p.type !== "zigzag" && result.plots?.[p.key])
    .map((p) => {
      const series = result.plots![p.key]!;
      const recent: (number | null)[] = [];
      for (let i = Math.max(0, n - RECENT); i < n; i++) recent.push(finite(series[i - (p.offset ?? 0)]));
      return { name: clean(p.title ?? p.key) || "value", recent };
    })
    .filter((v) => v.recent.length && v.recent.some((x) => x !== null))
    .slice(0, 10);
  if (values.length) reading.values = values;

  const prof = result.profile;
  if (prof) {
    const levels = [["POC", prof.poc], ["VAH", prof.vah], ["VAL", prof.val]].flatMap(([k, v]) => (finite(v) !== null ? [{ name: k as string, price: finite(v)! }] : []));
    if (levels.length) reading.levels = levels;
  }

  if (result.boxes?.length) {
    // The latest boxes: about three days of sessions.
    reading.boxes = result.boxes.slice(-15).flatMap((b) => {
      const from = b.openAt ?? time[b.i0], to = b.closeAt ?? time[b.i1];
      const high = finite(b.hi), low = finite(b.lo);
      if (typeof from !== "number" || typeof to !== "number" || high === null || low === null) return [];
      return [{
        name: clean(b.name) || "Session",
        ...(colourName(b.color) ? { colour: colourName(b.color) } : {}),
        from: Math.floor(from), to: Math.floor(to), high, low,
        ...(finite(b.open) !== null ? { open: finite(b.open)! } : {}),
        ...(finite(b.close) !== null ? { close: finite(b.close)! } : {}),
        ...(b.live ? { running: true } : {}),
      }];
    });
  }

  if (result.markers?.length) {
    // Confirmed signals only: a provisional ZigZag leg is not one yet.
    const markers = result.markers
      .filter((m) => !m.provisional && (m.confirmedAt ?? m.i) < n && typeof time[m.i] === "number" && finite(m.price) !== null)
      .slice(-6)
      .map((m) => ({ kind: clean(m.kind, 20).toLowerCase().replace(/[^a-z ]/g, "") || "signal", time: Math.floor(time[m.i]!), price: finite(m.price)! }));
    if (markers.length) reading.markers = markers;
  }

  if (result.error) reading.note = clean(result.error);
  return reading;
}

/** The active chart's indicators with their values, and the time zone its axis shows. */
export function chartReadings(t: TerminalApp | null): { timeZone?: string; readings: IndicatorReading[] } {
  const cell = t?.activeCell;
  const d = cell?.chart.disp;
  if (!t || !cell || !d) return { readings: [] };
  const n = cell.chart.n;
  const readings = [...cell.chart.indicators.values()]
    .filter((x) => !x.def.id.startsWith("replay") && x.visible)
    .map((x) => readingOf(x, n, d.time))
    .filter((r): r is IndicatorReading => r !== null)
    .slice(0, MAX_READINGS);
  const timeZone = t.prefs?.tz || "Asia/Kolkata";
  return { timeZone, readings };
}
