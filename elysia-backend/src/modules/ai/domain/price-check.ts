// Two sources in one answer can give very different prices for the same pair (a stale feed, a wrong
// symbol). The model does not reliably notice, so it is told, with both figures. Pure.

/** Further apart than this is not normal movement between a live quote and the latest candle. */
export const PRICE_GAP_PERCENT = 10;
/** Candle sizes whose latest close is recent enough to compare with a live price. */
const COMPARABLE = new Set(['1m', '5m', '15m', '30m', '1h', '4h']);

type Seen = { price: number; from: string };

/** One per turn. `note` remembers a price and returns a warning when an earlier one is far from it. */
export function createPriceCheck() {
  const seen = new Map<string, Seen[]>();
  return {
    note(exchange: string, symbol: string, value: unknown, from: string, timeframe?: string): string | undefined {
      const price = Number(value);
      if (!Number.isFinite(price) || price <= 0 || (timeframe && !COMPARABLE.has(timeframe))) return undefined;
      const key = `${exchange}:${symbol}`;
      const earlier = seen.get(key) ?? [];
      const other = earlier.find(e => (Math.abs(e.price - price) / Math.min(e.price, price)) * 100 > PRICE_GAP_PERCENT);
      seen.set(key, [...earlier, { price, from }]);
      if (!other) return undefined;
      return `Price data for ${symbol} disagrees: ${other.from} says ${other.price}, ${from} says ${price}. Tell the user this first, plainly, and give no entry, stop, target or advice that depends on the price until it is checked.`;
    },
  };
}
