import { readToolResult } from '../helpers/tool-result';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { aiUsageEvents, messages, strategies } from '../../src/db/schema';
import { AiProviderError } from '../../src/modules/ai';
import { CONVERSATION_LIMITS } from '../../src/modules/ai/domain/conversation';
import { call, done, FAKE_MODELS, FakeChatModel, text, briefing, withoutNote } from '../helpers/fake-ai';
import { candle } from '../helpers/fake-market';
import { client, createTestApp, TEST_ORIGIN } from '../helpers/test-app';
import { activeUser, pendingUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
let c: Awaited<ReturnType<typeof activeUser>>['c'];
beforeAll(async () => {
  t = await createTestApp();
  await t.market.catalog.sync('BINANCE');
  ({ c } = await activeUser(t));
});
afterAll(() => t.close());

const newConversation = async (http = c) => (await http.post('/api/v1/ai/conversations', {})).body.id as string;
const ask = (id: string, content: string, extra: object = {}, http = c) =>
  http.post(`/api/v1/ai/conversations/${id}/messages`, { content, stream: false, ...extra });

const strategyDraft = (symbol = 'BTCUSDT') => ({
  name: 'RSI dip buyer',
  description: 'Buy oversold dips in an uptrend',
  definition: {
    market: { exchange: 'BINANCE', symbol, timeframe: '4h' },
    direction: 'LONG',
    entry: { conditions: [{ left: { type: 'RSI', period: 14 }, operator: 'CROSSES_ABOVE', right: { type: 'VALUE', value: 30 } }, { left: { type: 'PRICE' }, operator: 'GT', right: { type: 'SMA', period: 200 } }] },
    exit: { conditions: [{ left: { type: 'RSI', period: 14 }, operator: 'GT', right: { type: 'VALUE', value: 70 } }], stopLossPercent: 5, takeProfitPercent: 12 },
    risk: { positionSizePercent: 10 },
  },
});

describe('conversations', () => {
  test('create, list, rename, archive, delete; others cannot see them', async () => {
    const id = await newConversation();
    expect((await c.get('/api/v1/ai/conversations')).body.conversations.map((x: any) => x.id)).toContain(id);
    expect((await c.patch(`/api/v1/ai/conversations/${id}`, { title: 'BTC questions' })).body.title).toBe('BTC questions');
    expect((await c.patch(`/api/v1/ai/conversations/${id}`, { status: 'ARCHIVED' })).body.status).toBe('ARCHIVED');
    expect((await c.get('/api/v1/ai/conversations?status=ARCHIVED')).body.conversations.map((x: any) => x.id)).toContain(id);

    const stranger = (await activeUser(t)).c;
    expect((await stranger.get(`/api/v1/ai/conversations/${id}`)).status).toBe(404);
    expect((await stranger.post(`/api/v1/ai/conversations/${id}/messages`, { content: 'hi', stream: false })).status).toBe(404);
    expect((await stranger.delete(`/api/v1/ai/conversations/${id}`)).status).toBe(404);

    expect((await c.delete(`/api/v1/ai/conversations/${id}`)).status).toBe(204);
    expect((await c.get(`/api/v1/ai/conversations/${id}`)).status).toBe(404);
  });

  test('requires an active user', async () => {
    expect((await (await pendingUser(t)).c.get('/api/v1/ai/conversations')).status).toBe(403);
    expect((await client(t.app).get('/api/v1/ai/models')).status).toBe(401);
  });
});

describe('assistant turns', () => {
  test('a plain answer is saved with blocks, usage and an automatic title', async () => {
    const id = await newConversation();
    t.model.script([text('Bitcoin is a '), text('decentralized currency.'), done(120, 15)]);
    const res = await ask(id, 'What is Bitcoin?');
    expect(res.status).toBe(201);
    expect(res.body.userMessage).toMatchObject({ role: 'USER', content: 'What is Bitcoin?' });
    const reply = res.body.assistantMessage;
    expect(reply).toMatchObject({ role: 'ASSISTANT', content: 'Bitcoin is a decentralized currency.', modelProvider: 'fake', modelName: 'fake/main' });
    expect(reply.metadata.blocks.map((b: any) => b.type)).toEqual(['markdown', 'disclaimer']);
    expect(reply.tokenUsage).toMatchObject({ inputTokens: 120, outputTokens: 15, costUnits: 1.5, costUnit: 'neurons' });
    expect((await c.get(`/api/v1/ai/conversations/${id}`)).body.title).toBe('What is Bitcoin?');

    const usage = await t.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.turnId, reply.id));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ status: 'SUCCEEDED', model: 'fake-main', inputTokens: 120, outputTokens: 15, costUnits: '1.500000' });
  });

  test('tools fetch real market data; cards show the observed values', async () => {
    const id = await newConversation();
    t.model.script(
      [call('get_tickers', { symbols: ['btcusdt'] }), done(150, 10, 'tool_calls')],
      req => {
        const tool = req.messages.at(-1)!;
        expect(tool.role).toBe('tool');
        expect(JSON.parse((tool as any).content).tickers[0]).toMatchObject({ symbol: 'BTCUSDT', lastPrice: '73886.01' });
        return [text('BTCUSDT last traded at 73886.01 USDT.'), done(200, 12)];
      },
    );
    const res = await ask(id, 'BTC price?');
    expect(res.status).toBe(201);
    const blocks = res.body.assistantMessage.metadata.blocks;
    expect(blocks.map((b: any) => b.type)).toEqual(['markdown', 'ticker', 'disclaimer']);
    expect(blocks[1].data).toMatchObject({ exchange: 'BINANCE', symbol: 'BTCUSDT', lastPrice: '73886.01' });
    expect(res.body.assistantMessage.metadata.toolCalls).toEqual([{ name: 'get_tickers', arguments: { symbols: ['btcusdt'] }, ok: true, durationMs: expect.any(Number) }]);
    expect(res.body.assistantMessage.tokenUsage).toMatchObject({ inputTokens: 350, outputTokens: 22 });
    // A price check is sent with the everyday tools; the strategy, research and live-test tools stay
    // unloaded (they are most of the request's size) and can be added with load_tools.
    const offered = t.model.requests[0]!.tools!.map(x => x.name);
    expect(offered).toEqual(expect.arrayContaining(['search_symbols', 'get_tickers', 'get_top_movers', 'analyze_market', 'show_chart', 'get_my_holdings', 'load_tools']));
    for (const heavy of ['draft_strategy', 'run_backtest', 'run_research', 'start_live_test']) expect(offered).not.toContain(heavy);
  });

  test('market analysis uses server-computed indicators', async () => {
    const now = t.clock.now().getTime();
    t.provider.candles = Array.from({ length: 80 }, (_, i) => candle(now - (80 - i) * 3_600_000, String(100 + i), true, 60));
    const id = await newConversation();
    t.model.script([call('analyze_market', { symbol: 'ETHUSDT', timeframe: '1h', showCard: true }), done()], [text('ETH is trending up.'), done()]);
    const blocks = (await ask(id, 'Analyze ETH')).body.assistantMessage.metadata.blocks;
    const card = blocks.find((b: any) => b.type === 'market_analysis');
    expect(card.data).toMatchObject({ symbol: 'ETHUSDT', timeframe: '1h', trend: 'UP', rsiState: 'OVERBOUGHT', lastClose: 179, source: 'exchange' });
  });

  test('charts are drawn from real candles with server-computed lines and levels', async () => {
    const now = t.clock.now().getTime();
    t.provider.candles = Array.from({ length: 120 }, (_, i) => candle(now - (120 - i) * 3_600_000, String(100 + i), true, 60));
    const id = await newConversation();
    t.model.script(
      [call('show_chart', { symbol: 'ethusdt', timeframe: '1h', candles: 40, overlays: ['SMA20', 'SUPPORT_RESISTANCE'] }), done()],
      req => {
        const result = readToolResult((req.messages.at(-1) as any).content);
        expect(result).toMatchObject({ shownToUser: true, symbol: 'ETHUSDT', candles: 40, lastClose: 219 });
        expect(result.candles).toBe(40);
        return [text('ETH has climbed steadily; see the chart below.'), done()];
      },
    );
    const blocks = (await ask(id, 'Show me ETH on a chart')).body.assistantMessage.metadata.blocks;
    expect(blocks.map((b: any) => b.type)).toEqual(['markdown', 'chart', 'disclaimer']);
    const chart = blocks[1].data;
    expect(chart).toMatchObject({ exchange: 'BINANCE', symbol: 'ETHUSDT', timeframe: '1h', chartType: 'candle', lastClose: 219 });
    expect(chart.candles).toHaveLength(40);
    expect(chart.candles.at(-1)[4]).toBe(219);
    // Warm-up history means the moving average is defined from the first visible candle.
    expect(chart.lines[0].id).toBe('SMA20');
    expect(chart.lines[0].values.every((v: number | null) => v !== null)).toBe(true);
    expect(chart.lines[0].values.at(-1)).toBe(209.5);
    expect(chart.levels.map((l: any) => l.kind)).toEqual(['resistance', 'support']);
  });

  test('a turn draws at most two charts', async () => {
    const now = t.clock.now().getTime();
    t.provider.candles = Array.from({ length: 80 }, (_, i) => candle(now - (80 - i) * 3_600_000, String(100 + i), true, 60));
    const id = await newConversation();
    const chart = { symbol: 'BTCUSDT', timeframe: '1h' };
    t.model.script(
      [call('show_chart', chart, 'a'), call('show_chart', chart, 'b'), call('show_chart', chart, 'c'), done()],
      req => {
        expect(readToolResult((req.messages.at(-1) as any).content).error).toContain('At most 2 charts');
        return [text('Here are the charts.'), done()];
      },
    );
    const blocks = (await ask(id, 'Chart BTC three times')).body.assistantMessage.metadata.blocks;
    expect(blocks.filter((b: any) => b.type === 'chart')).toHaveLength(2);
  });

  test('raw strategy definitions and code never reach the user', async () => {
    const id = await newConversation();
    t.model.script([text('## BTC Intraday\n\nBuy dips above the 20-candle average.\n\n``'), text('`json\n{"name": "BTC Intraday", "definition": {}}\n```'), text('\n\nThe stop loss limits each loss to 2%.'), done()]);
    const res = await ask(id, 'Make an intraday strategy for BTC');
    const message = res.body.assistantMessage;
    expect(message.content).toBe('## BTC Intraday\n\nBuy dips above the 20-candle average.\n\n\n\nThe stop loss limits each loss to 2%.');
    expect(message.metadata.blocks[0].text).not.toContain('definition');
    expect(message.metadata.codeRemoved).toBe(true);
  });

  test('a reply that was only code is replaced with a plain-language offer', async () => {
    const id = await newConversation();
    t.model.script([text('```pine\n//@version=5\nstrategy("x")\n```'), done()]);
    const message = (await ask(id, 'Give me Pine Script for a BTC strategy')).body.assistantMessage;
    expect(message.content).toContain('plain words');
    expect(message.content).not.toContain('@version');
  });

  test('tool errors go back to the model, which can correct itself', async () => {
    const id = await newConversation();
    t.model.script(
      [call('get_tickers', { symbols: ['NOPEUSDT'] }), done()],
      req => {
        expect(readToolResult((req.messages.at(-1) as any).content).error).toContain('NOPEUSDT');
        return [call('search_symbols', { query: 'sol' }), done()];
      },
      [text('Did you mean SOLUSDT?'), done()],
    );
    const res = await ask(id, 'Price of NOPE?');
    expect(res.body.assistantMessage.metadata.toolCalls.map((x: any) => [x.name, x.ok])).toEqual([['get_tickers', false], ['search_symbols', true]]);
  });

  test('previous messages are sent as history; the user\'s AI preferences shape the prompt', async () => {
    await c.patch('/api/v1/me/preferences', { ai: { responseStyle: 'CONCISE', explanationLevel: 'ADVANCED' } });
    const id = await newConversation();
    t.model.script([text('First answer.'), done()], [text('Second answer.'), done()]);
    await ask(id, 'First question');
    await ask(id, 'Second question');
    const second = t.model.requests[1]!;
    expect(withoutNote(second).map(m => [m.role, (m as any).content]).slice(1)).toEqual([
      ['user', 'First question'], ['assistant', 'First answer.'], ['user', 'Second question'],
    ]);
    expect((second.messages[0] as any).content).toContain('under 120 words');
  });

  test('stops offering tools after the round limit so the model must answer', async () => {
    const id = await newConversation();
    const loop = [call('get_top_movers', { sort: 'gainers' }), done()];
    t.model.script(...Array.from({ length: CONVERSATION_LIMITS.maxToolRounds }, () => loop), [text('Here are the movers.'), done()]);
    const res = await ask(id, 'Movers?');
    expect(res.status).toBe(201);
    expect(t.model.requests).toHaveLength(CONVERSATION_LIMITS.maxToolRounds + 1);
    expect(t.model.requests.at(-1)!.tools).toBeUndefined();
    expect(res.body.assistantMessage.metadata.blocks.filter((b: any) => b.type === 'market_list')).toHaveLength(CONVERSATION_LIMITS.maxToolRounds);
  });
});

