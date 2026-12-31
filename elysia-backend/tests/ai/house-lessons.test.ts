import { describe, expect, test } from 'bun:test';
import { createAppControlTools } from '../../src/modules/ai/application/app-control-tools';
import { createTools, type MarketGateway } from '../../src/modules/ai/application/tools';
import type { AnnotationCandle, ChartDrawingSpec } from '../../src/modules/ai/domain/chart-annotations';
import { HOUSE_LESSONS } from '../../src/modules/ai/domain/house-lessons';
import { marketStructure, sessionDays, sessionFacts } from '../../src/modules/ai/domain/market-structure';
import { buildSystemPrompt, groupGuidance } from '../../src/modules/ai/domain/prompt';
import { groupsForTurn } from '../../src/modules/ai/domain/tool-routing';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const bar = (openTime: number, high: number, low: number, close = (high + low) / 2, isClosed = true): AnnotationCandle =>
  ({ openTime, open: String((high + low) / 2), high: String(high), low: String(low), close: String(close), isClosed });
/** Hourly candles of UTC days, flat at 100-101 except where `at` says otherwise ("2026-12-22T03"). */
function hours(from: string, count: number, at: Record<string, [number, number]> = {}): AnnotationCandle[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const t = start + i * HOUR;
    const [h, l] = at[new Date(t).toISOString().slice(0, 13)] ?? [101, 100];
    return bar(t, h, l);
  });
}

describe('the prompt', () => {
  const persona = { responseStyle: 'BALANCED' as const, explanationLevel: 'INTERMEDIATE' as const, language: null, timezone: 'UTC' };
  test('every user gets all 18 house lessons, before what is their own, and their own win', () => {
    expect(HOUSE_LESSONS).toHaveLength(18);
    expect(new Set(HOUSE_LESSONS.map(l => l.id)).size).toBe(18);
    const lesson = { id: 'l1', kind: 'STRATEGY' as const, title: 'Mine', content: 'I trade Asia.', source: 'USER' as const, createdAt: new Date(0), updatedAt: new Date(0) };
    for (const options of [undefined, { lessons: [] }, { lessons: [lesson], groups: new Set(['forex' as const]) }]) {
      const prompt = buildSystemPrompt(persona, options);
      for (const l of HOUSE_LESSONS) expect(prompt).toContain(`- ${l.title}: ${l.content}`);
      expect(prompt).toContain('theirs wins');
    }
    const prompt = buildSystemPrompt(persona, { lessons: [lesson] });
    expect(prompt.indexOf('## House method')).toBeLessThan(prompt.indexOf('## What this trader taught you\n'));
  });
  test('they come with forex and gold chats, and can be loaded in any other', () => {
    const groups = (message: string, context = {}) => groupsForTurn({ message, context }).has('forex');
    for (const m of ['analyse EURUSD', 'eur/usd?', 'where is gold going', 'mark PDH and PDL', 'did London sweep the Asian low?', 'show me the BOS']) expect([m, groups(m)]).toEqual([m, true]);
    for (const m of ['What is the price of BTC?', 'analyse BTCUSDT', 'how is my portfolio doing', 'thanks']) expect([m, groups(m)]).toEqual([m, false]);
    expect(groups('what do you think?', { symbol: 'EURUSD', exchange: 'FOREX' })).toBe(true);
    expect(groups('what do you think?', { symbol: 'BTCUSDT', exchange: 'BINANCE' })).toBe(false);
    const without = buildSystemPrompt(persona, { lessons: [], groups: new Set() });
    expect(without).not.toContain('## House method');
    expect(without).toMatch(/Not loaded: [^.]*\bforex\b/);
    expect(groupGuidance('forex', persona)).toContain(HOUSE_LESSONS[0]!.content);
  });
  test('shared lessons contain no contact details or source links', () => {
    expect(JSON.stringify(HOUSE_LESSONS)).not.toMatch(/@|https?:|www\./i);
  });
});

