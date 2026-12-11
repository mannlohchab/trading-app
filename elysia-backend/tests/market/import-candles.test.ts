import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DrizzleInstrumentRepository } from '../../src/modules/market/infrastructure/drizzle-instrument.repository';
import { readRows, resolveSymbol, toCandle } from '../../src/scripts/import-candles';
import { instrument } from '../helpers/fake-market';
import { createTestDb } from '../helpers/test-db';

const NOW = Date.parse('2026-06-01T12:00:00Z');

describe('import-candles row parsing', () => {
  test('CSV maps columns by header name, whatever their order', () => {
    const { rows, format } = readRows('volume,time,open,high,low,close\r\n10,1735689600,1.1,1.2,1.0,1.15\r\n\r\n');
    expect(format).toBe('csv');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      line: 2,
      row: { time: '1735689600', open: '1.1', high: '1.2', low: '1.0', close: '1.15', volume: '10' },
    });
  });

  test('NDJSON keeps JSON values and flags unparsable lines', () => {
    const { rows, format } = readRows('{"time":1735689600,"open":1,"high":1,"low":1,"close":1,"volume":5}\nnot json\n');
    expect(format).toBe('ndjson');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.row).toMatchObject({ time: 1735689600, volume: 5 });
    expect(rows[1]!.row.__unparsable).toBe('not json');
  });
});

describe('import-candles row validation', () => {
  const row = (over: Record<string, unknown> = {}) =>
    ({ time: '1735689600', open: '1.1', high: '1.2', low: '1.0', close: '1.15', volume: '10', ...over });

  test('accepts epoch seconds, epoch ms and ISO times, deriving the close time', () => {
    expect(toCandle(row(), '1m', 2, -Infinity, NOW).candle).toMatchObject({
      openTime: 1_735_689_600_000, closeTime: 1_735_689_600_000 + 59_999, isClosed: true,
    });
    expect(toCandle(row({ time: '1735689600000' }), '1m', 2, -Infinity, NOW).candle!.openTime).toBe(1_735_689_600_000);
    expect(toCandle(row({ time: '2025-01-01T00:00:00Z' }), '1m', 2, -Infinity, NOW).candle!.openTime).toBe(1_735_689_600_000);
    expect(toCandle(row({ time: '2025-01-01' }), '1h', 2, -Infinity, NOW).candle).toMatchObject({
      openTime: 1_735_689_600_000, closeTime: 1_735_689_600_000 + 3_600_000 - 1,
    });
    // A row still open at `now` is not marked closed, so saveClosed will not store it.
    expect(toCandle(row({ time: '2026-06-01T11:59:00Z' }), '1m', 2, -Infinity, NOW).candle!.isClosed).toBe(true);
    expect(toCandle(row({ time: '2026-06-01T12:00:00Z' }), '1m', 2, -Infinity, NOW).candle!.isClosed).toBe(false);
  });

  test('rejects bad times, non-finite numbers and broken OHLC bounds', () => {
    expect(toCandle(row({ time: 'yesterday' }), '1m', 2, -Infinity, NOW).reason).toContain('not epoch seconds');
    expect(toCandle(row({ open: 'soon' }), '1m', 2, -Infinity, NOW).reason).toContain('open "soon" is not a finite number');
    expect(toCandle(row({ high: '1.05' }), '1m', 2, -Infinity, NOW).reason).toBe('line 2: high is below the open or close');
    expect(toCandle(row({ low: '1.12' }), '1m', 2, -Infinity, NOW).reason).toBe('line 2: low is above the open or close');
    expect(toCandle(row({ volume: '-1' }), '1m', 2, -Infinity, NOW).reason).toContain('volume is negative');
  });

  test('rejects duplicate and out-of-order times', () => {
    expect(toCandle(row(), '1m', 2, 1_735_689_600_000, NOW).reason).toContain('duplicate time 1735689600000');
    expect(toCandle(row(), '1m', 2, 1_735_689_600_001, NOW).reason).toContain('out-of-order time 1735689600000');
    expect(toCandle(row(), '1m', 2, 1_735_689_600_000 - 1, NOW).candle).toBeTruthy();
  });
});

describe('import-candles symbol resolution', () => {
  let database: Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => { database = await createTestDb(); });
  afterAll(async () => { await database?.close(); });

  test('creates a symbol the catalog does not know, splitting base and quote, then resolves it', async () => {
    const created = await resolveSymbol(database.appDb, 'BINANCE', 'FOOUSDT');
    const instruments = new DrizzleInstrumentRepository(database.appDb);
    expect((await instruments.findActive('BINANCE', ['FOOUSDT'])).get('FOOUSDT')).toMatchObject({
      symbol: 'FOOUSDT', baseAsset: 'FOO', quoteAsset: 'USDT', isActive: true,
    });
    // Resolving is idempotent: the same call finds the row it just created.
    expect(await resolveSymbol(database.appDb, 'BINANCE', 'FOOUSDT')).toBe(created);

    await resolveSymbol(database.appDb, 'NSE', 'RELIANCE');
    expect((await instruments.findActive('NSE', ['RELIANCE'])).get('RELIANCE')).toMatchObject({
      baseAsset: 'RELIANCE', quoteAsset: '',
    });
  });

  test('a catalogued symbol resolves to its existing row without touching it', async () => {
    const instruments = new DrizzleInstrumentRepository(database.appDb);
    await instruments.sync('BINANCE', [instrument('BTCUSDT', 'BTC', 'USDT')]);
    const before = (await instruments.findActive('BINANCE', ['BTCUSDT'])).get('BTCUSDT')!;
    expect(await resolveSymbol(database.appDb, 'BINANCE', 'BTCUSDT')).toBe(before.id);
  });
});