describe('strategy drafts', () => {
  test('invalid drafts are rejected with reasons, valid ones become a card the user can save', async () => {
    const id = await newConversation();
    t.model.script(
      [call('draft_strategy', strategyDraft('NOPEUSDT')), done()],
      req => {
        expect(readToolResult((req.messages.at(-1) as any).content).error).toContain('not an active market');
        return [call('draft_strategy', strategyDraft()), done()];
      },
      [text('Here is a dip-buying strategy with a 5% stop.'), done()],
    );
    const res = await ask(id, 'Make me an RSI strategy for BTC');
    const reply = res.body.assistantMessage;
    const card = reply.metadata.blocks.find((b: any) => b.type === 'strategy_draft');
    expect(card.summary).toContain('Enter when: RSI(14) crosses above 30 AND price > SMA(200)');
    expect(card.summary).toContain('Stop loss: 5%');

    const saved = await c.post(`/api/v1/ai/conversations/${id}/messages/${reply.id}/strategies`, { draftId: card.draftId });
    expect(saved.status).toBe(201);
    const again = await c.post(`/api/v1/ai/conversations/${id}/messages/${reply.id}/strategies`, { draftId: card.draftId });
    expect(again.body).toEqual({ strategyId: saved.body.strategyId, alreadySaved: true });

    const strategy = (await c.get(`/api/v1/strategies/${saved.body.strategyId}`)).body;
    expect(strategy).toMatchObject({ name: 'RSI dip buyer', source: 'AI_GENERATED', latestVersion: 1, engineVersion: 'v1' });
    expect(strategy.definition).toEqual(strategyDraft().definition);
    expect((await c.get('/api/v1/strategies')).body.strategies.map((s: any) => s.id)).toContain(saved.body.strategyId);

    expect((await c.post(`/api/v1/ai/conversations/${id}/messages/${reply.id}/strategies`, { draftId: 'draft-99' })).status).toBe(404);
  });
});

