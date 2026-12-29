import { describe, expect, test } from 'bun:test';
import type { Candle } from '../../src/modules/market/domain/types';
import type { CandleRepository } from '../../src/modules/market/application/ports';
import { EODHD_LISTINGS } from '../../src/modules/market/infrastructure/eodhd/eodhd-catalog';
import type { EodhdBar, EodhdHttp } from '../../src/modules/market/infrastructure/eodhd/eodhd-http';
import { EodhdRestProvider } from '../../src/modules/market/infrastructure/eodhd/eodhd-rest.provider';
import { withoutSpikes } from '../../src/modules/market/infrastructure/eodhd/eodhd-spikes';
import { repairSpikes } from '../../src/scripts/repair-forex-spikes';

const MIN = 60_000;
const START = Date.UTC(2026, 11, 28, 19, 0);
/** Quiet minutes (0.7 bps each) around 1.0671. */
const quiet = (n = 60): EodhdBar[] => Array.from({ length: n }, (_, i) => ({ time: START + i * MIN, open: 1.0671, high: 1.06716, low: 1.06709, close: 1.06712, volume: 8000 }));
/** False prices come in swarms: wicks up at these minutes, all of which should go. */
const SWARM = [18, 22, 27, 33, 38, 42];
const swarm = () => quiet().map((b, i) => (SWARM.includes(i) ? { ...b, high: 1.0678 } : b));
const TOP = 1.06716;
const highest = (bars: EodhdBar[]) => Math.max(...bars.map(b => b.high));
const put = (bars: EodhdBar[], i: number, change: Partial<EodhdBar>) => bars.map((b, j) => (j === i ? { ...b, ...change } : b));

describe('false prices in EODHD history', () => {
  test('cuts lone wicks back to the body, up or down, and leaves the other minutes untouched', () => {
    const up = swarm();
    const out = withoutSpikes(up);
    expect(out[27]).toEqual({ ...up[27]!, high: 1.06712 });
    expect(out.flatMap((b, i) => (b === up[i] ? [] : [i]))).toEqual(SWARM);
    expect(withoutSpikes(out)).toEqual(out);
    const down = quiet().map((b, i) => (SWARM.includes(i) ? { ...b, low: 1.066 } : b));
    expect(Math.min(...withoutSpikes(down).map(b => b.low))).toBe(1.06709);
  });

  test('removes one that lasts from a minute into the next', () => {
    // EURUSD, 28 December 2026: the first closes on the false price and the second opens on it.
    const bars = put(put(swarm(), 30, { high: 1.0679, close: 1.0678 }), 31, { open: 1.0676, high: 1.068 });
    const out = withoutSpikes(bars);
    expect(out[30]).toMatchObject({ open: 1.0671, close: 1.06712 });
    expect(out[31]).toMatchObject({ open: 1.06712, close: 1.06712 });
    expect(highest(out)).toBe(TOP);
  });

  test('leaves a jump that stands alone: nothing shows it is false', () => {
    const alone = put(quiet(), 30, { high: 1.0689 });
    expect(withoutSpikes(alone)).toEqual(alone);
  });

  test('cuts wicks that come close together', () => {
    const hit = [20, 21, 23, 24, 26, 27, 30];
    const bars = quiet().map((b, i) => (hit.includes(i) ? { ...b, high: 1.0678 } : b));
    expect(Math.max(...withoutSpikes(bars).map(b => b.high))).toBe(1.06716);
  });

  test('keeps real news: the minutes after it stay busy, or it brings a burst of updates', () => {
    // EURUSD, 9 December 2026, 19:36 to 19:43 UTC, during the Fed's press conference.
    const fed = [[1.08303, 1.08324, 1.0825, 1.08302, 30277], [1.08302, 1.08442, 1.08302, 1.08442, 31890], [1.08445, 1.08515, 1.08413, 1.08502, 36298], [1.08502, 1.08883, 1.08456, 1.0859, 39437],
      [1.08589, 1.08668, 1.08541, 1.08565, 35640], [1.08563, 1.08589, 1.08492, 1.08545, 33964], [1.08544, 1.08573, 1.08524, 1.0854, 32681], [1.0854, 1.08672, 1.08539, 1.08663, 32628]];
    const before = quiet(20).map(b => ({ ...b, open: 1.083, high: 1.0835, low: 1.0828, close: 1.083, volume: 30000 }));
    const bars = [...before, ...fed.map(([open, high, low, close, volume], i) => ({ time: START + (20 + i) * MIN, open, high, low, close, volume }) as EodhdBar)];
    expect(withoutSpikes(bars)).toEqual(bars);
    const burst = put(swarm(), 30, { high: 1.0689, volume: 40000 });
    expect(withoutSpikes(burst)[30]).toEqual(burst[30]!);
  });

  test('does not judge the newest minutes, or bars without volume, by shape', () => {
    const newest = put(swarm(), 58, { high: 1.0689 });
    expect(withoutSpikes(newest)[58]).toEqual(newest[58]!);
    const noVolume = swarm().map(b => ({ ...b, volume: 0 }));
    expect(withoutSpikes(noVolume)).toEqual(noVolume);
  });

  test('our recording decides: it corrects any price it never saw, and vouches for one it did', () => {
    const recorded = quiet().map(b => ({ ...b, ticks: 200 }));
    const closeOff = put(quiet(), 30, { high: 1.0689, close: 1.0689 });
    expect(withoutSpikes(closeOff)).toEqual(closeOff);
    expect(withoutSpikes(closeOff, recorded)[30]).toMatchObject({ open: 1.0671, high: 1.06716, close: 1.06716 });
    const wick = put(quiet(), 30, { high: 1.0689 });
    expect(withoutSpikes(wick, put(recorded, 30, { high: 1.0689 }))).toEqual(wick);
  });

  test('a price the next minute carries on from is real, whatever the recording says', () => {
    const moved = quiet().map((b, i) => (i > 30 ? { ...b, open: 1.0689, high: 1.06895, low: 1.06888, close: 1.0689 } : i === 30 ? { ...b, high: 1.0689, close: 1.0689 } : b));
    expect(withoutSpikes(moved, quiet())).toEqual(moved);
  });

  test('chart candles are built from the cleaned minutes', async () => {
    const http = { intraday: async () => swarm(), daily: async () => [], quotes: async () => new Map() } as unknown as EodhdHttp;
    const provider = new EodhdRestProvider({ http, now: () => START + 60 * MIN });
    for (const timeframe of ['1m', '5m', '1h'] as const) {
      const candles = await provider.fetchCandles('EURUSD', timeframe, { limit: 60 });
      expect(Math.max(...candles.map(c => Number(c.high)))).toBe(1.06716);
    }
  });
});

