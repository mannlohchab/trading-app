import { describe, expect, test } from 'bun:test';
import { createAppControlTools } from '../../src/modules/ai/application/app-control-tools';
import type { MarketGateway } from '../../src/modules/ai/application/tools';
import { previousDay } from '../../src/modules/ai/domain/previous-day';

const day = (date: string, high: number, low: number) => ({ openTime: Date.parse(`${date}T00:00:00Z`), high: String(high), low: String(low) });

describe('previous day high and low', () => {
  test("uses the last full day, not today's candle", () => {
    const daily = [day('2026-12-21', 1.09, 1.08), day('2026-12-22', 1.075, 1.065), day('2026-12-23', 1.2, 1.0)];
    expect(previousDay(daily, Date.parse('2026-12-23T06:45:00Z'), 'FOREX')).toEqual({ date: '2026-12-22', high: 1.075, low: 1.065 });
  });

  test('works when today has no candle yet, and with no history', () => {
    expect(previousDay([day('2026-12-22', 2, 1)], Date.parse('2026-12-23T00:00:30Z'), 'FOREX')?.date).toBe('2026-12-22');
    expect(previousDay([], Date.now(), 'FOREX')).toBeNull();
  });

  test('on a Monday forex goes back to Friday; crypto uses Sunday', () => {
    const daily = [day('2026-12-18', 1.1, 1.0), day('2026-12-20', 1.06, 1.05), day('2026-12-21', 1.07, 1.04)];
    const monday = Date.parse('2026-12-21T09:00:00Z');
    expect(previousDay(daily, monday, 'FOREX')?.date).toBe('2026-12-18');
    expect(previousDay(daily, monday, 'BINANCE')?.date).toBe('2026-12-20');
  });

  test('control_chart draws labelled PDH and PDL from the daily candle', async () => {
    const DAY = 86_400_000, today = Math.floor(Date.now() / DAY) * DAY;
    const bar = (openTime: number, high: number, low: number) => ({ openTime, open: String(low), high: String(high), low: String(low), close: String(high), isClosed: openTime < today });
    const market = {
      exchange: 'BINANCE',
      candles: async (_s: string, timeframe: string) => ({
        source: 'exchange',
        candles: timeframe === '1d' ? [bar(today - DAY, 120, 80), bar(today, 200, 10)] : Array.from({ length: 30 }, (_, i) => bar(today - (30 - i) * 900_000, 101, 99)),
      }),
    } as unknown as MarketGateway;
    const tool = createAppControlTools(market).find(t => t.spec.name === 'control_chart')!;
    const { result, blocks } = await tool.run({ symbol: 'BTCUSDT', timeframe: '15m', mark: ['previous_day'] });
    expect(result).toMatchObject({ previousDay: { high: 120, low: 80 } });
    const data = (blocks![0] as any).data;
    expect(data.summary).toEqual(['PDH 120', 'PDL 80']);
    expect(data.drawings.map((d: any) => [d.text, d.points[0].price])).toEqual([['PDH', 120], ['PDL', 80]]);
  });
});
