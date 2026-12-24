// What a message needs: judged before the model is called, with a way back when the guess is wrong.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { isSimpleRequest, needsChartPicture } from '../../src/modules/ai/context/select';
import { briefing, call, done, text } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

describe('when the chart picture goes with a question', () => {
  test('about how the chart looks, or unclear: yes', () => {
    for (const message of ['what do you see?', 'is there a pattern here?', 'where is my stop loss on this chart?', 'analyse BTC', 'and now?', 'that is wrong']) {
      expect(needsChartPicture({ message })).toBe(true);
    }
    expect(needsChartPicture({ message: 'price?', teaching: true })).toBe(true);
    expect(needsChartPicture({ message: 'price?', hasFiles: true })).toBe(true);
  });

  test('figures, the account, the app and small talk: no', () => {
    for (const message of ['what is the price of BTC?', 'open the ETH chart', 'cancel my order', 'how do I add an alert?', 'thanks!']) {
      expect(needsChartPicture({ message })).toBe(false);
    }
  });
});

describe('a picture that was not attached', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  const picture = 'data:image/png;base64,AAAA';
  const context = { mode: 'analysis', symbol: 'BTCUSDT', exchange: 'BINANCE', timeframe: '1h', from: 'instrument' };
  const ask = async (content: string) => {
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    return u.c.post(`/api/v1/ai/conversations/${id}/messages`, { stream: false, content, context, chartImage: picture });
  };
  const names = (i: number) => (t.model.requests[i]!.tools ?? []).map(x => x.name);
  const pictures = (i: number) => t.model.requests[i]!.messages.flatMap(m => (m.role === 'user' ? m.images ?? [] : []));

  test('can be asked for with view_chart', async () => {
    t.model.script([call('view_chart', {}), done(100, 10, 'tool_calls')], [text('A flag.'), done()]);
    const res = await ask('what is the price of BTC?');
    expect(res.status).toBe(201);
    expect(pictures(0)).toEqual([]);
    expect(names(0)).toContain('view_chart');
    expect(briefing(t.model.requests[0]!)).toContain('call view_chart');
    expect(pictures(1)).toEqual([picture]);
  });

  test('the tool list is the same whether or not the picture was attached', async () => {
    t.model.script([text('A flag.'), done()]);
    await ask('what do you see?');
    expect(pictures(0)).toEqual([picture]);
    const attached = names(0);
    t.model.script([text('45,819.'), done()]);
    await ask('what is the price of BTC?');
    expect(pictures(0)).toEqual([]);
    expect(names(0)).toEqual(attached);
  });
});

describe('which requests are answered without hidden thinking', () => {
  test('only plainly simple ones', () => {
    for (const message of ['What is the price of BTC?', 'open the ETH chart', 'how do I add an alert?', 'thanks!']) expect(isSimpleRequest({ message })).toBe(true);
    for (const message of ['ok do it', 'analyse BTC', 'what is the price of BTC and should I buy?', 'where is my stop loss?', 'Active tracking: BTCUSDT 1h']) {
      expect(isSimpleRequest({ message })).toBe(false);
    }
    expect(isSimpleRequest({ message: 'price of BTC?', teaching: true })).toBe(false);
    expect(isSimpleRequest({ message: 'price of BTC?', rework: true })).toBe(false);
  });
});

describe('waiting', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  const ask = async (content: string) => {
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    return u.c.post(`/api/v1/ai/conversations/${id}/messages`, { stream: false, content });
  };

  test('thinking is off for a simple request until it loads more tools', async () => {
    t.model.script([call('load_tools', { groups: ['strategy'] }), done(100, 10, 'tool_calls')], [text('Done.'), done()]);
    await ask('What is the price of BTC?');
    expect(t.model.requests[0]!.disableThinking).toBe(true);
    expect(t.model.requests[1]!.disableThinking).toBeUndefined();
  });

  test('reads asked for together run together and answer in the order asked', async () => {
    const service = t.ai.assistant as unknown as { runTool(tools: unknown, call: { name: string }): Promise<unknown> };
    const original = service.runTool.bind(service);
    const log: string[] = [];
    service.runTool = async (tools, asked) => {
      log.push(`start ${asked.name}`);
      // The first one asked for is the slowest.
      await Bun.sleep(asked.name === 'get_tickers' ? 60 : 5);
      const result = await original(tools, asked);
      log.push(`end ${asked.name}`);
      return result;
    };
    try {
      t.model.script(
        [call('get_tickers', { symbols: ['BTCUSDT'] }), call('get_top_movers', { sort: 'gainers' }), call('remember', { content: 'Trades BTC' }), done(100, 10, 'tool_calls')],
        [text('Here.'), done()],
      );
      const res = await ask('movers?');
      expect(log.slice(0, 2)).toEqual(['start get_tickers', 'start get_top_movers']);
      // A call that saves something waits for the reads and runs alone.
      expect(log.indexOf('start remember')).toBeGreaterThan(log.indexOf('end get_tickers'));
      expect(t.model.requests[1]!.messages.filter(m => m.role === 'tool').map(m => (m as { toolCallId: string }).toolCallId))
        .toEqual(['call_get_tickers', 'call_get_top_movers', 'call_remember']);
      expect(res.body.assistantMessage.metadata.toolCalls.map((c: { name: string }) => c.name)).toEqual(['get_tickers', 'get_top_movers', 'remember']);
    } finally {
      service.runTool = original;
    }
  });

  test('slow memory holds a reply back for a second and a half at most', async () => {
    const deps = (t.ai.assistant as unknown as { deps: { recall?: unknown } }).deps;
    const before = deps.recall;
    deps.recall = { search: () => new Promise(() => {}), list: () => new Promise(() => {}) };
    try {
      t.model.script([text('Hi.'), done()]);
      const started = Date.now();
      expect((await ask('hello')).status).toBe(201);
      // Search and list share the limit: two separate ones would take three seconds.
      expect(Date.now() - started).toBeLessThan(2_500);
    } finally {
      deps.recall = before;
    }
  });
});
