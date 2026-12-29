// Marks the assistant draws on the user's live chart (control_chart). Pure: every level and line is
// computed from real candles, never from model text, so what the user sees matches observed data.
//
// - Support/resistance: swing highs and lows (a candle whose high/low beats the `SWING` candles on
//   each side), clustered when they sit within a fraction of the average range, ranked by how many
//   times price turned there; the nearest levels below and above the last close are kept.
// - Trendlines: the two most recent swing lows that rise (an uptrend line) and the two most recent
//   swing highs that fall (a downtrend line), drawn as rays so they extend to the right.

export type AnnotationCandle = { openTime: number; open: string; high: string; low: string; close: string; isClosed: boolean };

/** What a drawing marks, so the app can later erase one kind ("remove the trendline"). */
export const MARK_TAGS = ['support_resistance', 'trendline', 'level', 'note', 'range', 'fib', 'position', 'drawing'] as const;
export type MarkTag = (typeof MARK_TAGS)[number];

/** The chart's drawing tools the assistant can place (everything but the freehand brush and path). */
export const DRAWING_KINDS = ['trend', 'ray', 'extended', 'arrow', 'hline', 'hray', 'vline', 'fib', 'channel', 'rect', 'long', 'short', 'text', 'callout', 'measure'] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];
/** Points each tool needs, in the order the chart stores them. */
export const DRAWING_POINTS: Record<DrawingKind, number> = {
  trend: 2, ray: 2, extended: 2, arrow: 2, hline: 1, hray: 1, vline: 1, fib: 2, channel: 3, rect: 2, long: 3, short: 3, text: 1, callout: 2, measure: 2,
};

export type ChartDrawingSpec = {
  kind: DrawingKind;
  points: { time: number; price: number }[];
  color: 'support' | 'resistance' | 'neutral' | 'accent';
  text?: string;
  tag?: MarkTag;
};

export type Level = {
  kind: 'support' | 'resistance';
  price: number;
  touches: number;
  /** The band the touches cover, and the first of them: where a zone is drawn (zoneDrawings). */
  zone: { low: number; high: number; from: number };
};
export type Trendline = {
  direction: 'up' | 'down';
  from: { time: number; price: number };
  to: { time: number; price: number };
  slopePerCandle: number;
  /** "broken": the last close is clearly on the wrong side of the line. */
  status: 'intact' | 'broken';
};

/** Candles each side a swing point must beat. */
const SWING = 3;
/** Levels within this share of the average candle range merge into one. */
const CLUSTER_RANGES = 0.6;
/** Least height of a zone, as a share of the average range. */
const MIN_ZONE_RANGES = 0.3;
/** A level closer to the price than this share of the average range is noise, not a level. */
const MIN_GAP_RANGES = 0.35;
/** A close beyond a trendline by this share of the average range breaks it. */
const BREAK_RANGES = 0.25;

type Bar = { t: number; o: number; h: number; l: number; c: number };

const bars = (candles: AnnotationCandle[]): Bar[] =>
  candles
    .map(c => ({ t: c.openTime, o: Number(c.open), h: Number(c.high), l: Number(c.low), c: Number(c.close) }))
    .filter(b => [b.o, b.h, b.l, b.c].every(Number.isFinite));

function swings(list: Bar[], key: 'h' | 'l'): { i: number; t: number; price: number }[] {
  const out: { i: number; t: number; price: number }[] = [];
  for (let i = SWING; i < list.length - SWING; i++) {
    const v = list[i]![key];
    let ok = true;
    for (let k = 1; k <= SWING && ok; k++) {
      const a = list[i - k]![key], b = list[i + k]![key];
      ok = key === 'h' ? v >= a && v > b : v <= a && v < b;
    }
    if (ok) out.push({ i, t: list[i]!.t, price: v });
  }
  return out;
}

const avgRange = (list: Bar[]) => list.reduce((s, b) => s + (b.h - b.l), 0) / Math.max(1, list.length);

