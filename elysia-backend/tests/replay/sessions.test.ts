// Replay sessions API: CRUD, ownership, validation, state round trip, idempotent trade upserts
// and the terminal's routing (the replay routes must not be swallowed by its 501 catch-all).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { replayTrades } from '../../src/db/schema';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());

/** The prefix the terminal's api() helper builds from api('/api/replay/…'). */
const M = '/api/v1/terminal/replay';
const RANGE = { range_start: 1_700_000_000_000, range_end: 1_700_008_640_000 };

const sessionBody = (over: Record<string, unknown> = {}) => ({
  name: 'EURUSD 2024',
  mode: 'practice',
  currency: 'USD',
  starting_balance: 10_000,
  symbols: ['FX:EURUSD'],
  costs: { spread: 0.8 },
  risk: { defaultRiskPct: 1 },
  ...RANGE,
  ...over,
});

const tradeBody = (seq: number, over: Record<string, unknown> = {}) => ({
  seq,
  symbol_key: 'FX:EURUSD',
  side: 'LONG',
  qty: 0.1,
  entry_price: 1.1,
  exit_price: 1.12,
  entry_time: RANGE.range_start + 1_000,
  exit_time: RANGE.range_start + 2_000,
  gross: 20,
  charges: 1,
  net: 19,
  ...over,
});

const SESSION_KEYS = [
  'description', 'clock_time', 'costs', 'created_at', 'currency', 'id', 'mode', 'name', 'prop_rules',
  'range_end', 'range_start', 'risk', 'share_token', 'starting_balance', 'status', 'symbols', 'updated_at',
  'phase', 'started_at', 'finished_at', 'attempt_of', 'attempt_no',
].sort();

