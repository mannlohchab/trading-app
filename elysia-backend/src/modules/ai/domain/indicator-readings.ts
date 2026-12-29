// The indicators on the user's chart as the chart itself computed them: their settings, recent
// values, session boxes, profile levels and signal markers. The app reads them from the terminal and
// sends them with each Chart-page message (validated at the HTTP edge); this turns them into prompt
// lines, with a short note on how to read each kind. Pure.

export type IndicatorReading = {
  /** The terminal's indicator id (rsi, sessions, vp, …): picks the reading note. */
  kind?: string;
  /** As the chart's legend shows it, with its settings: "RSI 14", "Sessions". */
  name: string;
  /** true: drawn over the candles; false: in its own pane below. */
  overlay?: boolean;
  /** Each line it draws; values oldest first, the last one is the bar still forming. */
  values?: { name: string; recent: (number | null)[] }[];
  /** Price levels it computes (Volume Profile POC / value area). */
  levels?: { name: string; price: number }[];
  /** Boxes it draws (Trading Sessions): times are unix seconds. */
  boxes?: { name: string; colour?: string; from: number; to: number; high: number; low: number; open?: number; close?: number; running?: boolean }[];
  /** Its latest signals: flips, fractals, swing points. */
  markers?: { kind: string; time: number; price: number }[];
  /** Why it has no values (e.g. "needs compare symbol"). */
  note?: string;
};

/** How to read each indicator the terminal has, in a line. Only the ones on the chart reach the prompt. */
export const INDICATOR_NOTES: Record<string, string> = {
  sma: 'price above a rising average is an uptrend, below a falling one a downtrend; fast/slow crosses signal shifts',
  ema: 'reacts faster than SMA; price above a rising EMA is bullish, below a falling one bearish; used as dynamic support/resistance',
  wma: 'weighted average, faster than SMA; read like a moving average',
  vwma: 'volume-weighted average; above SMA means volume backs up-moves',
  hma: 'Hull MA, fast and smooth; its slope turning up or down is the signal',
  dema: 'double EMA, less lag; read like a moving average',
  tema: 'triple EMA, least lag; read like a moving average',
  ema2: 'two EMAs, fast and slow: fast above slow is bullish, below bearish; a cross is the signal',
  ema3: 'three EMAs, fast, medium and slow: stacked fast > medium > slow is a strong uptrend, the reverse a strong downtrend, tangled means no trend',
  rma: "Wilder's average; read like a slow moving average",
  rsi: 'momentum 0-100; above 70 overbought, below 30 oversold, 50 is the bull/bear line; divergence from price warns of a turn',
  stoch: '%K and %D 0-100; above 80 overbought, below 20 oversold; %K crossing %D is the signal, best in ranges',
  cci: 'above +100 strong up-move/overbought, below -100 strong down-move/oversold; zero cross shows momentum change',
  roc: 'percent change over N bars; above 0 rising, below 0 falling; extremes show stretched moves',
  mom: 'price minus price N bars ago; above 0 rising, slope shows acceleration',
  willr: 'Williams %R -100 to 0; above -20 overbought, below -80 oversold',
  supertrend: 'trend line under price in an uptrend (up line), over price in a downtrend (down line); a buy/sell marker is a flip; the line is a trailing stop',
  adx: 'ADX above 25 trending, below 20 ranging (direction-neutral); +DI above -DI bullish, below bearish',
  aroon: 'Aroon Up near 100 with Down near 0 is a strong uptrend, the reverse a downtrend; crosses show trend change',
  psar: 'dots below price = uptrend, above = downtrend; a dot switching sides is a reversal; used as a trailing stop',
  ichimoku: 'price above the cloud bullish, below bearish, inside neutral; Tenkan over Kijun bullish; the spans are plotted 26 bars ahead, so the cloud on the right edge is the future cloud',
  atr: 'average bar range in price units: volatility, not direction; used to size stops (e.g. 1.5x ATR)',
  bb: 'bands at 2 standard deviations around a 20 SMA; touches of the upper/lower band are stretched moves, a squeeze (narrow bands) comes before expansion',
  kc: 'EMA plus/minus ATR; a close outside the channel is a strong move; Bollinger inside Keltner = squeeze',
  dc: 'highest high and lowest low of N bars; a break of the upper/lower band is a breakout',
  stdev: 'standard deviation of price: volatility only',
  vol: 'bar volume with its average; a move on above-average volume is more convincing. On forex and gold it counts price updates (tick volume), not money traded',
  obv: 'cumulative volume by up/down closes; its direction confirming or diverging from price is what matters, not its level',
  mfi: 'volume-weighted RSI 0-100; above 80 overbought, below 20 oversold',
  vwap: 'volume-weighted average price for the session (resets each day); price above it = buyers in control, below = sellers; bands are deviations',
  cmf: 'Chaikin Money Flow; above 0 buying pressure, below 0 selling pressure',
  vp: 'volume at each price over the range shown: POC = price with most volume (a magnet), value area (VAH-VAL) holds 70% of volume; it repaints with the visible range',
  updownvol: 'up-candle volume minus down-candle volume, cumulative per session; a candle approximation, not real order-flow delta',
  macd: 'MACD line above signal bullish, below bearish; histogram growing = momentum building; zero-line cross = trend shift',
  pivots_std: 'floor pivots from the previous period: P is the bias line, R1-R3 resistance, S1-S3 support',
  pivots_fib: 'Fibonacci pivots from the previous period: P bias line, R/S levels at 38.2/61.8/100% of its range',
  pivots_cam: 'Camarilla pivots: R3/S3 are fade levels, a break of R4/S4 is a breakout',
  pivots_woodie: 'Woodie pivots (close weighted): P bias line, R/S levels',
  zigzag: 'joins swing highs and lows; the last leg repaints until confirmed, so never treat it as a signal',
  fractals: 'Williams fractals mark a swing high/low once 2 bars on each side confirm it',
  linreg: 'regression line/channel of the last N bars: slope is the trend, the channel edges are stretched prices; the channel refits every bar',
  correl: 'correlation with another symbol, -1 to +1',
  swings: 'confirmed swing highs and lows (structure); a close beyond the last swing high/low is a break of structure',
  sessions: 'each box is one trading session: from its open to its close, box top = session high, bottom = session low. Tokyo and Sydney are the Asian session. "Asian high/low" or "London range" means that box\'s high and low',
};