describe('strategy drafts from loose model output', () => {
  test('nulls and fields that do not belong to an indicator are dropped before strict validation', async () => {
    const id = await newConversation();
    const messy = structuredClone(strategyDraft()) as any;
    messy.definition.entry.conditions[1].left = { type: 'PRICE', period: 14, band: null };
    messy.definition.exit.takeProfitPercent = null;
    messy.definition.entry.conditions[0].right = 30; // shorthand for { type: 'VALUE', value: 30 }
    t.model.script([call('draft_strategy', messy), done()], [text('Draft ready.'), done()]);
    const reply = (await ask(id, 'strategy please')).body.assistantMessage;
    const card = reply.metadata.blocks.find((b: any) => b.type === 'strategy_draft');
    expect(card.draft.definition.entry.conditions[1].left).toEqual({ type: 'PRICE' });
    expect(card.draft.definition.exit).not.toHaveProperty('takeProfitPercent');
    expect(card.draft.definition.entry.conditions[0].right).toEqual({ type: 'VALUE', value: 30 });
  });
});

describe('streaming', () => {
  test('server-sent events carry the turn as it happens', async () => {
    const id = await newConversation();
    t.model.script([call('get_tickers', { symbols: ['ETHUSDT'] }), done()], [text('ETH is '), text('2093.12 USDT.'), done()]);
    const res = await t.app.request(`/api/v1/ai/conversations/${id}/messages`, {
      method: 'POST', headers: { Cookie: c.cookie, Origin: 'http://localhost:4001', 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'ETH?' }),
    });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const chunks = (await res.text()).split('\n\n').filter(Boolean);
    const events = chunks.map(chunk => chunk.match(/^event: (.+)$/m)?.[1]);
    expect(events).toEqual(['user_message', 'status', 'status', 'tool_result', 'block', 'status', 'delta', 'delta', 'assistant_message', 'done']);
    const data = (i: number) => JSON.parse(chunks[i]!.match(/^data: (.+)$/m)![1]!);
    // The app shows each tool call as it runs: what it was asked, then whether it worked and how long it took.
    expect(data(2)).toEqual({ type: 'status', stage: 'tool', tool: 'get_tickers', callId: 'call_get_tickers', arguments: { symbols: ['ETHUSDT'] } });
    expect(data(3)).toEqual({ type: 'tool_result', callId: 'call_get_tickers', tool: 'get_tickers', ok: true, durationMs: expect.any(Number) });
  });

  test('a provider failure mid-stream becomes an error event', async () => {
    const id = await newConversation();
    t.model.script(new AiProviderError('AI_PROVIDER_QUOTA', 'Daily allowance used up.', false));
    const res = await t.app.request(`/api/v1/ai/conversations/${id}/messages`, {
      method: 'POST', headers: { Cookie: c.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'hi' }),
    });
    const body = await res.text();
    expect(body).toContain('event: user_message');
    expect(body).toContain('event: error');
    expect(body).toContain('AI_PROVIDER_QUOTA');
  });
});

