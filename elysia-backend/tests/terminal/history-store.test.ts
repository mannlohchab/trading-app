import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Candle } from '../../src/modules/market/domain/types';
import { DrizzleCandleRepository } from '../../src/modules/market/infrastructure/drizzle-candle.repository';
import { DrizzleInstrumentRepository } from '../../src/modules/market/infrastructure/drizzle-instrument.repository';
import { candle } from '../helpers/fake-market';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const M = '/api/v1/terminal';
const HOUR = 3_600_000;
const EMPTY_WINDOW = Date.parse('2025-01-01T00:00:00Z');   // provider answers with nothing
const PARTIAL_WINDOW = Date.parse('2025-03-01T00:00:00Z'); // provider has only the tail
const COVERAGE_WINDOW = Date.parse('2025-05-01T00:00:00Z');

let t: Awaited<ReturnType<typeof createTestApp>>;
let c: Awaited<ReturnType<typeof activeUser>>['c'];
let store: DrizzleCandleRepository, btcId: string, ethId: string;
beforeAll(async () => {
  t = await createTestApp();
  await t.market.catalog.sync('BINANCE');
  ({ c } = await activeUser(t));
  const instruments = new DrizzleInstrumentRepository(t.appDb);
  store = new DrizzleCandleRepository(t.appDb);
  btcId = (await instruments.findActive('BINANCE', ['BTCUSDT'])).get('BTCUSDT')!.id;
  ethId = (await instruments.findActive('BINANCE', ['ETHUSDT'])).get('ETHUSDT')!.id;
});
afterAll(() => t.close());

/** `count` hourly bars starting at `from`, priced `price(i)`. */
const hourly = (count: number, from: number, price: (i: number) => number = i => 100 + i): Candle[] =>
  Array.from({ length: count }, (_, i) => candle(from + i * HOUR, String(price(i)), true, 60));

describe('history served from the candle store', () => {
  test('an empty provider page returns the stored bars for the window', async () => {
    t.provider.candles = [];
    await store.saveClosed(btcId, '1h', hourly(10, EMPTY_WINDOW));
    const res = await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1H&start=${EMPTY_WINDOW / 1000}&end=${(EMPTY_WINDOW + 10 * HOUR) / 1000}`);
    expect(res.status).toBe(200);
    expect(res.body.bars.map((b: number[]) => b[0])).toEqual(
      Array.from({ length: 10 }, (_, i) => EMPTY_WINDOW / 1000 + i * 3600),
    );
    expect(res.body.bars[0]).toEqual([EMPTY_WINDOW / 1000, 100, 100, 100, 100, 10]);
    expect(res.body).toMatchObject({
      tf: '1H', from: EMPTY_WINDOW / 1000, to: (EMPTY_WINDOW + 10 * HOUR) / 1000,
      source: 'Binance market data', instrument: { key: 'BINANCE:BTCUSDT' },
    });
  });

  test('a partial provider page unions stored bars: no duplicates, provider values win', async () => {
    await store.saveClosed(btcId, '1h', hourly(10, PARTIAL_WINDOW, i => 900 + i));
    // The provider only knows the last four bars of the window, priced differently.
    t.provider.candles = [6, 7, 8, 9].map(i => candle(PARTIAL_WINDOW + i * HOUR, String(700 + i), true, 60));
    const res = await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1H&start=${PARTIAL_WINDOW / 1000}&end=${(PARTIAL_WINDOW + 9 * HOUR) / 1000}`);
    expect(res.status).toBe(200);
    const bars = res.body.bars as number[][];
    expect(bars).toHaveLength(10);
    const times = bars.map(b => b[0]);
    expect(new Set(times).size).toBe(10);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(times[0]).toBe(PARTIAL_WINDOW / 1000);
    expect(bars.slice(0, 6).map(b => b[4])).toEqual([900, 901, 902, 903, 904, 905]); // stored
    expect(bars.slice(6).map(b => b[4])).toEqual([706, 707, 708, 709]); // provider, not the stored 906-909
  });

  test('when the provider is down the stored fallback still covers the window', async () => {
    await store.saveClosed(btcId, '1h', hourly(4, COVERAGE_WINDOW - 100 * HOUR));
    t.provider.down = true;
    try {
      const res = await c.get(`${M}/history?key=BINANCE:BTCUSDT&tf=1H&start=${(COVERAGE_WINDOW - 100 * HOUR) / 1000}&end=${(COVERAGE_WINDOW - 96 * HOUR) / 1000}`);
      expect(res.status).toBe(200);
      expect(res.body.bars.map((b: number[]) => b[0])).toEqual(
        Array.from({ length: 4 }, (_, i) => (COVERAGE_WINDOW - 100 * HOUR) / 1000 + i * 3600),
      );
      expect(res.body.source).toBe('Stored history (the exchange is unavailable right now)');
    } finally {
      t.provider.down = false;
    }
  });
});

describe('history coverage route', () => {
  test('reports stored ranges per timeframe in seconds and is not the 501 catch-all', async () => {
    await store.saveClosed(ethId, '1h', hourly(3, COVERAGE_WINDOW, i => 10 + i));
    await store.saveClosed(ethId, '5m', [candle(COVERAGE_WINDOW, '1', true, 5), candle(COVERAGE_WINDOW + 300_000, '2', true, 5)]);
    const res = await c.get(`${M}/history/coverage?key=BINANCE:ETHUSDT`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      '1h': { from: COVERAGE_WINDOW / 1000, to: (COVERAGE_WINDOW + 2 * HOUR) / 1000, bars: 3 },
      '5m': { from: COVERAGE_WINDOW / 1000, to: (COVERAGE_WINDOW + 300_000) / 1000, bars: 2 },
    });
  });

  test('unknown or missing keys are 404, not 501', async () => {
    expect(await c.get(`${M}/history/coverage?key=BINANCE:NOPEUSDT`)).toMatchObject({ status: 404, body: { code: 'UNKNOWN_INSTRUMENT' } });
    expect(await c.get(`${M}/history/coverage`)).toMatchObject({ status: 404, body: { code: 'UNKNOWN_INSTRUMENT' } });
    expect((await c.get(`${M}/history/coverage?key=garbage`)).status).toBe(404);
  });
});
