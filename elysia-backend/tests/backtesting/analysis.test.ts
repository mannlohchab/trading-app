// The full testing analysis: exact trade statistics on a hand-checked run, drawdowns, calendar
// returns, reproducible Monte Carlo, verdicts, chart series bounds, and the forex trading calendar.
import { describe, expect, test } from 'bun:test';
import { analyzeBacktest, percentile, seededRandom, type AnalysisInput, type AnalysisTrade } from '../../src/modules/backtesting/research/analysis';
import { DatasetError, expectedCandleCount, forexMarketClosed, openSlotsBefore, validateDataset } from '../../src/modules/backtesting/utils/validation';
import { walk } from './fixtures';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

/** One trade per call: opens `entryDay` days after START and closes a day later. */
const trade = (entryDay: number, profit: number, extra: Partial<AnalysisTrade> = {}): AnalysisTrade => ({
  side: 'LONG', entryTime: START + entryDay * DAY, exitTime: START + (entryDay + 1) * DAY,
  entryPrice: '100', exitPrice: String(100 + profit / 10), quantity: '10', profit: String(profit), fees: '1', exitReason: 'signal', ...extra,
});

/** Equity at each day's close, following the trades' cumulative P/L. */
function curveFor(trades: AnalysisTrade[], days: number, capital = 10_000) {
  return Array.from({ length: days }, (_, d) => {
    const time = START + d * DAY;
    const realized = trades.filter(t => t.exitTime <= time + DAY - 1).reduce((a, t) => a + Number(t.profit), 0);
    return { time, equity: String(capital + realized) };
  });
}

function input(trades: AnalysisTrade[], days = 60, extra: Partial<AnalysisInput> = {}): AnalysisInput {
  const equityCurve = curveFor(trades, days);
  return {
    initialCapital: '10000', range: { start: START, end: START + days * DAY }, equityCurve, trades,
    metrics: { finalEquity: equityCurve.at(-1)!.equity, buyAndHoldReturnPercent: '1.5', exposurePercent: '12.5' }, ...extra,
  };
}

