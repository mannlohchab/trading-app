// Pure helpers for backtesting sessions (js/app/replay-session.js): coverage text, the create-form
// validation that mirrors the backend's zod schema, session -> ReplayBook options and which round
// trips still have to be POSTed to .../trades.
import { describe, expect, test } from 'bun:test';
import {
  tfSeconds, quoteCurrency,
  coverageInfo, coverageMessage, coverageReport,
  rangeFromDates, validateSessionForm, buildSessionBody,
  sessionBookOpts, sessionClock,
  mapTrade, pendingTrades, chunkTrades, maxSeq,
  MAX_SYMBOLS, MAX_TRADES_PER_CALL,
} from '../../public/terminal/js/app/replay-session.js';

const form = (over = {}) => ({
  name: 'EURUSD week 1',
  mode: 'practice',
  currency: 'USD',
  starting_balance: 10000,
  range_start: Date.parse('2026-01-01T00:00:00'),
  range_end: Date.parse('2026-01-31T23:59:59.999'),
  symbols: ['FX:EURUSD'],
  costs: {},
  risk: {},
  prop_rules: null,
  ...over,
});

describe('tfSeconds', () => {
  test('terminal timeframe names', () => {
    expect(tfSeconds('1m')).toBe(60);
    expect(tfSeconds('1H')).toBe(3600);
    expect(tfSeconds('1D')).toBe(86400);
    expect(tfSeconds('1W')).toBe(604800);
    expect(tfSeconds('1M')).toBe(2592000);
    expect(tfSeconds('15s')).toBe(15);
  });
  test('unknown names are 0', () => {
    expect(tfSeconds('')).toBe(0);
    expect(tfSeconds('nope')).toBe(0);
    expect(tfSeconds(undefined)).toBe(0);
  });
});

describe('quoteCurrency', () => {
  test('NSE and friends default to INR', () => {
    expect(quoteCurrency({ exch: 'NSE', symbol: 'RELIANCE' })).toBe('INR');
    expect(quoteCurrency({ exch: 'BSE', symbol: 'SENSEX' })).toBe('INR');
    expect(quoteCurrency(null)).toBe('INR');
  });
  test('crypto takes the quote leg', () => {
    expect(quoteCurrency({ exch: 'BINANCE', name: 'BTC / USDT' })).toBe('USDT');
    expect(quoteCurrency({ exch: 'BINANCE', symbol: 'ETHUSDC' })).toBe('USDC');
    expect(quoteCurrency({ exch: 'BINANCE', symbol: 'SOLXRP' })).toBe('USDT');
    expect(quoteCurrency({ exch: 'KRAKEN', symbol: 'XBT/USD' })).toBe('USD');
  });
  test('forex takes the second pair', () => {
    expect(quoteCurrency({ exch: 'MT5', display: 'EURUSD' })).toBe('USD');
    expect(quoteCurrency({ exch: 'FX', display: 'GBPJPY' })).toBe('JPY');
    expect(quoteCurrency({ exch: 'MT5', display: '???' })).toBe('USD');
  });
});

