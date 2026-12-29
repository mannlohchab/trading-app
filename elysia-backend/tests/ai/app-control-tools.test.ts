import { describe, expect, test } from 'bun:test';
import { createAppControlTools } from '../../src/modules/ai/application/app-control-tools';
import type { MarketGateway } from '../../src/modules/ai/application/tools';
import { supportResistance, trendlines, type AnnotationCandle } from '../../src/modules/ai/domain/chart-annotations';
import { isForexPair, normalizeSymbol, resolveExchange } from '../../src/modules/ai/domain/market-symbol';
import { assembleBlocks } from '../../src/modules/ai/domain/blocks';

const HOUR = 3_600_000;

/** Candles following `closes`, each with a small range around its close. */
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

/** A zig-zag that rises: higher lows and higher highs. */
const rising = Array.from({ length: 80 }, (_, i) => 100 + i * 0.5 + 4 * Math.sin(i / 2.5));
/** A zig-zag that falls. */
const falling = Array.from({ length: 80 }, (_, i) => 200 - i * 0.5 + 4 * Math.sin(i / 2.5));
/** A range between ~95 and ~105. */
const ranging = Array.from({ length: 120 }, (_, i) => 100 + 5 * Math.sin(i / 3));

function fakeMarket(calls: unknown[][], data = candles(ranging)): MarketGateway {
  return {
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

describe('market symbols', () => {
  test('normalizes and recognizes forex pairs', () => {
    expect(normalizeSymbol('eur/usd')).toBe('EURUSD');
    expect(isForexPair('EURUSD')).toBe(true);
    expect(isForexPair('XAUUSD')).toBe(true);
    expect(isForexPair('BTCUSD')).toBe(false);
    expect(resolveExchange('GBPJPY')).toBe('FOREX');
    expect(resolveExchange('BTCUSDT')).toBe('BINANCE');
    expect(resolveExchange('EURUSD', 'FOREX')).toBe('FOREX');
  });
});

describe('chart annotations', () => {
  test('a range gives support below and resistance above the last close', () => {
    const list = candles(ranging);
    const last = Number(list.at(-1)!.close);
    const levels = supportResistance(list);
    const supports = levels.filter(l => l.kind === 'support');
    const resistances = levels.filter(l => l.kind === 'resistance');
    expect(supports.length).toBeGreaterThan(0);
    expect(resistances.length).toBeGreaterThan(0);
    expect(supports.every(l => l.price < last)).toBe(true);
    expect(resistances.every(l => l.price > last)).toBe(true);
    // Swings of a ±5 range cluster near its edges.
    expect(Math.max(...resistances.map(l => l.price))).toBeGreaterThan(103);
    expect(Math.min(...supports.map(l => l.price))).toBeLessThan(97);
  });

  test('rising swings give an uptrend line, falling swings a downtrend line', () => {
    const up = trendlines(candles(rising));
    expect(up.some(l => l.direction === 'up' && l.to.price > l.from.price && l.to.time > l.from.time)).toBe(true);
    const down = trendlines(candles(falling));
    expect(down.some(l => l.direction === 'down' && l.to.price < l.from.price)).toBe(true);
  });

  test('too few candles gives nothing rather than guesses', () => {
    expect(supportResistance(candles([1, 2, 3]))).toEqual([]);
    expect(trendlines(candles([1, 2, 3]))).toEqual([]);
  });
});

describe('control_chart', () => {
  test('marks levels from real candles of the inferred forex exchange and returns a chart command', async () => {
    const calls: unknown[][] = [];
    const [control] = createAppControlTools(fakeMarket(calls));
    const out = await control!.run({
      symbol: 'eur/usd',
      timeframe: '4h',
      addIndicators: [{ id: 'RSI', params: [14] }, { id: 'BOLL' }],
      mark: ['support_resistance', 'trendlines'],
    });
    expect(calls[0]).toEqual(['EURUSD', '4h', 200, 'FOREX']);
    const block = out.blocks![0]!;
    expect(block.type).toBe('chart_command');
    if (block.type !== 'chart_command') throw new Error('unreachable');
    expect(block.data).toMatchObject({ exchange: 'FOREX', symbol: 'EURUSD', timeframe: '4h', indicators: { add: [{ id: 'RSI', params: [14] }, { id: 'BOLL' }] } });
    // Forex levels are zones (house method); crypto keeps lines.
    expect(block.data.drawings!.some(d => d.kind === 'rect' && d.color === 'support')).toBe(true);
    expect(block.data.drawings!.some(d => d.kind === 'hline')).toBe(false);
    expect(block.data.summary[0]).toContain('RSI');
    expect(out.result).toMatchObject({ appliedToUserChart: true, symbol: 'EURUSD' });
    // The card sits right under the answer text.
    expect(assembleBlocks('Done.', [block]).map(b => b.type)).toEqual(['markdown', 'chart_command', 'disclaimer']);
  });

  test('indicators alone need no candles and keep the user\'s timeframe', async () => {
    const calls: unknown[][] = [];
    const [control] = createAppControlTools(fakeMarket(calls));
    const out = await control!.run({ symbol: 'BTCUSDT', addIndicators: [{ id: 'MACD' }], removeIndicators: ['VOL'] });
    expect(calls).toHaveLength(0);
    const data = (out.blocks![0] as { data: Record<string, unknown> }).data;
    expect(data.timeframe).toBeUndefined();
    expect(data).toMatchObject({ exchange: 'BINANCE', indicators: { add: [{ id: 'MACD' }], remove: ['VOL'] } });
  });

  test('stays in the chat unless the user asked to open the chart', async () => {
    const [control] = createAppControlTools(fakeMarket([]));
    const inChat = await control!.run({ symbol: 'BTCUSDT', addIndicators: [{ id: 'RSI' }] });
    expect((inChat.blocks![0] as { data: Record<string, unknown> }).data.open).toBeUndefined();
    expect(inChat.result).toMatchObject({ shownAs: expect.stringContaining('in the chat') });

    const opened = await control!.run({ symbol: 'BTCUSDT', addIndicators: [{ id: 'RSI' }], openChart: true });
    expect((opened.blocks![0] as { data: Record<string, unknown> }).data.open).toBe(true);
    expect(opened.result).toMatchObject({ shownAs: expect.stringContaining('Chart page') });
  });

  test('rejects unknown indicators and caps chart changes per answer', async () => {
    const [control] = createAppControlTools(fakeMarket([]));
    await expect(control!.run({ symbol: 'BTCUSDT', addIndicators: [{ id: 'ICHIMOKU' }] })).rejects.toThrow(/Invalid arguments/);
    await control!.run({ symbol: 'BTCUSDT', chartType: 'line' });
    await control!.run({ symbol: 'ETHUSDT', chartType: 'line' });
    await expect(control!.run({ symbol: 'SOLUSDT', chartType: 'line' })).rejects.toThrow(/At most 2/);
  });

  test('a missing pair becomes a message the model can act on', async () => {
    const market = fakeMarket([]);
    market.candles = async () => {
      throw new Error('Unknown symbol');
    };
    const [control] = createAppControlTools(market);
    await expect(control!.run({ symbol: 'NOPEUSDT', mark: ['support_resistance'] })).rejects.toThrow(/search_symbols/);
  });
});

describe('open_page', () => {
  test('navigates, inferring the exchange of a forex pair', async () => {
    const open = createAppControlTools(fakeMarket([])).find(tool => tool.spec.name === 'open_page');
    expect(open!.terminal).toBe(true);
    const out = await open!.run({ page: 'chart', symbol: 'usdinr', timeframe: '1d' });
    expect(out.blocks).toEqual([{ type: 'navigate', data: { page: 'chart', symbol: 'USDINR', exchange: 'FOREX', timeframe: '1d' } }]);
  });
});

describe('replay_backtest', () => {
  const id = '00000000-0000-4000-8000-0000000000aa';
  const replay = () => createAppControlTools(fakeMarket([])).find(tool => tool.spec.name === 'replay_backtest')!;

  test('opens the run on the Backtest page and plays it from the start', async () => {
    expect(replay().terminal).toBe(true);
    const out = await replay().run({ backtestId: id });
    expect(out.blocks).toEqual([{ type: 'navigate', data: { page: 'backtest', backtestId: id, replay: { play: true } } }]);
    expect(out.result).toMatchObject({ replaying: true, from: 'the start of the run', state: 'playing' });
  });

  test('starts from a date and time (a bare date is midnight UTC), or stops on a trade', async () => {
    const dated = await replay().run({ backtestId: id, at: '2026-03-14T09:30:00+05:30', speed: 10 });
    expect((dated.blocks![0] as any).data.replay).toEqual({ at: '2026-03-14T04:00:00.000Z', play: true, speed: 10 });
    const day = await replay().run({ backtestId: id, at: '2026-03-14' });
    expect((day.blocks![0] as any).data.replay.at).toBe('2026-03-14T00:00:00.000Z');
    const trade = await replay().run({ backtestId: id, trade: 3, play: false });
    expect((trade.blocks![0] as any).data.replay).toEqual({ trade: 3, play: false });
    expect(trade.result).toMatchObject({ from: 'where trade 3 opens', state: 'paused there' });
  });

  test('a moment that is not a date is refused with a hint, and the id must be a real one', async () => {
    await expect(replay().run({ backtestId: id, at: 'last tuesday' })).rejects.toThrow('ISO date-time');
    await expect(replay().run({ backtestId: 'this backtest' })).rejects.toThrow();
    await expect(replay().run({ backtestId: id, trade: 0 })).rejects.toThrow();
  });
});

describe('control_chart erasing', () => {
  const data = (out: { blocks?: unknown[] }) => (out.blocks![0] as { data: Record<string, unknown> & { summary: string[] } }).data;

  test('"remove what you drew" erases the AI\'s drawings without fetching candles', async () => {
    const calls: unknown[][] = [];
    const [control] = createAppControlTools(fakeMarket(calls));
    const out = await control!.run({ symbol: 'EURUSD', clearDrawings: 'ai' });
    expect(calls).toHaveLength(0);
    expect(data(out).removeDrawings).toEqual({ scope: 'ai' });
    expect(data(out).summary[0]).toBe('Erased the drawings TradingGurukul AI made');
    expect(data(out).drawings).toBeUndefined();
  });

  test('one kind of mark: "remove the trendline"', async () => {
    const [control] = createAppControlTools(fakeMarket([]));
    const out = await control!.run({ symbol: 'EURUSD', removeMarks: ['trendlines'] });
    expect(data(out).removeDrawings).toEqual({ scope: 'ai', marks: ['trendline'] });
    expect(data(out).summary[0]).toBe('Erased your trendlines');
  });

  test('clearing the whole chart, then redrawing levels, tags each new mark', async () => {
    const [control] = createAppControlTools(fakeMarket([]));
    const out = await control!.run({ symbol: 'EURUSD', timeframe: '1h', clearDrawings: 'all', mark: ['support_resistance', 'trendlines'], levels: [{ price: 1.08, kind: 'level' }] });
    expect(data(out).removeDrawings).toEqual({ scope: 'all' });
    const tags = (data(out).drawings as { tag?: string }[]).map(d => d.tag);
    expect(tags).toContain('support_resistance');
    expect(tags).toContain('level');
    expect(tags.every(Boolean)).toBe(true);
  });
});