describe('trade statistics', () => {
  // +200, +300, −100, −50, +100: hand-checked below.
  const trades = [trade(2, 200), trade(5, 300), trade(9, -100), trade(14, -50), trade(20, 100)];
  const a = analyzeBacktest(input(trades));

  test('win rate, profit factor, expectancy, payoff and streaks are exact', () => {
    expect(a.trades).toMatchObject({
      total: 5, wins: 3, losses: 2, breakEven: 0, winRatePercent: 60,
      grossProfit: 600, grossLoss: -150, profitFactor: 4, expectancy: 90,
      averageWin: 200, averageLoss: -75, payoffRatio: 2.67, largestWin: 300, largestLoss: -100,
      maxConsecutiveWins: 2, maxConsecutiveLosses: 2, totalFees: 5,
      bestTradeShareOfProfitPercent: 50, netProfitWithoutBestTrade: 150,
      averageDurationMs: DAY, averageWinDurationMs: DAY, averageLossDurationMs: DAY,
    });
    // Kelly: W − (1 − W) / payoff = 0.6 − 0.4 / (200 / 75).
    expect(a.trades.kellyPercent).toBeCloseTo((0.6 - 0.4 / (200 / 75)) * 100, 1);
    // Fees: 5 of 455 profit before costs.
    expect(a.trades.costDragPercent).toBeCloseTo((5 / 455) * 100, 1);
  });

  test('performance and drawdown come from the equity curve', () => {
    expect(a.performance).toMatchObject({ initialCapital: 10_000, finalEquity: 10_450, netProfit: 450, totalReturnPercent: 4.5, buyAndHoldReturnPercent: 1.5, excessReturnPercent: 3, exposurePercent: 12.5 });
    // Peak 10,500 after the two winners, trough 10,350 after the two losers.
    expect(a.risk.maxDrawdown).toBe(150);
    expect(a.risk.maxDrawdownPercent).toBeCloseTo((150 / 10_500) * 100, 2);
    expect(a.risk.maxDrawdownStart).toBe(START + 9 * DAY); // last close at the peak, before the fall
    expect(a.risk.maxDrawdownTrough).toBe(START + 15 * DAY);
    expect(a.risk.maxDrawdownRecovery).toBe(null); // ends at 10,450 < 10,500
    expect(a.risk.drawdownEpisodes).toBe(1);
    expect(a.risk.sampling).toMatchObject({ period: 'day', periodMs: DAY });
    expect(a.risk.sharpe).not.toBeNull();
    expect(a.equity.every(p => p.drawdownPercent <= 0)).toBe(true);
    expect(Math.min(...a.equity.map(p => p.drawdownPercent))).toBeCloseTo(-a.risk.maxDrawdownPercent, 2);
  });

  test('monthly returns compound to the total return', () => {
    expect(a.monthly.map(m => [m.year, m.month])).toEqual([[2026, 1], [2026, 2], [2026, 3]]);
    const compounded = a.monthly.reduce((g, m) => g * (1 + m.returnPercent / 100), 1);
    expect((compounded - 1) * 100).toBeCloseTo(a.performance.totalReturnPercent, 1);
    expect(a.yearly).toEqual([{ year: 2026, returnPercent: 4.5 }]);
  });

  test('breakdowns by side and exit reason', () => {
    const mixed = analyzeBacktest(input([trade(2, 200), trade(5, -100, { side: 'SHORT', exitReason: 'stop_loss' }), trade(9, 50)]));
    expect(mixed.bySide).toEqual([
      { side: 'LONG', trades: 2, winRatePercent: 100, netProfit: 250, profitFactor: null },
      { side: 'SHORT', trades: 1, winRatePercent: 0, netProfit: -100, profitFactor: 0 },
    ]);
    expect(mixed.byExitReason).toEqual([
      { reason: 'signal', trades: 2, winRatePercent: 100, netProfit: 250 },
      { reason: 'stop_loss', trades: 1, winRatePercent: 0, netProfit: -100 },
    ]);
  });

  test('every trade lands in one histogram bin', () => {
    const { bins, binWidthPercent } = a.distribution;
    expect(binWidthPercent).toBeGreaterThan(0);
    expect(bins.reduce((n, b) => n + b.count, 0)).toBe(5);
    for (let i = 1; i < bins.length; i++) expect(bins[i]!.from).toBeCloseTo(bins[i - 1]!.to, 6);
  });
});

