// Tool results in fewer tokens, with every row and value still there.
import { describe, expect, test } from 'bun:test';
import { encodeToolResult } from '../../src/modules/ai/context/encode';
import { toolResultContent } from '../../src/modules/ai/domain/tool-context';
import { readToolResult } from '../helpers/tool-result';

const trade = (i: number, extra: object = {}) => ({ side: 'LONG', entryTime: 1_766_534_400_000 + i, entryTimeUtc: `2026-12-2${i}T00:00:00.000Z`, profit: 91.78234561234 + i, exitReason: 'TAKE_PROFIT', fees: null, ...extra });

describe('rows with the same fields are written as a table', () => {
  test('names once, one line per row, epoch twins and empty columns gone, float noise rounded', () => {
    const out = encodeToolResult({ id: 'run-1', trades: [trade(0), trade(1), trade(2)] });
    expect(out.split('\n')[0]).toBe('{"id":"run-1","trades":"(table \\"trades\\" below)"}');
    expect(out).toContain('table "trades": 3 rows of side,entryTimeUtc,profit,exitReason\nLONG,2026-12-20T00:00:00.000Z,91.782346,TAKE_PROFIT');
    expect(out).not.toContain('1766534400000');
    expect(out.length).toBeLessThan(JSON.stringify({ id: 'run-1', trades: [trade(0), trade(1), trade(2)] }).length * 0.6);
  });

  test('separators, quotes, line breaks, empty text and missing fields stay readable', () => {
    const rows = [{ name: 'a,b', note: 'said "no"' }, { name: 'two\nlines', note: '' }, { name: ' padded ' }];
    const lines = encodeToolResult(rows).split('\n');
    expect(lines.slice(0, 4)).toEqual(['table "": 3 rows of name,note', '"a,b","said \\"no\\""', '"two\\nlines",""', '" padded ",']);
  });

  test('a list inside a list keeps its path', () => {
    const out = encodeToolResult({ preview: { trades: [trade(0), trade(1), trade(2)] } });
    expect(out).toContain('table "preview.trades": 3 rows of');
  });
});

describe('what stays JSON', () => {
  test('nested rows, short lists and lone values', () => {
    for (const value of [{ a: { b: [1, 2, 3] }, c: null, d: [] }, { rows: [{ a: 1 }, { a: 2 }] }, { rows: [{ cells: { a: 1 } }, { cells: { a: 2 } }, { cells: { a: 3 } }] }]) {
      expect(JSON.parse(encodeToolResult(value))).toEqual(value);
    }
  });

  test('account and order figures are never touched', () => {
    const account = { equity: 10000.123456789012, orders: [{ id: 1, price: 1.234567890123 }, { id: 2, price: 2 }, { id: 3, price: 3 }] };
    for (const tool of ['get_trading_account', 'place_paper_order', 'get_paper_account']) {
      expect(encodeToolResult(account, { tool })).toBe(JSON.stringify(account));
    }
  });

  test('the switch turns it off, and ids, text and whole numbers are never rounded', () => {
    const value = { trades: [trade(0), trade(1), trade(2)] };
    expect(encodeToolResult(value, { encoding: 'json' })).toBe(JSON.stringify(value));
    expect(JSON.parse(encodeToolResult({ time: 1_766_534_400_123, price: '87123.45000000' }))).toEqual({ time: 1_766_534_400_123, price: '87123.45000000' });
  });
});

test('the size limit is applied after shortening, so fewer long lists are cut', () => {
  const value = { trades: Array.from({ length: 40 }, (_, i) => trade(i % 9)) };
  const short = encodeToolResult(value);
  expect(JSON.stringify(value).length).toBeGreaterThan(short.length + 100);
  expect(toolResultContent(value, short.length)).toBe(short);
});

test('everything reads back as it was', () => {
  const value = { id: 'x', total: 1234567.89, preview: { rows: [
    { name: 'a,b', qty: 1, price: 0.000012345678, ok: true },
    { name: 'line\nbreak "quoted"', qty: -2, price: 87123.456, ok: false },
    { name: '', qty: 0, price: 5, ok: true },
  ] } };
  expect(readToolResult(encodeToolResult(value))).toEqual(value);
});