describe('coverage', () => {
  test('prefers 1m, else the smallest timeframe', () => {
    const cov = { '1H': { from: 100, to: 200, bars: 5 }, '1m': { from: 10, to: 90, bars: 80 }, '1D': { from: 1, to: 9, bars: 9 } };
    expect(coverageInfo(cov)).toEqual({ tf: '1m', from: 10, to: 90, bars: 80 });
    const no1m = { '1D': { from: 1, to: 9, bars: 9 }, '1H': { from: 100, to: 200, bars: 5 } };
    expect(coverageInfo(no1m).tf).toBe('1H');
  });
  test('no stored history', () => {
    expect(coverageInfo({})).toBeNull();
    expect(coverageInfo(null)).toBeNull();
    expect(coverageMessage({})).toBe('No stored history - provider data only');
    expect(coverageMessage(undefined)).toBe('No stored history - provider data only');
  });
  test('history line in ISO dates', () => {
    const from = Date.UTC(2024, 0, 2) / 1000, to = Date.UTC(2026, 10, 30) / 1000;
    expect(coverageMessage({ '1m': { from, to, bars: 42 } })).toBe('History available from 2024-01-02 to 2026-11-30');
  });
  test('report: one line per symbol and a start-before-coverage warning', () => {
    const symbols = [{ key: 'FX:EURUSD', display: 'EURUSD' }, { key: 'BINANCE:BTCUSDT', display: 'BTCUSDT' }];
    const coverages = {
      'FX:EURUSD': { '1m': { from: Date.UTC(2025, 0, 1) / 1000, to: Date.UTC(2026, 0, 1) / 1000, bars: 10 } },
      'BINANCE:BTCUSDT': {},
    };
    const early = coverageReport(symbols, coverages, Date.UTC(2024, 5, 1));
    expect(early.lines).toEqual([
      { key: 'FX:EURUSD', display: 'EURUSD', text: 'History available from 2025-01-01 to 2026-01-01' },
      { key: 'BINANCE:BTCUSDT', display: 'BTCUSDT', text: 'No stored history - provider data only' },
    ]);
    expect(early.warning).toContain('before stored history for EURUSD');
    expect(early.from).toBe(Date.UTC(2025, 0, 1) / 1000);
    expect(early.to).toBe(Date.UTC(2026, 0, 1) / 1000);

    const inside = coverageReport(symbols, coverages, Date.UTC(2025, 5, 1));
    expect(inside.warning).toBeNull();
    const noDates = coverageReport(symbols, coverages, null);
    expect(noDates.warning).toBeNull();
    expect(coverageReport([], {}, Date.UTC(2025, 5, 1)).lines).toEqual([]);
  });
});

describe('rangeFromDates', () => {
  test('start of the first day to the end of the last', () => {
    const r = rangeFromDates('2026-01-01', '2026-01-31');
    expect(r.range_start).toBe(Date.parse('2026-01-01T00:00:00'));
    expect(r.range_end).toBe(Date.parse('2026-01-31T23:59:59.999'));
  });
  test('blank or unordered dates are rejected', () => {
    expect(rangeFromDates('', '2026-01-31')).toBeNull();
    expect(rangeFromDates('2026-01-01', '')).toBeNull();
    expect(rangeFromDates('2026-01-02', '2026-01-01')).toBeNull();
    expect(rangeFromDates('not a date', '2026-01-01')).toBeNull();
    expect(rangeFromDates('2026-01-01', '2026-01-01').range_start)   // one day: 00:00:00 to 23:59:59.999
      .toBeLessThan(rangeFromDates('2026-01-01', '2026-01-01').range_end);
  });
});

