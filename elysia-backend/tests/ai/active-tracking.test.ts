import { describe, expect, test } from 'bun:test';
import { createAppControlTools } from '../../src/modules/ai/application/app-control-tools';
import type { MarketGateway } from '../../src/modules/ai/application/tools';
import { rangeDrawings, trackingRange, type AnnotationCandle } from '../../src/modules/ai/domain/chart-annotations';
import { renderTurnContext } from '../../src/modules/ai/domain/turn-context';

const HOUR = 3_600_000;

function candles(closes: number[], spread = 0.5): AnnotationCandle[] {
  return closes.map((c, i) => ({
    openTime: i * HOUR,
    open: String(i ? closes[i - 1] : c),
    high: String(c + spread),
    low: String(c - spread),
    close: String(c),
    isClosed: true,
  }));
}

/** A range between ~95 and ~105 that ends near its middle. */
const ranging = Array.from({ length: 120 }, (_, i) => 100 + 5 * Math.sin(i / 3));

function fakeMarket(data = candles(ranging)): MarketGateway & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    exchange: 'BINANCE',
    searchSymbols: async () => [],
    tickers: async () => [],
    topMovers: async () => [],
    analyze: async () => ({ summary: null, source: 'exchange' }),
    candles: async (...args) => {
      calls.push(args);
      return { candles: data, source: 'exchange' };
    },
  };
}

const tool = (market: MarketGateway, name: string) => createAppControlTools(market).find(t => t.spec.name === name)!;

describe('trackingRange', () => {
  test('is the nearest support below and resistance above the last close', () => {
    const range = trackingRange(candles(ranging))!;
    expect(range.low).toBeLessThan(range.lastClose);
    expect(range.high).toBeGreaterThan(range.lastClose);
    expect(range.low).toBeGreaterThan(93);
    expect(range.high).toBeLessThan(107);
    expect(range.positionPercent).toBeGreaterThan(0);
    expect(range.positionPercent).toBeLessThan(100);
    expect(range.widthPercent).toBeCloseTo(((range.high - range.low) / range.lastClose) * 100, 1);
    expect(range.lowTouches).toBeGreaterThan(1);
    expect(range.highTouches).toBeGreaterThan(1);
  });

  test('needs enough closed candles; a forming candle is ignored', () => {
    expect(trackingRange(candles([100, 101, 102]))).toBeNull();
    expect(trackingRange([])).toBeNull();
    const withForming = [...candles(ranging), { openTime: 120 * HOUR, open: '100', high: '500', low: '100', close: '500', isClosed: false }];
    expect(trackingRange(withForming)).toEqual(trackingRange(candles(ranging)));
  });

  test('a one-way move still gets a range from the recent extremes', () => {
    const rising = Array.from({ length: 60 }, (_, i) => 100 + i);
    const range = trackingRange(candles(rising))!;
    expect(range.high).toBeGreaterThan(range.low);
    expect(range.positionPercent).toBeGreaterThanOrEqual(0);
    expect(range.positionPercent).toBeLessThanOrEqual(100);
  });
});

describe('rangeDrawings', () => {
  test('a band over the recent candles and both edges, all tagged as the range', () => {
    const data = candles(ranging);
    const drawings = rangeDrawings({ low: 95, high: 105 }, data, 40);
    expect(drawings.map(d => d.kind)).toEqual(['rect', 'hline', 'hline']);
    expect(drawings.every(d => d.tag === 'range')).toBe(true);
    const [band, top, bottom] = drawings;
    expect(band!.points).toEqual([{ time: 80 * HOUR, price: 105 }, { time: 119 * HOUR, price: 95 }]);
    expect(top).toMatchObject({ color: 'resistance', points: [{ time: 119 * HOUR, price: 105 }] });
    expect(bottom).toMatchObject({ color: 'support', points: [{ time: 119 * HOUR, price: 95 }] });
    expect(rangeDrawings({ low: 95, high: 105 }, [])).toEqual([]);
  });
});

