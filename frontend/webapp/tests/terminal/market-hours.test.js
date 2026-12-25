import { expect, test } from 'bun:test';
import { forexMarket } from '../../public/terminal/js/app/market-hours.js';

const at = (d, h) => Date.UTC(2026, 11, d, h) / 1000;

test('the server\'s closing times decide, holidays included', () => {
  const info = { closures: [[at(25, 0), at(27, 23)]], closuresUntil: at(31, 0) };
  expect(forexMarket(info, at(25, 6))).toBe('closed');
  expect(forexMarket(info, at(27, 23))).toBe('open');
});

test('without them, or once they have run out, the forex week applies', () => {
  expect(forexMarket(null, at(25, 6))).toBe('open');
  expect(forexMarket({ closures: [], closuresUntil: at(25, 0) }, at(26, 6))).toBe('closed');
});
