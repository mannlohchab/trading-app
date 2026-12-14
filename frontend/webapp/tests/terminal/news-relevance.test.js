import { expect, test } from 'bun:test';
import { relevanceFor } from '../../public/terminal/js/app/panels/news.js';

test('crypto pairs map to the base coin', () => {
  expect(relevanceFor({ type: 'CRYPTO', name: 'BTC / USDT', symbol: 'BTCUSDT' })).toMatchObject({ codes: ['BTC'], label: 'BTC/USDT' });
});
test('forex pairs map to the pair and both currencies', () => {
  expect(relevanceFor({ type: 'FOREX', name: 'EUR / USD', symbol: 'EURUSD' }).codes).toEqual(['EURUSD', 'EUR', 'USD']);
  expect(relevanceFor({ type: 'FOREX', name: 'XAU / USD', symbol: 'XAUUSD' }).codes).toEqual(['XAUUSD', 'XAU', 'USD']);
});
test('equities fall back to a text search', () => {
  expect(relevanceFor({ type: 'EQ', name: 'Reliance Industries', symbol: 'RELIANCE', display: 'RELIANCE' })).toMatchObject({ codes: [], text: 'RELIANCE' });
  expect(relevanceFor(null)).toBeNull();
});