describe('Monte Carlo and robustness', () => {
  const steady = Array.from({ length: 80 }, (_, i) => trade(i, i % 4 === 3 ? -60 : 90));

  test('is reproducible for a seed and ordered by percentile', () => {
    const one = analyzeBacktest(input(steady, 120, { monteCarlo: { seed: 7 } }));
    const two = analyzeBacktest(input(steady, 120, { monteCarlo: { seed: 7 } }));
    expect(one).toEqual(two);
    const mc = one.monteCarlo!;
    expect(mc).toMatchObject({ runs: 1000, tradesPerRun: 80, method: 'bootstrap', seed: 7 });
    for (const s of [mc.finalReturnPercent, mc.maxDrawdownPercent]) expect([s.p5, s.p25, s.p50, s.p75, s.p95]).toEqual([s.p5, s.p25, s.p50, s.p75, s.p95].sort((x, y) => x - y));
    expect(mc.probabilityOfLossPercent).toBeGreaterThanOrEqual(0);
    expect(mc.probabilityOfLossPercent).toBeLessThan(5); // 75% winners at 1.5:1
    const other = analyzeBacktest(input(steady, 120, { monteCarlo: { seed: 8 } })).monteCarlo!;
    expect(other.finalReturnPercent).not.toEqual(mc.finalReturnPercent);
  });

  test('a steady edge with many trades is robust; its checks pass', () => {
    const a = analyzeBacktest(input(steady, 120));
    expect(a.verdict).toBe('robust');
    expect(a.score).toBeGreaterThanOrEqual(75);
    expect(a.checks.find(c => c.id === 'sample_size')?.status).toBe('pass');
    expect(a.checks.find(c => c.id === 'significance')?.status).toBe('pass');
    expect(a.headline).toStartWith('Robust: +');
  });

  test('a losing strategy is unprofitable, and its failed checks say why', () => {
    const losing = Array.from({ length: 40 }, (_, i) => trade(i, i % 3 === 0 ? 80 : -70));
    const a = analyzeBacktest(input(losing, 60));
    expect(a.verdict).toBe('unprofitable');
    expect(a.checks.find(c => c.id === 'profitability')).toMatchObject({ status: 'fail' });
    expect(a.score).toBeLessThan(50);
  });

  test('one lucky trade fails the concentration check', () => {
    const lucky = [...Array.from({ length: 30 }, (_, i) => trade(i, i % 2 ? 20 : -25)), trade(40, 2000)];
    const a = analyzeBacktest(input(lucky, 60));
    expect(a.checks.find(c => c.id === 'concentration')).toMatchObject({ status: 'fail', detail: 'Without its single best trade the strategy loses money.' });
  });

  test('no trades: insufficient data, no Monte Carlo, nothing undefined', () => {
    const a = analyzeBacktest(input([], 30));
    expect(a.verdict).toBe('insufficient_data');
    expect(a.monteCarlo).toBeNull();
    expect(a.trades).toMatchObject({ total: 0, winRatePercent: null, profitFactor: null, expectancy: null });
    expect(a.distribution.bins).toEqual([]);
    expect(JSON.stringify(a)).not.toContain('NaN');
  });

  test('short runs are not annualized', () => {
    const a = analyzeBacktest(input([trade(1, 100), trade(3, -20)], 6));
    expect(a.performance.cagrPercent).toBeNull();
    expect(a.risk.calmar).toBeNull();
    expect(a.risk.sampling.period).toBe('bucket');
    expect(a.notes.some(n => n.includes('less than three months'))).toBe(true);
  });
});

describe('chart series stay bounded', () => {
  test('price candles are merged and trade markers sit on merged candles', () => {
    const candles = walk(3000, { tf: '1h', start: START });
    const trades = Array.from({ length: 400 }, (_, i) => ({ ...trade(0, i % 2 ? 10 : -5), entryTime: candles[i * 7]!.openTime, exitTime: candles[i * 7 + 3]!.openTime }));
    const a = analyzeBacktest({ ...input(trades, 125), candles, range: { start: candles[0]!.openTime, end: candles.at(-1)!.closeTime + 1 } });
    const price = a.price!;
    expect(price.candles.length).toBeLessThanOrEqual(900);
    const times = new Set(price.candles.map(c => c[0]));
    expect(price.markers.every(m => times.has(m.time))).toBe(true);
    expect(price.markers.filter(m => m.kind === 'entry')).toHaveLength(300);
    // A merged candle spans its members: highs never drop and lows never rise.
    expect(price.candles[0]![2]).toBe(Math.max(...candles.slice(0, 4).map(c => Number(c.high))));
  });

  test('50,000 trades are analyzed with a bounded Monte Carlo', () => {
    const many = Array.from({ length: 50_000 }, (_, i) => ({ ...trade(0, i % 3 ? 3 : -4), entryTime: START + i * 60_000, exitTime: START + i * 60_000 + 30_000 }));
    const started = performance.now();
    const a = analyzeBacktest(input(many, 40));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(a.trades.total).toBe(50_000);
    expect(a.monteCarlo!.runs).toBe(200);
  });
});