const num = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(7))) : 'n/a');

function timeFormat(timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  } catch {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }
}

/** True when Intl knows the zone (the chart's time-axis setting). */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 16) + 'Z';

/** Prompt lines for the indicators on the chart, indented under "On screen". */
export function describeReadings(readings: IndicatorReading[], timeZone = 'UTC'): string[] {
  if (!readings.length) return [];
  const fmt = timeFormat(timeZone);
  const parts = (s: number) => {
    const o = Object.fromEntries(fmt.formatToParts(new Date(s * 1000)).map((p) => [p.type, p.value]));
    return { day: `${o.day} ${o.month}`, time: `${o.hour}:${o.minute}` };
  };
  const at = (s: number) => { const p = parts(s); return `${p.day} ${p.time}`; };
  /** "22 Dec 05:30–14:30", or both dates when it crosses midnight. */
  const span = (from: number, to: number) => { const a = parts(from), b = parts(to); return `${a.day} ${a.time}–${a.day === b.day ? '' : `${b.day} `}${b.time}`; };
  const lines = [
    `- Indicators on their chart, read from the chart itself just now (their settings; times in ${timeZone}, as their chart's time axis shows them, with UTC in brackets for control_chart's draw points; in each list of values the last is the bar still forming):`,
  ];
  for (const r of readings) {
    const parts: string[] = [];
    if (r.values?.length) {
      parts.push(r.values.map((v) => {
        const known = v.recent.filter((x): x is number => x !== null);
        if (!known.length) return `${v.name} n/a`;
        const last = v.recent.at(-1);
        const flat = v.recent.every((x) => x === last);
        return `${v.name} ${last === null || last === undefined ? 'n/a' : num(last)}${v.recent.length > 1 && !flat ? ` (last ${v.recent.length} bars: ${v.recent.map((x) => (x === null ? 'n/a' : num(x))).join(', ')})` : ''}`;
      }).join('; '));
    }
    if (r.levels?.length) parts.push(r.levels.map((l) => `${l.name} ${num(l.price)}`).join(', '));
    if (r.boxes?.length) {
      parts.push(`boxes, oldest first: ${r.boxes.map((b) => {
        const facts = [`high ${num(b.high)}`, `low ${num(b.low)}`, `range ${num(b.high - b.low)}`];
        if (b.open !== undefined) facts.push(`open ${num(b.open)}`);
        if (b.close !== undefined) facts.push(`${b.running ? 'last' : 'close'} ${num(b.close)}`);
        return `${b.name}${b.colour ? ` (${b.colour} box)` : ''} ${span(b.from, b.to)} [${iso(b.from)}–${iso(b.to)}]${b.running ? ' still running' : ''}: ${facts.join(', ')}`;
      }).join('; ')}`);
    }
    if (r.markers?.length) parts.push(`latest signals: ${r.markers.map((m) => `${m.kind} at ${num(m.price)} on ${at(m.time)} [${iso(m.time)}]`).join(', ')}`);
    if (r.note) parts.push(r.note);
    const note = r.kind ? INDICATOR_NOTES[r.kind] : undefined;
    lines.push(`  - ${r.name}${r.overlay === false ? ' (own pane)' : r.overlay ? ' (on the price chart)' : ''}: ${parts.join('. ') || 'no values yet'}.${note ? ` How to read it: ${note}.` : ''}`);
  }
  return lines;
}