describe('sessions', () => {
  test('London sweeps the Asian low by reaching it; the hour both are open is London\'s', () => {
    // Winter: London opens at 08:00 UTC.
    const [day] = sessionDays(hours('2026-12-22', 24, { '2026-12-22T03': [103, 98], '2026-12-22T08': [102, 98], '2026-12-22T20': [200, 1] }));
    expect(sessionFacts([day!])).toEqual([{ date: '2026-12-22', asianHigh: 103, asianLow: 98, londonHigh: 102, londonLow: 98, asianHighSweep: false, asianLowSweep: true }]);
    expect(new Date(day!.asian.low.time).toISOString()).toBe('2026-12-22T03:00:00.000Z');
  });
  test('London opens an hour earlier in summer', () => {
    const at = { '2026-07-14T07': [110, 100] as [number, number] };
    expect(sessionDays(hours('2026-07-14', 24, at))[0]).toMatchObject({ asian: { high: { price: 101 } }, london: { high: { price: 110 } } });
    expect(sessionDays(hours('2026-12-22', 24, { '2026-12-22T07': [110, 100] }))[0]).toMatchObject({ asian: { high: { price: 110 } } });
  });
  test('before London opens there is no verdict, and a cut-off first day or a weekend is left out', () => {
    expect(sessionFacts(sessionDays(hours('2026-12-22', 5)))[0]).toMatchObject({ london: 'not open yet' });
    expect(sessionDays(hours('2026-12-22', 48).slice(3)).map(d => d.date)).toEqual(['2026-12-23']);
    expect(sessionDays(hours('2026-12-18', 96)).map(d => d.date)).toEqual(['2026-12-18', '2026-12-21']);
  });
});

/** Candles one hour apart around these closes, with wicks of `wick`. */
const path = (closes: number[], wick = 0.2) => closes.map((c, i) => bar(i * HOUR, c + wick, c - wick, c));
/** Up to 10, back to 5, then on: the swing high is 10.2, made on candle 10. */
const upLeg = [...Array.from({ length: 11 }, (_, i) => i), 9, 8, 7, 6, 5, 6, 7, 8, 9];

describe('structure', () => {
  test('a BOS needs a body close past the swing; a wick is not enough', () => {
    const wick = [...path(upLeg), bar(20 * HOUR, 10.9, 9, 10)];
    expect(marketStructure(wick)!.bos).toBeNull();
    const body = [...wick, bar(21 * HOUR, 11, 10, 10.8)];
    expect(marketStructure(body)).toMatchObject({ trend: 'up', bos: { direction: 'bullish', level: { time: 10 * HOUR, price: 10.2 }, brokenAt: 21 * HOUR } });
  });
  test('a CHoCH turns the small trend by a wick', () => {
    // Small swings rising, then a wick under the last small low.
    const rising = [1, 2, 3, 2.5, 4, 5, 4.5, 6, 7, 6.5, 8, 9, 8.5, 10, 11, 10.5, 12, 13, 12.5, 14];
    expect(marketStructure(path(rising))!.choch).toBeNull();
    const turned = [...path(rising), bar(20 * HOUR, 14, 12, 13.5)];
    expect(marketStructure(turned)!.choch).toMatchObject({ direction: 'bearish', level: { time: 18 * HOUR, price: 12.3 }, brokenAt: 20 * HOUR });
  });
  test('the candle still forming breaks nothing, and few candles give nothing', () => {
    expect(marketStructure([...path(upLeg), bar(20 * HOUR, 12, 10, 11.5, false)])!.bos).toBeNull();
    expect(marketStructure(path([1, 2, 3]))).toBeNull();
  });
});