describe('helpers', () => {
  test('percentile interpolates and the PRNG is seeded', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([5], 95)).toBe(5);
    const a = seededRandom(1), b = seededRandom(1);
    const xs = Array.from({ length: 5 }, a);
    expect(xs).toEqual(Array.from({ length: 5 }, b));
    expect(xs.every(x => x >= 0 && x < 1)).toBe(true);
  });
});

describe('forex trading calendar', () => {
  const at = (iso: string) => Date.parse(iso);

  test('a warm-up or default range counts open hours, so a weekend does not shrink it', () => {
    const closed = (t: number) => forexMarketClosed('1h', t);
    // Monday 10:00 back 20 open hours: Monday 00:00-09:00 (10), Friday 10:00-19:00 (10).
    const start = openSlotsBefore('1h', at('2026-03-09T10:00:00Z'), 20, closed);
    expect(new Date(start).toISOString()).toBe('2026-03-06T10:00:00.000Z');
    expect(expectedCandleCount('1h', start, at('2026-03-09T10:00:00Z'), closed)).toBe(20);
    expect(openSlotsBefore('1h', at('2026-03-09T10:00:00Z'), 20)).toBe(at('2026-03-08T14:00:00Z'));
  });

  test('weekend, Friday evening, Sunday before the open and holidays are closed', () => {
    expect(forexMarketClosed('1h', at('2026-03-04T12:00:00Z'))).toBe(false); // Wednesday
    expect(forexMarketClosed('1h', at('2026-03-06T19:00:00Z'))).toBe(false); // Friday afternoon
    expect(forexMarketClosed('1h', at('2026-03-06T21:00:00Z'))).toBe(true); // Friday after the close
    expect(forexMarketClosed('1h', at('2026-03-07T12:00:00Z'))).toBe(true); // Saturday
    expect(forexMarketClosed('1h', at('2026-03-08T21:00:00Z'))).toBe(true); // Sunday before the open
    expect(forexMarketClosed('1h', at('2026-03-08T23:00:00Z'))).toBe(true); // Sunday: EODHD's week starts Monday 00:00
    expect(forexMarketClosed('1h', at('2026-03-09T00:00:00Z'))).toBe(false); // Monday
    expect(forexMarketClosed('1h', at('2026-03-04T22:00:00Z'))).toBe(true); // daily rollover, often without bars
    expect(forexMarketClosed('4h', at('2026-03-04T20:00:00Z'))).toBe(false); // a 4h bar spans the rollover
    expect(forexMarketClosed('1d', at('2026-03-08T00:00:00Z'))).toBe(true);
    expect(forexMarketClosed('1d', at('2026-03-09T00:00:00Z'))).toBe(false);
    expect(forexMarketClosed('4h', at('2026-12-25T08:00:00Z'))).toBe(true);
    expect(forexMarketClosed('1w', at('2026-03-09T00:00:00Z'))).toBe(false);
  });

  test('weekend gaps fail a crypto dataset but not a forex one', () => {
    // Three weeks of hourly candles that skip the forex weekend.
    const from = at('2026-03-02T00:00:00Z'), to = at('2026-03-21T00:00:00Z');
    const candles = walk(19 * 24, { tf: '1h', start: from }).filter(c => !forexMarketClosed('1h', c.openTime));
    const range = { start: from, end: to, now: to + DAY };
    expect(() => validateDataset(candles, '1h', range)).toThrow(DatasetError);
    const report = validateDataset(candles, '1h', range, 100, t => forexMarketClosed('1h', t));
    expect(report).toMatchObject({ missing: 0, expected: candles.length, gaps: [] });
    // A real gap mid-week is still caught.
    const holed = candles.filter(c => c.openTime < at('2026-03-11T00:00:00Z') || c.openTime >= at('2026-03-12T00:00:00Z'));
    expect(() => validateDataset(holed, '1h', range, 100, t => forexMarketClosed('1h', t))).toThrow('missing');
  });
});