function round(value: number, reference: number): number {
  // Enough decimals for the instrument: 5 significant digits after the leading ones of the price.
  const digits = Math.max(2, Math.min(8, 5 - Math.floor(Math.log10(Math.abs(reference) || 1))));
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Up to `perSide` supports below and resistances above the last close, strongest-nearest first. */
export function supportResistance(candles: AnnotationCandle[], perSide = 2): Level[] {
  const list = bars(candles.filter(c => c.isClosed));
  if (list.length < SWING * 2 + 3) return [];
  const last = list.at(-1)!.c;
  const tolerance = avgRange(list) * CLUSTER_RANGES;
  const points = [...swings(list, 'h'), ...swings(list, 'l')].sort((a, b) => a.price - b.price);

  const clusters: { sum: number; n: number; low: number; high: number; from: number }[] = [];
  for (const { price: p, t } of points) {
    const cur = clusters.at(-1);
    if (cur && Math.abs(p - cur.sum / cur.n) <= tolerance) {
      cur.sum += p;
      cur.n++;
      cur.high = p;
      cur.from = Math.min(cur.from, t);
    } else clusters.push({ sum: p, n: 1, low: p, high: p, from: t });
  }
  const avg = avgRange(list);
  // A single touch has no height of its own: every zone gets at least a visible one.
  const zone = (low: number, high: number, from: number) => {
    const pad = Math.max(0, avg * MIN_ZONE_RANGES - (high - low)) / 2;
    return { low: round(low - pad, last), high: round(high + pad, last), from };
  };
  const levels = clusters.map(c => ({ price: c.sum / c.n, touches: c.n, zone: zone(c.low, c.high, c.from) }));
  const pick = (side: 'support' | 'resistance') =>
    levels
      .filter(l => (side === 'support' ? l.price < last : l.price > last) && Math.abs(l.price - last) >= avg * MIN_GAP_RANGES)
      // Strength: more turns at a level count more; distance discounts it gently.
      .map(l => ({ ...l, score: l.touches / (1 + Math.abs(l.price - last) / (4 * avg)) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, perSide)
      .sort((a, b) => Math.abs(a.price - last) - Math.abs(b.price - last))
      .map(l => ({ kind: side, price: round(l.price, last), touches: l.touches, zone: l.zone }));

  const out = [...pick('support'), ...pick('resistance')];
  // Too few swings on a fast move: fall back to the window's extremes so something useful is shown.
  const recent = list.slice(-30);
  if (!out.some(l => l.kind === 'support')) {
    const b = recent.reduce((a, c) => (c.l < a.l ? c : a));
    out.push({ kind: 'support', price: round(b.l, last), touches: 1, zone: zone(b.l, b.l, b.t) });
  }
  if (!out.some(l => l.kind === 'resistance')) {
    const b = recent.reduce((a, c) => (c.h > a.h ? c : a));
    out.push({ kind: 'resistance', price: round(b.h, last), touches: 1, zone: zone(b.h, b.h, b.t) });
  }
  return out;
}

/** The latest rising-lows line and falling-highs line, when the candles have them. */
export function trendlines(candles: AnnotationCandle[]): Trendline[] {
  const list = bars(candles.filter(c => c.isClosed));
  if (list.length < SWING * 2 + 3) return [];
  const last = list.at(-1)!.c;
  const out: Trendline[] = [];
  const lows = swings(list, 'l');
  const highs = swings(list, 'h');

  const avg = avgRange(list);
  const lastIndex = list.length - 1;
  const line = (direction: 'up' | 'down', pts: { i: number; t: number; price: number }[]) => {
    // Walk back from the newest swing for the first pair that slopes the right way and still holds;
    // the newest broken one is kept as a fallback (a break is worth pointing out too).
    let brokenFallback: Trendline | null = null;
    for (let b = pts.length - 1; b > 0; b--) {
      for (let a = b - 1; a >= 0 && a >= b - 4; a--) {
        const p1 = pts[a]!, p2 = pts[b]!;
        const rising = p2.price > p1.price;
        if ((direction === 'up') !== rising || p2.i - p1.i < 3) continue;
        const slope = (p2.price - p1.price) / (p2.i - p1.i);
        // The line must not cut through candles between its two anchors.
        const clean = list.slice(p1.i + 1, p2.i).every((bar, k) => {
          const y = p1.price + slope * (k + 1);
          return direction === 'up' ? bar.l >= y - (p2.price - p1.price) * 0.05 : bar.h <= y + (p1.price - p2.price) * 0.05;
        });
        if (!clean) continue;
        const now = p1.price + slope * (lastIndex - p1.i);
        const broken = direction === 'up' ? last < now - avg * BREAK_RANGES : last > now + avg * BREAK_RANGES;
        const found: Trendline = {
          direction,
          from: { time: p1.t, price: round(p1.price, last) },
          to: { time: p2.t, price: round(p2.price, last) },
          slopePerCandle: round(slope, last),
          status: broken ? 'broken' : 'intact',
        };
        if (!broken) {
          out.push(found);
          return;
        }
        brokenFallback ??= found;
      }
    }
    if (brokenFallback) out.push(brokenFallback);
  };
  line('up', lows);
  line('down', highs);
  return out;
}

/** Projects a trendline to the last candle (where it sits "now"). */
export function trendlineAt(line: Trendline, candles: AnnotationCandle[]): number | null {
  const times = candles.map(c => c.openTime);
  const i1 = times.indexOf(line.from.time), i2 = times.indexOf(line.to.time);
  if (i1 < 0 || i2 < 0) return null;
  return round(line.from.price + line.slopePerCandle * (times.length - 1 - i1), line.from.price);
}

/** The band price is trading in: the nearest level below and above the last close. */
export type TrackingRange = {
  low: number;
  high: number;
  lastClose: number;
  /** How many times price turned at each edge (1 = a recent extreme, not a tested level). */
  lowTouches: number;
  highTouches: number;
  /** Where the last close sits in the band: 0 at the low, 100 at the high. */
  positionPercent: number;
  /** Band height as a share of the price. */
  widthPercent: number;
};

/**
 * The range to watch for active tracking: the strongest nearby support and resistance around the
 * last close. Null when there are too few closed candles to find swings.
 */
export function trackingRange(candles: AnnotationCandle[]): TrackingRange | null {
  const levels = supportResistance(candles, 1);
  const low = levels.find(l => l.kind === 'support');
  const high = levels.find(l => l.kind === 'resistance');
  const closed = bars(candles.filter(c => c.isClosed));
  if (!low || !high || !closed.length || !(high.price > low.price)) return null;
  const last = closed.at(-1)!.c;
  const pct = (value: number) => Math.round(value * 100) / 100;
  return {
    low: low.price,
    high: high.price,
    lastClose: round(last, last),
    lowTouches: low.touches,
    highTouches: high.touches,
    positionPercent: pct(Math.min(100, Math.max(0, ((last - low.price) / (high.price - low.price)) * 100))),
    widthPercent: pct(((high.price - low.price) / last) * 100),
  };
}

/** The range as drawings: both edges as lines that extend right, and a band over the recent candles. */
export function rangeDrawings(range: Pick<TrackingRange, 'low' | 'high'>, candles: AnnotationCandle[], bandCandles = 40): ChartDrawingSpec[] {
  const closed = candles.filter(c => c.isClosed);
  const last = closed.at(-1);
  if (!last) return [];
  const from = closed[Math.max(0, closed.length - bandCandles)]!;
  return [
    { kind: 'rect', points: [{ time: from.openTime, price: range.high }, { time: last.openTime, price: range.low }], color: 'accent', tag: 'range' },
    { kind: 'hline', points: [{ time: last.openTime, price: range.high }], color: 'resistance', tag: 'range' },
    { kind: 'hline', points: [{ time: last.openTime, price: range.low }], color: 'support', tag: 'range' },
  ];
}

export function levelDrawings(levels: Level[], at: number): ChartDrawingSpec[] {
  return levels.map(l => ({ kind: 'hline', points: [{ time: at, price: l.price }], color: l.kind, tag: 'support_resistance' }));
}

/** Levels as zones: a rectangle over the touches, from the first of them to `until`. */
export function zoneDrawings(levels: Level[], until: number): ChartDrawingSpec[] {
  return levels.map(l => ({
    kind: 'rect',
    points: [{ time: l.zone.from, price: l.zone.high }, { time: until, price: l.zone.low }],
    color: l.kind,
    tag: 'support_resistance',
  }));
}

export function trendlineDrawings(lines: Trendline[]): ChartDrawingSpec[] {
  return lines.map(l => ({
    kind: 'ray',
    points: [l.from, l.to],
    color: l.status === 'broken' ? 'neutral' : l.direction === 'up' ? 'support' : 'resistance',
    tag: 'trendline',
  }));
}

// ---- Fibonacci and position boxes -------------------------------------------------------------------

export type FibSwing = {
  /** 'up': the swing ran from a low to a later high (retracements are pullbacks down from the high). */
  direction: 'up' | 'down';
  from: { time: number; price: number };
  to: { time: number; price: number };
  /** Retracement prices of the swing, measured back from its end. */
  levels: { ratio: number; price: number }[];
};

export const FIB_RATIOS = [0.236, 0.382, 0.5, 0.618, 0.786] as const;

/**
 * The swing a Fibonacci retracement is drawn on: the highest high and the lowest low of the last
 * `lookback` closed candles, in the order they happened. Null when the candles are flat or too few.
 */
export function fibSwing(candles: AnnotationCandle[], lookback = 120): FibSwing | null {
  const closed = candles.filter(c => c.isClosed).slice(-lookback);
  if (closed.length < 10) return null;
  let high = closed[0]!, low = closed[0]!;
  for (const c of closed) {
    if (Number(c.high) > Number(high.high)) high = c;
    if (Number(c.low) < Number(low.low)) low = c;
  }
  const top = Number(high.high), bottom = Number(low.low);
  if (!(top > bottom) || high.openTime === low.openTime) return null;
  const up = low.openTime < high.openTime;
  const from = up ? { time: low.openTime, price: bottom } : { time: high.openTime, price: top };
  const to = up ? { time: high.openTime, price: top } : { time: low.openTime, price: bottom };
  const digits = decimalsOf(closed.at(-1)!.close);
  return {
    direction: up ? 'up' : 'down', from, to,
    levels: FIB_RATIOS.map(ratio => ({ ratio, price: Number((to.price - (to.price - from.price) * ratio).toFixed(digits)) })),
  };
}

const decimalsOf = (price: string) => Math.min(8, Math.max(2, (price.split('.')[1] ?? '').replace(/0+$/, '').length + 1));

export function fibDrawing(swing: FibSwing): ChartDrawingSpec {
  return { kind: 'fib', points: [swing.from, swing.to], color: 'accent', tag: 'fib' };
}

export type PositionPlan = { side: 'long' | 'short'; entry: number; stop: number; target: number };

/** Why a plan cannot be drawn, or null when its stop and target are on the right sides of the entry. */
export function positionPlanIssue(plan: PositionPlan): string | null {
  const { side, entry, stop, target } = plan;
  if (![entry, stop, target].every(v => Number.isFinite(v) && v > 0)) return 'entry, stop and target must be positive prices.';
  if (side === 'long' && !(stop < entry && target > entry)) return 'For a long, the stop must be below the entry and the target above it.';
  if (side === 'short' && !(stop > entry && target < entry)) return 'For a short, the stop must be above the entry and the target below it.';
  return null;
}

/** Reward for each unit of risk, to two decimals. */
export const rewardToRisk = (plan: PositionPlan) => Math.round((Math.abs(plan.target - plan.entry) / Math.abs(plan.entry - plan.stop)) * 100) / 100;

/** The chart's long/short position box: entry at the latest candle, target and stop at its right edge `width` candles on. */
export function positionDrawing(plan: PositionPlan, candles: AnnotationCandle[], width = 24): ChartDrawingSpec | null {
  const closed = candles.filter(c => c.isClosed);
  const last = closed.at(-1), previous = closed.at(-2);
  if (!last || !previous || positionPlanIssue(plan)) return null;
  const end = last.openTime + (last.openTime - previous.openTime) * width;
  return {
    kind: plan.side,
    points: [{ time: last.openTime, price: plan.entry }, { time: end, price: plan.target }, { time: end, price: plan.stop }],
    color: plan.side === 'long' ? 'support' : 'resistance',
    tag: 'position',
  };
}

export type DerivedPlan = PositionPlan & {
  /** Where each price comes from, in words the assistant can repeat. */
  basis: { entry: string; stop: string; target: string };
};

/**
 * A plan built from the chart itself when the assistant gives only a side (or only some prices):
 * entry at the last close, the stop just beyond the nearest support (long) or resistance (short),
 * by a quarter of an average candle so ordinary noise does not reach it, and the target at the
 * nearest level in the trade's direction. With no level on one side, that price is set from the
 * risk (stop one and a half average candles away, target at twice the risk). Null when the
 * candles are too few to read.
 */
export function derivePlan(side: 'long' | 'short', candles: AnnotationCandle[], given: { entry?: number; stop?: number; target?: number } = {}): DerivedPlan | null {
  const list = bars(candles.filter(c => c.isClosed));
  if (list.length < 10) return null;
  const last = list.at(-1)!.c;
  const avg = avgRange(list);
  const entry = given.entry ?? last;
  const levels = supportResistance(candles, 3);
  const below = levels.filter(l => l.price < entry).sort((a, b) => b.price - a.price);
  const above = levels.filter(l => l.price > entry).sort((a, b) => a.price - b.price);
  const buffer = avg * 0.25;
  const basis = { entry: given.entry !== undefined ? 'the price you gave' : 'the last close', stop: 'the price you gave', target: 'the price you gave' };

  let stop = given.stop;
  if (stop === undefined) {
    const level = side === 'long' ? below[0] : above[0];
    if (level) {
      stop = side === 'long' ? level.price - buffer : level.price + buffer;
      basis.stop = `just ${side === 'long' ? 'below support' : 'above resistance'} at ${level.price}`;
    } else {
      stop = side === 'long' ? entry - avg * 1.5 : entry + avg * 1.5;
      basis.stop = 'one and a half average candles from the entry (no level on that side)';
    }
  }
  let target = given.target;
  if (target === undefined) {
    const risk = Math.abs(entry - stop);
    // The nearest level that pays at least the risk; a closer one would not be worth taking.
    const level = (side === 'long' ? above : below).find(l => Math.abs(l.price - entry) >= risk);
    if (level) {
      target = level.price;
      basis.target = `${side === 'long' ? 'resistance' : 'support'} at ${level.price}`;
    } else {
      target = side === 'long' ? entry + risk * 2 : entry - risk * 2;
      basis.target = 'twice the risk (no level far enough on that side)';
    }
  }
  const plan = { side, entry: round(entry, last), stop: round(stop, last), target: round(target, last) };
  return positionPlanIssue(plan) ? null : { ...plan, basis };
}
