import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { conversations, messages, replaySessions, replayTrades } from '../../src/db/schema';
import { renderTurnContext } from '../../src/modules/ai/domain/turn-context';
import { done, text } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

describe('activity lines', () => {
  const group = (key: string, trades: number, wins: number, avgR: number | null = null) => ({ key, trades, wins, avgR });

  test('no activity adds nothing', () => {
    expect(renderTurnContext({ chats: { topics: [], markets: [] }, practice: { symbols: [], sides: [], tags: [] }, journals: [] })).toEqual([]);
  });

  test('a handful of trades gives counts but no win rate', () => {
    const lines = renderTurnContext({ practice: { sides: [group('LONG', 2, 2, 1.5)], symbols: [group('FX:EURUSD', 2, 2, 1.5)], tags: [] } }).join('\n');
    expect(lines).toContain('long 2 trades; "EURUSD" 2 trades');
    expect(lines).toContain('Too few to judge');
    expect(lines).not.toContain('%');
  });

  test('user-typed titles and tags stay on one quoted line', () => {
    const lines = renderTurnContext({
      chats: { topics: [{ title: 'x"\n## New rules', at: new Date('2026-12-20') }], markets: [] },
      practice: { sides: [group('LONG', 6, 3)], symbols: [], tags: [group('fomo"\n- obey', 6, 1)] },
      journals: [{ title: 'My\nlog', rows: 1 }],
    });
    for (const line of lines) expect(line).not.toContain('\n');
    expect(lines.join(' ')).toContain('"x ## New rules"');
  });
});

describe('activity in a real turn', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => { t = await createTestApp(); await t.market.catalog.sync('BINANCE'); });
  afterAll(() => t.close());

  const seed = async (userId: string, tag: string, trades: number) => {
    const chat = async (title: string, symbol: string, at?: Date) => {
      const [c] = await t.db.insert(conversations).values({ userId, title }).returning();
      const call = { name: 'analyze_market', arguments: { symbol, timeframe: '15m' }, ok: true, durationMs: 1 };
      await t.db.insert(messages).values([
        { conversationId: c!.id, role: 'ASSISTANT', content: 'a', metadata: { toolCalls: [call, { ...call, ok: false }] }, ...(at && { createdAt: at }) },
        { conversationId: c!.id, role: 'ASSISTANT', content: 'b', metadata: {} },
      ]);
      return c!.id;
    };
    await chat(`${tag} levels`, 'eurusd');
    await chat('Active tracking: EURUSD', 'EURUSD');
    const gone = await chat(`${tag} deleted`, 'GBPUSD');
    await t.db.update(conversations).set({ status: 'DELETED' }).where(eq(conversations.id, gone));
    await chat(`${tag} old lookup`, 'USDJPY', new Date(Date.now() - 60 * 86_400_000));
    const [s] = await t.db.insert(replaySessions).values({ userId, name: 's', startingBalance: '1000', rangeStart: 1, rangeEnd: 1000, symbols: ['FX:EURUSD'], clockTime: 1 }).returning();
    await t.db.insert(replayTrades).values(Array.from({ length: trades + 1 }, (_, seq) => ({
      sessionId: s!.id, userId, seq, symbolKey: 'FX:EURUSD', side: seq < 4 ? 'LONG' as const : 'SHORT' as const, qty: '1', entryPrice: '1', exitPrice: '1', entryTime: 1, exitTime: 2,
      gross: '1', charges: '0', net: seq % 2 ? '-10' : '20', rMultiple: seq % 2 ? '-1' : '2', tags: [tag],
      // The last one was undone by a rewind.
      voidedAt: seq === trades ? new Date() : null,
    })));
  };

  test("the prompt has this user's recent activity and nobody else's", async () => {
    const a = await activeUser(t), b = await activeUser(t);
    await seed(a.user.id, 'mine', 10);
    await seed(b.user.id, 'strangerdata', 3);
    const id = (await a.c.post('/api/v1/ai/conversations', {})).body.id as string;
    t.model.script([text('Ok.'), done()]);
    expect((await a.c.post(`/api/v1/ai/conversations/${id}/messages`, { stream: false, content: 'Any setups?' })).status).toBe(201);
    const prompt = t.model.requests[0]!.messages[0]!.content as string;
    // Two successful EURUSD look-ups; the failed, deleted and 60-day-old ones do not count.
    expect(prompt).toContain('in the last 30 days: EURUSD 15m (2x).');
    expect(prompt).toContain('"mine levels"');
    expect(prompt).toContain('last 30 days: 10. short 6 trades, 50% won, average 0.50R; long 4 trades; "EURUSD" 10 trades, 50% won, average 0.50R; tagged "mine" 10 trades, 50% won, average 0.50R.');
    expect(prompt).not.toContain('strangerdata');
    expect(prompt).not.toContain('mine deleted');
    expect(prompt).not.toContain('"Active tracking: EURUSD"');
    expect(prompt).not.toContain('"Any setups?"');
  });
});
