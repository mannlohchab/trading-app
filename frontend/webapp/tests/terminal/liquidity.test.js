import { expect, test } from 'bun:test';
import { bookKey, columns } from '../../public/terminal/js/app/liquidity.js';

test('a book is wanted only for crypto, switched on and outside a replay', () => {
  const btc = { key: 'BINANCE:BTCUSDT', exch: 'BINANCE' };
  expect(bookKey(true, btc, null)).toBe('BINANCE:BTCUSDT');
  expect(bookKey(false, btc, null)).toBeNull();
  expect(bookKey(true, btc, {})).toBeNull();
  expect(bookKey(true, { key: 'FX:EURUSD', exch: 'FX' }, null)).toBeNull();
  expect(bookKey(true, null, null)).toBeNull();
});

test('one column per pixel, the newest book in it; the last reaches the edge', () => {
  const books = [0, 1, 2, 10, 30].map(time => ({ time }));
  const cols = columns(books, t => t / 2, 0, 100);
  expect(cols.map(k => [k.book.time, k.x0, k.x1])).toEqual([[1, 0, 1], [2, 1, 5], [10, 5, 15], [30, 15, 100]]);
});

test('books scrolled off either side are not drawn', () => {
  const books = [0, 10, 20, 500].map(time => ({ time }));
  expect(columns(books, t => t, 15, 100).map(k => k.book.time)).toEqual([10, 20]);
});
