import { test, expect } from 'bun:test';
import { nextSessionOpen, newsCurrencies, rewindTarget } from '../../public/terminal/js/app/replay-session.js';

const at = iso => Date.parse(iso) / 1000;

test('nextSessionOpen: forex skips weekends and walks Asia -> London -> New York', () => {
  expect(nextSessionOpen(at('2026-11-10T05:00:00Z'), 'FOREX:EURUSD')).toEqual({ t: at('2026-11-10T07:00:00Z'), label: 'London open (07:00 UTC)' });
  expect(nextSessionOpen(at('2026-11-10T07:00:00Z'), 'FOREX:EURUSD').t).toBe(at('2026-11-10T13:30:00Z'));   // strictly after
  expect(nextSessionOpen(at('2026-11-13T20:00:00Z'), 'FOREX:EURUSD').t).toBe(at('2026-11-16T00:00:00Z'));   // Friday night -> Monday
});

test('nextSessionOpen: crypto trades every day', () => {
  expect(nextSessionOpen(at('2026-11-14T20:00:00Z'), 'BINANCE:BTCUSDT').t).toBe(at('2026-11-15T00:00:00Z'));
});

test('nextSessionOpen: NSE opens 09:15 IST on the next weekday', () => {
  expect(nextSessionOpen(at('2026-11-10T02:00:00Z'), 'NSE:RELIANCE')).toEqual({ t: at('2026-11-10T03:45:00Z'), label: 'Market open (09:15 IST)' });
  expect(nextSessionOpen(at('2026-11-13T05:00:00Z'), 'NSE:RELIANCE').t).toBe(at('2026-11-16T03:45:00Z'));
});

test('newsCurrencies: FX legs, USD for crypto, INR for NSE, no duplicates', () => {
  expect(newsCurrencies(['FOREX:EURUSD', 'FOREX:GBPUSD', 'BINANCE:BTCUSDT', 'NSE:NIFTY']).sort()).toEqual(['EUR', 'GBP', 'INR', 'USD']);
  expect(newsCurrencies([])).toEqual([]);
});

test('rewindTarget: start of the forming bar, or the previous bar at a boundary', () => {
  const bars = [100, 200, 300];
  expect(rewindTarget(bars, 250)).toBe(200);
  expect(rewindTarget(bars, 200)).toBe(100);
  expect(rewindTarget(bars, 100)).toBeNull();
  expect(rewindTarget(bars, 50)).toBeNull();
  expect(rewindTarget(bars, 999)).toBe(300);
});

test.each(['MCX', 'CDS'])('%s opens at 09:00 IST', ex => {
  expect(nextSessionOpen(at('2026-11-13T05:00:00Z'), ex + ':TEST').t).toBe(at('2026-11-16T03:30:00Z'));
});
