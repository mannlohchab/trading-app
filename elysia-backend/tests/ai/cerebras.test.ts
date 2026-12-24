import { expect, test } from 'bun:test';
import type { ChatRequest, ChatStreamEvent } from '../../src/modules/ai/application/ports';
import { CerebrasChatProvider } from '../../src/modules/ai/infrastructure/cerebras';

const sse = (...chunks: unknown[]) => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n');
const ask: ChatRequest = { model: 'qwen-3.8-27b', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 100, sessionId: 'c1', reasoningEffort: 'low' };

async function run(request: ChatRequest, response = () => sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })) {
  let sent: { url: string; body: any; auth: string } | undefined;
  const provider = new CerebrasChatProvider({ apiKey: 'csk-test', fetch: async (url, init) => {
    sent = { url, body: JSON.parse(String(init!.body)), auth: (init!.headers as Record<string, string>).Authorization! };
    return response();
  } });
  const events: ChatStreamEvent[] = [];
  for await (const e of provider.stream(request)) events.push(e);
  return { sent: sent!, events };
}

test('sends the fields Cerebras takes and none of MiMo\'s', async () => {
  const { sent } = await run(ask);
  expect(sent.url).toBe('https://api.cerebras.ai/v1/chat/completions');
  expect(sent.auth).toBe('Bearer csk-test');
  expect(sent.body).toMatchObject({ model: 'qwen-3.8-27b', max_completion_tokens: 100, reasoning_effort: 'low', prompt_cache_key: 'c1', stream: true });
  for (const field of ['max_tokens', 'thinking', 'stream_options']) expect(sent.body).not.toHaveProperty(field);
});

test('thinking goes off on Qwen and down to low on gpt-oss', async () => {
  expect((await run({ ...ask, disableThinking: true })).sent.body.reasoning_effort).toBe('none');
  expect((await run({ ...ask, model: 'gpt-oss-120b', disableThinking: true })).sent.body.reasoning_effort).toBe('low');
});

test('reads tool calls, reasoning and cached tokens', async () => {
  const { events } = await run(ask, () => sse(
    { choices: [{ delta: { reasoning: 'look it up' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'get_tickers', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 32 } } },
  ));
  expect(events).toEqual([
    { type: 'tool_call', call: { id: 't1', name: 'get_tickers', arguments: '{}' } },
    { type: 'done', finishReason: 'tool_calls', reasoning: 'look it up', usage: { inputTokens: 50, outputTokens: 5, cachedInputTokens: 32 } },
  ]);
});

test('errors name Cerebras, not MiMo', async () => {
  await expect(run(ask, () => new Response('{}', { status: 429 }))).rejects.toMatchObject({ code: 'AI_RATE_LIMITED', retryable: true, message: 'Cerebras is rate-limiting requests right now.' });
});