test('the repair corrects stored minutes and only the longer candles that hold them, keeping volume', async () => {
  const candle = (b: EodhdBar, size: number, volume = '8000'): Candle => ({ openTime: b.time, closeTime: b.time + size * MIN - 1, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close), volume, quoteVolume: null, trades: null, isClosed: true });
  const minutes = swarm();
  const five = minutes.filter((_, i) => i % 5 === 0).map((b, i) => candle({ ...b, high: SWARM.some(m => m >= i * 5 && m < i * 5 + 5) ? 1.0678 : TOP }, 5, '777'));
  const saved: [string, Candle[]][] = [];
  const store = {
    range: async (_id: string, tf: string) => (tf === '1m' ? minutes.map(b => candle(b, 1)) : tf === '5m' ? five : []),
    saveClosed: async (_id: string, tf: string, candles: Candle[]) => { if (candles.length) saved.push([tf, candles]); },
  } as unknown as CandleRepository;
  const listing = EODHD_LISTINGS.find(l => l.symbol === 'EURUSD')!;
  const now = START + 60 * MIN;
  expect((await repairSpikes(store, 'x', listing, now, false)).counts).toEqual({ '1m': 6, '5m': 6, '15m': 0, '30m': 0, '1h': 0, '4h': 0 });
  expect(saved).toEqual([]);
  expect((await repairSpikes(store, 'x', listing, now, true, START + 43 * MIN)).counts['1m']).toBe(0);
  await repairSpikes(store, 'x', listing, now, true);
  expect(saved.map(([tf, c]) => [tf, c.map(x => [(x.openTime - START) / MIN, x.high, x.volume])])).toEqual([
    ['1m', SWARM.map(m => [m, '1.06712', '8000'])],
    ['5m', [15, 20, 25, 30, 35, 40].map(m => [m, '1.06716', '777'])],
  ]);
});