describe('replay sessions', () => {
  test('create, get, patch and delete', async () => {
    const { c } = await activeUser(t);
    const created = await c.post(`${M}/sessions`, sessionBody());
    expect(created.status).toBe(201);
    expect(Object.keys(created.body).sort()).toEqual([...SESSION_KEYS, 'state'].sort());
    expect(created.body).toMatchObject({
      name: 'EURUSD 2024', mode: 'practice', status: 'ACTIVE', currency: 'USD',
      starting_balance: 10_000, ...RANGE, symbols: ['FX:EURUSD'],
      costs: { spread: 0.8 }, risk: { defaultRiskPct: 1 }, prop_rules: null,
      // A new session starts at the beginning of its range.
      clock_time: RANGE.range_start, state: {},
    });
    expect(typeof created.body.created_at).toBe('number');
    const id = created.body.id as string;

    const fetched = await c.get(`${M}/sessions/${id}`);
    expect(fetched.status).toBe(200);
    const { attempts, ...rest } = fetched.body;
    expect(rest).toEqual(created.body);
    expect(attempts).toEqual([{ id, attempt_no: 1, phase: 'ready', started_at: null, finished_at: null, stats: { trades: 0, wins: 0, net: 0, avg_r: null } }]);

    const patched = await c.patch(`${M}/sessions/${id}`, { name: 'Renamed', costs: { commissionPct: 0.05 }, risk: { autoBreakevenR: 1.5 }, status: 'ARCHIVED' });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      id, name: 'Renamed', status: 'ARCHIVED',
      costs: { commissionPct: 0.05 }, risk: { autoBreakevenR: 1.5 }, starting_balance: 10_000,
    });
    expect(Object.keys(patched.body).sort()).toEqual(SESSION_KEYS); // no state on patch
    expect((await c.get(`${M}/sessions/${id}`)).body.name).toBe('Renamed');

    const removed = await c.delete(`${M}/sessions/${id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true });
    expect((await c.get(`${M}/sessions/${id}`)).status).toBe(404);
    expect((await c.delete(`${M}/sessions/${id}`)).status).toBe(404);
  });

  test('list is newest first and never carries state', async () => {
    const { c } = await activeUser(t);
    const first = await c.post(`${M}/sessions`, sessionBody({ name: 'First' }));
    await c.post(`${M}/sessions`, sessionBody({ name: 'Second' }));
    const list = await c.get(`${M}/sessions`);
    expect(list.status).toBe(200);
    expect(list.body.map((s: { name: string }) => s.name)).toEqual(['Second', 'First']);
    expect(Object.keys(list.body[0]).sort()).toEqual([...SESSION_KEYS, 'stats'].sort());
    expect(list.body[0].id).not.toBe(first.body.id);
  });

  test('list carries result totals over the non-voided trades', async () => {
    const { c } = await activeUser(t);
    const empty = await c.post(`${M}/sessions`, sessionBody({ name: 'Empty' }));
    const traded = await c.post(`${M}/sessions`, sessionBody({ name: 'Traded' }));
    await c.post(`${M}/sessions/${traded.body.id}/trades`, {
      trades: [tradeBody(0, { net: 30, r_multiple: 1.5 }), tradeBody(1, { net: -10, r_multiple: -0.5 }), tradeBody(2, { net: 5 })],
    });
    const list = await c.get(`${M}/sessions`);
    const stats = (id: string) => list.body.find((s: { id: string }) => s.id === id).stats;
    expect(stats(empty.body.id)).toEqual({ trades: 0, wins: 0, net: 0, avg_r: null });
    expect(stats(traded.body.id)).toEqual({ trades: 3, wins: 2, net: 25, avg_r: 0.5 });
  });

  test("another user's session is 404 on every route", async () => {
    const a = await activeUser(t);
    const b = await activeUser(t);
    const { body } = await a.c.post(`${M}/sessions`, sessionBody({ name: 'Private' }));
    const id = body.id as string;

    expect((await b.c.get(`${M}/sessions/${id}`)).status).toBe(404);
    expect((await b.c.patch(`${M}/sessions/${id}`, { name: 'Stolen' })).status).toBe(404);
    expect((await b.c.put(`${M}/sessions/${id}/state`, { clock_time: RANGE.range_start, state: {} })).status).toBe(404);
    expect((await b.c.post(`${M}/sessions/${id}/trades`, { trades: [tradeBody(1)] })).status).toBe(404);
    expect((await b.c.delete(`${M}/sessions/${id}`)).status).toBe(404);
    // Still there for its owner, and never listed for anyone else.
    expect((await a.c.get(`${M}/sessions/${id}`)).status).toBe(200);
    const theirs = await b.c.get(`${M}/sessions`);
    expect(theirs.status).toBe(200);
    expect(theirs.body).toEqual([]);
    // A non-uuid id is "not found" too, not a database error.
    expect((await a.c.get(`${M}/sessions/not-a-uuid`)).status).toBe(404);
  });

  test('create validates its input', async () => {
    const { c } = await activeUser(t);
    const bad: [string, Record<string, unknown>, string][] = [
      ['empty name', { name: '   ' }, 'name'],
      ['seven symbols', { symbols: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }, 'symbols'],
      ['duplicate symbols', { symbols: ['FX:EURUSD', 'FX:EURUSD'] }, 'symbols'],
      ['reversed range', { range_start: RANGE.range_end, range_end: RANGE.range_start }, 'range_start'],
      ['zero balance', { starting_balance: 0 }, 'starting_balance'],
      ['prop without rules', { mode: 'prop' }, 'prop_rules'],
    ];
    for (const [label, over, field] of bad) {
      const res = await c.post(`${M}/sessions`, sessionBody(over));
      expect(res.status, label).toBe(400);
      expect(res.body.code, label).toBe('VALIDATION_ERROR');
      expect(typeof res.body.detail, label).toBe('string');
      expect(Object.keys(res.body.fields), label).toContain(field);
    }

    const prop = await c.post(`${M}/sessions`, sessionBody({
      mode: 'prop',
      prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10 },
    }));
    expect(prop.status).toBe(201);
    expect(prop.body.mode).toBe('prop');
    expect(prop.body.prop_rules).toEqual({ profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10 });
  });

  test('patch only accepts name, ARCHIVED status, costs and risk', async () => {
    const { c } = await activeUser(t);
    const { body } = await c.post(`${M}/sessions`, sessionBody());
    const id = body.id as string;

    const empty = await c.patch(`${M}/sessions/${id}`, {});
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe('VALIDATION_ERROR');

    const active = await c.patch(`${M}/sessions/${id}`, { status: 'ACTIVE' });
    expect(active.status).toBe(400);
    expect(active.body.code).toBe('VALIDATION_ERROR');

    const unknown = await c.patch(`${M}/sessions/${id}`, { starting_balance: 1 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('VALIDATION_ERROR');

    // range and symbols are fixed at creation.
    const range = await c.patch(`${M}/sessions/${id}`, { range_end: RANGE.range_end + 1 });
    expect(range.status).toBe(400);
    expect((await c.get(`${M}/sessions/${id}`)).body.range_end).toBe(RANGE.range_end);
  });

  test('state saves and reloads exactly, and is capped at 512 KB', async () => {
    const { c } = await activeUser(t);
    const { body } = await c.post(`${M}/sessions`, sessionBody());
    const id = body.id as string;
    const state = { t: RANGE.range_start + 60_000, account: { balance: 10_123.45, positions: [] }, S: { bars: [1, 2, 3] } };

    const saved = await c.put(`${M}/sessions/${id}/state`, { clock_time: state.t, state });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ok: true });

    const reloaded = await c.get(`${M}/sessions/${id}`);
    expect(reloaded.body.state).toEqual(state);
    expect(reloaded.body.clock_time).toBe(state.t);
    // The list shows the clock but not the state.
    const list = await c.get(`${M}/sessions`);
    expect(list.body[0].clock_time).toBe(state.t);
    expect(list.body[0]).not.toHaveProperty('state');

    const tooBig = await c.put(`${M}/sessions/${id}/state`, { clock_time: state.t, state: { blob: 'x'.repeat(512 * 1024) } });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body).toMatchObject({ code: 'STATE_TOO_LARGE' });
    expect((await c.get(`${M}/sessions/${id}`)).body.state).toEqual(state);
  });
});

describe('replay trades', () => {
  const seed = async () => {
    const user = await activeUser(t);
    const { body } = await user.c.post(`${M}/sessions`, sessionBody());
    return { ...user, sessionId: body.id as string };
  };

  test('the same seq upserts into one row, updated', async () => {
    const { c, sessionId } = await seed();
    const first = await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [tradeBody(1)] });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ ok: true, upserted: 1 });

    const again = await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [tradeBody(1, { net: 25, exit_price: 1.15 })] });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ok: true, upserted: 1 });

    const rows = await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId));
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.net)).toBe(25);
    expect(Number(rows[0]!.exitPrice)).toBe(1.15);

    // A second seq joins the first; retries never add rows.
    await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [tradeBody(2), tradeBody(2, { net: 7 })] });
    const both = await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId));
    expect(both).toHaveLength(2);
    expect(both.map(r => r.seq).sort()).toEqual([1, 2]);
    expect(Number(both.find(r => r.seq === 2)!.net)).toBe(7);
  });

  test('entry and exit must be inside the session range', async () => {
    const { c, sessionId } = await seed();
    const early = await c.post(`${M}/sessions/${sessionId}/trades`, {
      trades: [tradeBody(1, { entry_time: RANGE.range_start - 1 })],
    });
    expect(early.status).toBe(400);
    expect(early.body).toMatchObject({ code: 'OUT_OF_RANGE' });

    const late = await c.post(`${M}/sessions/${sessionId}/trades`, {
      trades: [tradeBody(1, { exit_time: RANGE.range_end + 1 })],
    });
    expect(late.status).toBe(400);
    expect(late.body).toMatchObject({ code: 'OUT_OF_RANGE' });

    // The edge of the range is inside it, and nothing was stored for the failures.
    expect((await c.post(`${M}/sessions/${sessionId}/trades`, {
      trades: [tradeBody(1, { entry_time: RANGE.range_start, exit_time: RANGE.range_end })],
    })).status).toBe(200);
    expect(await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId))).toHaveLength(1);
  });

  test('at most 200 trades per call', async () => {
    const { c, sessionId } = await seed();
    const trades = Array.from({ length: 201 }, (_, i) => tradeBody(i));
    const res = await c.post(`${M}/sessions/${sessionId}/trades`, { trades });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'TOO_MANY_TRADES' });
    expect(await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId))).toHaveLength(0);
  });

  test('malformed trades are refused with field messages', async () => {
    const { c, sessionId } = await seed();
    const res = await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [tradeBody(1, { side: 'MIDDLE', qty: -1 })] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.fields).sort()).toEqual(['trades.0.qty', 'trades.0.side']);
  });
});

describe('terminal routing', () => {
  test('replay routes answer instead of the 501 catch-all', async () => {
    const { c } = await activeUser(t);
    const list = await c.get(`${M}/sessions`);
    expect(list.status).not.toBe(501);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);
    const created = await c.post(`${M}/sessions`, sessionBody());
    expect(created.status).toBe(201);
    // The catch-all itself is untouched for paths the terminal has not built yet.
    const missing = await c.get('/api/v1/terminal/replay/nothing-here');
    expect(missing.status).toBe(501);
    expect(missing.body).toEqual({ detail: 'Not available yet', code: 'NOT_IMPLEMENTED' });
  });

  test('replay routes need an active user, in the terminal error shape', async () => {
    const anon = await client(t.app).get(`${M}/sessions`);
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({ detail: 'Sign in to continue.', code: 'UNAUTHENTICATED' });
  });
});