describe('track_range', () => {
  test('replaces the previous range on the chart and tells the app what to watch', async () => {
    const market = fakeMarket();
    const out = await tool(market, 'track_range').run({ symbol: 'eurusd', timeframe: '4h' });
    expect(market.calls[0]!.slice(0, 2)).toEqual(['EURUSD', '4h']);
    const block = out.blocks![0] as { type: string; data: Record<string, any> };
    expect(block.type).toBe('chart_command');
    expect(block.data).toMatchObject({ symbol: 'EURUSD', exchange: 'FOREX', timeframe: '4h', removeDrawings: { scope: 'ai', marks: ['range'] } });
    expect(block.data.open).toBeUndefined();
    expect(block.data.drawings).toHaveLength(3);
    const { low, high, lastClose } = block.data.tracking;
    expect(low).toBeLessThan(lastClose);
    expect(high).toBeGreaterThan(lastClose);
    expect(block.data.summary).toEqual([`Tracking range ${low} – ${high}`]);
    const result = out.result as Record<string, any>;
    expect(result).toMatchObject({ tracking: true, symbol: 'EURUSD', timeframe: '4h', range: { low, high }, support: { price: low }, resistance: { price: high } });
    expect(result.support.strength).toMatch(/^tested \d+ times$/);
  });

  test('defaults to the 1h chart and is set once per answer', async () => {
    const market = fakeMarket();
    const track = tool(market, 'track_range');
    const out = await track.run({ symbol: 'BTCUSDT' });
    expect((out.blocks![0] as any).data).toMatchObject({ symbol: 'BTCUSDT', exchange: 'BINANCE', timeframe: '1h' });
    await expect(track.run({ symbol: 'BTCUSDT' })).rejects.toThrow(/already set/);
  });

  test('says so when there is no data to set a range from', async () => {
    await expect(tool(fakeMarket(candles([1, 2, 3])), 'track_range').run({ symbol: 'BTCUSDT' })).rejects.toThrow(/Not enough candle data/);
    const down = fakeMarket();
    down.candles = async () => { throw new Error('Unknown symbol'); };
    await expect(tool(down, 'track_range').run({ symbol: 'NOPEUSDT' })).rejects.toThrow(/search_symbols/);
    // A failed attempt does not use up the one range of the answer.
    const flaky = fakeMarket();
    const track = tool(flaky, 'track_range');
    const good = flaky.candles;
    flaky.candles = async () => { throw new Error('timeout'); };
    await expect(track.run({ symbol: 'BTCUSDT' })).rejects.toThrow();
    flaky.candles = good;
    expect((await track.run({ symbol: 'BTCUSDT' })).blocks).toHaveLength(1);
  });

  test('control_chart can erase just the range, which ends tracking in the app', async () => {
    const out = await tool(fakeMarket(), 'control_chart').run({ symbol: 'EURUSD', removeMarks: ['range'] });
    const data = (out.blocks![0] as any).data;
    expect(data.removeDrawings).toEqual({ scope: 'ai', marks: ['range'] });
    expect(data.summary[0]).toBe('Erased your tracking range');
    // Every kind at once is allowed.
    const all = await tool(fakeMarket(), 'control_chart').run({ symbol: 'EURUSD', removeMarks: ['support_resistance', 'trendlines', 'levels', 'notes', 'range'] });
    expect((all.blocks![0] as any).data.removeDrawings.marks).toHaveLength(5);
  });
});

describe('turn context for tracking and voice', () => {
  const base = { mode: 'analysis', symbol: 'EURUSD', exchange: 'FOREX', from: 'instrument', timeframe: '1h' } as const;

  test('says which range is being watched, or that one is needed', () => {
    const watching = renderTurnContext({}, { ...base, tracking: { low: 1.08, high: 1.085 } }).join('\n');
    expect(watching).toContain('Active tracking is on: the app is watching the range 1.08 to 1.085');
    const unset = renderTurnContext({}, { ...base, tracking: {} }).join('\n');
    expect(unset).toContain('no range is set yet: call track_range');
    expect(renderTurnContext({}, base).join('\n')).not.toContain('Active tracking');
  });

  test('a spoken reply is asked to be short and free of markup', () => {
    const lines = renderTurnContext({}, { ...base, voice: true }).join('\n');
    expect(lines).toContain('Voice chat: this reply is read aloud');
    expect(renderTurnContext({}, { ...base, voice: false }).join('\n')).not.toContain('Voice chat');
  });
});