describe('validateSessionForm', () => {
  test('a minimal valid form passes', () => {
    expect(validateSessionForm(form())).toEqual({ ok: true, errors: {} });
  });
  test('name and currency follow the backend rules', () => {
    expect(validateSessionForm(form({ name: '   ' })).errors.name).toBe('Name is required.');
    expect(validateSessionForm(form({ name: 'x'.repeat(101) })).errors.name).toBe('Name must be at most 100 characters.');
    expect(validateSessionForm(form({ currency: 'usd' })).errors.currency).toContain('uppercase currency');
    expect(validateSessionForm(form({ currency: 'DOLLARS1' })).errors.currency).toBeDefined();   // >10 chars
    expect(validateSessionForm(form({ currency: 'DOLLARS' })).ok).toBe(true);                   // 7 letters pass the schema
    expect(validateSessionForm(form({ currency: 'US' })).errors.currency).toBeDefined();
  });
  test('starting balance must be a positive number', () => {
    expect(validateSessionForm(form({ starting_balance: 0 })).errors.starting_balance).toBeDefined();
    expect(validateSessionForm(form({ starting_balance: -5 })).errors.starting_balance).toBeDefined();
    expect(validateSessionForm(form({ starting_balance: '' })).errors.starting_balance).toBeDefined();
    expect(validateSessionForm(form({ starting_balance: 'abc' })).errors.starting_balance).toBeDefined();
    expect(validateSessionForm(form({ starting_balance: '2500' })).ok).toBe(true);
  });
  test('1 to MAX_SYMBOLS unique symbol keys', () => {
    expect(validateSessionForm(form({ symbols: [] })).errors.symbols).toContain('1 to 6');
    expect(validateSessionForm(form({ symbols: Array.from({ length: 7 }, (_, i) => 'K' + i) })).errors.symbols).toContain('1 to 6');
    expect(validateSessionForm(form({ symbols: ['FX:EURUSD', 'FX:EURUSD'] })).errors.symbols).toContain('unique');
    expect(validateSessionForm(form({ symbols: Array.from({ length: MAX_SYMBOLS }, (_, i) => 'K' + i) })).ok).toBe(true);
  });
  test('range_start must be before range_end', () => {
    const bad = validateSessionForm(form({ range_start: Date.parse('2026-02-01T00:00:00') }));
    expect(bad.errors.range_start).toContain('before the end date');
    expect(validateSessionForm(form({ range_start: null })).errors.range_start).toBe('Choose a start date.');
    expect(validateSessionForm(form({ range_end: undefined })).errors.range_end).toBe('Choose an end date.');
  });
  test('costs and risk are optional but must be sane', () => {
    expect(validateSessionForm(form({ costs: { spread: -1 } })).errors['costs.spread']).toBeDefined();
    expect(validateSessionForm(form({ costs: { commissionPct: 'x' } })).errors['costs.commissionPct']).toBeDefined();
    expect(validateSessionForm(form({ costs: { spread: 0.2, commissionPerLot: 3.5, commissionPct: 0.01 } })).ok).toBe(true);
    expect(validateSessionForm(form({ risk: { defaultRiskPct: 101 } })).errors['risk.defaultRiskPct']).toBeDefined();
    expect(validateSessionForm(form({ risk: { defaultRiskPct: 0.5, autoBreakevenR: 1.5 } })).ok).toBe(true);
    expect(validateSessionForm(form({ risk: { autoBreakevenR: -1 } })).errors['risk.autoBreakevenR']).toBeDefined();
  });
  test('prop sessions need positive prop rules, practice does not', () => {
    expect(validateSessionForm(form({ mode: 'prop' })).errors['prop_rules.profitTargetPct']).toBeDefined();
    expect(validateSessionForm(form({ mode: 'prop', prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 0 } })).errors['prop_rules.maxTotalLossPct']).toBeDefined();
    const prop = validateSessionForm(form({ mode: 'prop', prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 20 } }));
    expect(prop.ok).toBe(true);
    expect(validateSessionForm(form({ mode: 'swing' })).errors.mode).toBeDefined();
  });
});

describe('buildSessionBody', () => {
  test('blank optional numbers are omitted, practice sends no prop_rules', () => {
    const { ok, body } = buildSessionBody(form({ costs: { spread: '', commissionPerLot: null, commissionPct: '' }, risk: { defaultRiskPct: '1', autoBreakevenR: '' } }));
    expect(ok).toBe(true);
    expect(body.costs).toEqual({});
    expect(body.risk).toEqual({ defaultRiskPct: 1 });
    expect(body.prop_rules).toBeNull();
    expect(body.symbols).toEqual(['FX:EURUSD']);
    expect(body.starting_balance).toBe(10000);
    expect(Object.keys(body).sort()).toEqual(['costs', 'currency', 'mode', 'name', 'prop_rules', 'range_end', 'range_start', 'risk', 'starting_balance', 'symbols'].sort());
  });
  test('prop rules and costs ride along', () => {
    const { body } = buildSessionBody(form({
      mode: 'prop', costs: { spread: 0.2, commissionPerLot: 3.5, commissionPct: 0.01 },
      risk: { defaultRiskPct: 1, autoBreakevenR: 2 },
      prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 20 },
    }));
    expect(body.costs).toEqual({ spread: 0.2, commissionPerLot: 3.5, commissionPct: 0.01 });
    expect(body.risk).toEqual({ defaultRiskPct: 1, autoBreakevenR: 2 });
    expect(body.prop_rules).toEqual({ profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 20 });
  });
  test('an invalid form builds nothing', () => {
    const { ok, body, errors } = buildSessionBody(form({ name: '' }));
    expect(ok).toBe(false);
    expect(body).toBeNull();
    expect(errors.name).toBeDefined();
  });
});