describe('edit, regenerate and custom instructions', () => {
  const thread = async (id: string) => (await c.get(`/api/v1/ai/conversations/${id}/messages`)).body.messages.map((m: any) => [m.role, m.content]);
  const userMessageId = async (id: string, content: string) =>
    (await c.get(`/api/v1/ai/conversations/${id}/messages`)).body.messages.find((m: any) => m.role === 'USER' && m.content === content).id as string;

  test('an edited question replaces it and everything after it; the model sees only what came before', async () => {
    const id = await newConversation();
    t.model.script([text('A1.'), done()], [text('A2.'), done()], [text('A3.'), done()], [text('A2 again.'), done()]);
    await ask(id, 'Q1');
    await ask(id, 'Q2');
    await ask(id, 'Q3');
    const res = await ask(id, 'Q2 edited', { replaceFrom: await userMessageId(id, 'Q2') });
    expect(res.status).toBe(201);
    expect(withoutNote(t.model.requests[3]!).slice(1).map(m => [m.role, (m as any).content])).toEqual([['user', 'Q1'], ['assistant', 'A1.'], ['user', 'Q2 edited']]);
    expect(await thread(id)).toEqual([['USER', 'Q1'], ['ASSISTANT', 'A1.'], ['USER', 'Q2 edited'], ['ASSISTANT', 'A2 again.']]);
  });

  test('editing the first question renames the chat', async () => {
    const id = await newConversation();
    t.model.script([text('A.'), done()], [text('B.'), done()]);
    await ask(id, 'What is RSI?');
    await ask(id, 'What is MACD?', { replaceFrom: await userMessageId(id, 'What is RSI?') });
    expect((await c.get(`/api/v1/ai/conversations/${id}`)).body.title).toBe('What is MACD?');
    expect(await thread(id)).toEqual([['USER', 'What is MACD?'], ['ASSISTANT', 'B.']]);
  });

  test('rework answers the same question again, the asked way, from the earlier answer', async () => {
    const id = await newConversation();
    t.model.script([text('A long answer about support levels.'), done()], [text('Short one.'), done()]);
    await ask(id, 'Explain support');
    const res = await ask(id, 'Explain support', { replaceFrom: await userMessageId(id, 'Explain support'), rework: 'shorter' });
    expect(res.status).toBe(201);
    const sent = (t.model.requests[1]!.messages.at(-1) as any).content as string;
    expect(sent.startsWith('Explain support\n')).toBe(true);
    expect(sent).toContain('again, shorter');
    expect(sent).toContain('A long answer about support levels.');
    expect(await thread(id)).toEqual([['USER', 'Explain support'], ['ASSISTANT', 'Short one.']]);
  });

  test('a failed redo leaves the chat as it was', async () => {
    const id = await newConversation();
    t.model.script([text('A1.'), done()], new AiProviderError('AI_AUTH_ERROR', 'Credentials rejected.', false));
    await ask(id, 'Q1');
    const res = await ask(id, 'Q1', { replaceFrom: await userMessageId(id, 'Q1') });
    expect(res.status).toBe(503);
    expect(await thread(id)).toEqual([['USER', 'Q1'], ['ASSISTANT', 'A1.']]);
  });

  test('only a question of this chat can be replaced; rework needs one', async () => {
    const id = await newConversation(), other = await newConversation();
    t.model.script([text('A1.'), done()]);
    await ask(id, 'Q1');
    const msgs = (await c.get(`/api/v1/ai/conversations/${id}/messages`)).body.messages;
    const answer = msgs.find((m: any) => m.role === 'ASSISTANT').id;
    expect((await ask(id, 'x', { replaceFrom: answer })).status).toBe(404);
    expect((await ask(other, 'x', { replaceFrom: await userMessageId(id, 'Q1') })).status).toBe(404);
    expect((await ask(id, 'x', { rework: 'shorter' })).status).toBe(400);
    expect((await ask(id, 'x', { replaceFrom: 'not-a-uuid' })).status).toBe(400);
    expect(await thread(id)).toEqual([['USER', 'Q1'], ['ASSISTANT', 'A1.']]);
  });

  test('custom instructions are saved, trimmed and go into every prompt', async () => {
    const { c: me } = await activeUser(t);
    const saved = await me.patch('/api/v1/me/preferences', { ai: { customInstructions: '  I trade Nifty options.\r\nKeep it short.  ' } });
    expect(saved.body.ai.customInstructions).toBe('I trade Nifty options.\nKeep it short.');
    const id = (await me.post('/api/v1/ai/conversations', {})).body.id;
    t.model.script([text('OK.'), done()]);
    await ask(id, 'hi', {}, me);
    const system = briefing(t.model.requests[0]!);
    expect(system).toContain("## The user's own instructions");
    expect(system).toContain('I trade Nifty options.\nKeep it short.');

    expect((await me.patch('/api/v1/me/preferences', { ai: { customInstructions: 'x'.repeat(1501) } })).status).toBe(400);
    expect((await me.patch('/api/v1/me/preferences', { ai: { customInstructions: '   ' } })).body.ai.customInstructions).toBeNull();
    t.model.script([text('OK.'), done()]);
    await ask(id, 'hi again', {}, me);
    expect(briefing(t.model.requests[0]!)).not.toContain("## The user's own instructions");
  });
});

