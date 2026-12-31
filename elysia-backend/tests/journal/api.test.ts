import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { journalEntries, journalImages } from '../../src/db/schema';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser, pendingUser } from '../helpers/users';

const BASE = '/api/v1/journals';
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex').toString('base64')}`;

let t: Awaited<ReturnType<typeof createTestApp>>;
let asha: Awaited<ReturnType<typeof activeUser>>;
let ravi: Awaited<ReturnType<typeof activeUser>>;

beforeAll(async () => {
  t = await createTestApp();
  asha = await activeUser(t, 'Asha Trader');
  ravi = await activeUser(t, 'Ravi Analyst');
});
afterAll(() => t.close());

const imageIds = async () => (await t.db.select({ id: journalImages.id }).from(journalImages)).map(r => r.id).sort();

describe('access', () => {
  test('requires a signed-in, phone-verified user', async () => {
    expect((await client(t.app).get(BASE)).status).toBe(401);
    expect((await (await pendingUser(t)).c.get(BASE)).status).toBe(403);
  });
});

describe('journals', () => {
  test('a new journal starts from the Live Journal layout and is private to its owner', async () => {
    const created = await asha.c.post(BASE, {});
    expect(created.status).toBe(201);
    const { journal } = created.body;
    expect(journal).toMatchObject({ title: 'Live Journal', icon: '📈', cover: { kind: 'gradient', value: 'gold' } });
    expect(journal.columns.map((c: { name: string }) => c.name)).toEqual(['SR No.', 'Date', 'Daily Bias', 'News', 'Result', 'P&L', 'Trade', 'Trade Theory', 'D.O.L Hit?', 'Learning']);

    expect((await asha.c.get(BASE)).body.journals).toEqual([expect.objectContaining({ id: journal.id, title: 'Live Journal', entryCount: 0 })]);
    expect((await ravi.c.get(BASE)).body.journals).toEqual([]);
    expect((await ravi.c.get(`${BASE}/${journal.id}`)).status).toBe(404);
    expect((await ravi.c.patch(`${BASE}/${journal.id}`, { title: 'Mine now' })).status).toBe(404);
  });

  test('page fields, view and a blank journal', async () => {
    const { journal } = (await asha.c.post(BASE, { template: 'blank', title: 'Swing ideas' })).body;
    expect(journal.columns.map((c: { type: string }) => c.type)).toEqual(['title', 'date', 'multi_select', 'text']);
    const res = await asha.c.patch(`${BASE}/${journal.id}`, { title: '  Swing book ', icon: '🧠', description: 'Weekly swings', cover: { kind: 'gradient', value: 'ocean' }, view: { sorts: [{ columnId: 'date', dir: 'desc' }] } });
    expect(res.status).toBe(200);
    expect(res.body.journal).toMatchObject({ title: 'Swing book', icon: '🧠', description: 'Weekly swings', cover: { kind: 'gradient', value: 'ocean' }, view: { sorts: [{ columnId: 'date', dir: 'desc' }] } });
    expect((await asha.c.patch(`${BASE}/${journal.id}`, { cover: { kind: 'gradient', value: 'neon' } })).status).toBe(400);
    expect((await asha.c.delete(`${BASE}/${journal.id}`)).status).toBe(204);
    expect((await asha.c.get(`${BASE}/${journal.id}`)).status).toBe(404);
  });
});

describe('the main journal', () => {
  test('is created once, however often and from however many tabs it is opened', async () => {
    const { c } = await activeUser(t, 'Meera');
    const opened = await Promise.all(Array.from({ length: 5 }, () => c.post(`${BASE}/main`)));
    expect(new Set(opened.map(r => r.body.journal.id)).size).toBe(1);
    expect((await c.post(`${BASE}/main`)).body.journal).toMatchObject({ id: opened[0]!.body.journal.id, title: 'Live Journal', isMain: true });
    expect((await c.get(BASE)).body.journals).toHaveLength(1);
  });

  test('is the fullest journal for someone who has several, until they choose another', async () => {
    const { c } = await activeUser(t, 'Kabir');
    const [empty, used] = [(await c.post(BASE)).body.journal, (await c.post(BASE)).body.journal];
    await c.post(BASE);
    await c.post(`${BASE}/${used.id}/entries`, { values: { sr: '1' } });
    expect((await c.post(`${BASE}/main`)).body.journal.id).toBe(used.id);

    expect((await ravi.c.post(`${BASE}/${empty.id}/main`)).status).toBe(404);
    expect((await c.post(`${BASE}/${empty.id}/main`)).body.journal.isMain).toBe(true);
    expect((await c.post(`${BASE}/main`)).body.journal.id).toBe(empty.id);
    const { journals } = (await c.get(BASE)).body;
    expect(journals.filter((j: { isMain: boolean }) => j.isMain).map((j: { id: string }) => j.id)).toEqual([empty.id]);

    // With the main one deleted, another takes its place instead of a new one appearing.
    await c.delete(`${BASE}/${empty.id}`);
    expect((await c.post(`${BASE}/main`)).body.journal.id).toBe(used.id);
    expect((await c.get(BASE)).body.journals).toHaveLength(2);
  });
});