describe('the tools', () => {
  const today = Math.floor(Date.now() / DAY) * DAY;
  // The last weekday before today, as previousDay picks it.
  const prev = [1, 2, 3].map(n => today - n * DAY).find(t => ![0, 6].includes(new Date(t).getUTCDay()))!;
  const key = (t: number, h: number) => `${new Date(t).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}`;
  const start = prev - 2 * DAY;
  const hourly = hours(new Date(start).toISOString().slice(0, 10), Math.round((today - start) / HOUR) + 1, { [key(prev, 5)]: [120, 100], [key(prev, 14)]: [101, 80] });
  const market = {
    exchange: 'BINANCE',
    tickers: async () => [],
    analyze: async () => ({ summary: { lastClose: 100 }, source: 'exchange' }),
    candles: async (_s: string, timeframe: string) => ({
      source: 'exchange',
      candles: timeframe === '1d' ? [bar(prev, 120, 80), bar(today, 200, 10, 100, false)] : timeframe === '5m' ? Array.from({ length: 200 }, (_, i) => bar(today - (200 - i) * 300_000, 101, 100)) : hourly,
    }),
  } as unknown as MarketGateway;
  const control = async (args: object) => {
    const { result, blocks } = await createAppControlTools(market).find(t => t.spec.name === 'control_chart')!.run(args);
    return { result: result as any, drawings: ((blocks![0] as any).data.drawings ?? []) as ChartDrawingSpec[] };
  };
  const live = (list: AnnotationCandle[]) => list.at(-1)!.openTime;

  test('PDH and PDL run flat from the candle that made them to the live one, on every timeframe', async () => {
    const { drawings } = await control({ symbol: 'EURUSD', timeframe: '1h', mark: ['previous_day'] });
    expect(drawings).toEqual([
      { kind: 'trend', points: [{ time: prev + 5 * HOUR, price: 120 }, { time: live(hourly), price: 120 }], color: 'resistance', tag: 'level' },
      { kind: 'text', points: [{ time: prev + 5 * HOUR, price: 120 }], color: 'resistance', text: 'H 120', tag: 'level' },
      { kind: 'trend', points: [{ time: prev + 14 * HOUR, price: 80 }, { time: live(hourly), price: 80 }], color: 'support', tag: 'level' },
      { kind: 'text', points: [{ time: prev + 14 * HOUR, price: 80 }], color: 'support', text: 'L 80', tag: 'level' },
    ]);
    // 5m candles do not reach back that far: the hour is used, the prices are the same.
    const small = await control({ symbol: 'EURUSD', timeframe: '5m', mark: ['previous_day'] });
    expect(small.drawings.filter(d => d.kind === 'trend').map(d => d.points[0])).toEqual([{ time: prev + 5 * HOUR, price: 120 }, { time: prev + 14 * HOUR, price: 80 }]);
  });
  test('support and resistance are unlabelled zones on forex and lines on crypto', async () => {
    const zones = (await control({ symbol: 'EURUSD', timeframe: '1h', mark: ['support_resistance'] })).drawings;
    expect(zones.length).toBeGreaterThan(0);
    for (const z of zones) {
      expect(z.kind).toBe('rect');
      expect(z.text).toBeUndefined();
      expect(z.points[0]!.price).toBeGreaterThan(z.points[1]!.price);
      expect(z.points[1]!.time).toBe(live(hourly));
    }
    expect((await control({ symbol: 'BTCUSDT', timeframe: '1h', mark: ['support_resistance'] })).drawings.every(d => d.kind === 'hline')).toBe(true);
  });
  test('the Asian marks are flat; Asian and structure marks are refused for crypto', async () => {
    const { drawings, result } = await control({ symbol: 'XAUUSD', timeframe: '1h', mark: ['asian_session', 'bos', 'choch'] });
    const lines = drawings.filter(d => d.kind === 'trend');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) expect(l.points[0]!.price).toBe(l.points[1]!.price);
    expect(result.asianSession).toHaveProperty('asianLow');
    // Only the one asked for is drawn.
    const bos = await control({ symbol: 'XAUUSD', timeframe: '1h', mark: ['bos'] });
    expect(bos.drawings.filter(d => d.kind === 'text').every(d => d.text === 'BOS')).toBe(true);
    await expect(control({ symbol: 'BTCUSDT', mark: ['asian_session'] })).rejects.toThrow(/forex and gold only/);
    await expect(control({ symbol: 'BTCUSDT', mark: ['bos'] })).rejects.toThrow(/forex and gold only/);
  });
  test('analyze_market tells sweeps and structure for forex only', async () => {
    const analyze = createTools(market, {} as never).find(t => t.spec.name === 'analyze_market')!;
    const forex = (await analyze.run({ symbol: 'EURUSD', timeframe: '1h' })).result as any;
    expect(forex.sessions.find((s: any) => s.date === new Date(prev).toISOString().slice(0, 10))).toMatchObject({ asianHigh: 120, asianHighSweep: false, asianLowSweep: true });
    expect(forex).toHaveProperty('structure');
    expect((await analyze.run({ symbol: 'BTCUSDT', timeframe: '1h' })).result).not.toHaveProperty('sessions');
  });
});
