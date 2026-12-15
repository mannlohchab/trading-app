// The new-session form's pure half (app/lib/backtests/session-form.ts): coverage text, the
// validation that mirrors the backend's zod schema and the POST body.
// @ts-nocheck - the cases deliberately feed wrong types (strings, nulls) like a real form does.
import { describe, expect, test } from "bun:test";
import {
  tfSeconds, quoteCurrency,
  coverageInfo, coverageMessage, coverageReport,
  rangeFromDates, validateSessionForm, buildSessionBody,
  MAX_SYMBOLS,
} from "../../app/lib/backtests/session-form";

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

