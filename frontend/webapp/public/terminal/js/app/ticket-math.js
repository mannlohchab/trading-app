// Numbers behind the session order panel (pure; unit-tested in tests/terminal/ticket-math.test.js).
import { projected, roundTick } from './paper-math.js';

export const RISK_PRESETS = [0.5, 0.75, 1, 2, 3, 5];

/** A first stop distance: 1.5 x the average range of the last 14 candles (never under 10 ticks). */
export function defaultStopDistance(bars, tick = 0) {
  const n = bars?.close?.length || 0;
  let sum = 0, count = 0;
  for (let i = Math.max(0, n - 14); i < n; i++) { sum += bars.high[i] - bars.low[i]; count++; }
  const avg = count ? sum / count : 0;
  return Math.max(avg * 1.5, (tick || 0.01) * 10);
}

/** Stop or target on the correct side of the entry, `dist` away. */
export function levelFor(side, kind, entry, dist, tick) {
  const away = (side === 'BUY') === (kind === 'tp') ? 1 : -1;
  return roundTick(entry + away * dist, tick);
}

/** The same distances from the entry, on the other side (Buy <-> Sell). */
export function mirror(level, entry, tick) {
  return level == null ? null : roundTick(2 * entry - level, tick);
}

/** A market order whose entry line is dragged away becomes a limit (better price) or a stop (worse price). */
export function typeForEntry(side, entry, price) {
  return (side === 'BUY') === (entry < price) ? 'LIMIT' : 'STOP';
}

/** {loss, profit, rr} of a plan: money is null for a missing level, rr for a missing pair. */
export function planNumbers({ side, entry, sl, tp, qty, k = 1 }) {
  const money = level => (level > 0 && entry > 0 && qty > 0 ? projected(side, entry, level, qty, k) : null);
  const risk = sl > 0 ? Math.abs(entry - sl) : 0;
  return { loss: money(sl), profit: money(tp), rr: risk > 0 && tp > 0 ? Math.abs(tp - entry) / risk : null };
}
