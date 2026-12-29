import { orderTypeAt } from './paper-math.js';

// All quantities are base units, and tick size and distance are in quote prices.
export function snapTradePrice(price, tick) {
  if (!(tick > 0) || !Number.isFinite(price)) return null;
  return Number((Math.round(price / tick) * tick).toFixed(12));
}

export function tradeDecimal(value) {
  // 15 significant digits at most: more would print float noise (4168.940000000001) on gold and BTC.
  const places = Math.max(1, Math.min(12, 14 - Math.floor(Math.log10(Math.abs(value) || 1))));
  return value.toFixed(places).replace(/\.?0+$/, '');
}

export function tradePreview({ side, entry, price, quantity, rate, pip }) {
  const move = (price - entry) * (side === 'BUY' ? 1 : -1);
  const distance = pip > 0 ? move / pip : move / entry * 100;
  return {
    distance: `${distance > 0 ? '+' : ''}${distance.toFixed(pip > 0 ? 1 : 2)}${pip > 0 ? ' pips' : '%'}`,
    money: move === 0 ? 0 : rate > 0 ? move * quantity * rate : null,
  };
}

export function protectionIssue(field, side, price, reference, referenceLabel = 'current price') {
  if (!(price > 0)) return 'Enter a price above zero.';
  if (!(reference > 0)) return null;
  const above = (field === 'tp') === (side === 'BUY');
  if (above ? price > reference : price < reference) return null;
  const name = field === 'tp' ? 'Take profit' : 'Stop loss';
  return `${name} must be ${above ? 'above' : 'below'} the ${referenceLabel} for a ${side === 'BUY' ? 'long' : 'short'} trade.`;
}

export function stopOrderIssue(side, price, reference) {
  if (!(price > 0)) return 'Enter a price above zero.';
  if (!(reference > 0)) return null;
  const buy = side === 'BUY';
  if (buy ? price > reference : price < reference) return null;
  return `A ${buy ? 'buy' : 'sell'} stop must be ${buy ? 'above' : 'below'} the current price.`;
}

/**
 * Where the labels of close lines go: at least `gap` apart between `top` and `bottom`, in the same
 * order as their lines, so a stop's label never sits on the target's side. Takes [key, y] pairs,
 * returns key -> y; lines that do not fit at all are left out.
 */
export function stackLabels(lines, gap, top, bottom) {
  const sorted = [...lines].sort((a, b) => a[1] - b[1]);
  const room = Math.max(0, Math.floor((bottom - top) / gap) + 1);
  const shown = sorted.slice(0, room);
  const ys = [];
  for (const [i, [, y]] of shown.entries()) ys[i] = Math.max(top, y, i ? ys[i - 1] + gap : top);
  for (let i = ys.length - 1, limit = bottom; i >= 0; i--, limit = ys[i + 1] - gap) ys[i] = Math.min(ys[i], limit);
  return new Map(shown.map(([key], i) => [key, ys[i]]));
}

/** A Long / Short position drawing as an order: its points are entry, stop and target. Null for other drawings. */
export function planOrder(drawing, tick, market) {
  if (drawing.tool !== 'long' && drawing.tool !== 'short') return null;
  const [entry, stop, target] = drawing.pts.map(p => snapTradePrice(p.p, tick));
  if (!(entry > 0 && stop > 0 && target > 0)) return null;
  const side = drawing.tool === 'long' ? 'BUY' : 'SELL';
  return {
    side: side === 'BUY' ? 'buy' : 'sell', type: orderTypeAt(side, entry, market).toLowerCase(),
    price: tradeDecimal(entry), stopLoss: tradeDecimal(stop), takeProfit: tradeDecimal(target),
  };
}

/** Bars a trade opened with "View on chart" covers: from its candle a few bars on, to its exit when that is near. */
export const FOCUS_BARS = { min: 12, max: 30 };
export function focusBars(from, exit) {
  const to = exit == null ? from + FOCUS_BARS.min : exit + 2;
  return { from, to: Math.min(from + FOCUS_BARS.max, Math.max(from + FOCUS_BARS.min, to)) };
}

/** View end (a bar index) that puts the trade in the middle; a recent trade leaves the latest candle in its usual place. */
export function focusViewEnd({ from, to }, { visible, latest, labelBars }) {
  const middle = (from + to + visible) / 2;
  const room = Math.min(to + labelBars, from + visible - 2);   // the labels fit on the right, and the entry stays in view
  return Math.max(Math.min(middle, latest), room);
}

/**
 * Where the focused trade's labels go: beside its box, or above / below the line, wherever they cover the least.
 * labels: [{ y, w, out }] with `out` -1 (away from the trade is up) or 1. span: the box's {x0, x1}.
 * They never go far: a label that had to travel would drag a line across the chart.
 * cover(rect): how many candles a rectangle hides. Returns [{ x, y }], the label's left edge and middle.
 */
export function placeFocusLabels(labels, span, area, h, cover) {
  const placed = [], gap = 8, step = h / 2 + 4;
  return labels.map(({ y, w, out }) => {
    let best = null;
    const beside = [span.x1 + gap, span.x0 - gap - w], over = [span.x1 - w, span.x0];
    const spots = [];
    for (const [k, n] of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5].entries()) {
      const dy = n * out * step;
      for (const [i, x] of (dy ? [...beside, ...over] : beside).entries()) spots.push({ x, dy, cost: k + i / 4 });
    }
    for (const s of spots) {
      const x = Math.max(area.left, Math.min(s.x, area.right - w));
      const cy = Math.max(area.top + h / 2, Math.min(y + s.dy, area.bottom - h / 2));
      const rect = { x, y: cy - h / 2, w, h };
      const clash = placed.filter(q => x < q.x + q.w + 3 && q.x < x + w + 3 && Math.abs(q.y - rect.y) < h + 2).length;
      const cost = clash * 10000 + cover(rect) * 20 + s.cost;
      if (!best || cost < best.cost) best = { cost, rect, x, y: cy };
    }
    placed.push(best.rect);
    return { x: best.x, y: best.y };
  });
}
