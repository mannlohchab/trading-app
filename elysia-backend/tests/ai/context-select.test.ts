// What a message needs: judged before the model is called, with a way back when the guess is wrong.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { needsChartPicture } from '../../src/modules/ai/context/select';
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

  test('is not offered when the picture is already there', async () => {
    t.model.script([text('A flag.'), done()]);
    await ask('what do you see?');
    expect(pictures(0)).toEqual([picture]);
    expect(names(0)).not.toContain('view_chart');
  });
});
