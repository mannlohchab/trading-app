import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AiProviderError } from '../../src/modules/ai';
import { assertFreeChatModel, assertFreeNemotronModel, FREE_VISION_MODEL, isRequestedModel } from '../../src/modules/ai/domain/free-nemotron';
import { modelDescriber } from '../../src/modules/ai/infrastructure/model-describer';
import { FAKE_MODELS, FakeChatModel, call, done, text } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const picture = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';
const eyes = { ...FAKE_MODELS[0]!, id: 'fake-eyes', providerModel: 'fake/eyes', label: 'Fake eyes' };
const models = [...FAKE_MODELS, eyes];
const down = (code: 'AI_PROVIDER_ERROR' | 'AI_RATE_LIMITED' = 'AI_PROVIDER_ERROR') => new AiProviderError(code, 'content safety screening is temporarily unavailable', true);

describe('a picture the first model does not take', () => {
  const model = new FakeChatModel();
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let c: Awaited<ReturnType<typeof activeUser>>['c'];
  beforeAll(async () => {
    t = await createTestApp({ chat: { providers: [model], models, defaultModelId: 'fake-main' } });
    ({ c } = await activeUser(t));
  });
  afterAll(() => t.close());
  const ask = async (content: string) => {
    const id = (await c.post('/api/v1/ai/conversations', {})).body.id;
    return c.post(`/api/v1/ai/conversations/${id}/messages`, { content, stream: false, chartImage: picture });
  };
  const used = () => model.requests.map(r => [r.model, r.messages.some(m => m.role === 'user' && !!m.images)]);

  for (const code of ['AI_PROVIDER_ERROR', 'AI_RATE_LIMITED'] as const) {
    test(`goes to another model that does, tools included (${code})`, async () => {
      model.script(down(code), [call('get_app_guide', { topic: 'chart' }), done()], [text('I see your line.'), done()]);
      const res = await ask('What is on my chart?');
      expect(res.body.assistantMessage.content).toBe('I see your line.');
      expect(used()).toEqual([['fake/main', true], ['fake/eyes', true], ['fake/eyes', true]]);
      expect((model.requests[1]!.messages[0] as any).content).toContain('A picture of their chart exactly as it looks now comes with their message');
    });
  }

  test('is given up only when every such model failed, and the first model answers from the data', async () => {
    model.script(down(), down('AI_RATE_LIMITED'), [text('From the drawings list.'), done()]);
    expect((await ask('What is on my chart?')).body.assistantMessage.content).toBe('From the drawings list.');
    expect(used()).toEqual([['fake/main', true], ['fake/eyes', true], ['fake/main', false]]);
  });

  test('notes on uploaded pictures try the next model too', async () => {
    model.script(down(), [text('EURUSD 15m uptrend'), done()]);
    const describer = modelDescriber({ providers: [model], models, order: ['fake-main'] })!;
    expect(await describer.describe({ kind: 'image', fileName: 'a.png', image: picture } as any)).toBe('EURUSD 15m uptrend');
    expect(model.requests.map(r => r.model)).toEqual(['fake/main', 'fake/eyes']);
  });
});

test('the free vision model is allowed in chat only, and paid ids still are not', () => {
  expect(assertFreeChatModel(FREE_VISION_MODEL)).toBe(FREE_VISION_MODEL);
  expect(() => assertFreeNemotronModel(FREE_VISION_MODEL)).toThrow('cannot spend credits');
  for (const paid of ['particle-ai/particle-1', 'openai/gpt-5.4-nano']) expect(() => assertFreeChatModel(paid)).toThrow('cannot spend credits');
  expect(isRequestedModel(FREE_VISION_MODEL, 'particle-ai/particle-1:free')).toBe(true);
  expect(isRequestedModel(FREE_VISION_MODEL, 'openai/gpt-4o-mini')).toBe(false);
});