describe('rows', () => {
  test('add, edit cells, reorder, duplicate and delete', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Rows' })).body;
    const url = `${BASE}/${journal.id}/entries`;
    const first = (await asha.c.post(url, { values: { sr: '1', date: '2026-12-01', bias: 'bearish', result: 'tp', pnl: '+2R' } })).body.entry;
    const second = (await asha.c.post(url, { values: { sr: '2', bias: 'bearish', result: 'sl' } })).body.entry;
    expect(second.position).toBeGreaterThan(first.position);

    const bad = await asha.c.post(url, { values: { result: 'maybe' } });
    expect(bad.status).toBe(400);
    expect(bad.body.fields).toHaveProperty(['values.result']);

    const edited = await asha.c.patch(`${url}/${first.id}`, { values: { pnl: null, learning: 'Book early' } });
    expect(edited.body.entry.values).toEqual({ sr: '1', date: '2026-12-01', bias: 'bearish', result: 'tp', learning: 'Book early' });

    await asha.c.patch(`${url}/${second.id}`, { position: first.position - 1 });
    const copy = (await asha.c.post(`${url}/${first.id}/duplicate`)).body.entry;
    expect(copy.values).toEqual(edited.body.entry.values);

    const rows = (await asha.c.get(`${BASE}/${journal.id}`)).body.entries;
    expect(rows.map((r: { id: string }) => r.id)).toEqual([second.id, first.id, copy.id]);

    expect((await ravi.c.patch(`${url}/${first.id}`, { values: { sr: 'x' } })).status).toBe(404);
    expect((await asha.c.delete(`${url}/${first.id}`)).status).toBe(204);
    expect((await asha.c.get(`${BASE}/${journal.id}`)).body.entries).toHaveLength(2);
  });

  test('a deleted row leaves every list and can be brought back as it was, still fitting changed columns', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Undo' })).body;
    const url = `${BASE}/${journal.id}`;
    const entry = (await asha.c.post(`${url}/entries`, { values: { sr: '1', result: 'tp' } })).body.entry;
    const image = (await asha.c.post(`${url}/images`, { image: PNG, entryId: entry.id })).body.id;
    await asha.c.patch(`${url}/entries/${entry.id}`, { values: { trade: [image] } });
    await asha.c.delete(`${url}/entries/${entry.id}`);

    expect((await asha.c.get(url)).body.entries).toEqual([]);
    expect((await asha.c.get(BASE)).body.journals.find((j: { id: string }) => j.id === journal.id).entryCount).toBe(0);
    expect((await asha.c.patch(`${url}/entries/${entry.id}`, { values: { sr: '2' } })).status).toBe(404);
    expect((await asha.c.delete(`${url}/entries/${entry.id}`)).status).toBe(404);
    expect(await t.journal.service.searchRows(asha.user.id, { journalId: journal.id, limit: 5 })).toEqual([]);

    const columns = journal.columns.map((c: { id: string }) => (c.id === 'result' ? { ...c, type: 'text', options: undefined } : c));
    expect((await asha.c.patch(url, { columns })).body.entries).toEqual([]);

    expect((await ravi.c.get(`${url}/deleted`)).status).toBe(404);
    expect((await ravi.c.post(`${url}/entries/${entry.id}/restore`)).status).toBe(404);
    expect((await asha.c.get(`${url}/deleted`)).body.entries.map((e: { id: string }) => e.id)).toEqual([entry.id]);
    const back = await asha.c.post(`${url}/entries/${entry.id}/restore`);
    expect(back.body.entry).toMatchObject({ id: entry.id, position: entry.position, values: { sr: '1', result: 'TP', trade: [image] } });
    expect((await asha.c.get(`${BASE}/images/${image}`)).status).toBe(200);
    expect((await asha.c.get(`${url}/deleted`)).body.entries).toEqual([]);
    expect((await asha.c.post(`${url}/entries/${entry.id}/restore`)).status).toBe(404);
  });

  test('a row deleted over 30 days ago is gone for good', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Purge' })).body;
    const url = `${BASE}/${journal.id}`;
    const [old, recent] = [(await asha.c.post(`${url}/entries`)).body.entry, (await asha.c.post(`${url}/entries`)).body.entry];
    await asha.c.delete(`${url}/entries/${old.id}`);
    await t.db.update(journalEntries).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(journalEntries.id, old.id));
    expect((await asha.c.get(`${url}/deleted`)).body.entries).toEqual([]);
    await asha.c.delete(`${url}/entries/${recent.id}`);
    expect((await t.db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.journalId, journal.id))).map(r => r.id)).toEqual([recent.id]);
  });

  test('changing a column type converts every row', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Convert' })).body;
    const url = `${BASE}/${journal.id}/entries`;
    await asha.c.post(url, { values: { sr: '1', result: 'tp', pnl: '+2R' } });
    const columns = journal.columns.map((c: { id: string; type: string }) =>
      c.id === 'result' ? { ...c, type: 'text', options: undefined } : c.id === 'pnl' ? { ...c, type: 'number' } : c);
    const res = await asha.c.patch(`${BASE}/${journal.id}`, { columns });
    expect(res.status).toBe(200);
    expect(res.body.entries[0].values).toMatchObject({ sr: '1', result: 'TP', pnl: 2 });
  });
});

