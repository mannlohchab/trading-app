// Volume for forex and gold minutes the live feed recorded. EODHD's history gives a count of price
// updates per bar, but its stream delivers only a sample of them (EURUSD: about 290 of 11,000 a
// minute, measured 2026-12-29), so our own count is scaled up to match. The scale is learned per
// pair from minutes that have both numbers: ours, and EODHD's once its delayed history arrives.
import type { EodhdBar } from './eodhd-http';

/**
 * Used until a pair has enough minutes with both numbers. Measured in prod on 2026-12-29 around
 * 12:35 UTC against the same minutes of earlier days: pairs differ far too much for one number.
 */
const START_SCALES: Record<string, number> = {
  EURUSD: 43, GBPUSD: 48, USDJPY: 4, AUDUSD: 60, USDCAD: 56, USDCHF: 44, NZDUSD: 54,
  USDINR: 11, EURINR: 13, GBPINR: 15, JPYINR: 730, XAUUSD: 5.6,
};
export const startScale = (symbol: string) => START_SCALES[symbol] ?? 40;
/** Fewer shared minutes than this say too little about the ratio. */
const MIN_MINUTES = 30;

export class EodhdVolumeScale {
  private readonly scales = new Map<string, number>();

  of(symbol: string) { return this.scales.get(symbol) ?? startScale(symbol); }

  /** Compares recorded minutes with EODHD's own bars for the same minutes. */
  learn(symbol: string, official: EodhdBar[], recorded: EodhdBar[]) {
    const ticksAt = new Map(recorded.filter(b => b.ticks).map(b => [b.time, b.ticks!]));
    let minutes = 0, ticks = 0, volume = 0;
    for (const bar of official) {
      const count = ticksAt.get(bar.time);
      if (bar.ticks !== undefined || !bar.volume || !count) continue;
      minutes++; ticks += count; volume += bar.volume;
    }
    if (minutes >= MIN_MINUTES) this.scales.set(symbol, volume / ticks);
  }

  /** A bar's volume: EODHD's own, or the estimate for a minute we recorded. */
  volume(symbol: string, bar: EodhdBar) {
    return Math.round(bar.ticks ? bar.ticks * this.of(symbol) : bar.volume ?? 0);
  }
}
