// Forex pairs come from a data provider that publishes prices but no order step. They must still
// be found for a backtest (they used to be refused as "not an active market").
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { exchanges, tradingSymbols } from '../../src/db/schema';
import { BacktestingRepository, defaultLotStep } from '../../src/modules/backtesting/backtesting.repository';
import { createTestApp } from '../helpers/test-app';

let t: Awaited<ReturnType<typeof createTestApp>>;
let repo: BacktestingRepository;

beforeAll(async () => {
  t = await createTestApp();
  repo = new BacktestingRepository(t.appDb);
  const existing = await t.appDb.select().from(exchanges).where(eq(exchanges.code, 'FOREX'));
  const fx = existing[0] ?? (await t.appDb.insert(exchanges).values({ code: 'FOREX', name: 'Forex', exchangeType: 'FOREX' } as never).returning())[0]!;
  const [binance] = await t.appDb.select().from(exchanges).where(eq(exchanges.code, 'BINANCE'));
  await t.appDb.insert(tradingSymbols).values([
    { exchangeId: fx.id, symbol: 'EURUSD', baseAsset: 'EUR', quoteAsset: 'USD', priceTickSize: '0.00001', quantityStepSize: null },
    { exchangeId: fx.id, symbol: 'XAUUSD', baseAsset: 'XAU', quoteAsset: 'USD', priceTickSize: '0.01', quantityStepSize: null },
    { exchangeId: fx.id, symbol: 'GBPJPY', baseAsset: 'GBP', quoteAsset: 'JPY', priceTickSize: '0.001', quantityStepSize: '1000' },
    { exchangeId: fx.id, symbol: 'NOTICK', baseAsset: 'AAA', quoteAsset: 'USD', priceTickSize: null, quantityStepSize: null },
    { exchangeId: binance!.id, symbol: 'NOSTEPUSDT', baseAsset: 'NOSTEP', quoteAsset: 'USDT', priceTickSize: '0.01', quantityStepSize: null },
  ] as never);
});
afterAll(() => t.close());

describe('the order step assumed when the catalog has none', () => {
  test('currencies trade in units, metals in hundredths of an ounce, and only on FOREX', () => {
    expect(defaultLotStep('FOREX', 'EUR')).toBe('1');
    expect(defaultLotStep('FOREX', 'XAU')).toBe('0.01');
    expect(defaultLotStep('FOREX', 'xag')).toBe('0.01');
    expect(defaultLotStep('BINANCE', 'BTC')).toBeNull();
  });
});

describe('finding an instrument to backtest', () => {
  test('a forex pair without a stored step is found, sized in units', async () => {
    const eurusd = await repo.findInstrument('FOREX', 'EURUSD');
    expect(eurusd).toMatchObject({ exchange: 'FOREX', symbol: 'EURUSD', baseAsset: 'EUR', quoteAsset: 'USD' });
    expect(eurusd!.lotSize.toString()).toBe('1');
    expect(eurusd!.tickSize.toString()).toBe('0.00001');
    expect((await repo.findInstrument('FOREX', 'XAUUSD'))!.lotSize.toString()).toBe('0.01');
  });

  test('a stored step is used as it is', async () => {
    expect((await repo.findInstrument('FOREX', 'GBPJPY'))!.lotSize.toString()).toBe('1000');
  });

  test('no price tick, an unknown pair, or a crypto pair without a step is still refused', async () => {
    expect(await repo.findInstrument('FOREX', 'NOTICK')).toBeNull();
    expect(await repo.findInstrument('FOREX', 'EURCHF')).toBeNull();
    expect(await repo.findInstrument('BINANCE', 'NOSTEPUSDT')).toBeNull();
  });
});
