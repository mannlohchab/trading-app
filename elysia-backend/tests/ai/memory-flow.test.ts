// The assistant's memory end to end, with a scripted model: what it is shown, what it can look up,
// and what the user sees. Each test is one thing a trader would notice if it broke.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { aiInsights } from '../../src/db/schema';
import { renderInsights, type Insight } from '../../src/modules/ai/domain/insights';
import { groupsForTurn } from '../../src/modules/ai/domain/tool-routing';
import { renderTurnContext } from '../../src/modules/ai/domain/turn-context';
import { call, done, text, briefing } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { readToolResult } from '../helpers/tool-result';
import { activeUser } from '../helpers/users';

const insight = (over: Partial<Insight>): Insight => ({
  id: 'i1', key: 'side:SHORT:weak', title: 'Your shorts lose more often than your longs', detail: 'Shorts: 3 of 12 won (25%). Longs: 14 of 20 won (70%).',
  evidence: { trades: 32, sample: 12, winRate: 0.25, baselineWinRate: 0.7, tradeIds: [], from: 0, to: 1 }, status: 'NEW', createdAt: new Date(0), updatedAt: new Date(0), ...over,
});

describe('what the model is shown', () => {
  test('noticed patterns say whether the trader agreed, and dismissed ones are left out', () => {
    const lines = renderInsights([
      insight({ id: 'a', status: 'CONFIRMED' }),
      insight({ id: 'b', status: 'NEW', title: 'You trade worse\nright after a loss', detail: 'After a loss: 2 of 10 won.' }),
      insight({ id: 'c', status: 'DISMISSED', title: 'Hidden' }),
    ]);
    expect(lines[1]).toContain('[a] They agreed: Your shorts lose more often');
    expect(lines[2]).toContain('[b] Not confirmed yet: You trade worse right after a loss');
    expect(lines.join('\n')).not.toContain('Hidden');
    expect(renderInsights([insight({ status: 'DISMISSED' })])).toEqual([]);
  });

  test('remembered facts carry the date they were saved, when the store knows it', () => {
    const lines = renderTurnContext({ memories: [
      { id: 'm1', content: 'Risks 2% per trade', createdAt: new Date('2026-11-02T10:00:00Z') },
      { id: 'm2', content: 'Risks 1% per trade', createdAt: new Date('2026-12-20T10:00:00Z') },
      { id: 'm3', content: 'Trades gold', createdAt: new Date(0) },
    ] });
    expect(lines).toContain('  - [m1] Risks 2% per trade (saved 2026-11-02)');
    expect(lines).toContain('  - [m2] Risks 1% per trade (saved 2026-12-20)');
    expect(lines).toContain('  - [m3] Trades gold');
    expect(lines.join('\n')).toContain('the later date is right');
  });

  test('questions about their own trading or an earlier chat load the record tools; a price check does not', () => {
    const groups = (message: string, extra = {}) => [...groupsForTurn({ message, ...extra })];
    for (const m of ['How am I trading lately?', 'review my last session', 'what should I work on?', 'where do I break my own rules', 'like we discussed yesterday', 'what did you say about the London setup? you told me something']) {
      expect([m, groups(m).includes('record')]).toEqual([m, true]);
    }
    for (const m of ['BTC price?', 'mark the previous day high', 'what does my trading plan PDF say about risk?', 'is this a good entry?']) {
      expect([m, groups(m).includes('record')]).toEqual([m, false]);
    }
    // A pattern waiting for a yes or no brings the tools along, so the answer can be saved.
    expect(groups('BTC price?', { hasNewInsights: true })).toContain('record');
  });
});

