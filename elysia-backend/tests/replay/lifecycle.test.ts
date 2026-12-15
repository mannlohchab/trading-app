// Session lifecycle: a new session is set up but not started; Start and Finish are idempotent; a
// finished session is read-only for the replay (state, trades, rewind) but keeps its journal; a
// re-attempt is a fresh copy of the setup linked to the family's first attempt.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());

const M = '/api/v1/terminal/replay';
const RANGE = { range_start: 1_700_000_000_000, range_end: 1_700_008_640_000 };

const sessionBody = (over: Record<string, unknown> = {}) => ({
  name: 'Lifecycle',
  mode: 'practice',
  currency: 'USD',
  starting_balance: 10_000,
  symbols: ['FX:EURUSD', 'FX:GBPUSD'],
  costs: { spread: 0.5 },
  risk: { defaultRiskPct: 2 },
  ...RANGE,
  ...over,
});

const tradeBody = (seq: number) => ({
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
});

const seed = async (over: Record<string, unknown> = {}) => {
  const user = await activeUser(t);
  const { body } = await user.c.post(`${M}/sessions`, sessionBody(over));
  return { ...user, id: body.id as string, created: body };
};

describe('replay session lifecycle', () => {
  test('a new session is ready: not started, not finished, attempt 1', async () => {
    const { created } = await seed();
    expect(created).toMatchObject({ phase: 'ready', started_at: null, finished_at: null, attempt_of: null, attempt_no: 1 });
  });

  test('start and finish are idempotent and move the phase forward', async () => {
    const { c, id } = await seed();
    const s1 = await c.post(`${M}/sessions/${id}/start`, {});
    expect(s1.status).toBe(200);
    expect(s1.body.phase).toBe('running');
    expect(typeof s1.body.started_at).toBe('number');
    const s2 = await c.post(`${M}/sessions/${id}/start`, {});
    expect(s2.body.started_at).toBe(s1.body.started_at);

    const f1 = await c.post(`${M}/sessions/${id}/finish`, {});
    expect(f1.status).toBe(200);
    expect(f1.body.phase).toBe('finished');
    const f2 = await c.post(`${M}/sessions/${id}/finish`, {});
    expect(f2.body.finished_at).toBe(f1.body.finished_at);

    // A finished session cannot be started again.
    const again = await c.post(`${M}/sessions/${id}/start`, {});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('SESSION_FINISHED');
  });

  test('finishing a session that was never started marks it started too', async () => {
    const { c, id } = await seed();
    const f = await c.post(`${M}/sessions/${id}/finish`, {});
    expect(f.body.phase).toBe('finished');
    expect(typeof f.body.started_at).toBe('number');
  });

  test('a finished session rejects state saves, trades and rewinds but keeps its journal', async () => {
    const { c, id } = await seed();
    await c.post(`${M}/sessions/${id}/start`, {});
    expect((await c.post(`${M}/sessions/${id}/trades`, { trades: [tradeBody(1)] })).status).toBe(200);
    await c.put(`${M}/sessions/${id}/state`, { clock_time: RANGE.range_end, state: {} });
    await c.post(`${M}/sessions/${id}/finish`, {});

    const state = await c.put(`${M}/sessions/${id}/state`, { clock_time: RANGE.range_start, state: {} });
    expect(state.status).toBe(409);
    expect(state.body.code).toBe('SESSION_FINISHED');
    const trades = await c.post(`${M}/sessions/${id}/trades`, { trades: [tradeBody(2)] });
    expect(trades.status).toBe(409);
    const rewind = await c.post(`${M}/sessions/${id}/rewind`, { to: RANGE.range_start });
    expect(rewind.status).toBe(409);

    const list = await c.get(`${M}/sessions/${id}/trades`);
    expect(list.body).toHaveLength(1);
    const note = await c.patch(`${M}/sessions/${id}/trades/${list.body[0].id}`, { notes: 'Good entry' });
    expect(note.status).toBe(200);
    expect(note.body.notes).toBe('Good entry');
    expect((await c.get(`${M}/sessions/${id}`)).body.clock_time).toBe(RANGE.range_end);
  });

  test('re-attempt copies the setup into a fresh session linked to the first attempt', async () => {
    const { c, id } = await seed({ mode: 'prop', prop_rules: { profitTargetPct: 8, maxDailyLossPct: 4, maxTotalLossPct: 9 } });
    await c.post(`${M}/sessions/${id}/start`, {});
    await c.post(`${M}/sessions/${id}/trades`, { trades: [tradeBody(1)] });
    await c.put(`${M}/sessions/${id}/state`, { clock_time: RANGE.range_end, state: { v: 2 } });
    await c.post(`${M}/sessions/${id}/finish`, {});

    const second = await c.post(`${M}/sessions/${id}/reattempt`, {});
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({
      name: 'Lifecycle', mode: 'prop', currency: 'USD', starting_balance: 10_000, ...RANGE,
      symbols: ['FX:EURUSD', 'FX:GBPUSD'], costs: { spread: 0.5 }, risk: { defaultRiskPct: 2 },
      prop_rules: { profitTargetPct: 8, maxDailyLossPct: 4, maxTotalLossPct: 9 },
      clock_time: RANGE.range_start, state: {}, phase: 'ready', attempt_of: id, attempt_no: 2,
    });
    expect(second.body.id).not.toBe(id);
    expect((await c.get(`${M}/sessions/${second.body.id}/trades`)).body).toEqual([]);

    // A re-attempt of attempt 2 still links to the first attempt and is numbered after the newest.
    const third = await c.post(`${M}/sessions/${second.body.id}/reattempt`, {});
    expect(third.body).toMatchObject({ attempt_of: id, attempt_no: 3 });

    // Every attempt lists the whole family, oldest first, with its results.
    for (const sid of [id, second.body.id, third.body.id]) {
      const got = await c.get(`${M}/sessions/${sid}`);
      expect(got.body.attempts.map((a: { id: string }) => a.id)).toEqual([id, second.body.id, third.body.id]);
      expect(got.body.attempts[0]).toMatchObject({ attempt_no: 1, phase: 'finished', stats: { trades: 1, wins: 1, net: 19 } });
      expect(got.body.attempts[1]).toMatchObject({ attempt_no: 2, phase: 'ready', stats: { trades: 0 } });
    }

    // The earlier attempt keeps its results.
    expect((await c.get(`${M}/sessions/${id}/trades`)).body).toHaveLength(1);
  });

  test('deleting the first attempt keeps the re-attempts as standalone sessions', async () => {
    const { c, id } = await seed();
    const second = await c.post(`${M}/sessions/${id}/reattempt`, {});
    expect((await c.delete(`${M}/sessions/${id}`)).status).toBe(200);
    const got = await c.get(`${M}/sessions/${second.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body.attempt_of).toBeNull();
    expect(got.body.attempts.map((a: { id: string }) => a.id)).toEqual([second.body.id]);
  });

  test("another user's session is not found for start, finish and re-attempt", async () => {
    const { id } = await seed();
    const other = await activeUser(t);
    for (const action of ['start', 'finish', 'reattempt']) {
      expect((await other.c.post(`${M}/sessions/${id}/${action}`, {})).status).toBe(404);
    }
  });
});
