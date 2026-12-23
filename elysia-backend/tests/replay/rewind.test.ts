// Rewind: the clock jumps back, trades that closed after it are voided (and drop out of the trade
// list), prop sessions never move, and re-saving a voided seq brings the trade back.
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
/** Halfway through the day: trades closing before it survive a rewind to it, the rest are voided. */
const MID = RANGE.range_start + 4_320_000;

const sessionBody = (over: Record<string, unknown> = {}) => ({
  name: 'Rewindable',
  mode: 'practice',
  currency: 'USD',
  starting_balance: 10_000,
  symbols: ['FX:EURUSD'],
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

/** A trade that straddles MID: it closes after the rewind target, so a rewind voids it. */
const late = (seq: number, over: Record<string, unknown> = {}) =>
  tradeBody(seq, { entry_time: MID - 1_000, exit_time: MID + 1_000, ...over });

/** A session whose clock already sits at the end of its range — somewhere to rewind from. */
const seed = async (over: Record<string, unknown> = {}) => {
  const user = await activeUser(t);
  const { body } = await user.c.post(`${M}/sessions`, sessionBody(over));
  const sessionId = body.id as string;
  await user.c.put(`${M}/sessions/${sessionId}/state`, { clock_time: RANGE.range_end, state: {} });
  return { ...user, sessionId };
};

const TRADE_KEYS = [
  'charges', 'checklist', 'created_at', 'entry_price', 'entry_time', 'entry_type', 'exit_price', 'exit_reason', 'exit_time',
  'gross', 'id', 'initial_risk', 'legs', 'mae', 'mfe', 'net', 'notes', 'playbook_id', 'qty', 'r_multiple',
  'seq', 'side', 'symbol_key', 'tags', 'updated_at', 'voided_at',
];

describe('replay rewind', () => {
  test('moves the clock back and voids the trades that closed after it', async () => {
    const { c, sessionId } = await seed();
    const posted = await c.post(`${M}/sessions/${sessionId}/trades`, {
      trades: [tradeBody(1), late(2), tradeBody(3, { entry_time: MID + 2_000, exit_time: RANGE.range_end })],
    });
    expect(posted.status).toBe(200);
    expect((await c.get(`${M}/sessions/${sessionId}`)).body.clock_time).toBe(RANGE.range_end);

    const rewound = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: MID });
    expect(rewound.status).toBe(200);
    expect(rewound.body).toEqual({ clock_time: MID, voided: 2 });
    // The clock stays where the rewind put it.
    expect((await c.get(`${M}/sessions/${sessionId}`)).body.clock_time).toBe(MID);

    // Voided trades are gone from the list; the survivor is first, in seq order.
    const live = await c.get(`${M}/sessions/${sessionId}/trades`);
    expect(live.status).toBe(200);
    expect(live.body.map((trade: { seq: number }) => trade.seq)).toEqual([1]);
    expect(Object.keys(live.body[0]).sort()).toEqual([...TRADE_KEYS].sort());
    expect(live.body[0]).toMatchObject({
      symbol_key: 'FX:EURUSD', side: 'LONG', qty: 0.1, entry_price: 1.1, net: 19,
      entry_time: RANGE.range_start + 1_000, exit_time: RANGE.range_start + 2_000, voided_at: null,
    });

    // …unless the client asks for them, ordered by seq as always.
    const all = await c.get(`${M}/sessions/${sessionId}/trades?include=voided`);
    expect(all.status).toBe(200);
    expect(all.body.map((trade: { seq: number }) => trade.seq)).toEqual([1, 2, 3]);
    expect(all.body[0].voided_at).toBeNull();
    expect(all.body[1].voided_at).toBeGreaterThan(0);
    expect(all.body[2].voided_at).toBeGreaterThan(0);

    // The database agrees: voided_at is stamped only where the rewind reached.
    const rows = await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId));
    expect(rows.find(r => r.seq === 1)!.voidedAt).toBeNull();
    expect(rows.find(r => r.seq === 2)!.voidedAt).toBeInstanceOf(Date);
    expect(rows.find(r => r.seq === 3)!.voidedAt).toBeInstanceOf(Date);

    // Rewinding to the same time again changes nothing: those rows are already void.
    const again = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: MID });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ clock_time: MID, voided: 0 });
  });

  test('re-saving a voided seq brings the trade back', async () => {
    const { c, sessionId } = await seed();
    await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [tradeBody(1), late(2)] });
    expect((await c.post(`${M}/sessions/${sessionId}/rewind`, { to: MID })).body).toEqual({ clock_time: MID, voided: 1 });
    expect((await c.get(`${M}/sessions/${sessionId}/trades`)).body.map((trade: { seq: number }) => trade.seq)).toEqual([1]);

    // The client re-plays the same seq after the rewind; the row is un-voided, not duplicated.
    const replayed = await c.post(`${M}/sessions/${sessionId}/trades`, { trades: [late(2, { net: 42 })] });
    expect(replayed.status).toBe(200);
    expect(replayed.body).toEqual({ ok: true, upserted: 1 });

    const live = await c.get(`${M}/sessions/${sessionId}/trades`);
    expect(live.body.map((trade: { seq: number }) => trade.seq)).toEqual([1, 2]);
    expect(live.body[1]).toMatchObject({ net: 42, voided_at: null });
    const rows = await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId));
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.seq === 2)!.voidedAt).toBeNull();
  });

  test('prop sessions cannot rewind', async () => {
    const { c, sessionId } = await seed({
      mode: 'prop',
      prop_rules: { profitTargetPct: 10, maxDailyLossPct: 5, maxTotalLossPct: 10 },
    });
    const res = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: MID });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'REWIND_NOT_ALLOWED' });
    expect(typeof res.body.detail).toBe('string');
    // The clock did not move.
    expect((await c.get(`${M}/sessions/${sessionId}`)).body.clock_time).toBe(RANGE.range_end);
  });

  test('to must be inside the range and not ahead of the clock', async () => {
    const { c, sessionId } = await seed();
    const bad: [string, unknown, string][] = [
      ['before the range', { to: RANGE.range_start - 1 }, 'OUT_OF_RANGE'],
      ['ahead of the clock', { to: RANGE.range_end + 1 }, 'OUT_OF_RANGE'],
      ['missing to', {}, 'VALIDATION_ERROR'],
      ['fractional to', { to: MID + 0.5 }, 'VALIDATION_ERROR'],
      ['non-numeric to', { to: 'midday' }, 'VALIDATION_ERROR'],
    ];
    for (const [label, body, code] of bad) {
      const res = await c.post(`${M}/sessions/${sessionId}/rewind`, body);
      expect(res.status, label).toBe(400);
      expect(res.body.code, label).toBe(code);
      expect(typeof res.body.detail, label).toBe('string');
    }
    // Nothing was voided or moved by the refusals.
    expect((await c.get(`${M}/sessions/${sessionId}`)).body.clock_time).toBe(RANGE.range_end);
    expect(await t.db.select().from(replayTrades).where(eq(replayTrades.sessionId, sessionId))).toHaveLength(0);

    // Both edges of the allowed span are accepted: the clock itself (a no-op), then the range start.
    const end = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_end });
    expect(end.status).toBe(200);
    expect(end.body).toEqual({ clock_time: RANGE.range_end, voided: 0 });
    const start = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_start });
    expect(start.status).toBe(200);
    expect(start.body).toEqual({ clock_time: RANGE.range_start, voided: 0 });
    // Once rewound, the old end is ahead of the clock.
    const ahead = await c.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_end });
    expect(ahead.status).toBe(400);
  });

  test("another user's session is 404 on rewind and on its trade list", async () => {
    const a = await activeUser(t);
    const b = await activeUser(t);
    const { body } = await a.c.post(`${M}/sessions`, sessionBody({ name: 'Private' }));
    const sessionId = body.id as string;

    expect((await b.c.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_start })).status).toBe(404);
    expect((await b.c.get(`${M}/sessions/${sessionId}/trades`)).status).toBe(404);
    expect((await b.c.get(`${M}/sessions/${sessionId}/trades?include=voided`)).status).toBe(404);
    // A non-uuid id is "not found" too, not a database error.
    expect((await a.c.post(`${M}/sessions/not-a-uuid/rewind`, { to: RANGE.range_start })).status).toBe(404);
    // The owner is unaffected, and never sees the session in someone else's list.
    expect((await a.c.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_start })).status).toBe(200);
    expect((await a.c.get(`${M}/sessions/${sessionId}/trades`)).status).toBe(200);
    expect((await b.c.get(`${M}/sessions`)).body).toEqual([]);
  });

  test('rewind and the trade list need an active user', async () => {
    const anon = client(t.app);
    const { sessionId } = await seed();
    expect((await anon.post(`${M}/sessions/${sessionId}/rewind`, { to: RANGE.range_start })).status).toBe(401);
    expect((await anon.get(`${M}/sessions/${sessionId}/trades`)).status).toBe(401);
  });
});