describe('memory in a conversation', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  const newChat = async (http = u.c) => (await http.post('/api/v1/ai/conversations', {})).body.id as string;
  const send = (id: string, content: string, http = u.c) => http.post(`/api/v1/ai/conversations/${id}/messages`, { content, stream: false });
  const ask = async (content: string, http = u.c) => send(await newChat(http), content, http);
  const toolResults = (i: number) => t.model.requests[i]!.messages.filter(m => m.role === 'tool').map(m => readToolResult(m.content as string));
  const toolNames = (i: number) => (t.model.requests[i]!.tools ?? []).map(tool => tool.name);

  test('a changed fact replaces the old one instead of sitting beside it', async () => {
    t.model.script([call('remember', { fact: 'Risks 2% of the account per trade' }), done(100, 10, 'tool_calls')], [text('Noted.'), done()]);
    await ask('I risk 2% per trade');
    const old = (await u.c.get('/api/v1/ai/memories')).body.memories[0];

    t.model.script([call('remember', { fact: 'Risks 1% of the account per trade', replaces: old.id }), done(100, 10, 'tool_calls')], [text('Updated.'), done()]);
    await ask('Actually I risk 1% now');
    expect(toolResults(1)[0]).toMatchObject({ saved: true, replaced: true });
    const now = (await u.c.get('/api/v1/ai/memories')).body.memories;
    expect(now.map((m: { content: string }) => m.content)).toEqual(['Risks 1% of the account per trade']);
  });

  test('an answer that followed a lesson shows which one; style lessons and unknown ids are not shown', async () => {
    const setup = (await u.c.post('/api/v1/ai/lessons', { kind: 'STRATEGY', title: 'London breakout retest', content: 'Enter on the 15m retest of the Asian range.' })).body;
    const style = (await u.c.post('/api/v1/ai/lessons', { kind: 'STYLE', title: 'Short answers', content: 'Keep it to three lines.' })).body;

    t.model.script([text('The retest held at 1.0850: this is your London breakout.'), call('cite_lessons', { ids: [setup.id, style.id, 'nope'] }), done(100, 10, 'tool_calls')]);
    const reply = await ask('is this my setup?');
    expect(reply.status).toBe(201);
    // One model call: the note is for the app, so the answer is not written twice.
    expect(t.model.requests).toHaveLength(1);
    const blocks = reply.body.assistantMessage.metadata.blocks as { type: string; data?: { action: string; title: string } }[];
    const used = blocks.filter(b => b.type === 'lesson');
    expect(used.map(b => b.data)).toEqual([expect.objectContaining({ action: 'used', title: 'London breakout retest' })]);

    t.model.script([call('cite_lessons', { ids: [style.id] }), done(100, 10, 'tool_calls')], [text('Short answer.'), done()]);
    await ask('anything else?');
    expect(toolResults(1)[0].error).toContain('Skip cite_lessons');
  });

  test('patterns in their trades reach the prompt, the review tool and the Noticed list, and a yes is saved', async () => {
    const other = await activeUser(t);
    // Nothing traded yet: the page can say why the list is empty.
    expect((await other.c.get('/api/v1/ai/insights')).body).toEqual({ insights: [], trades: 0, minTrades: 20 });
    // A replay session where 2 of 12 shorts and 15 of 20 longs won.
    const T0 = Date.UTC(2024, 0, 1, 9);
    const replay = '/api/v1/terminal/replay';
    const session = (await other.c.post(`${replay}/sessions`, {
      name: 'January', mode: 'practice', currency: 'USD', starting_balance: 1000, symbols: ['FX:EURUSD'], range_start: T0, range_end: T0 + 30 * 86_400_000,
    })).body.id as string;
    const trades = Array.from({ length: 32 }, (_, i) => {
      const short = i < 12;
      const won = short ? i < 2 : i < 27;
      return {
        seq: i + 1, symbol_key: 'FX:EURUSD', side: short ? 'SHORT' : 'LONG', qty: 1, entry_price: 1.1, exit_price: 1.2,
        entry_time: T0 + i * 3_600_000, exit_time: T0 + i * 3_600_000 + 1000, gross: won ? 10 : -10, charges: 0, net: won ? 10 : -10,
      };
    });
    expect((await other.c.post(`${replay}/sessions/${session}/trades`, { trades })).status).toBeLessThan(300);
    const refreshed = (await other.c.post('/api/v1/ai/insights/refresh')).body;
    expect(refreshed.trades).toBe(32);
    const row = [refreshed.insights.find((i: { key: string }) => i.key === 'side:SHORT:weak')] as { id: string }[];
    expect(row[0]).toBeDefined();
    // The trades were saved after the test clock was set.
    t.clock.advance(3600);

    const listed = (await other.c.get('/api/v1/ai/insights')).body.insights;
    expect(listed).toContainEqual(expect.objectContaining({ id: row[0]!.id, status: 'NEW', title: 'Your shorts lose more often than your longs' }));
    // Example trade ids stay on the server.
    const evidence = listed.find((i: { id: string }) => i.id === row[0]!.id).evidence;
    expect(evidence).toMatchObject({ trades: 32, sample: 12, winRate: 0.1667, baselineWinRate: 0.75 });
    expect(evidence).not.toHaveProperty('tradeIds');
    // Someone else's pattern cannot be answered.
    expect((await u.c.patch(`/api/v1/ai/insights/${row[0]!.id}`, { status: 'CONFIRMED' })).status).toBe(404);
    expect((await other.c.patch(`/api/v1/ai/insights/${row[0]!.id}`, { status: 'MAYBE' })).status).toBe(400);

    t.model.script(
      [call('set_insight_status', { id: row[0]!.id, status: 'CONFIRMED' }), call('review_my_trading', { days: 30 }), call('review_my_trading', { session: 'january' }), call('review_my_trading', { session: 'February' }), done(100, 10, 'tool_calls')],
      [text('Saved.'), done()],
    );
    expect((await ask('BTC price? and yes, that shorts thing is me', other.c)).status).toBe(201);
    expect(briefing(t.model.requests[0]!)).toContain(`[${row[0]!.id}] Not confirmed yet: Your shorts lose more often than your longs`);
    // A pattern waiting for an answer brings its tools, even on a price question.
    expect(toolNames(0)).toEqual(expect.arrayContaining(['set_insight_status', 'review_my_trading', 'search_past_chats']));
    const [saved, review, named, unknown] = toolResults(1);
    expect(named.stats).toMatchObject({ trades: 32 });
    expect(unknown.note).toContain('Sessions with trades: January');
    expect(saved).toMatchObject({ status: 'CONFIRMED' });
    expect(review.stats).toMatchObject({ trades: 32, wins: 17 });
    expect(review.patterns).toContainEqual(expect.objectContaining({ id: row[0]!.id, status: 'CONFIRMED' }));
    expect(review.trades).toHaveLength(25);
    const [after] = await t.appDb.select().from(aiInsights).where(eq(aiInsights.id, row[0]!.id));
    expect(after!.status).toBe('CONFIRMED');
  });

  test('a long chat is summarised once its first messages leave the window, and the summary reaches the next reply', async () => {
    const other = await activeUser(t);
    const chat = await newChat(other.c);
    // Thirteen exchanges: 26 messages, so six are older than the twenty sent in full.
    for (let i = 1; i <= 13; i++) {
      t.model.script([text(`Answer ${i}.`), done()]);
      expect((await send(chat, i === 1 ? 'My plan: only London session gold, 1% risk' : `Question ${i}`, other.c)).status).toBe(201);
    }
    // The summary is written after the reply, by the same model, without tools.
    t.model.script([text('## Summary\nThe trader only trades gold in the London session at 1% risk.'), done()]);
    const stored = async () => (await other.c.get(`/api/v1/ai/conversations/${chat}/messages`)).status;
    for (let i = 0; i < 40 && t.model.requests.every(r => !(r.messages[0]!.content as string).startsWith('Write a short running summary')); i++) await Bun.sleep(25);
    // Wait until the fake model has answered the summariser and the row is stored.
    for (let i = 0; i < 40 && !(await t.ai.assistant['deps'].chatSummary!.get(chat)); i++) await Bun.sleep(25);
    expect(await stored()).toBe(200);

    t.model.script([text('Yes, London only.'), done()]);
    await send(chat, 'what was my plan again?', other.c);
    const note = briefing(t.model.requests.at(-1)!);
    expect(note).toContain('- Earlier in this chat');
    expect(note).toContain('The trader only trades gold in the London session at 1% risk.');
    // Never as a heading the model could take for instructions.
    expect(note).not.toContain('## Summary');
  });

  test('the assistant can find what was said in another chat, but never in a deleted one or someone else\'s', async () => {
    const other = await activeUser(t);
    const first = await newChat(other.c);
    t.model.script([text('A fair value gap fill on the 15m is your trigger.'), done()]);
    await send(first, 'My kumquat setup uses the fair value gap', other.c);
    const gone = await newChat(other.c);
    t.model.script([text('Ok.'), done()]);
    await send(gone, 'kumquat secret plan', other.c);
    await other.c.delete(`/api/v1/ai/conversations/${gone}`);
    t.model.script([text('Ok.'), done()]);
    await ask('kumquat belongs to someone else'); // user u

    t.model.script(
      [call('search_past_chats', { query: 'kumquat' }), call('read_past_chat', { chat: first }), call('read_past_chat', { chat: gone }), done(100, 10, 'tool_calls')],
      [text('Your kumquat setup uses the fair value gap.'), done()],
    );
    expect((await ask('what did we discuss about my kumquat setup last time, as we talked about?', other.c)).status).toBe(201);
    const [search, read, deleted] = toolResults(1);
    expect(search.hits.map((h: { chat: string }) => h.chat)).toEqual([first]);
    expect(search.hits[0]).toMatchObject({ who: 'trader', title: expect.stringContaining('kumquat') });
    expect(read.messages.map((m: { text: string }) => m.text)).toEqual(['My kumquat setup uses the fair value gap', 'A fair value gap fill on the 15m is your trigger.']);
    expect(deleted.error).toContain('No chat with that id');
  });
});