describe('session options', () => {
  test('sessionBookOpts maps the record onto ReplayBook', () => {
    expect(sessionBookOpts({ starting_balance: 5000, costs: { spread: 0.1 }, risk: { autoBreakevenR: 2 } }))
      .toEqual({ capital: 5000, costs: { spread: 0.1 }, autoBreakeven: { atR: 2 } });
    expect(sessionBookOpts({ starting_balance: 5000, costs: {}, risk: {} }).autoBreakeven).toBeNull();
    expect(sessionBookOpts({ starting_balance: 5000, costs: {}, risk: { autoBreakevenR: 0 } }).autoBreakeven).toBeNull();
    expect(sessionBookOpts(null)).toEqual({ capital: 0, costs: {}, autoBreakeven: null });
  });
  test('sessionClock prefers the saved clock, then the range start', () => {
    expect(sessionClock({ clock_time: 1700000000000, range_start: 1600000000000 })).toBe(1700000000000);
    expect(sessionClock({ range_start: 1600000000000 })).toBe(1600000000000);
    expect(sessionClock({})).toBeGreaterThan(0);
  });
});

describe('trade upload', () => {
  const trip = (over = {}) => ({
    seq: 3, symbol_key: 'FX:EURUSD', side: 'LONG', qty: 0.5,
    entry_price: 1.1, exit_price: 1.12, entry_time: 1700000000, exit_time: 1700003600,
    gross: 100, charges: 2, net: 98, initial_risk: 50, r_multiple: 1.96,
    mae: -4, mfe: 120, exit_reason: 'TP', legs: [{ qty: 0.5 }],
    ...over,
  });

  test('mapTrade produces only backend fields', () => {
    const t = mapTrade(trip({ _xs: 1, _xq: 2, extra: 'nope' }));
    const allowed = ['seq', 'symbol_key', 'side', 'qty', 'entry_price', 'exit_price', 'entry_time', 'exit_time',
      'gross', 'charges', 'net', 'initial_risk', 'r_multiple', 'mae', 'mfe', 'exit_reason', 'legs'];
    expect(Object.keys(t).every(k => allowed.includes(k))).toBe(true);
    expect(t).toEqual({ ...trip(), entry_time: 1700000000_000, exit_time: 1700003600_000 });   // seconds -> ms
  });
  test('unsendable trips are dropped or repaired', () => {
    expect(mapTrade(null)).toBeNull();
    expect(mapTrade(trip({ exit_time: null }))).toBeNull();
    expect(mapTrade(trip({ exit_price: null }))).toBeNull();
    expect(mapTrade(trip({ exit_time: 1699999999 }))).toBeNull();          // exit before entry
    expect(mapTrade(trip({ qty: 0 }))).toBeNull();
    expect(mapTrade(trip({ initial_risk: 0 })).initial_risk).toBeNull();    // backend wants positive().nullish()
    expect(mapTrade(trip({ exit_reason: 'x'.repeat(200) })).exit_reason).toHaveLength(100);
    expect(mapTrade(trip({ legs: undefined })).legs).toEqual([]);
    expect(mapTrade(trip({ mae: undefined })).mae).toBe(0);
  });
  test('pendingTrades keeps only seq > lastSeq, oldest first', () => {
    const trips = [trip({ seq: 4 }), trip({ seq: 2 }), trip({ seq: 1 }), trip({ seq: 3, exit_time: null })];
    expect(pendingTrades(trips, 1).map(t => t.seq)).toEqual([2, 4]);
    expect(pendingTrades(trips, 4)).toEqual([]);
    expect(pendingTrades(null, 0)).toEqual([]);
    expect(pendingTrades([trip({ seq: 999 })], 0).map(t => t.seq)).toEqual([999]);
  });
  test('chunkTrades respects the 200-per-call cap', () => {
    const many = Array.from({ length: 450 }, (_, i) => trip({ seq: i + 1 }));
    const chunks = chunkTrades(pendingTrades(many, 0));
    expect(chunks.length).toBe(3);
    expect(chunks.map(c => c.length)).toEqual([MAX_TRADES_PER_CALL, MAX_TRADES_PER_CALL, 50]);
    expect(chunkTrades([])).toEqual([]);
    expect(maxSeq(pendingTrades(many, 0))).toBe(450);
    expect(maxSeq([], 7)).toBe(7);
  });
});