describe('pictures', () => {
  test('a trade screenshot is uploaded, shown only to its owner, and deleted when removed from the row', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Pictures' })).body;
    const entry = (await asha.c.post(`${BASE}/${journal.id}/entries`, { values: { sr: '1' } })).body.entry;
    const before = await imageIds();

    const up = await asha.c.post(`${BASE}/${journal.id}/images`, { image: PNG, entryId: entry.id });
    expect(up.status).toBe(201);
    const id = up.body.id;
    expect((await asha.c.patch(`${BASE}/${journal.id}/entries/${entry.id}`, { values: { trade: [id] } })).body.entry.values.trade).toEqual([id]);

    const shown = await asha.c.get(`${BASE}/images/${id}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get('content-type')).toBe('image/png');
    expect((await ravi.c.get(`${BASE}/images/${id}`)).status).toBe(404);

    // A picture copied with the row is its own copy.
    const copy = (await asha.c.post(`${BASE}/${journal.id}/entries/${entry.id}/duplicate`)).body.entry;
    expect(copy.values.trade).toHaveLength(1);
    expect(copy.values.trade[0]).not.toBe(id);

    await asha.c.patch(`${BASE}/${journal.id}/entries/${entry.id}`, { values: { trade: null } });
    expect((await asha.c.get(`${BASE}/images/${id}`)).status).toBe(404);
    expect(await imageIds()).toEqual([...before, copy.values.trade[0]].sort());

    expect((await asha.c.post(`${BASE}/${journal.id}/images`, { image: 'data:image/svg+xml;base64,PHN2Zy8+' })).status).toBe(400);
    expect((await asha.c.patch(`${BASE}/${journal.id}/entries/${entry.id}`, { values: { trade: ['not-an-id'] } })).status).toBe(400);
  });

  test('a picture cover replaces the old one', async () => {
    const { journal } = (await asha.c.post(BASE, { title: 'Cover' })).body;
    const first = (await asha.c.post(`${BASE}/${journal.id}/images`, { image: PNG })).body.id;
    await asha.c.patch(`${BASE}/${journal.id}`, { cover: { kind: 'image', imageId: first } });
    const second = (await asha.c.post(`${BASE}/${journal.id}/images`, { image: PNG })).body.id;
    expect((await asha.c.patch(`${BASE}/${journal.id}`, { cover: { kind: 'image', imageId: second } })).body.journal.cover).toEqual({ kind: 'image', imageId: second });
    expect((await asha.c.get(`${BASE}/images/${first}`)).status).toBe(404);
    expect((await asha.c.get(`${BASE}/images/${second}`)).status).toBe(200);
  });
});
