import { liveNote } from '../../src/modules/ai/context/layout';
import { describe, expect, test } from 'bun:test';
import { checkColumns, checkValues, cleanView, decodeImage, migrateValues, TEMPLATES, type Column } from '../../src/modules/journal/domain/journal';

const live = TEMPLATES.live.columns as unknown as Column[];

describe('columns', () => {
  test('the Live Journal template is valid and starts with its title column', () => {
    const checked = checkColumns(live);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.value[0]!.type).toBe('title');
  });

  test('needs exactly one title column, unique ids and known types', () => {
    expect(checkColumns([{ id: 'a', name: 'A', type: 'text' }]).ok).toBe(false);
    expect(checkColumns([{ id: 'a', name: 'A', type: 'title' }, { id: 'a', name: 'B', type: 'text' }]).ok).toBe(false);
    expect(checkColumns([{ id: 'a', name: 'A', type: 'title' }, { id: 'b', name: 'B', type: 'formula' }]).ok).toBe(false);
  });

  test('moves the title column first and fills blank names', () => {
    const checked = checkColumns([{ id: 'n', name: '', type: 'number' }, { id: 't', name: 'Trade', type: 'title' }]);
    expect(checked.ok && checked.value.map(c => [c.id, c.name])).toEqual([['t', 'Trade'], ['n', 'Untitled']]);
  });
});

describe('cells', () => {
  test('are checked against their column', () => {
    const ok = checkValues(live, { sr: '1', date: '2026-12-01', bias: 'bearish', result: 'tp', pnl: '+2R', trade: null });
    expect(ok).toEqual({ ok: true, value: { sr: '1', date: '2026-12-01', bias: 'bearish', result: 'tp', pnl: '+2R', trade: null } });
    const bad = checkValues(live, { date: '01/12/2026', bias: 'sideways', nope: 'x' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(['values.bias', 'values.date', 'values.nope']);
  });

  test('numbers accept text with commas, links get https', () => {
    const cols: Column[] = [{ id: 't', name: 'T', type: 'title' }, { id: 'n', name: 'N', type: 'number' }, { id: 'u', name: 'U', type: 'url' }];
    expect(checkValues(cols, { n: '1,250.5', u: 'tradingview.com/x' })).toEqual({ ok: true, value: { n: 1250.5, u: 'https://tradingview.com/x' } });
    expect(checkValues(cols, { u: 'javascript:alert(1)' }).ok).toBe(false);
  });
});

describe('changing columns converts rows', () => {
  const before: Column[] = [
    { id: 't', name: 'T', type: 'title' },
    { id: 'r', name: 'Result', type: 'select', options: [{ id: 'tp', label: 'TP', color: 'green' }, { id: 'sl', label: 'SL', color: 'red' }] },
    { id: 'p', name: 'P&L', type: 'text' },
    { id: 'pics', name: 'Trade', type: 'images' },
  ];

  test('select to text keeps the label; text to number parses it', () => {
    const after: Column[] = [before[0]!, { id: 'r', name: 'Result', type: 'text' }, { id: 'p', name: 'P&L', type: 'number' }, before[3]!];
    expect(migrateValues(before, after, { t: '1', r: 'tp', p: '+2R' }).values).toEqual({ t: '1', r: 'TP', p: 2 });
  });

  test('a deleted option clears its cells; a deleted picture column frees its pictures', () => {
    const after: Column[] = [before[0]!, { ...before[1]!, options: [{ id: 'tp', label: 'TP', color: 'green' }] }, before[2]!];
    const result = migrateValues(before, after, { t: '1', r: 'sl', pics: ['00000000-0000-4000-8000-000000000001'] });
    expect(result).toEqual({ values: { t: '1' }, droppedImages: ['00000000-0000-4000-8000-000000000001'] });
  });

  test('views keep only sorts and filters on columns that exist', () => {
    expect(cleanView({ sorts: [{ columnId: 'r', dir: 'asc' }, { columnId: 'gone', dir: 'desc' }], filters: [{ columnId: 'p', op: 'contains', value: 'R' }], hidden: ['t', 'p'] }, before))
      .toEqual({ sorts: [{ columnId: 'r', dir: 'asc' }], filters: [{ columnId: 'p', op: 'contains', value: 'R' }], hidden: ['p'], wrap: false });
  });
});

describe('pictures', () => {
  test('the type comes from the bytes, and SVG is refused', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    expect(decodeImage(`data:image/jpeg;base64,${png}`)).toMatchObject({ ok: true, contentType: 'image/png' });
    expect(decodeImage(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`).ok).toBe(false);
  });
});
