// What stays the same between messages is sent first and unchanged, so the model's provider can
// reuse it from its cache; what changes travels in a note just before the question.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { LIVE_NOTE_PREFIX } from '../../src/modules/ai/context/layout';
import { call, done, text } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

describe('the layout of a request', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  const chart = (price: number) => ({ mode: 'analysis', symbol: 'BTCUSDT', exchange: 'BINANCE', timeframe: '1h', from: 'instrument', terminal: { price, panels: [] } });
  const conversation = async () => (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
  const ask = (id: string, content: string, extra: object = {}) => u.c.post(`/api/v1/ai/conversations/${id}/messages`, { stream: false, content, ...extra });

  test('a new price, time or picture leaves the instructions, tools and earlier messages as they were', async () => {
    const id = await conversation();
    t.model.script([text('One.'), done()], [text('Two.'), done()]);
    await ask(id, 'what do you see?', { context: chart(46000), chartImage: 'data:image/png;base64,AAAA' });
    await ask(id, 'and now?', { context: chart(47000), chartImage: 'data:image/png;base64,BBBB' });
    const [first, second] = t.model.requests;
    expect(second!.messages[0]).toEqual(first!.messages[0]!);
    expect(second!.tools).toEqual(first!.tools!);
    const system = second!.messages[0]!.content as string;
    expect(system).not.toContain('46000');
    expect(system).not.toContain('Current time:');
    // The note sits just before the question and carries what is new.
    const note = second!.messages.at(-2)!;
    expect(note.role).toBe('user');
    expect(note.content).toStartWith(LIVE_NOTE_PREFIX);
    expect(note.content).toContain('47000');
    expect(second!.messages.at(-1)).toMatchObject({ role: 'user', content: 'and now?' });
    // The earlier note is not kept: history is what was typed and answered.
    expect(second!.messages.slice(1, -2).map(m => m.content)).toEqual(['what do you see?', 'One.']);
  });

  test('within one reply each step only adds to the one before', async () => {
    const id = await conversation();
    t.model.script([call('get_top_movers', { sort: 'gainers' }), done(100, 10, 'tool_calls')], [text('Here.'), done()]);
    await ask(id, 'movers?');
    const [first, second] = t.model.requests;
    expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
    expect(second!.tools).toEqual(first!.tools!);
  });
});