describe('the chart picture', () => {
  const picture = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';
  const lastUser = (i: number) => t.model.requests[i]!.messages.filter(m => m.role === 'user').at(-1) as any;

  test('goes with the question to a model that takes pictures, and the prompt says so', async () => {
    const id = await newConversation();
    t.model.script([text('Your trendline runs from the 17th low.'), done()]);
    const res = await ask(id, 'Can you see my trendline?', { chartImage: picture });
    expect(res.status).toBe(201);
    expect(lastUser(0)).toEqual({ role: 'user', content: 'Can you see my trendline?', images: [picture] });
    const system = briefing(t.model.requests[0]!);
    expect(system).toContain('A picture of their chart exactly as it looks now comes with their message');
    expect(system).toContain('Never say you cannot see their chart');
    expect(system).not.toContain('No picture of the chart comes with this message');
    // The picture is not stored or sent again with later turns.
    expect(res.body.userMessage.content).toBe('Can you see my trendline?');
    t.model.script([text('OK.'), done()]);
    await ask(id, 'Thanks');
    expect(t.model.requests[0]!.messages.some(m => (m as any).images)).toBe(false);
  });

  test('a model that refuses the picture answers without it', async () => {
    const id = await newConversation();
    t.model.script(new AiProviderError('AI_PROVIDER_ERROR', 'image input not supported', false), [text('From the drawings list: one trendline.'), done()]);
    const res = await ask(id, 'What is on my chart?', { chartImage: picture });
    expect(res.status).toBe(201);
    expect(t.model.requests).toHaveLength(2);
    expect(lastUser(0).images).toEqual([picture]);
    // The app sent the picture, not the user: no note asking the model to apologise for it.
    expect(lastUser(1)).toEqual({ role: 'user', content: 'What is on my chart?' });
    expect(res.body.assistantMessage.content).toBe('From the drawings list: one trendline.');
    // Without the picture the model is told it cannot see the candles, not to claim it can.
    const retried = briefing(t.model.requests[1]!);
    expect(retried).toContain('No picture of the chart comes with this message');
    expect(retried).not.toContain('Never say you cannot see their chart');
    expect(retried).not.toContain('A picture of their chart exactly as it looks now comes with their message');
  });

  test('without a picture the prompt does not claim one', async () => {
    const id = await newConversation();
    t.model.script([text('OK.'), done()]);
    await ask(id, 'What is on my chart?');
    const system = briefing(t.model.requests[0]!);
    expect(system).toContain('No picture of the chart comes with this message');
    expect(system).not.toContain('Never say you cannot see their chart');
  });

  test('only image data URLs are accepted', async () => {
    const id = await newConversation();
    expect((await ask(id, 'hi', { chartImage: 'https://example.com/x.png' })).status).toBe(400);
    expect((await ask(id, 'hi', { chartImage: 'data:text/html;base64,PGI+' })).status).toBe(400);
  });
});

describe('failures', () => {
  test('falls back to the next model when the first fails before answering', async () => {
    const id = await newConversation();
    t.model.script(new AiProviderError('AI_MODEL_UNAVAILABLE', 'nope', true), [text('Answer from backup.'), done()]);
    const reply = (await ask(id, 'hello')).body.assistantMessage;
    expect(reply).toMatchObject({ content: 'Answer from backup.', modelName: 'fake/backup' });
    const rows = await t.db.select().from(aiUsageEvents).where(eq(aiUsageEvents.turnId, reply.id));
    expect(rows.map(r => [r.model, r.status, r.errorCode]).sort()).toEqual([['fake-backup', 'SUCCEEDED', null], ['fake-main', 'FAILED', 'AI_MODEL_UNAVAILABLE']]);
  });

  test('a spent quota skips that provider and another provider answers', async () => {
    const primary = new FakeChatModel();
    const spare = new FakeChatModel();
    const profile = (id: string, provider: string) => ({ ...FAKE_MODELS[0]!, id, provider: provider as 'fake', providerModel: id });
    const app = await createTestApp({ chat: {
      providers: [primary, Object.assign(spare, { name: 'spare' })],
      models: [profile('one', 'fake'), profile('two', 'fake'), profile('spare-one', 'spare')],
      defaultModelId: 'one', fallbackModelIds: ['two', 'spare-one'],
    } });
    try {
      const u = await activeUser(app);
      primary.script(new AiProviderError('AI_PROVIDER_QUOTA', 'No quota left.', false));
      spare.script([text('Answer from the other provider.'), done()]);
      const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
      const res = await u.c.post(`/api/v1/ai/conversations/${id}/messages`, { content: 'hello', stream: false });
      expect(res.body.assistantMessage).toMatchObject({ content: 'Answer from the other provider.', modelName: 'spare-one' });
      expect(primary.requests).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  test('a non-retryable failure returns an error and leaves no orphaned question', async () => {
    const id = await newConversation();
    t.model.script(new AiProviderError('AI_AUTH_ERROR', 'Credentials rejected.', false));
    const res = await ask(id, 'hello');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_AUTH_ERROR');
    expect(await t.db.select().from(messages).where(eq(messages.conversationId, id))).toEqual([]);
  });

  test('a client that goes away before any answer leaves no orphaned question', async () => {
    const id = await newConversation();
    t.model.delayMs = 300;
    t.model.script([text('too late'), done()]);
    const abort = new AbortController();
    const res = await t.app.request(`/api/v1/ai/conversations/${id}/messages`, {
      method: 'POST', signal: abort.signal,
      headers: { Origin: TEST_ORIGIN, 'Content-Type': 'application/json', Cookie: c.cookie },
      body: JSON.stringify({ content: 'hello?' }),
    });
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: user_message');
    await reader.cancel();
    abort.abort();
    for (let i = 0; i < 50 && (await t.db.select().from(messages).where(eq(messages.conversationId, id))).length; i++) await Bun.sleep(20);
    t.model.delayMs = 0;
    expect(await t.db.select().from(messages).where(eq(messages.conversationId, id))).toEqual([]);
  });

  test('validation, unknown models and busy conversations', async () => {
    const id = await newConversation();
    expect((await ask(id, '')).status).toBe(400);
    expect((await ask(id, 'x'.repeat(4001))).status).toBe(400);
    const unknown = await ask(id, 'hi', { model: 'gpt-9' });
    expect([unknown.status, unknown.body.code]).toEqual([400, 'UNKNOWN_MODEL']);

    t.model.delayMs = 30;
    t.model.script([text('slow'), text(' reply'), done()]);
    const [a, b] = await Promise.all([ask(id, 'one'), (async () => { await Bun.sleep(10); return ask(id, 'two'); })()]);
    t.model.delayMs = 0;
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });

  test('lists available models', async () => {
    expect((await c.get('/api/v1/ai/models')).body.models.map((m: any) => m.id)).toEqual(['fake-main', 'fake-backup']);
  });
});

describe('usage limits', () => {
  /** An app with one model per mode: Cerebras, MiMo (the default) and OpenRouter's free one. */
  async function threeModes(limits: { fast: number; normal: number }) {
    const fake = (name: string) => Object.assign(new FakeChatModel(), { name });
    const [cerebras, mimo, free] = [fake('cerebras'), fake('mimo'), fake('openrouter')];
    const profile = (id: string, provider: string) => ({ ...FAKE_MODELS[0]!, id, provider: provider as 'fake', providerModel: id });
    const app = await createTestApp({ aiLimits: limits, chat: {
      providers: [cerebras, mimo, free],
      models: [profile('quick', 'cerebras'), profile('main', 'mimo'), profile('free', 'openrouter')],
      defaultModelId: 'main', fallbackModelIds: ['quick', 'free'],
    } });
    const u = await activeUser(app);
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    const ask = (mode?: string) => u.c.post(`/api/v1/ai/conversations/${id}/messages`, { content: 'hello', stream: false, ...(mode && { mode }) });
    const usage = async () => (await u.c.get('/api/v1/ai/usage')).body;
    return { app, cerebras, mimo, free, ask, usage };
  }

  test('the chosen mode picks the model and only its own allowance is spent', async () => {
    const m = await threeModes({ fast: 15, normal: 100 });
    try {
      m.cerebras.script([text('quick'), done(10, 5)]);
      expect((await m.ask('fast')).body.assistantMessage.modelName).toBe('quick');
      const blocked = await m.ask('fast');
      expect(blocked.status).toBe(429);
      expect(blocked.body).toMatchObject({ code: 'DAILY_TOKEN_LIMIT', mode: 'fast', resetAt: expect.any(String) });
      expect(blocked.body.error).toContain('Switch to Normal or Lite');
      m.mimo.script([text('normal'), done(10, 5)]);
      expect((await m.ask('normal')).body.assistantMessage.modelName).toBe('main');
      m.free.script([text('lite'), done(500, 5)]);
      expect((await m.ask('lite')).body.assistantMessage.modelName).toBe('free');
      expect(await m.usage()).toMatchObject({ defaultMode: 'normal', allowed: true, modes: [
        { id: 'fast', used: 15, limit: 15, allowed: false },
        { id: 'normal', used: 15, limit: 100, allowed: true },
        { id: 'lite', used: 505, limit: null, allowed: true },
      ] });
    } finally {
      await m.app.close();
    }
  });

  test('a failing model is only replaced by a slower mode, never a faster one', async () => {
    const m = await threeModes({ fast: 1000, normal: 1000 });
    try {
      const down = new AiProviderError('AI_PROVIDER_QUOTA', 'No quota left.', false);
      m.cerebras.script(down);
      m.mimo.script([text('stand-in'), done()]);
      expect((await m.ask('fast')).body.assistantMessage.modelName).toBe('main');

      m.cerebras.script([text('not asked'), done()]);
      m.mimo.script(down);
      m.free.script([text('free stand-in'), done()]);
      expect((await m.ask('normal')).body.assistantMessage.modelName).toBe('free');
      expect(m.cerebras.requests).toHaveLength(0);

      m.mimo.script([text('not asked'), done()]);
      m.free.script(down);
      expect((await m.ask('lite')).status).toBe(503);
      expect(m.mimo.requests).toHaveLength(0);
    } finally {
      await m.app.close();
    }
  });

  test('without a chosen mode, a spent default moves on to Lite', async () => {
    const m = await threeModes({ fast: 1000, normal: 15 });
    try {
      m.mimo.script([text('normal'), done(10, 5)]);
      expect((await m.ask()).body.assistantMessage.modelName).toBe('main');
      m.free.script([text('lite'), done()]);
      expect((await m.ask()).body.assistantMessage.modelName).toBe('free');
    } finally {
      await m.app.close();
    }
  });

  test('without provider credentials the assistant reports it is not configured', async () => {
    const off = await createTestApp({ aiConfigured: false });
    try {
      const u = await activeUser(off);
      const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id;
      const res = await u.c.post(`/api/v1/ai/conversations/${id}/messages`, { content: 'hi', stream: false });
      expect([res.status, res.body.code]).toEqual([503, 'AI_NOT_CONFIGURED']);
    } finally {
      await off.close();
    }
  });
});

describe('run_backtest tool', () => {
  const emaDraft = () => ({
    name: 'EMA cross backtest',
    definition: {
      market: { exchange: 'BINANCE', symbol: 'BTCUSDT', timeframe: '1h' },
      direction: 'LONG',
      entry: { conditions: [{ left: { type: 'EMA', period: 10 }, operator: 'CROSSES_ABOVE', right: { type: 'EMA', period: 30 } }] },
      exit: { conditions: [{ left: { type: 'EMA', period: 10 }, operator: 'CROSSES_BELOW', right: { type: 'EMA', period: 30 } }], stopLossPercent: 5 },
      risk: { positionSizePercent: 20 },
    },
  });

  test('draft then run_backtest returns engine metrics, equity and trades (not LLM fiction)', async () => {
    const { eq } = await import('drizzle-orm');
    const { marketCandles, tradingSymbols } = await import('../../src/db/schema');
    const { recentWalk, seedCandles, symbolId } = await import('../backtesting/fixtures');
    // Earlier AI tests may have stored off-grid candles for BTCUSDT via the fake feed; replace them.
    const btcId = await symbolId(t, 'BTCUSDT');
    await t.db.delete(marketCandles).where(eq(marketCandles.symbolId, btcId));
    await seedCandles(t, recentWalk(t, 1200));
    expect((await t.db.select().from(tradingSymbols).where(eq(tradingSymbols.symbol, 'BTCUSDT'))).length).toBe(1);

    const id = await newConversation();
    t.model.script(
      [call('draft_strategy', emaDraft()), done(100, 20, 'tool_calls')],
      req => {
        const payload = readToolResult((req.messages.at(-1) as any).content);
        expect(payload.draftId).toMatch(/^draft-/);
        expect(payload.error).toBeUndefined();
        return [call('run_backtest', { mode: 'preview', draftId: payload.draftId, candles: 500 }), done(100, 20, 'tool_calls')];
      },
      req => {
        const payload = readToolResult((req.messages.at(-1) as any).content);
        expect(payload.error).toBeUndefined();
        expect(payload.metrics?.totalTrades).toBeGreaterThan(0);
        return [text('The engine backtested the EMA cross on BTCUSDT.'), done()];
      },
    );
    const res = await ask(id, 'Draft an EMA cross on BTC 1h and backtest it');
    expect(res.status).toBe(201);
    const blocks = res.body.assistantMessage.metadata.blocks;
    expect(blocks.map((b: any) => b.type)).toEqual(expect.arrayContaining(['strategy_draft', 'backtest_result', 'markdown', 'disclaimer']));
    const card = blocks.find((b: any) => b.type === 'backtest_result');
    expect(card.data).toMatchObject({
      saved: false,
      market: { exchange: 'BINANCE', symbol: 'BTCUSDT', timeframe: '1h' },
      engine: { name: 'resin' },
    });
    expect(card.data.metrics.totalTrades).toBeGreaterThan(0);
    expect(card.data.metrics.totalReturnPercent).toMatch(/^-?\d+(\.\d+)?$/);
    expect(card.data.equityCurve.length).toBeGreaterThan(2);
    expect(card.data.equityCurve[0]).toMatchObject({ time: expect.any(Number), equity: expect.any(String) });
    expect(card.data.trades.length).toBeGreaterThan(0);
    expect(res.body.assistantMessage.metadata.toolCalls.map((x: any) => x.name)).toEqual(['draft_strategy', 'run_backtest']);
    expect(res.body.assistantMessage.metadata.toolCalls.every((x: any) => x.ok)).toBe(true);
  });

  test('insufficient history fails clearly without inventing results', async () => {
    const id = await newConversation();
    // Earlier market-analysis tests cache ETH candles; remove them to test truly absent history.
    const { marketCandles } = await import('../../src/db/schema');
    const { symbolId } = await import('../backtesting/fixtures');
    await t.db.delete(marketCandles).where(eq(marketCandles.symbolId, await symbolId(t, 'ETHUSDT')));
    const ethDef = {
      ...emaDraft().definition,
      market: { exchange: 'BINANCE', symbol: 'ETHUSDT', timeframe: '1h' as const },
    };
    t.model.script(
      [call('run_backtest', { mode: 'preview', name: 'Thin', definition: ethDef, candles: 200 }), done(100, 20, 'tool_calls')],
      req => {
        const payload = readToolResult((req.messages.at(-1) as any).content);
        expect(payload.error).toMatch(/INSUFFICIENT_DATA/);
        return [text('Not enough candle history to backtest that.'), done()];
      },
    );
    const res = await ask(id, 'Backtest EMA on ETH without history');
    expect(res.status).toBe(201);
    expect(res.body.assistantMessage.metadata.blocks.some((b: any) => b.type === 'backtest_result')).toBe(false);
    expect(res.body.assistantMessage.metadata.toolCalls).toEqual([
      expect.objectContaining({ name: 'run_backtest', ok: false }),
    ]);
  });
});

describe('strategies API', () => {
  test('manual strategies are validated and private to their owner', async () => {
    const bad = await c.post('/api/v1/strategies', { ...strategyDraft(), definition: { ...strategyDraft().definition, exit: { conditions: [] } } });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.fields)).toContain('definition.exit');
    const ok = await c.post('/api/v1/strategies', { ...strategyDraft('ETHUSDT'), name: 'Manual ETH' });
    expect(ok.status).toBe(201);
    expect(ok.body.source).toBe('USER_CREATED');
    const stranger = (await activeUser(t)).c;
    expect((await stranger.get(`/api/v1/strategies/${ok.body.id}`)).status).toBe(404);
    const [row] = await t.db.select().from(strategies).where(eq(strategies.id, ok.body.id));
    expect(row?.source).toBe('USER_CREATED');
  });
});
